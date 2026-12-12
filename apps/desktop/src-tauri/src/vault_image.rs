//! Only a native picker can nominate an image root. Settings, watcher paths and
//! snapshot arguments are writable by the renderer and cannot grant access.
use super::{vault_files, Rules};
use std::{
    fs,
    io::Read,
    path::Path,
    sync::{Arc, Mutex},
};

const MAX_BYTES: u64 = 8 * 1024 * 1024;
const UNAVAILABLE: &str = "知识库图片不可用";
const DENIED: &str = "请先重新选择本地 Markdown 知识库";

enum Grant {
    None,
    Selected(Arc<str>),
    Active(Arc<str>),
}

pub(super) struct Access(Mutex<Grant>);
pub(super) static ACCESS: Access = Access(Mutex::new(Grant::None));

impl Access {
    pub(super) fn select(&self, root: &str) {
        if let Ok(mut grant) = self.0.lock() {
            *grant = Grant::Selected(root.into());
        }
    }

    pub(super) fn loaded(&self, root: &str) {
        if let Ok(mut grant) = self.0.lock() {
            *grant = match &*grant {
                Grant::Selected(path) | Grant::Active(path) if path.as_ref() == root => {
                    Grant::Active(path.clone())
                }
                _ => Grant::None,
            };
        }
    }

    pub(super) fn revoke(&self) {
        if let Ok(mut grant) = self.0.lock() {
            *grant = Grant::None;
        }
    }

    fn active(&self, root: &str) -> Result<Arc<str>, String> {
        match &*self.0.lock().map_err(|_| DENIED)? {
            Grant::Active(path) if path.as_ref() == root => Ok(path.clone()),
            _ => Err(DENIED.into()),
        }
    }

    async fn read(&self, root: String, path: String) -> Result<tauri::ipc::Response, String> {
        let grant = self.active(&root)?;
        let bytes =
            tauri::async_runtime::spawn_blocking(move || read_image(Path::new(&root), &path))
                .await
                .map_err(|_| UNAVAILABLE)??;
        // Discard a stale result even if the user has since reopened the same directory.
        if !Arc::ptr_eq(&grant, &self.active(&grant)?) {
            return Err(DENIED.into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    }
}

#[tauri::command]
pub(super) async fn read_vault_image(
    root: String,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    ACCESS.read(root, path).await
}

fn local_root(root: &Path) -> bool {
    if !root.is_absolute() || root.parent().is_none() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        use windows::{core::HSTRING, Win32::Storage::FileSystem::GetDriveTypeW};
        let Some(Component::Prefix(prefix)) = root.components().next() else {
            return false;
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            return false;
        };
        let volume = HSTRING::from(format!("{}:\\", char::from(letter)));
        // Removable, fixed, CD-ROM or RAM disk. A mapped network drive also has a letter.
        if !matches!(unsafe { GetDriveTypeW(&volume) }, 2 | 3 | 5 | 6) {
            return false;
        }
    }
    true
}

fn check_path(rules: &Rules, path: &str) -> Result<&'static str, String> {
    rules.check(path).map_err(|_| UNAVAILABLE)?;
    for part in path.split(['/', '\\']) {
        let base = part.split('.').next().unwrap_or_default().trim_end();
        if part.starts_with('.')
            || part.trim() != part
            || super::validate_folder_name(part).is_err()
            || super::validate_folder_name(base).is_err()
            || matches!(
                base.to_ascii_uppercase().as_str(),
                "CONIN$"
                    | "CONOUT$"
                    | "CLOCK$"
                    | "COM0"
                    | "LPT0"
                    | "COM¹"
                    | "COM²"
                    | "COM³"
                    | "LPT¹"
                    | "LPT²"
                    | "LPT³"
            )
        {
            return Err(UNAVAILABLE.into());
        }
    }
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .ok_or(UNAVAILABLE)?;
    super::attachment_media_type(&ext.to_ascii_lowercase())
        .filter(|s| matches!(*s, "image/png" | "image/jpeg" | "image/gif" | "image/webp"))
        .ok_or_else(|| UNAVAILABLE.into())
}

fn matches_header(kind: &str, bytes: &[u8]) -> bool {
    match kind {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => {
            bytes.starts_with(b"RIFF")
                && bytes.get(8..12) == Some(b"WEBP")
                && matches!(bytes.get(12..16), Some(b"VP8 " | b"VP8L" | b"VP8X"))
        }
        _ => false,
    }
}

#[cfg(windows)]
fn check_windows_path(root: &Path, path: &Path, file: &fs::File) -> Result<(), String> {
    use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            GetFinalPathNameByHandleW, FILE_ATTRIBUTE_HIDDEN, FILE_NAME_NORMALIZED,
        },
    };
    for part in path.ancestors().take_while(|p| p.starts_with(root)) {
        let meta = vault_files::metadata(part)
            .map_err(|_| UNAVAILABLE)?
            .ok_or(UNAVAILABLE)?;
        if meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN.0 != 0 {
            return Err(UNAVAILABLE.into());
        }
    }
    // Check the opened handle's long path, so 8.3 aliases cannot bypass exclusions.
    let mut buf = vec![0u16; 32768];
    let len = unsafe {
        GetFinalPathNameByHandleW(HANDLE(file.as_raw_handle()), &mut buf, FILE_NAME_NORMALIZED)
    } as usize;
    if len == 0 || len >= buf.len() {
        return Err(UNAVAILABLE.into());
    }
    let actual = String::from_utf16(&buf[..len]).map_err(|_| UNAVAILABLE)?;
    let canonical = root.canonicalize().map_err(|_| UNAVAILABLE)?;
    let relative = Path::new(&actual)
        .strip_prefix(canonical)
        .map_err(|_| UNAVAILABLE)?;
    let requested = path.strip_prefix(root).map_err(|_| UNAVAILABLE)?;
    if !relative
        .as_os_str()
        .eq_ignore_ascii_case(requested.as_os_str())
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

fn read_image(root: &Path, relative: &str) -> Result<Vec<u8>, String> {
    if !local_root(root) {
        return Err(DENIED.into());
    }
    let volume = root.ancestors().last().ok_or(DENIED)?;
    if !vault_files::directories(volume, root, false).map_err(|_| DENIED)? {
        return Err(DENIED.into());
    }
    let rules = Rules::load(root).map_err(|_| UNAVAILABLE)?;
    let kind = check_path(&rules, relative)?;
    let path = root.join(relative.replace(['/', '\\'], std::path::MAIN_SEPARATOR_STR));
    let before = vault_files::checked_file(root, &path)
        .map_err(|_| UNAVAILABLE)?
        .ok_or(UNAVAILABLE)?;
    if before.len() > MAX_BYTES {
        return Err(UNAVAILABLE.into());
    }
    let file = vault_files::open_read(&path).map_err(|_| UNAVAILABLE)?;
    let meta = file.metadata().map_err(|_| UNAVAILABLE)?;
    if !meta.is_file() || vault_files::redirected(&meta) || meta.len() != before.len() {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(windows)]
    check_windows_path(root, &path, &file)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (before.dev(), before.ino()) != (meta.dev(), meta.ino()) {
            return Err(UNAVAILABLE.into());
        }
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    (&file)
        .take(MAX_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 != meta.len()
        || file.metadata().map_err(|_| UNAVAILABLE)?.len() != meta.len()
        || !matches_header(kind, &bytes)
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, path::PathBuf, time::SystemTime};

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01";

    struct Vault(PathBuf);

    impl Vault {
        fn new() -> Self {
            let stamp = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root =
                env::temp_dir().join(format!("ka-vault-image-{}-{stamp}", std::process::id()));
            fs::create_dir(&root).unwrap();
            fs::create_dir(root.join("assets")).unwrap();
            fs::write(root.join("assets/one.png"), PNG).unwrap();
            Self(root)
        }
    }

    impl Drop for Vault {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn only_a_native_selection_followed_by_its_snapshot_can_grant_access() {
        let vault = Vault::new();
        let other = Vault::new();
        let root = vault.0.to_str().unwrap();
        let different = other.0.to_str().unwrap();
        let path = "assets/one.png";
        let access = Access(Mutex::new(Grant::None));
        access.loaded(root);
        assert!(access.active(root).is_err());
        access.select(root);
        assert!(access.active(root).is_err());
        access.loaded(root);
        let first = access.active(root).unwrap();
        assert!(access.active(different).is_err());
        access.loaded(different);
        assert!(access.active(root).is_err());
        assert!(access.active(different).is_err());
        access.select(root);
        access.loaded(root);
        assert!(!Arc::ptr_eq(&first, &access.active(root).unwrap()));
        assert!(
            tauri::async_runtime::block_on(read_vault_image(different.into(), path.into()))
                .is_err()
        );
    }

    #[test]
    fn returns_raw_ipc_bytes_and_denies_access_after_revocation() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        let vault = Vault::new();
        let root = vault.0.to_str().unwrap();
        let access = Access(Mutex::new(Grant::None));
        let read =
            || tauri::async_runtime::block_on(access.read(root.into(), "assets/one.png".into()));
        assert!(read().is_err());
        access.select(root);
        access.loaded(root);
        assert!(
            matches!(read().unwrap().body().unwrap(), InvokeResponseBody::Raw(bytes) if bytes == PNG)
        );
        access.revoke();
        access.loaded(root);
        assert!(read().is_err());
    }

    #[test]
    fn rejects_drive_roots_unc_and_relative_roots() {
        for root in [
            "",
            ".",
            "..",
            "/",
            "C:\\",
            r"\\server\share\folder",
            r"\\?\C:\folder",
            "https://host/foo",
        ] {
            assert!(!local_root(Path::new(root)), "{root}");
        }
    }

    #[test]
    fn refuses_internal_and_external_directory_links() {
        let vault = Vault::new();
        let outside = Vault::new();
        for (alias, dest) in [("alias", &vault), ("outside", &outside)] {
            crate::trash_reliability_tests::junction(&vault.0.join(alias), &dest.0.join("assets"));
            assert!(read_image(&vault.0, &format!("{alias}/one.png")).is_err());
            assert!(read_image(&vault.0.join(alias), "one.png").is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn rejects_windows_hidden_files_and_folders() {
        use std::os::windows::fs::MetadataExt;
        use windows::{
            core::HSTRING,
            Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN},
        };
        let vault = Vault::new();
        for name in ["assets/one.png", "assets"] {
            let path = vault.0.join(name);
            let original = fs::metadata(&path).unwrap().file_attributes();
            let wide = HSTRING::from(path.as_os_str());
            unsafe { SetFileAttributesW(&wide, FILE_ATTRIBUTE_HIDDEN).unwrap() };
            assert!(read_image(&vault.0, "assets/one.png").is_err());
            unsafe {
                SetFileAttributesW(
                    &wide,
                    windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(original),
                )
                .unwrap()
            };
        }
    }

    #[test]
    fn returns_original_bytes_for_allowed_extensions() {
        let vault = Vault::new();
        for (file, bytes) in [
            ("assets/one.PNG", PNG),
            ("assets/a b.jpg", b"\xff\xd8\xff\xe0image\xff\xd9"),
            ("assets/a.jpeg", b"\xff\xd8\xff\xe1image\xff\xd9"),
            ("assets/a.gif", b"GIF87a\x01\0\x01\0"),
            ("assets/b.GIF", b"GIF89a\x01\0\x01\0"),
            ("assets/a.webp", b"RIFF\x0c\0\0\0WEBPVP8L\0\0\0\0"),
        ] {
            fs::write(vault.0.join(file), bytes).unwrap();
            assert_eq!(read_image(&vault.0, file).unwrap(), bytes);
        }
    }

    #[test]
    fn reloads_ignore_and_fails_closed_on_invalid_rules() {
        let vault = Vault::new();
        let rules = vault.0.join(".kbignore");
        let read = || read_image(&vault.0, "assets/one.png");
        assert_eq!(read().unwrap(), PNG);
        for pattern in ["ASSETS/", "**/*.png", "/assets/one.png", "!invalid"] {
            fs::write(&rules, pattern).unwrap();
            assert!(read().is_err(), "{pattern}");
        }
        fs::write(rules, "other/").unwrap();
        assert_eq!(read().unwrap(), PNG);
    }

    #[test]
    fn rejects_traversal_devices_streams_and_excluded_names() {
        for path in [
            "../one.png",
            "assets/../one.png",
            r"assets\..\one.png",
            "/one.png",
            r"C:\one.png",
            r"\\host\share\one.png",
            "https://host/one.png",
            "file.png:stream.png",
            ".git/one.png",
            "node_modules/one.png",
            "账号/one.png",
            "assets/password.png",
            "assets/.one.png",
            ".kb/one.png",
            "CON.png",
            "aux .jpg",
            "LPT1/a.gif",
            "com¹.png",
            "assets//one.png",
            "assets./one.png",
            "one.svg",
        ] {
            assert!(check_path(&Rules::default(), path).is_err(), "{path}");
        }
    }

    #[test]
    fn rejects_forged_content_and_wrong_extension() {
        let vault = Vault::new();
        for (file, bytes) in [
            ("fake.jpg", PNG),
            ("fake.png", b"<svg/>"),
            ("fake.gif", b"GIF"),
            ("fake.webp", b"RIFF\0\0\0\0WAVE"),
            ("fake.svg", PNG),
        ] {
            fs::write(vault.0.join(file), bytes).unwrap();
            assert!(read_image(&vault.0, file).is_err(), "{file}");
        }
    }

    #[test]
    fn enforces_eight_mib_inclusive() {
        let vault = Vault::new();
        let path = "assets/one.png";
        let file = fs::OpenOptions::new()
            .write(true)
            .open(vault.0.join(path))
            .unwrap();
        let limit = 8 * 1024 * 1024;
        file.set_len(limit).unwrap();
        assert_eq!(read_image(&vault.0, path).unwrap().len() as u64, limit);
        file.set_len(limit + 1).unwrap();
        assert!(read_image(&vault.0, path).is_err());
    }

    #[test]
    fn errors_expose_neither_root_nor_relative_path() {
        let vault = Vault::new();
        fs::create_dir(vault.0.join("not-a-file.png")).unwrap();
        for path in ["not-a-file.png", "private.png", "missing.png"] {
            let error = read_image(&vault.0, path).unwrap_err();
            assert!(!error.contains(vault.0.to_str().unwrap()) && !error.contains(path));
        }
    }
}
