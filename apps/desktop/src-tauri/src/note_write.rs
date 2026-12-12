use super::{now_ms, replace_file_atomic, vault_files, Rules};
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

pub(super) fn checked_path(root: &Path, path: &str, rules: &Rules) -> Result<PathBuf, String> {
    checked_target(root, path, rules).map(|(full, _)| full)
}

fn checked_target(
    root: &Path,
    path: &str,
    rules: &Rules,
) -> Result<(PathBuf, Option<fs::Metadata>), String> {
    rules.check(path)?;
    let full = root.join(path.replace('\\', "/"));
    if !super::has_markdown_extension(&full) {
        return Err(format!("只能写入或删除 Markdown 笔记：{path}"));
    }
    let metadata = vault_files::checked_file(root, &full)?;
    Ok((full, metadata))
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

fn create_staging_file(temp: &Path, _new_note: bool) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // The creating descriptor can write even when nobody can reopen the file.
        options.mode(if _new_note { 0o600 } else { 0o000 });
    }
    options.open(temp)
}

#[cfg(any(unix, test))]
fn replacement_mode(mode: u32) -> u32 {
    mode & 0o777
}

pub(super) fn save(
    root: &Path,
    path: &str,
    content: &str,
    expected: Option<&str>,
    create_only: bool,
) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let (full, initial) = checked_target(root, path, &Rules::load(root)?)?;
    if create_only && expected.is_some() {
        return Err(format!("笔记「{path}」不能同时指定仅新建和校验已有内容。"));
    }
    let new_note = create_only || (initial.is_none() && expected.is_none());
    if expected.is_none() {
        if let Some(parent) = full.parent() {
            vault_files::directories(root, parent, true)?;
        }
    }
    let temp = full.with_file_name(format!(
        ".knowledge-agent-{}-{}-{}.tmp",
        std::process::id(),
        now_ms()?,
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = create_staging_file(&temp, new_note).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound if expected.is_some() => missing(path),
        _ => format!("无法为笔记「{path}」创建临时文件：{e}"),
    })?;
    let written = file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all());
    let result = written
        .map_err(|e| format!("无法写入笔记「{path}」：{e}"))
        .and_then(|_| {
            let _write = lock()?;
            // The rules or a parent directory may have changed while staging the write.
            let (_, current) = checked_target(root, path, &Rules::load(root)?)?;
            if new_note {
                drop(file);
                return publish_new(&temp, &full, path);
            }
            let permissions = current.ok_or_else(|| missing(path))?.permissions();
            if permissions.readonly() {
                return Err(format!("笔记「{path}」为只读，未替换原文件。"));
            }
            check_content(&full, path, expected)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                // Rename checks the directory, not the caller's access to the old file.
                fs::OpenOptions::new()
                    .write(true)
                    .open(&full)
                    .map_err(|e| format!("无法写入原笔记「{path}」：{e}"))?;
                let mode = replacement_mode(permissions.mode());
                file.set_permissions(fs::Permissions::from_mode(mode))
                    .map_err(|e| format!("无法保留笔记「{path}」的权限：{e}"))?;
            }
            drop(file);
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

#[cfg(test)]
mod permission_tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    const NOTE: &str = "sample.md";

    struct TestVault(PathBuf);

    impl TestVault {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
                "knowledge-agent-note-mode-{}-{}-{}",
                std::process::id(),
                now_ms().unwrap(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            let vault = Self(root);
            fs::write(vault.0.join(NOTE), "original").unwrap();
            vault
        }
    }

    impl Drop for TestVault {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn refuses_readonly_replacement_with_or_without_snapshot() {
        let vault = TestVault::new();
        let note = vault.0.join(NOTE);
        let original = fs::metadata(&note).unwrap().permissions();
        for expected in [Some("original"), None] {
            let mut readonly = original.clone();
            readonly.set_readonly(true);
            fs::set_permissions(&note, readonly).unwrap();
            let result = save(&vault.0, NOTE, "changed", expected, false);
            let protected = fs::metadata(&note).unwrap().permissions().readonly();
            fs::set_permissions(&note, original.clone()).unwrap();
            assert_eq!(fs::read_to_string(&note).unwrap(), "original");
            assert!(protected);
            assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 1);
            let error = result.unwrap_err();
            assert!(error.contains(NOTE) && error.contains("只读"), "{error}");
        }
    }

    #[test]
    fn never_copies_special_bits_to_a_replacement() {
        for ordinary in 0..=0o777 {
            assert_eq!(replacement_mode(0o107000 | ordinary), ordinary);
        }
    }

    #[cfg(unix)]
    #[test]
    fn staged_replacement_is_private_before_and_during_write() {
        let vault = TestVault::new();
        let path = vault.0.join("staged.tmp");
        let mut file = create_staging_file(&path, false).unwrap();
        let mode = || fs::metadata(&path).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode(), 0);
        file.write_all(b"unpublished").unwrap();
        assert_eq!(mode(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn replacement_keeps_only_ordinary_permission_bits() {
        for mode in [0o600, 0o640, 0o751, 0o7640] {
            let vault = TestVault::new();
            let note = vault.0.join(NOTE);
            fs::set_permissions(&note, fs::Permissions::from_mode(mode)).unwrap();
            save(&vault.0, NOTE, "changed", Some("original"), false).unwrap();
            assert_eq!(fs::read_to_string(&note).unwrap(), "changed");
            let saved = fs::metadata(&note).unwrap().permissions().mode();
            assert_eq!(saved & 0o7777, mode & 0o777);
        }
    }
}
