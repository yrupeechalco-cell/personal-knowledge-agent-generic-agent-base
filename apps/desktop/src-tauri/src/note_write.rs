use super::{ensure_allowed_path, ensure_existing_dir, now_ms, replace_file_atomic, safe_join};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, MutexGuard,
    },
};

// Serialize the final comparison and mutation across desktop commands, including path aliases.
pub(super) fn lock() -> Result<MutexGuard<'static, ()>, String> {
    static WRITES: Mutex<()> = Mutex::new(());
    WRITES.lock().map_err(|_| "笔记写入锁不可用".to_string())
}

pub(super) fn checked_path(root: &Path, path: &str) -> Result<PathBuf, String> {
    ensure_allowed_path(path)?;
    ensure_existing_dir(root).map_err(|_| format!("笔记「{path}」所在的知识库不存在或不可用"))?;
    let full = safe_join(root, path)?;
    if path.contains('\0') || full.extension().and_then(|ext| ext.to_str()) != Some("md") {
        return Err(format!("只能写入或删除 Markdown 笔记：{path}"));
    }
    match fs::symlink_metadata(&full) {
        Ok(meta) if !meta.is_file() => return Err(format!("「{path}」不是普通笔记文件")),
        Err(e) if e.kind() != io::ErrorKind::NotFound => {
            return Err(format!("无法检查「{path}」：{e}"))
        }
        _ => {}
    }
    Ok(full)
}

fn missing(path: &str) -> String {
    format!("笔记「{path}」已不存在，操作已取消，请重新加载知识库。")
}

pub(super) fn check_content(full: &Path, path: &str, expected: Option<&str>) -> Result<(), String> {
    let Some(expected) = expected else {
        return Ok(());
    };
    let mut options = fs::OpenOptions::new();
    options.read(true);
    // Exclude writes and renames during comparison. MoveFileExW needs this handle closed.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ};
        options
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    let file = options.open(full).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => missing(path),
        _ => format!("无法读取笔记「{path}」以核对内容：{error}"),
    })?;
    let mut current = Vec::new();
    (&file)
        .take(expected.len() as u64 + 1)
        .read_to_end(&mut current)
        .map_err(|error| format!("无法核对笔记「{path}」的内容：{error}"))?;
    if current != expected.as_bytes() {
        return Err(format!(
            "笔记「{path}」的内容已变更，操作已取消，请重新加载后重试。"
        ));
    }
    Ok(())
}

pub(super) fn save(
    root: &Path,
    path: &str,
    content: &str,
    expected: Option<&str>,
    create_only: bool,
) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let full = checked_path(root, path)?;
    if create_only && expected.is_some() {
        return Err(format!("笔记「{path}」不能同时指定仅新建和校验已有内容。"));
    }
    if expected.is_none() {
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建笔记「{path}」的目录：{e}"))?;
        }
    }
    let temp = full.with_file_name(format!(
        ".knowledge-agent-{}-{}-{}.tmp",
        std::process::id(),
        now_ms()?,
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = fs::File::create_new(&temp).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound if expected.is_some() => missing(path),
        _ => format!("无法为笔记「{path}」创建临时文件：{e}"),
    })?;
    let written = file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    let result = written
        .map_err(|e| format!("无法写入笔记「{path}」：{e}"))
        .and_then(|_| {
            let _write = lock()?;
            if create_only {
                return publish_new(&temp, &full, path);
            }
            check_content(&full, path, expected)?;
            replace_file_atomic(&temp, &full).map_err(|e| format!("无法替换笔记「{path}」：{e}"))
        });
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn publish_new(temp: &Path, full: &Path, path: &str) -> Result<(), String> {
    // The filesystem must reject collisions at commit time, even with another process.
    #[cfg(windows)]
    let result = super::move_file_windows(temp, full, false);
    #[cfg(not(windows))]
    let result = fs::hard_link(temp, full).map(|_| {
        let _ = fs::remove_file(temp);
    });
    result.map_err(|e| {
        if fs::symlink_metadata(full).is_ok() {
            format!("笔记「{path}」已存在，未覆盖，请使用其他名称。")
        } else {
            format!("无法新建笔记「{path}」：{e}")
        }
    })
}
