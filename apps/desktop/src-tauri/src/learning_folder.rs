//! A native selection grants access only for this process and only to scanned items.
use super::{modified_time_ms, vault_files, Rules};
use serde::Serialize;
use std::{
    collections::VecDeque,
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

const DENIED: &str = "请重新选择本地导入文件夹 / Select a local import folder again";
const STALE: &str = "文件已更改或不可用，请刷新 / File changed or unavailable; refresh";
const INVALID: &str = "无法读取此格式或文件过大 / Unsupported or oversized file";
const NO_SUBS: &str =
    "仅视频信息，未找到可用的唯一字幕 / Video metadata only; no unique readable subtitles";
const MAX_ENTRIES: usize = 4096;
const MAX_ITEMS: usize = 200;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LearningItem {
    path: String,
    modified_ms: u64,
    kind: &'static str,
    #[serde(skip)]
    size: u64,
}

#[derive(Default, Serialize)]
pub(super) struct LearningSource {
    title: String,
    text: String,
    url: String,
    notice: String,
}

struct Session {
    generation: u64,
    root: Option<PathBuf>,
    items: Vec<LearningItem>,
}

static SESSION: Mutex<Session> = Mutex::new(Session {
    generation: 0,
    root: None,
    items: Vec::new(),
});

impl Session {
    fn replace(&mut self, root: Option<PathBuf>) {
        self.generation = self.generation.wrapping_add(1);
        self.root = root;
        self.items.clear();
    }

    fn selected(&self) -> Result<(u64, PathBuf), String> {
        Ok((self.generation, self.root.clone().ok_or(DENIED)?))
    }

    fn item(&self, path: &str, modified_ms: u64) -> Result<LearningItem, String> {
        self.items
            .iter()
            .find(|i| i.path == path && i.modified_ms == modified_ms)
            .cloned()
            .ok_or_else(|| STALE.into())
    }
}

fn session() -> Result<std::sync::MutexGuard<'static, Session>, String> {
    SESSION.lock().map_err(|_| DENIED.into())
}

#[tauri::command]
pub(super) fn clear_learning_folder() {
    if let Ok(mut state) = session() {
        state.replace(None);
    }
}

#[tauri::command]
pub(super) async fn choose_learning_folder() -> Result<Option<String>, String> {
    let generation = session()?.generation;
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("选择本地导入文件夹 / Choose local import folder")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let root = folder.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        check_root(&root)?;
        let leaf = root.file_name().and_then(|n| n.to_str()).ok_or(DENIED)?;
        let label = leaf.to_owned();
        let mut state = session()?;
        if state.generation != generation {
            return Err(DENIED.into());
        }
        state.replace(Some(root));
        Ok(Some(label))
    })
    .await
    .map_err(|_| DENIED)?
}

#[tauri::command]
pub(super) async fn scan_learning_folder() -> Result<Vec<LearningItem>, String> {
    let (generation, root) = session()?.selected()?;
    tauri::async_runtime::spawn_blocking(move || {
        let items = scan(&root)?;
        let mut state = session()?;
        if generation != state.generation {
            return Err(DENIED.into());
        }
        state.items.clone_from(&items);
        Ok(items)
    })
    .await
    .map_err(|_| STALE)?
}

#[tauri::command]
pub(super) async fn learning_video_titles() -> Result<Vec<(String, String, String)>, String> {
    let (generation, root, items) = {
        let state = session()?;
        let (generation, root) = state.selected()?;
        (generation, root, state.items.clone())
    };
    tauri::async_runtime::spawn_blocking(move || {
        let rules = load_rules(&root)?;
        let mut videos = Vec::new();
        // Only when requested, read bounded public video descriptors, never the video stream.
        for item in items
            .iter()
            .filter(|item| {
                item.path
                    .rsplit('/')
                    .next()
                    .is_some_and(|n| n.eq_ignore_ascii_case("entry.json"))
                    && item.size <= 256 * 1024
            })
            .take(64)
        {
            if generation != session()?.generation {
                return Err(DENIED.into());
            }
            let Ok(file) = open_file(&root, &item.path, &rules) else {
                continue;
            };
            if !file.metadata().is_ok_and(|m| {
                m.len() == item.size && modified_time_ms(&m) == Some(item.modified_ms)
            }) {
                continue;
            }
            let mut source = LearningSource::default();
            if read_text(&file)
                .and_then(|raw| entry_metadata(&raw, &mut source))
                .is_ok()
            {
                videos.push((item.path.clone(), source.title, source.url));
            }
        }
        if generation != session()?.generation {
            return Err(DENIED.into());
        }
        Ok(videos)
    })
    .await
    .map_err(|_| STALE)?
}

#[tauri::command]
pub(super) async fn read_learning_item(
    path: String,
    modified_ms: u64,
) -> Result<LearningSource, String> {
    let (generation, root, item) = {
        let state = session()?;
        let (generation, root) = state.selected()?;
        (generation, root, state.item(&path, modified_ms)?)
    };
    tauri::async_runtime::spawn_blocking(move || {
        if generation != session()?.generation {
            return Err(DENIED.into());
        }
        let source = extract(&root, &item)?;
        if generation != session()?.generation {
            return Err(DENIED.into());
        }
        Ok(source)
    })
    .await
    .map_err(|_| STALE)?
}

fn allowed_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !name.starts_with(['.', '~', '$'])
        && name.trim() == name
        && super::validate_folder_name(name).is_ok()
        && super::is_allowed_path(name)
        && !lower.starts_with("wxid_")
        && !lower.starts_with("xwechat")
        && !lower.contains("wechat files")
        && !lower
            .as_bytes()
            .windows(2)
            .any(|w| w[0] == b'~' && w[1].is_ascii_digit())
        && !matches!(
            lower.as_str(),
            "appdata"
                | "programdata"
                | "library"
                | "wechatfiles"
                | "weixin files"
                | "tencent files"
                | "filestorage"
                | "com.tencent.mm"
                | "db_storage"
                | "databases"
                | "msg"
                | "keychains"
                | "user data"
                | "system volume information"
                | "windows"
                | "program files"
                | "program files (x86)"
                | "msgattach"
                | "local storage"
                | "indexeddb"
                | "webstorage"
                | "登录信息"
        )
        && ![
            "cookie", "login", "account", "session", "api_key", "私钥", "密钥",
        ]
        .iter()
        .any(|word| lower.contains(*word))
}

#[cfg(windows)]
fn single_link(file: &fs::File) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.is_ok()
        && info.nNumberOfLinks == 1
}

fn visible(path: &Path) -> Option<fs::Metadata> {
    let meta = vault_files::metadata(path).ok()??;
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        use windows::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_SYSTEM,
            FILE_FLAG_OPEN_REPARSE_POINT,
        };
        let blocked = FILE_ATTRIBUTE_HIDDEN.0 | FILE_ATTRIBUTE_SYSTEM.0 | FILE_ATTRIBUTE_OFFLINE.0;
        if meta.file_attributes() & blocked != 0 {
            return None;
        }
        if meta.is_file() {
            // Query link count without requesting file data or following reparse points.
            let handle = fs::OpenOptions::new()
                .access_mode(0)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
                .open(path)
                .ok()?;
            if !single_link(&handle) {
                return None;
            }
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.is_file() && meta.nlink() != 1 {
            return None;
        }
    }
    Some(meta)
}

fn check_root(root: &Path) -> Result<(), String> {
    if !root.is_absolute() || root.parent().is_none() {
        return Err(DENIED.into());
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        use windows::{core::HSTRING, Win32::Storage::FileSystem::GetDriveTypeW};
        let Some(Component::Prefix(prefix)) = root.components().next() else {
            return Err(DENIED.into());
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            return Err(DENIED.into());
        };
        let drive = HSTRING::from(format!("{}:\\", char::from(letter)));
        if !matches!(unsafe { GetDriveTypeW(&drive) }, 2 | 3 | 5 | 6) {
            return Err(DENIED.into());
        }
    }
    let mut current = PathBuf::new();
    for part in root.components() {
        current.push(part);
        match part {
            Component::Prefix(_) | Component::RootDir => continue,
            Component::Normal(name) if name.to_str().is_some_and(allowed_name) => {}
            _ => return Err(DENIED.into()),
        }
        if !visible(&current).is_some_and(|m| m.is_dir()) {
            return Err(DENIED.into());
        }
    }
    Ok(())
}

fn kind(name: &str) -> Option<&'static str> {
    if name.eq_ignore_ascii_case("entry.json") {
        return Some("video");
    }
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "txt" | "md" | "markdown" | "csv" | "tsv" | "html" | "htm" => "text",
        "docx" => "document",
        "url" => "bookmark",
        "srt" | "vtt" => "subtitle",
        "mp4" | "mkv" | "mov" | "flv" | "webm" | "m4s" | "blv" | "avi" => "video",
        e if super::is_agent_image_extension(e) => "image",
        _ => return None,
    })
}

fn load_rules(root: &Path) -> Result<Rules, String> {
    check_root(root)?;
    let config = root.join(super::vault_ignore::NAME);
    if let Some(meta) = vault_files::metadata(&config).map_err(|_| DENIED)? {
        if !meta.is_file() || visible(&config).is_none() {
            return Err(DENIED.into());
        }
    }
    Rules::load(root).map_err(|_| DENIED.into())
}

fn scan(root: &Path) -> Result<Vec<LearningItem>, String> {
    let rules = load_rules(root)?;
    let mut queue = VecDeque::from([(String::new(), 0)]);
    let mut items = Vec::new();
    let mut remaining = MAX_ENTRIES;
    while let Some((dir, depth)) = queue.pop_front() {
        if remaining == 0 {
            break;
        }
        let folder = root.join(&dir);
        if !vault_files::directories(root, &folder, false).unwrap_or(false) {
            continue;
        }
        let entries = match fs::read_dir(folder) {
            Ok(entries) => entries,
            Err(_) if depth == 0 => return Err(DENIED.into()),
            Err(_) => continue,
        };
        for entry in entries.take(remaining) {
            remaining -= 1;
            let Ok(entry) = entry else { continue };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let path = if dir.is_empty() {
                name.clone()
            } else {
                format!("{dir}/{name}")
            };
            if !allowed_name(&name) || rules.check(&path).is_err() {
                continue;
            }
            if kind(&name).is_none() && !entry.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let Some(meta) = visible(&entry.path()) else {
                continue;
            };
            if meta.is_dir() && depth < 6 {
                queue.push_back((path, depth + 1));
            } else if meta.is_file() {
                if let (Some(kind), Some(modified_ms)) = (kind(&name), modified_time_ms(&meta)) {
                    items.push(LearningItem {
                        path,
                        modified_ms,
                        kind,
                        size: meta.len(),
                    });
                }
            }
        }
    }
    items.sort_unstable_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.path.cmp(&b.path)));
    items.truncate(MAX_ITEMS);
    Ok(items)
}

fn open_file(root: &Path, relative: &str, rules: &Rules) -> Result<fs::File, String> {
    rules.check(relative).map_err(|_| STALE)?;
    let mut path = root.to_owned();
    for name in relative.split('/') {
        if !allowed_name(name) {
            return Err(STALE.into());
        }
        path.push(name);
        visible(&path).ok_or(STALE)?;
    }
    let before = visible(&path).filter(|m| m.is_file()).ok_or(STALE)?;
    let file = vault_files::open_read(&path).map_err(|_| STALE)?;
    let meta = file.metadata().map_err(|_| STALE)?;
    if !meta.is_file() || vault_files::redirected(&meta) || before.len() != meta.len() {
        return Err(STALE.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 || (meta.dev(), meta.ino()) != (before.dev(), before.ino()) {
            return Err(STALE.into());
        }
    }
    #[cfg(windows)]
    if !single_link(&file) {
        return Err(STALE.into());
    }
    Ok(file)
}

fn read_text(file: &fs::File) -> Result<String, String> {
    let limit = super::MAX_AGENT_ATTACHMENT_TEXT_BYTES;
    let mut text = String::new();
    file.take(limit + 1)
        .read_to_string(&mut text)
        .map_err(|_| INVALID)?;
    if text.len() as u64 > limit || text.contains('\0') {
        return Err(INVALID.into());
    }
    Ok(text.trim_start_matches('\u{feff}').to_owned())
}

fn bookmark(text: &str) -> Result<String, String> {
    let value = text
        .lines()
        .filter_map(|line| line.split_once('='))
        .find(|(key, _)| key.trim().eq_ignore_ascii_case("url"))
        .map(|(_, value)| value.trim())
        .ok_or(INVALID)?;
    if value.len() > 8192 || value.contains(['\\', '\r', '\n', '\t']) {
        return Err(INVALID.into());
    }
    let url = reqwest::Url::parse(value).map_err(|_| INVALID)?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(INVALID.into());
    }
    Ok(url.to_string())
}

fn transcript(raw: &str) -> String {
    let mut lines = Vec::new();
    let mut in_cue = false;
    for line in raw.lines().map(str::trim) {
        if line.is_empty() {
            in_cue = false;
        } else if line.contains("-->") {
            in_cue = true;
        } else if in_cue && lines.last() != Some(&line) {
            lines.push(line);
        }
    }
    lines.join("\n")
}

// A cache entry often has no shared filename stem with its exported subtitles.
fn sidecar(root: &Path, video: &Path, rules: &Rules) -> Option<String> {
    let dir = video.parent()?;
    let mut candidate = None;
    let mut videos = 0;
    for (index, entry) in fs::read_dir(root.join(dir)).ok()?.enumerate() {
        if index >= 512 {
            return None;
        }
        let entry = entry.ok()?;
        let name = entry.file_name().into_string().ok()?;
        if !allowed_name(&name) {
            continue;
        }
        match kind(&name) {
            Some("video") => videos += 1,
            Some("subtitle") => {
                let relative = dir.join(name);
                let path = relative.to_str()?.replace('\\', "/");
                if rules.check(&path).is_err()
                    || !visible(&entry.path()).is_some_and(|m| m.is_file())
                {
                    continue;
                }
                if candidate.replace(path).is_some() {
                    return None;
                }
            }
            _ => {}
        }
    }
    let path = candidate?;
    if videos > 1
        && video.file_stem() != Path::new(&path).file_stem()
        && !video
            .file_name()?
            .to_str()?
            .eq_ignore_ascii_case("entry.json")
    {
        return None;
    }
    let file = open_file(root, &path, rules).ok()?;
    let text = transcript(&read_text(&file).ok()?);
    (!text.is_empty()).then_some(text)
}

fn entry_metadata(raw: &str, source: &mut LearningSource) -> Result<(), String> {
    let json: serde_json::Value = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let title = json["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or(INVALID)?;
    source.title = title.chars().take(256).collect();
    if let Some(part) = json["page_data"]["part"].as_str().map(str::trim) {
        if !part.is_empty() && part != title {
            source.title.push_str(" / ");
            source.title.extend(part.chars().take(128));
        }
    }
    if let Some(id) = json["bvid"].as_str().filter(|id| {
        id.starts_with("BV") && id.len() == 12 && id.bytes().all(|b| b.is_ascii_alphanumeric())
    }) {
        source.url = format!("https://www.bilibili.com/video/{id}");
    } else if let Some(id) = json["avid"].as_u64().or_else(|| json["aid"].as_u64()) {
        source.url = format!("https://www.bilibili.com/video/av{id}");
    }
    Ok(())
}

fn extract(root: &Path, item: &LearningItem) -> Result<LearningSource, String> {
    let rules = load_rules(root)?;
    let file = open_file(root, &item.path, &rules)?;
    let check = || -> Result<(), String> {
        let meta = file.metadata().map_err(|_| STALE)?;
        if modified_time_ms(&meta) != Some(item.modified_ms) || meta.len() != item.size {
            return Err(STALE.into());
        }
        Ok(())
    };
    check()?;
    let relative = Path::new(&item.path);
    let path = root.join(relative);
    let mut source = LearningSource {
        title: relative
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or(STALE)?
            .to_owned(),
        ..Default::default()
    };
    match item.kind {
        "image" | "document" if item.size > super::MAX_AGENT_ATTACHMENT_IMAGE_BYTES => {
            return Err(INVALID.into());
        }
        "image" => {
            source.text = super::read_image_text_with_system_ocr(&path).map_err(|_| {
                "本机 OCR 不可用或未识别到文字 / Local OCR unavailable or no text found"
            })?;
            source.notice = "本机文字识别 / Local OCR".into();
        }
        "document" => source.text = super::read_docx_text(&path).map_err(|_| INVALID)?,
        "bookmark" => source.url = bookmark(&read_text(&file)?)?,
        "text" => source.text = read_text(&file)?,
        "subtitle" => source.text = transcript(&read_text(&file)?),
        "video" => {
            if relative
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.eq_ignore_ascii_case("entry.json"))
            {
                entry_metadata(&read_text(&file)?, &mut source)?;
            }
            if let Some(text) = sidecar(root, relative, &rules) {
                source.text = text;
                source.notice = "本地字幕 / Local subtitles".into();
            } else {
                source.notice = NO_SUBS.into();
            }
        }
        _ => return Err(INVALID.into()),
    }
    check()?;
    let (text, truncated) =
        super::truncate_attachment_text(&source.text, super::MAX_AGENT_ATTACHMENT_CHARS);
    source.text = text;
    if truncated {
        source.notice.push_str(" [内容已截断 / Text truncated]");
    }
    Ok(source)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_grants_are_exact_and_revocable() {
        let mut state = Session {
            generation: 0,
            root: None,
            items: vec![],
        };
        assert!(state.selected().is_err());
        let root = PathBuf::from("exports");
        state.replace(Some(root.clone()));
        let generation = state.generation;
        state.items.push(LearningItem {
            path: "课程/笔记.md".into(),
            modified_ms: 42,
            kind: "text",
            size: 123,
        });
        let item = state.item("课程/笔记.md", 42).unwrap();
        assert_eq!(
            serde_json::to_value(item).unwrap(),
            serde_json::json!({"path":"课程/笔记.md", "modifiedMs":42, "kind":"text"})
        );
        assert!(state.item("课程/笔记.md", 41).is_err());
        assert!(state.item("../课程/笔记.md", 42).is_err());
        state.replace(None);
        assert!(state.selected().is_err());
        state.replace(Some(root));
        assert_ne!(state.generation, generation);
        assert!(state.item("课程/笔记.md", 42).is_err());
    }

    #[test]
    fn excludes_private_names_and_databases() {
        for name in [
            "..",
            ".kb",
            ".hidden",
            "a/b",
            "a\\b",
            "a:b",
            "password.txt",
            "登录信息",
            "wxid_123",
            "xwechat_files",
            "WeChat Files",
            "AppData",
            "db_storage",
            "node_modules",
            "cookie.txt",
            "msg",
            "NUL.txt",
            "~$draft.docx",
        ] {
            assert!(!allowed_name(name), "{name}");
        }
        for name in [
            "MSG.db",
            "data.sqlite",
            "prefs.json",
            "url.lnk",
            "video.exe",
        ] {
            assert!(kind(name).is_none());
        }
        assert!(allowed_name("微信导出"));
        assert_eq!(kind("entry.JSON"), Some("video"));
        assert_eq!(kind("课件.DOCX"), Some("document"));
        assert_eq!(kind("截图.PNG"), Some("image"));
    }

    #[test]
    fn bookmarks_only_return_web_addresses() {
        let raw = "[InternetShortcut]\r\nUrl=https://example.org/note\r\nIconFile=ignored";
        assert_eq!(bookmark(raw).unwrap(), "https://example.org/note");
        for url in [
            "file:///x",
            "javascript:alert(1)",
            "data:text/plain,x",
            "//host",
            "https://user:pass@example.org",
            "ftp://example.org",
        ] {
            assert!(bookmark(&format!("URL={url}")).is_err());
        }
    }

    #[test]
    fn subtitles_strip_cue_metadata_and_keep_multiline_text() {
        let srt = "1\r\n00:00:01,000 --> 00:00:02,000\r\n课程\r\nNotes\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n42";
        assert_eq!(transcript(srt), "课程\nNotes\n42");
        assert_eq!(
            transcript("WEBVTT\n\nid\n00:01.000 --> 00:02.000\nHello"),
            "Hello"
        );
        assert!(transcript("not a subtitle").is_empty());
    }

    #[test]
    fn entry_uses_only_public_metadata() {
        let mut source = LearningSource::default();
        entry_metadata(
            r#"{"title":"数学","page_data":{"part":"几何"},"avid":123,"owner":"ignored","url":"file:///x"}"#,
            &mut source,
        ).unwrap();
        assert_eq!(source.title, "数学 / 几何");
        assert_eq!(source.url, "https://www.bilibili.com/video/av123");
        assert!(source.text.is_empty());
        assert!(entry_metadata("{}", &mut source).is_err());
    }
}
