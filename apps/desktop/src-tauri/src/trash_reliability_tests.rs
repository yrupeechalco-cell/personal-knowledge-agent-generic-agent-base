use super::*;
#[cfg(windows)]
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

const DELETED: u64 = 1_700_000_000_000;
const DEADLINE: u64 = DELETED + 30 * 24 * 60 * 60 * 1000;
const NOTE: &str = "folder/note.md";

struct Vault(PathBuf);

impl Vault {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let root = env::temp_dir().join(format!(
            "ka-trash-{}-{}-{}",
            std::process::id(),
            now_ms().unwrap(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("folder")).unwrap();
        Self(root)
    }

    fn put(&self, content: &str) -> TrashEntry {
        let file = self.0.join(NOTE);
        fs::write(&file, content).unwrap();
        move_note_to_trash_at(&self.0, NOTE, &file, DELETED).unwrap()
    }

    fn write_index(&self, entries: Vec<TrashEntry>) {
        let bytes = serde_json::to_vec(&TrashIndex { entries }).unwrap();
        fs::write(trash_index_path(&self.0), bytes).unwrap();
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn corrupt_index_leaves_source_untouched() {
    let Vault(ref root) = Vault::new();
    fs::create_dir(root.join(TRASH_DIR)).unwrap();
    fs::write(trash_index_path(root), b"{").unwrap();
    let file = root.join(NOTE);
    fs::write(&file, "source").unwrap();
    assert!(move_note_to_trash_at(root, NOTE, &file, DELETED).is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "source");
    assert_eq!(fs::read(trash_index_path(root)).unwrap(), b"{");
}

#[test]
fn same_millisecond_deletions_and_restore_collisions_keep_all_versions() {
    let vault = Vault::new();
    let root = &vault.0;
    let first = vault.put("first");
    let second = vault.put("second");
    assert_ne!(first.id, second.id);
    assert_eq!(load_trash_index(root).unwrap().entries.len(), 2);
    fs::write(root.join(NOTE), "current").unwrap();
    assert_eq!(
        restore_trash_entry_by_id(root, &first.id).unwrap(),
        "folder/note restored 1.md"
    );
    assert_eq!(
        restore_trash_entry_by_id(root, &second.id).unwrap(),
        "folder/note restored 2.md"
    );
    for (name, content) in [
        (NOTE, "current"),
        ("folder/note restored 1.md", "first"),
        ("folder/note restored 2.md", "second"),
    ] {
        assert_eq!(fs::read_to_string(root.join(name)).unwrap(), content);
    }
}

#[test]
fn restore_command_returns_the_collision_path_visible_after_reload() {
    for (name, expected) in [
        ("folder/A.md", "folder/A restored 1.md"),
        ("folder/A.v2.MD", "folder/A.v2 restored 1.MD"),
    ] {
        let vault = Vault::new();
        let root = vault.0.to_str().unwrap();
        let note = vault.0.join(name);
        fs::write(&note, "old").unwrap();
        delete_note(root.into(), name.into(), Some("old".into())).unwrap();
        let entry = list_trash_entries(root.into()).unwrap().pop().unwrap();
        fs::write(&note, "current").unwrap();

        let restored = restore_trash_entry(root.into(), entry.id).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), expected);
        let files = load_vault_notes(root.into()).unwrap();
        assert!(files
            .iter()
            .any(|f| f.path == expected && f.content == "old"));
        assert!(files
            .iter()
            .any(|f| f.path == name && f.content == "current"));
        assert!(list_trash_entries(root.into()).unwrap().is_empty());
    }
}

#[test]
fn restore_preserves_mixed_case_markdown_without_a_collision() {
    let vault = Vault::new();
    let name = "folder/A.Md";
    let note = vault.0.join(name);
    fs::write(&note, "old").unwrap();
    let entry = move_note_to_trash_at(&vault.0, name, &note, DELETED).unwrap();
    let restored = restore_trash_entry_by_id(&vault.0, &entry.id).unwrap();
    assert_eq!(restored, name);
    assert_eq!(fs::read_to_string(note).unwrap(), "old");
}

#[test]
fn markdown_case_handling_still_rejects_unsafe_and_non_note_paths() {
    let vault = Vault::new();
    for name in [
        "../A.MD",
        ".git/A.MD",
        "folder/private.MD",
        "folder/A.MD.txt",
        "folder/A.MD:stream.MD",
        "folder./A.MD",
    ] {
        assert!(trash::checked_note_path(&vault.0, name).is_err(), "{name}");
    }
}

#[test]
fn unindexed_slot_is_never_reused() {
    let vault = Vault::new();
    let first = vault.put("unindexed");
    vault.write_index(vec![]);
    let next = vault.put("next");
    assert_ne!(first.id, next.id);
    assert_eq!(
        fs::read_to_string(vault.0.join(first.trash_path)).unwrap(),
        "unindexed"
    );
}

#[test]
fn validate_entire_index_before_any_purge_or_restore() {
    let vault = Vault::new();
    let root = &vault.0;
    let valid = vault.put("old");
    let mut forged = valid.clone();
    forged.id.push_str("-1");
    forged.trash_path = "ordinary.md".into();
    fs::write(root.join("ordinary.md"), "ordinary").unwrap();
    vault.write_index(vec![valid.clone(), forged.clone()]);
    let result = purge_expired_trash_at(root, DEADLINE);
    assert!(root.join("ordinary.md").is_file());
    assert!(root.join(valid.trash_path).is_file());
    assert!(result.is_err());
    assert!(restore_trash_entry_by_id(root, &forged.id).is_err());
    assert!(!root.join(NOTE).exists());
}

#[test]
fn shortened_deadline_never_purges_early() {
    let vault = Vault::new();
    let mut entry = vault.put("old");
    entry.purge_after_ms = DELETED;
    vault.write_index(vec![entry.clone()]);
    let _ = purge_expired_trash_at(&vault.0, DEADLINE - 1);
    assert!(vault.0.join(&entry.trash_path).is_file());
}

#[test]
fn duplicate_or_mismatched_records_never_authorize_purge() {
    let vault = Vault::new();
    let old = vault.put("old");
    let mut mismatch = old.clone();
    mismatch.original_path = "different.md".into();
    let mut traversal = old.clone();
    traversal.id = "../folder".into();
    traversal.trash_path = format!("{TRASH_DIR}/{TRASH_FILES_DIR}/../folder/{NOTE}");
    for records in [
        vec![old.clone(), old.clone()],
        vec![mismatch],
        vec![traversal],
    ] {
        vault.write_index(records);
        assert!(purge_expired_trash_at(&vault.0, DEADLINE).is_err());
        assert!(vault.0.join(&old.trash_path).is_file());
    }
}

#[test]
fn interrupted_index_is_reported_and_preserved() {
    let vault = Vault::new();
    let root = &vault.0;
    let entry = vault.put("old");
    let pending = root.join(TRASH_DIR).join(".index.pending");
    fs::write(&pending, "recovery").unwrap();
    let snapshot = fs::read(trash_index_path(root)).unwrap();
    assert!(load_trash_index(root).is_err());
    assert!(restore_trash_entry_by_id(root, &entry.id).is_err());
    assert_eq!(fs::read_to_string(pending).unwrap(), "recovery");
    assert_eq!(fs::read(trash_index_path(root)).unwrap(), snapshot);
    assert!(root.join(entry.trash_path).is_file());
}

#[test]
fn rejects_source_mismatch_and_overflow_without_creating_trash() {
    let vault = Vault::new();
    let root = &vault.0;
    let note = root.join(NOTE);
    fs::write(&note, "source").unwrap();
    assert!(move_note_to_trash_at(root, "other.md", &note, DELETED).is_err());
    assert!(move_note_to_trash_at(root, NOTE, &note, u64::MAX).is_err());
    assert!(!root.join(TRASH_DIR).exists());
    assert_eq!(fs::read_to_string(note).unwrap(), "source");
}

#[test]
fn missing_payload_does_not_erase_recovery_record() {
    let vault = Vault::new();
    let entry = vault.put("old");
    fs::remove_file(vault.0.join(&entry.trash_path)).unwrap();
    let before = fs::read(trash_index_path(&vault.0)).unwrap();
    assert!(restore_trash_entry_by_id(&vault.0, &entry.id).is_err());
    assert_eq!(fs::read(trash_index_path(&vault.0)).unwrap(), before);
}

#[cfg(windows)]
fn lock_file(path: &Path) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
    fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
        .unwrap()
}

#[cfg(windows)]
#[test]
fn failed_index_replace_keeps_delete_and_restore_retryable() {
    let vault = Vault::new();
    let root = &vault.0;
    let old = vault.put("old");
    let snapshot = fs::read(trash_index_path(root)).unwrap();
    let file = root.join(NOTE);
    fs::write(&file, "new").unwrap();
    let guard = lock_file(&trash_index_path(root));
    assert!(move_note_to_trash_at(root, NOTE, &file, DELETED + 1).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), "new");
    assert!(restore_trash_entry_by_id(root, &old.id).is_err());
    assert!(root.join(&old.trash_path).is_file());
    assert!(!root.join("folder/note restored 1.md").exists());
    assert_eq!(fs::read(trash_index_path(root)).unwrap(), snapshot);
    drop(guard);
    restore_trash_entry_by_id(root, &old.id).unwrap();
}

#[cfg(windows)]
#[test]
fn purge_skips_no_op_writes_and_preserves_payload_on_index_failure() {
    let vault = Vault::new();
    let root = &vault.0;
    let old = vault.put("old");
    let guard = lock_file(&trash_index_path(root));
    purge_expired_trash_at(root, DEADLINE - 1).unwrap();
    assert!(purge_expired_trash_at(root, DEADLINE).is_err());
    assert!(root.join(&old.trash_path).is_file());
    drop(guard);
    purge_expired_trash_at(root, DEADLINE).unwrap();
    assert!(!root.join(&old.trash_path).exists());
}

#[cfg(windows)]
#[test]
fn read_only_payload_keeps_its_record_on_purge_failure() {
    let vault = Vault::new();
    let root = &vault.0;
    let entry = vault.put("old");
    let path = root.join(entry.trash_path);
    let permissions = fs::metadata(&path).unwrap().permissions();
    let mut read_only = permissions.clone();
    read_only.set_readonly(true);
    fs::set_permissions(&path, read_only).unwrap();
    let result = purge_expired_trash_at(root, DEADLINE);
    if path.exists() {
        fs::set_permissions(&path, permissions).unwrap();
    }
    assert!(result.is_err());
    assert_eq!(load_trash_index(root).unwrap().entries.len(), 1);
    assert_eq!(fs::read_to_string(path).unwrap(), "old");
}

#[cfg(windows)]
#[test]
fn second_purge_move_failure_rolls_back_the_first() {
    let vault = Vault::new();
    let root = &vault.0;
    let first = vault.put("first");
    let second = vault.put("second");
    let snapshot = fs::read(trash_index_path(root)).unwrap();
    let guard = lock_file(&root.join(&second.trash_path));
    assert!(purge_expired_trash_at(root, DEADLINE).is_err());
    assert_eq!(fs::read(trash_index_path(root)).unwrap(), snapshot);
    for (entry, text) in [(&first, "first"), (&second, "second")] {
        assert_eq!(
            fs::read_to_string(root.join(&entry.trash_path)).unwrap(),
            text
        );
    }
    drop(guard);
    purge_expired_trash_at(root, DEADLINE).unwrap();
    assert!(load_trash_index(root).unwrap().entries.is_empty());
}

#[cfg(windows)]
pub(super) fn junction(link: &Path, target: &Path) {
    let status = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg("New-Item -ItemType Junction -Path $env:KA_LINK -Target $env:KA_DEST -ErrorAction Stop | Out-Null")
        .env("KA_LINK", link)
        .env("KA_DEST", target)
        .status()
        .unwrap();
    assert!(status.success());
}

#[cfg(unix)]
pub(super) fn junction(link: &Path, target: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[test]
fn trash_junction_cannot_redirect_delete_outside_vault() {
    let vault = Vault::new();
    let external = Vault::new();
    let link = vault.0.join(TRASH_DIR);
    junction(&link, &external.0);
    let file = vault.0.join(NOTE);
    fs::write(&file, "new").unwrap();
    assert!(move_note_to_trash_at(&vault.0, NOTE, &file, DELETED).is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "new");
    assert!(!external.0.join(TRASH_INDEX_FILE).exists());
}

#[test]
fn internal_junction_cannot_turn_purge_into_ordinary_note_deletion() {
    let vault = Vault::new();
    let root = &vault.0;
    let entry = vault.put("old");
    let file = root.join(&entry.trash_path);
    let parent = file.parent().unwrap();
    fs::rename(parent, parent.with_file_name("backup")).unwrap();
    junction(parent, &root.join("folder"));
    fs::write(root.join(NOTE), "current").unwrap();
    let result = purge_expired_trash_at(root, DEADLINE);
    assert!(root.join(NOTE).is_file());
    assert!(result.is_err());
}

#[test]
fn restore_never_follows_a_replaced_note_directory() {
    let vault = Vault::new();
    let root = &vault.0;
    let old = vault.put("old");
    let parent = root.join("folder");
    let other = root.join("other");
    fs::rename(&parent, &other).unwrap();
    junction(&parent, &other);
    assert!(restore_trash_entry_by_id(root, &old.id).is_err());
    assert!(!other.join("note.md").exists());
    assert!(root.join(old.trash_path).is_file());
}

#[test]
fn preview_never_reads_through_a_replaced_payload_directory() {
    let vault = Vault::new();
    let root = &vault.0;
    let note = root.join(NOTE);
    fs::write(&note, "old").unwrap();
    let entry = move_note_to_trash_at(root, NOTE, &note, now_ms().unwrap()).unwrap();
    let payload = root.join(entry.trash_path);
    let folder = payload.parent().unwrap();
    fs::rename(folder, folder.with_file_name("backup")).unwrap();
    junction(folder, &root.join("folder"));
    fs::write(note, "current").unwrap();
    assert!(preview_trash_entry(root.to_str().unwrap().into(), entry.id).is_err());
}
