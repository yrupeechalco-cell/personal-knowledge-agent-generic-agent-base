//! Local files managed by the app must be regular files under the selected vault.
use std::{
    fs, io,
    path::{Component, Path},
};

// Callers have checked the containing directories and file type before opening.
pub(super) fn open_read(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    options.open(path)
}

pub(super) fn metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法检查 {}：{e}", path.display())),
    };
    if redirected(&meta) {
        return Err(format!("拒绝访问链接或重解析点：{}", path.display()));
    }
    Ok(Some(meta))
}

pub(super) fn redirected(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

// Canonical containment alone would allow a junction back into the vault's ordinary notes.
pub(super) fn directories(root: &Path, dir: &Path, create: bool) -> Result<bool, String> {
    let relative = dir.strip_prefix(root).map_err(|e| e.to_string())?;
    let mut current = root.to_path_buf();
    if !metadata(root)?.is_some_and(|m| m.is_dir()) {
        return Err(format!("知识库目录不可用：{}", root.display()));
    }
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err("invalid vault path component".into());
        };
        current.push(name);
        match metadata(&current)? {
            Some(m) if m.is_dir() => continue,
            Some(_) => return Err(format!("不是目录：{}", current.display())),
            None if !create => return Ok(false),
            None => fs::create_dir(&current).map_err(|e| e.to_string())?,
        }
        if !metadata(&current)?.is_some_and(|m| m.is_dir()) {
            return Err(format!("无法确认目录：{}", current.display()));
        }
    }
    Ok(true)
}

pub(super) fn checked_path(root: &Path, path: &Path) -> Result<Option<fs::Metadata>, String> {
    if path != root && !directories(root, path.parent().ok_or("invalid file path")?, false)? {
        return Ok(None);
    }
    metadata(path)
}

pub(super) fn checked_file(root: &Path, path: &Path) -> Result<Option<fs::Metadata>, String> {
    match checked_path(root, path)? {
        None => Ok(None),
        Some(m) if m.is_file() => Ok(Some(m)),
        Some(_) => Err(format!("不是普通文件：{}", path.display())),
    }
}

pub(super) fn file_exists(root: &Path, path: &Path) -> Result<bool, String> {
    Ok(checked_file(root, path)?.is_some())
}

pub(super) fn move_new(root: &Path, from: &Path, to: &Path) -> Result<(), String> {
    if !file_exists(root, from)? || file_exists(root, to)? {
        return Err(format!(
            "源文件缺失或目标已存在：{} -> {}",
            from.display(),
            to.display()
        ));
    }
    #[cfg(windows)]
    let result = super::move_file_windows(from, to, false);
    #[cfg(not(windows))]
    let result = fs::hard_link(from, to).and_then(|_| fs::remove_file(from));
    result.map_err(|e| format!("无法移动 {} 到 {}：{e}", from.display(), to.display()))
}
