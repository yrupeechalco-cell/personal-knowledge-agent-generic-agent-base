use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

struct Vault(PathBuf);

impl Vault {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let root = env::temp_dir().join(format!(
            "ka-ignore-{}-{}-{}",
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

    fn put(&self, name: &str, bytes: impl AsRef<[u8]>) {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    fn paths(&self) -> Vec<String> {
        load_vault_notes(self.root())
            .unwrap()
            .into_iter()
            .map(|note| note.path)
            .collect()
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn legacy_load_honors_root_rules_and_prunes_matching_directories() {
    let v = Vault::new();
    v.put(
        ".kbignore",
        "\u{feff}  # comment\r\n \n Archive/ \r\n/OnlyHere\n*.draft.md\nlab\\**\\x?.md\n**/hide\n中文\n[ab].md\n",
    );
    v.put("nested/.kbignore", "!invalid");
    let visible = [
        "a.md",
        "lab/x12.md",
        "nested/OnlyHere/a.md",
        "nested/lab/x1.md",
        "z.md",
    ];
    for name in visible.into_iter().chain([
        "work/ARCHIVE/a.md",
        "OnlyHere/a.md",
        "sub/a.DRAFT.md",
        "lab/x中.md",
        "lab/a/b/x1.md",
        "hide/a.md",
        "foo/hide/b.md",
        "work/中文/a.md",
        "[ab].md",
        "password.md",
        ".git/a.md",
    ]) {
        v.put(name, "synthetic");
    }
    assert_eq!(v.paths(), visible);
}

#[test]
fn bad_bytes_do_not_abort_legacy_load_or_turn_into_replacement_characters() {
    let v = Vault::new();
    v.put("normal.md", "\u{feff}原文\r\n");
    v.put("bad.md", b"invalid\xff");
    v.put("nul.md", b"x\0y");
    v.put("utf16.md", b"\xff\xfeA\0");
    assert_eq!(v.paths(), ["normal.md"]);
    assert_eq!(
        load_vault_notes(v.root()).unwrap()[0].content,
        "\u{feff}原文\r\n"
    );
}

#[test]
fn invalid_or_unreadable_rules_stop_before_loading_or_mutating() {
    let v = Vault::new();
    v.put("note.md", "untouched");
    for rule in [
        "!negate",
        "C:/windows",
        "D:\\folder",
        "/C:/a",
        "..",
        "./a",
        "a/../b",
        "a/./b",
        "a//b",
        "//share",
        "a//",
        "/",
        "a\0b",
    ] {
        v.put(".kbignore", format!("ok\n{rule}\n"));
        assert!(load_vault_notes(v.root()).is_err(), "{rule:?}");
    }
    v.put(".kbignore", b"\xff");
    assert!(load_vault_notes(v.root()).is_err());
    assert!(delete_note(v.root(), "note.md".into(), None).is_err());
    fs::remove_file(v.0.join(".kbignore")).unwrap();
    fs::create_dir(v.0.join(".kbignore")).unwrap();
    assert!(load_vault_notes(v.root()).is_err());
    assert_eq!(fs::read(v.0.join("note.md")).unwrap(), b"untouched");
}

#[test]
fn rule_limits_are_inclusive_and_count_only_active_lines() {
    let v = Vault::new();
    v.put(".kbignore", format!("#{}", "a".repeat(65_535)));
    assert!(load_vault_notes(v.root()).is_ok());
    v.put(".kbignore", format!("#{}", "a".repeat(65_536)));
    assert!(load_vault_notes(v.root()).is_err());
    v.put(".kbignore", " \n # comment\nfoo\n".repeat(512));
    assert!(load_vault_notes(v.root()).is_ok());
    v.put(".kbignore", "foo\n".repeat(513));
    assert!(load_vault_notes(v.root()).is_err());
}

#[test]
fn watcher_refreshes_for_root_rules_even_when_invalid_or_removed() {
    let v = Vault::new();
    let event = |name: &str| watched_paths(&v.0, &[v.0.join(name)]).pop();
    v.put(".kbignore", "archive/");
    assert_eq!(event(".kbignore").as_deref(), Some(".kbignore"));
    assert!(event("nested/.kbignore").is_none());
    assert!(event("ARCHIVE/a.md").is_none());
    v.put(".kbignore", "!invalid");
    assert!(event("a.md").is_none());
    assert!(event(".kbignore").is_some());
    fs::remove_file(v.0.join(".kbignore")).unwrap();
    assert!(event(".kbignore").is_some());
    assert!(event("archive/a.md").is_some());
}

#[cfg(windows)]
#[test]
fn native_watcher_emits_a_refresh_when_rules_become_invalid() {
    use std::{sync::mpsc, time::Duration};
    let v = Vault::new();
    v.put(".kbignore", "archive/");
    let root = v.root().replace('\\', "/");
    let (send, receive) = mpsc::channel();
    let _watcher = watch_vault(&root, move |event| {
        let _ = send.send(event);
    })
    .unwrap();
    v.put(".kbignore", "!invalid");
    let event = receive.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(event.root, root);
    assert_eq!(event.paths, [".kbignore"]);
    assert!(watch_vault(&root, |_| {}).is_err());
}

#[test]
fn blocked_paths_cannot_be_written_deleted_moved_edited_or_previewed() {
    let v = Vault::new();
    v.put(".kbignore", "Archive/");
    v.put("Archive/a.md", "untouched");
    v.put("ok.md", "ok");
    let blocked = "Archive/a.md";
    assert!(save_note(v.root(), "archive\\b.md".into(), "x".into(), None, None).is_err());
    assert!(delete_note(v.root(), blocked.into(), None).is_err());
    for (from, to) in [(blocked, "b.md"), ("ok.md", "Archive/b.md")] {
        let change = PathMove {
            from: from.into(),
            to: to.into(),
        };
        assert!(move_notes_atomic(v.root(), vec![change], None).is_err());
    }
    let edit = note_move::LinkEdit {
        path: blocked.into(),
        before: "untouched".into(),
        after: "x".into(),
    };
    assert!(move_notes_atomic(v.root(), vec![], Some(vec![edit])).is_err());
    assert!(read_file_preview_read_only(v.root(), blocked.into()).is_err());
    assert!(list_directory_read_only(v.root(), "Archive".into()).is_err());
    assert_eq!(
        list_directory_read_only(v.root(), "".into())
            .unwrap()
            .entries
            .len(),
        1
    );
    let scan = scan_directory_structure_read_only(v.root()).unwrap();
    assert_eq!((scan.folder_count, scan.file_count), (0, 1));
    assert_eq!(fs::read(v.0.join(blocked)).unwrap(), b"untouched");
    assert!(!v.0.join(TRASH_DIR).exists());
}

#[test]
fn new_rules_hide_existing_trash_and_block_preview_and_restore() {
    let v = Vault::new();
    v.put("folder/a.md", "original");
    delete_note(v.root(), "folder/a.md".into(), None).unwrap();
    let entry = list_trash_entries(v.root()).unwrap().remove(0);
    v.put(".kbignore", "/folder");
    assert!(list_trash_entries(v.root()).unwrap().is_empty());
    assert!(preview_trash_entry(v.root(), entry.id.clone()).is_err());
    assert!(restore_trash_entry(v.root(), entry.id.clone()).is_err());
    purge_expired_trash_at(&v.0, entry.purge_after_ms).unwrap();
    assert!(v.0.join(&entry.trash_path).exists());
    v.put(".kbignore", "* restored ?.md");
    v.put("folder/a.md", "collision");
    assert!(restore_trash_entry(v.root(), entry.id).is_err());
    assert!(v.0.join(&entry.trash_path).exists());
}

#[test]
fn snapshot_serialization_has_only_metadata_for_pruned_paths_and_bad_bytes() {
    let v = Vault::new();
    v.put(".kbignore", "\u{feff}archive\n*.draft.md\n");
    v.put("Archive/child.md", "never return this");
    v.put("a.draft.md", b"never return this\xff");
    v.put("b.md", b"never return this\xff");
    v.put("c.md", b"\xfe\xff\0C");
    v.put("d.md", b"\xff\xfeD\0");
    v.put("e.md", format!("{}\0", "x".repeat(9000)));
    v.put("keep.MD", "keep");
    let data = serde_json::to_value(load_vault_snapshot(v.root()).unwrap()).unwrap();
    assert_eq!(data["files"].as_array().unwrap().len(), 1);
    assert_eq!(data["files"][0]["path"], "keep.MD");
    assert!(data["files"][0].get("modifiedAt").is_some());
    assert_eq!(
        data["excluded"],
        json!([
            {"path":"Archive","allowed":false,"reason":".kbignore"},
            {"path":"a.draft.md","allowed":false,"reason":".kbignore"},
            {"path":"b.md","allowed":false,"reason":"unreadable"},
            {"path":"c.md","allowed":false,"reason":"unreadable"},
            {"path":"d.md","allowed":false,"reason":"unreadable"},
            {"path":"e.md","allowed":false,"reason":"unreadable"}
        ])
    );
    assert!(!data.to_string().contains("never return this"));
    assert!(read_file_preview_read_only(v.root(), "b.md".into()).is_err());
    assert!(read_file_preview_read_only(v.root(), "e.md".into())
        .unwrap()
        .content
        .is_none());
}

#[test]
fn wildcards_match_scalars_literals_and_zero_or_many_segments() {
    let v = Vault::new();
    v.put(
        ".kbignore",
        "a/**/mid/**/z?.md\nb*/c*e\n/OnlyHere/\n*x*y.md\n目录\\中文?\nÉCOLE\n# skip\n[x]+.md\n",
    );
    let rules = Rules::load(&v.0).unwrap();
    for name in [
        "a/mid/z中.md",
        "a/1/mid/3/4/z𠮷.md/child",
        "b/ce",
        "B12/c123e/f",
        "onlyhere",
        "xy.md",
        "q\\xxxzy.md",
        "目录/中文名/后续",
        "x/école",
        "[x]+.md",
    ] {
        assert!(rules.ignores(name), "{name}");
    }
    for name in [
        "a/mid/zab.md",
        "x/a/mid/z1.md",
        "a/mid/z.md",
        "b/c/d/e",
        "sub/OnlyHere",
        "q/x/y.md",
        "目录/x/中文名",
        "x.md",
        "skip",
    ] {
        assert!(!rules.ignores(name), "{name}");
    }
}

#[cfg(windows)]
#[test]
fn locked_note_is_isolated_but_locked_rules_stop_all_access() {
    use std::os::windows::fs::OpenOptionsExt;
    let v = Vault::new();
    v.put("ok.md", "ok");
    v.put("locked.md", "not readable");
    v.put(".kbignore", "# valid");
    let lock = |name: &str| {
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(v.0.join(name))
            .unwrap()
    };
    let _note = lock("locked.md");
    assert_eq!(v.paths(), ["ok.md"]);
    let data = serde_json::to_value(load_vault_snapshot(v.root()).unwrap()).unwrap();
    assert_eq!(
        data["excluded"],
        json!([
            {"path":"locked.md","allowed":false,"reason":"unreadable"}
        ])
    );
    let _rules = lock(".kbignore");
    assert!(load_vault_snapshot(v.root()).is_err());
    assert!(read_file_preview_read_only(v.root(), "ok.md".into()).is_err());
    assert!(save_note(v.root(), "ok.md".into(), "new".into(), None, None).is_err());
    assert_eq!(fs::read(v.0.join("ok.md")).unwrap(), b"ok");
}

#[test]
fn redirected_root_rule_and_note_parents_are_never_followed() {
    let v = Vault::new();
    v.put(".kbignore", "hidden");
    v.put("hidden/note.md", "untouched");
    let link = v.0.join("alias");
    trash_reliability_tests::junction(&link, &v.0.join("hidden"));
    assert!(v.paths().is_empty());
    assert!(load_vault_notes(link.to_str().unwrap().into()).is_err());
    assert!(read_file_preview_read_only(v.root(), "alias/note.md".into()).is_err());
    assert!(watched_paths(&v.0, &[link.join("note.md")]).is_empty());
    assert!(save_note(v.root(), "alias/note.md".into(), "x".into(), None, None).is_err());
    assert!(create_vault_dir_at(&v.0, "alias").is_err());
    assert!(create_unique_vault_dir_at(&link, "new").is_err());
    assert_eq!(fs::read(v.0.join("hidden/note.md")).unwrap(), b"untouched");
    fs::remove_file(v.0.join(".kbignore")).unwrap();
    trash_reliability_tests::junction(&v.0.join(".kbignore"), &v.0.join("hidden"));
    assert!(load_vault_snapshot(v.root()).is_err());
}

#[test]
fn trash_preview_truncates_at_character_boundaries_without_lossy_decoding() {
    let v = Vault::new();
    let file = v.0.join("note.md");
    v.put("note.md", "A中B");
    assert_eq!(read_utf8_preview(&file, 3).unwrap(), ("A".into(), true));
    v.put("note.md", b"A\xffB");
    assert!(read_utf8_preview(&file, 3).is_err());
    v.put("note.md", b"A\0B");
    assert!(read_utf8_preview(&file, 3).is_err());
}

#[test]
fn git_filters_status_and_rejects_forbidden_or_expanding_pathspecs() {
    let v = Vault::new();
    v.put(".kbignore", "Archive\n*.draft.md");
    v.put("Archive/a.md", "untouched");
    v.put("work/中文.md", "ok");
    let rules = Rules::load(&v.0).unwrap();
    let status =
        " M work/中文.md\0?? .kbignore\0?? Archive/a.md\0A  x.draft.md\0 D 账号.md\0 D old.md\0";
    assert_eq!(
        vault_git::filter_status(&v.0, &rules, status).unwrap(),
        " M work/中文.md\n D old.md"
    );
    for path in [
        "Archive\\a.md",
        "x.DRAFT.md",
        ".env",
        "../outside.md",
        "work",
        ":(glob)**",
    ] {
        assert!(
            vault_git::check_paths(&v.0, &rules, &[path.to_owned()]).is_err(),
            "{path}"
        );
    }
    assert!(vault_git::check_paths(&v.0, &rules, &[]).is_err());
    assert!(vault_git::check_paths(&v.0, &rules, &["work/中文.md".into()]).is_ok());
    assert!(vault_git::check_index(&["gone".into()], "gone/child.md\0").is_err());
    assert!(vault_git::check_index(&["gone.md".into()], "gone.md\0").is_ok());
    assert!(vault_git::check_history(&rules, "ok.md\0Archive/x.md\0".as_bytes()).is_err());
    assert!(vault_git::check_history(&rules, "ok.md\0密码.md\0".as_bytes()).is_err());
    assert!(vault_git::check_history(&rules, "ok.md\0work/中文.md\0".as_bytes()).is_ok());
}

#[test]
fn invalid_rules_abort_commands_before_any_git_or_metadata_access() {
    let v = Vault::new();
    v.put(".kbignore", "!invalid");
    let error = |result: Result<String, String>| assert!(result.unwrap_err().contains(".kbignore"));
    error(git_status(v.root()));
    assert!(list_trash_entries(v.root()).is_err());
    assert!(load_canvas_document(v.root()).is_err());
    assert!(scan_directory_structure_read_only(v.root()).is_err());
    assert!(list_directory_read_only(v.root(), "".into()).is_err());
    assert!(move_notes_atomic(v.root(), vec![], None).is_err());
    assert!(write_interlinked_demo_notes(&v.0, 10).is_err());
    assert_eq!(fs::read_dir(&v.0).unwrap().count(), 1);
}
