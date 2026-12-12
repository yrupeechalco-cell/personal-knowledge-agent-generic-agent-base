use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

const NOTE: &str = "笔记.md";

struct Vault(PathBuf);

impl Vault {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let root = env::temp_dir().canonicalize().unwrap().join(format!(
            "knowledge-agent-note-write-{}-{}-{}",
            std::process::id(),
            now_ms().unwrap(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn root(&self) -> String {
        self.0.to_str().unwrap().to_owned()
    }

    fn note(&self) -> PathBuf {
        self.0.join(NOTE)
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn assert_conflict(result: Result<(), String>, reason: &str) {
    let message = result.expect_err("must refuse conflicting edits");
    assert!(
        message.contains(NOTE) && message.contains(reason),
        "{message}"
    );
}

#[test]
fn canvas_never_overwrites_a_file_created_or_updated_in_another_window() {
    let vault = Vault::new();
    let a = json!({"version":1,"cards":[],"name":"original"});
    let b = json!({"version":1,"cards":[],"name":"updated"});
    let revision = save_canvas_document(vault.root(), a.clone(), None).unwrap();
    assert!(save_canvas_document(vault.root(), b.clone(), None).is_err());
    let first = load_canvas_document(vault.root()).unwrap().unwrap();
    assert_eq!(first.document, a);
    assert_eq!(first.revision, revision);
    let next = save_canvas_document(vault.root(), b.clone(), Some(revision.clone())).unwrap();
    assert!(save_canvas_document(vault.root(), a, Some(revision)).is_err());
    let saved = load_canvas_document(vault.root()).unwrap().unwrap();
    assert_eq!(saved.document, b);
    assert_eq!(saved.revision, next);
    assert_eq!(fs::read_dir(vault.0.join(CANVAS_DIR)).unwrap().count(), 1);
}

#[test]
fn canvas_wont_recreate_an_external_deletion_or_truncate_a_broken_document() {
    let vault = Vault::new();
    let path = vault.0.join(CANVAS_DIR).join(CANVAS_FILE);
    let doc = json!({"version":1,"cards":[]});
    let revision = save_canvas_document(vault.root(), doc.clone(), None).unwrap();
    fs::remove_file(&path).unwrap();
    assert!(save_canvas_document(vault.root(), doc.clone(), Some(revision)).is_err());
    assert!(!path.exists());
    fs::write(&path, "{bad json").unwrap();
    assert!(load_canvas_document(vault.root()).is_err());
    assert!(save_canvas_document(vault.root(), doc, None).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "{bad json");
}

#[test]
fn create_only_preserves_an_existing_note() {
    let vault = Vault::new();
    fs::write(vault.note(), "已有内容").unwrap();
    let result = save_note(vault.root(), NOTE.into(), "新内容".into(), None, Some(true));
    assert_eq!(fs::read_to_string(vault.note()).unwrap(), "已有内容");
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 1);
    assert_conflict(result, "已存在");
}

#[test]
fn stale_save_keeps_external_edits() {
    let vault = Vault::new();
    fs::write(vault.note(), "原文\r\n").unwrap();
    let loaded = load_vault_notes(vault.root()).unwrap().remove(0);
    fs::write(vault.note(), "原文\n").unwrap();
    let result = save_note(
        vault.root(),
        loaded.path,
        "本地修改".into(),
        Some(loaded.content),
        Some(false),
    );
    assert_eq!(fs::read_to_string(vault.note()).unwrap(), "原文\n");
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 1);
    assert_conflict(result, "已变更");
}

#[test]
fn stale_delete_keeps_external_edits_out_of_trash() {
    let vault = Vault::new();
    fs::write(vault.note(), "").unwrap();
    let loaded = load_vault_notes(vault.root()).unwrap().remove(0);
    fs::write(vault.note(), "外部修改").unwrap();
    let result = delete_note(vault.root(), loaded.path, Some(loaded.content));
    assert!(vault.note().exists());
    assert_eq!(fs::read_to_string(vault.note()).unwrap(), "外部修改");
    assert!(!vault.0.join(TRASH_DIR).exists());
    assert_conflict(result, "已变更");
}

#[test]
fn guarded_save_does_not_recreate_a_missing_note() {
    let vault = Vault::new();
    let result = save_note(
        vault.root(),
        NOTE.into(),
        "本地修改".into(),
        Some(String::new()),
        None,
    );
    assert!(!vault.note().exists());
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 0);
    assert_conflict(result, "不存在");
}

#[test]
fn guarded_delete_reports_a_missing_note() {
    let vault = Vault::new();
    assert_conflict(
        delete_note(vault.root(), NOTE.into(), Some("原文".into())),
        "不存在",
    );
    delete_note(vault.root(), NOTE.into(), None).unwrap();
}

#[test]
fn guarded_save_does_not_recreate_missing_directories() {
    let vault = Vault::new();
    let path = "已移走/笔记.md";
    let error = save_note(
        vault.root(),
        path.into(),
        "本地修改".into(),
        Some("原文".into()),
        None,
    )
    .unwrap_err();
    assert!(error.contains(path) && error.contains("不存在"), "{error}");
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 0);
}

#[test]
fn conflicting_create_and_edit_guards_fail_closed() {
    let vault = Vault::new();
    let result = save_note(
        vault.root(),
        NOTE.into(),
        "新内容".into(),
        Some(String::new()),
        Some(true),
    );
    assert_conflict(result, "不能同时");
    assert!(!vault.note().exists());
}

#[test]
fn save_replaces_the_note_instead_of_truncating_the_original() {
    let vault = Vault::new();
    fs::write(vault.note(), "原文").unwrap();
    let other_link = vault.0.join("original");
    fs::hard_link(vault.note(), &other_link).unwrap();
    save_note(vault.root(), NOTE.into(), "新内容".into(), None, None).unwrap();
    assert_eq!(fs::read_to_string(other_link).unwrap(), "原文");
    assert_eq!(fs::read_to_string(vault.note()).unwrap(), "新内容");
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 2);
}

#[test]
fn concurrent_creates_and_edits_each_have_one_winner() {
    for expected in [None, Some("原文")] {
        let vault = Vault::new();
        if let Some(original) = expected {
            fs::write(vault.note(), original).unwrap();
        }
        let barrier = std::sync::Barrier::new(2);
        let write = |content: &str| {
            barrier.wait();
            save_note(
                vault.root(),
                NOTE.into(),
                content.into(),
                expected.map(String::from),
                Some(expected.is_none()),
            )
        };
        let (a, b) = std::thread::scope(|scope| {
            let first = scope.spawn(|| write("甲"));
            let second = write("乙");
            (first.join().unwrap(), second)
        });
        let (winner, loser) = if a.is_ok() {
            ("甲", b)
        } else {
            b.unwrap();
            ("乙", a)
        };
        assert_conflict(
            loser,
            if expected.is_some() {
                "已变更"
            } else {
                "已存在"
            },
        );
        assert_eq!(fs::read_to_string(vault.note()).unwrap(), winner);
        assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 1);
    }
}

#[test]
fn matching_content_allows_save_delete_and_restore() {
    let vault = Vault::new();
    let path = "测试目录/记录.md";
    let content = "\u{feff}一行\r\n";
    save_note(vault.root(), path.into(), String::new(), None, Some(true)).unwrap();
    save_note(
        vault.root(),
        path.into(),
        content.into(),
        Some(String::new()),
        None,
    )
    .unwrap();
    let loaded = load_vault_notes(vault.root()).unwrap().remove(0);
    assert_eq!(loaded.content, content);
    delete_note(vault.root(), loaded.path, Some(loaded.content)).unwrap();
    assert!(!vault.0.join(path).exists());
    let mut entries = list_trash_entries(vault.root()).unwrap();
    assert_eq!(entries.len(), 1);
    let entry = entries.remove(0);
    assert_eq!(entry.original_path, path);
    assert_eq!(
        fs::read_to_string(vault.0.join(entry.trash_path)).unwrap(),
        content
    );
    restore_trash_entry(vault.root(), entry.id).unwrap();
    assert_eq!(fs::read_to_string(vault.0.join(path)).unwrap(), content);
}

#[test]
fn rejects_unsafe_paths_before_creating_files() {
    let vault = Vault::new();
    for path in [
        ".git/note.md",
        ".knowledge-agent-trash/note.md",
        "密码/笔记.md",
        "note.txt",
    ] {
        assert!(save_note(vault.root(), path.into(), "内容".into(), None, Some(true)).is_err());
        assert!(delete_note(vault.root(), path.into(), None).is_err());
    }
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 0);
}

#[cfg(windows)]
#[test]
fn failed_windows_replacement_preserves_original_and_removes_staging_file() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;

    let vault = Vault::new();
    fs::write(vault.note(), "原文").unwrap();
    let _reader = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(vault.note())
        .unwrap();
    let result = save_note(
        vault.root(),
        NOTE.into(),
        "新内容".into(),
        Some("原文".into()),
        None,
    );
    assert_conflict(result, "无法替换");
    assert_eq!(fs::read_to_string(vault.note()).unwrap(), "原文");
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 1);
}
