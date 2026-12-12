use super::{
    note_move::{apply, run, LinkEdit, Phase},
    now_ms, PathMove, CANVAS_DIR,
};
use std::{
    env, fs,
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};

struct Vault(PathBuf);

impl Vault {
    fn new(files: &[(&str, &str)]) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let root = env::temp_dir().join(format!(
            "ka-note-move-{}-{}-{}",
            std::process::id(),
            now_ms().unwrap(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let vault = Self(root);
        for (name, text) in files {
            fs::write(vault.0.join(name), text).unwrap();
        }
        vault
    }

    fn check(&self, name: &str, text: &str) {
        assert_eq!(
            fs::read(self.0.join(name)).unwrap(),
            text.as_bytes(),
            "{name}"
        );
    }

    fn transactions(&self) -> fs::ReadDir {
        fs::read_dir(self.0.join(CANVAS_DIR).join("transactions")).unwrap()
    }

    fn recovery(&self) -> PathBuf {
        let mut dirs = self.transactions();
        let dir = dirs.next().unwrap().unwrap().path();
        assert!(dirs.next().is_none());
        dir
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn mv(from: &str, to: &str) -> PathMove {
    PathMove {
        from: from.into(),
        to: to.into(),
    }
}

fn edit(path: &str, before: &str, after: &str) -> LinkEdit {
    LinkEdit {
        path: path.into(),
        before: before.into(),
        after: after.into(),
    }
}

#[test]
fn edits_use_final_paths_and_preserve_exact_bytes_in_a_cycle() {
    let old = "\u{feff}[[b]]\r\nline\r\n";
    let new = "\u{feff}[[c]]\r\nline\r\n";
    let vault = Vault::new(&[
        ("a.md", old),
        ("b.md", "B"),
        ("c.md", "C"),
        ("ref.md", "[[a]]"),
    ]);
    apply(
        &vault.0,
        vec![mv("a.md", "b.md"), mv("b.md", "c.md"), mv("c.md", "a.md")],
        vec![edit("b.md", old, new), edit("ref.md", "[[a]]", "[[b]]")],
    )
    .unwrap();
    vault.check("a.md", "C");
    vault.check("b.md", new);
    vault.check("c.md", "B");
    vault.check("ref.md", "[[b]]");
    assert_eq!(vault.transactions().count(), 0);
}

#[test]
fn normalized_link_text_keeps_the_original_bom_and_crlf() {
    let before = "\u{feff}[[a]]\r\nline\r\n";
    let vault = Vault::new(&[("a.md", "A"), ("ref.md", before)]);
    apply(
        &vault.0,
        vec![mv("a.md", "b.md")],
        vec![edit("ref.md", before, "[[b]]\nline\n")],
    )
    .unwrap();
    vault.check("ref.md", "\u{feff}[[b]]\r\nline\r\n");
}

#[test]
fn stale_before_aborts_everything_before_creating_any_directory() {
    for stale in ["new/a.md", "ref.md"] {
        let vault = Vault::new(&[("a.md", "A\r\n"), ("ref.md", "R\r\n")]);
        let mut edits = vec![
            edit("new/a.md", "A\r\n", "A2\r\n"),
            edit("ref.md", "R\r\n", "R2\r\n"),
        ];
        edits
            .iter_mut()
            .find(|edit| edit.path == stale)
            .unwrap()
            .before
            .pop();
        let result = apply(&vault.0, vec![mv("a.md", "new/a.md")], edits);
        assert!(result.is_err());
        vault.check("a.md", "A\r\n");
        vault.check("ref.md", "R\r\n");
        assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 2);
    }
}

#[test]
fn blocked_downstream_parent_keeps_both_sides_of_a_swap_and_references() {
    let files = [
        ("a.md", "A"),
        ("b.md", "B"),
        ("c.md", "C"),
        ("ref.md", "R"),
        ("blocked", "file"),
    ];
    let vault = Vault::new(&files);
    let result = apply(
        &vault.0,
        vec![
            mv("a.md", "b.md"),
            mv("b.md", "a.md"),
            mv("c.md", "blocked/c.md"),
        ],
        vec![edit("a.md", "B", "B2"), edit("ref.md", "R", "R2")],
    );
    assert!(result.is_err());
    for (name, text) in files {
        vault.check(name, text);
    }
}

#[test]
fn invalid_edits_cannot_recreate_a_vacated_path_or_bypass_note_rules() {
    for edits in [
        vec![edit("a.md", "A", "lost")],
        vec![edit("missing.md", "", "created")],
        vec![edit("ref.md", "R", "one"), edit("ref.md", "R", "two")],
        vec![edit("private.md", "P", "changed")],
        vec![edit(".hidden.md", "H", "changed")],
        vec![edit("other.txt", "T", "changed")],
    ] {
        let files = [
            ("a.md", "A"),
            ("ref.md", "R"),
            ("private.md", "P"),
            (".hidden.md", "H"),
            ("other.txt", "T"),
        ];
        let vault = Vault::new(&files);
        assert!(apply(&vault.0, vec![mv("a.md", "b.md")], edits).is_err());
        for (name, text) in files {
            vault.check(name, text);
        }
        assert!(!vault.0.join(CANVAS_DIR).exists());
    }
}

#[test]
fn rejects_collisions_unsafe_names_and_non_markdown_moves() {
    for moves in [
        vec![mv("a.md", "b.md")],
        vec![mv("a.md", "c.md"), mv("a.md", "d.md")],
        vec![mv("a.md", "c.md"), mv("b.md", "C.md")],
        vec![mv("a.md", ".kb/c.md")],
        vec![mv("a.md", r"..\c.md")],
        vec![mv("a.md", "c.md:extra.md")],
        vec![mv("a.md", "password/c.md")],
        vec![mv("a.md", "c.txt")],
        vec![mv("b.txt", "c.md")],
    ] {
        let vault = Vault::new(&[("a.md", "A"), ("b.md", "B"), ("b.txt", "T")]);
        assert!(apply(&vault.0, moves, vec![]).is_err());
        vault.check("a.md", "A");
        vault.check("b.md", "B");
        vault.check("b.txt", "T");
        assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 3);
    }
}

#[test]
fn handles_case_only_renames_and_normalizes_separators() {
    let vault = Vault::new(&[("Topic.MD", "A"), ("b.md", "B")]);
    apply(
        &vault.0,
        vec![mv("Topic.MD", "topic.md"), mv("b.md", r"new\b.md")],
        vec![edit("new/b.md", "B", "B2")],
    )
    .unwrap();
    vault.check("topic.md", "A");
    vault.check("new/b.md", "B2");
}

#[test]
fn rechecks_edits_after_prepare_and_restores_earlier_stages() {
    let vault = Vault::new(&[("a.md", "A"), ("ref.md", "R")]);
    let result = run(
        &vault.0,
        vec![mv("a.md", "b.md")],
        vec![edit("ref.md", "R", "R2")],
        |phase| {
            if let Phase::Prepared = phase {
                fs::write(vault.0.join("ref.md"), "external").unwrap();
            }
        },
    );
    assert!(result.is_err());
    vault.check("a.md", "A");
    vault.check("ref.md", "external");
    assert!(!vault.0.join("b.md").exists());
    assert_eq!(vault.transactions().count(), 0);
}

#[test]
fn detects_a_write_to_an_already_staged_original() {
    let vault = Vault::new(&[("a.md", "A")]);
    fs::hard_link(vault.0.join("a.md"), vault.0.join("alias")).unwrap();
    let result = run(
        &vault.0,
        vec![mv("a.md", "b.md")],
        vec![edit("b.md", "A", "A2")],
        |phase| {
            if let Phase::Staged(1) = phase {
                fs::write(vault.0.join("alias"), "external").unwrap();
            }
        },
    );
    assert!(result.is_err());
    vault.check("a.md", "external");
    assert!(!vault.0.join("b.md").exists());
    assert_eq!(vault.transactions().count(), 0);
}

#[test]
fn late_parent_failure_unwinds_a_published_swap_and_edited_note() {
    let files = [("a.md", "A"), ("b.md", "B"), ("c.md", "C"), ("ref.md", "R")];
    let vault = Vault::new(&files);
    let result = run(
        &vault.0,
        vec![
            mv("a.md", "b.md"),
            mv("b.md", "a.md"),
            mv("c.md", "new/c.md"),
        ],
        vec![edit("a.md", "B", "B2"), edit("ref.md", "R", "R2")],
        |phase| {
            if let Phase::Published(2) = phase {
                fs::write(vault.0.join("new"), "external").unwrap();
            }
        },
    );
    assert!(result.is_err());
    for (name, text) in files {
        vault.check(name, text);
    }
    vault.check("new", "external");
    assert_eq!(vault.transactions().count(), 0);
}

#[test]
fn refuses_a_new_destination_even_after_staging() {
    let vault = Vault::new(&[("a.md", "A"), ("b.md", "B")]);
    let result = run(
        &vault.0,
        vec![mv("a.md", "c.md"), mv("b.md", "d.md")],
        vec![edit("c.md", "A", "A2")],
        |phase| {
            if let Phase::Published(1) = phase {
                fs::write(vault.0.join("d.md"), "external").unwrap();
            }
        },
    );
    assert!(result.is_err());
    vault.check("a.md", "A");
    vault.check("b.md", "B");
    vault.check("d.md", "external");
    assert!(!vault.0.join("c.md").exists());
    assert_eq!(vault.transactions().count(), 0);
}

#[test]
fn rollback_keeps_recreated_source_and_preserves_the_staged_original() {
    let vault = Vault::new(&[("a.md", "A"), ("b.md", "B")]);
    let result = run(
        &vault.0,
        vec![mv("a.md", "c.md"), mv("b.md", "d.md")],
        vec![],
        |phase| {
            if let Phase::Published(1) = phase {
                fs::write(vault.0.join("a.md"), "external A").unwrap();
                fs::write(vault.0.join("d.md"), "external D").unwrap();
            }
        },
    );
    assert!(result.unwrap_err().contains("回滚"));
    vault.check("a.md", "external A");
    vault.check("b.md", "B");
    vault.check("d.md", "external D");
    assert!(!vault.0.join("c.md").exists());
    assert_eq!(fs::read(vault.recovery().join("0.md")).unwrap(), b"A");
}

#[test]
fn a_reused_staging_name_is_not_a_recovered_source() {
    let vault = Vault::new(&[("a.md", "A"), ("b.md", "B")]);
    let result = run(
        &vault.0,
        vec![mv("a.md", "c.md"), mv("b.md", "d.md")],
        vec![],
        |phase| {
            if let Phase::Published(1) = phase {
                fs::write(vault.recovery().join("0.md"), "unrelated").unwrap();
                fs::write(vault.0.join("d.md"), "external").unwrap();
            }
        },
    );
    assert!(result.unwrap_err().contains("回滚"));
    assert!(!vault.0.join("a.md").exists());
    vault.check("b.md", "B");
    vault.check("c.md", "A");
    vault.check("d.md", "external");
    assert_eq!(
        fs::read(vault.recovery().join("0.md")).unwrap(),
        b"unrelated"
    );
}

#[test]
fn rollback_does_not_discard_an_external_edit_to_a_published_reference() {
    let vault = Vault::new(&[("a.md", "A"), ("one.md", "one"), ("two.md", "two")]);
    let result = run(
        &vault.0,
        vec![mv("a.md", "b.md")],
        vec![edit("one.md", "one", "1"), edit("two.md", "two", "2")],
        |phase| {
            if let Phase::Published(3) = phase {
                fs::write(vault.0.join("two.md"), "external").unwrap();
            }
        },
    );
    assert!(result.unwrap_err().contains("回滚"));
    vault.check("a.md", "A");
    vault.check("one.md", "one");
    vault.check("two.md", "external");
    assert!(!vault.0.join("b.md").exists());
    assert_eq!(fs::read(vault.recovery().join("2.md")).unwrap(), b"two");
}

#[test]
fn refuses_redirected_note_parents_and_transaction_directory() {
    let vault = Vault::new(&[("a.md", "A")]);
    let dir = vault.0.join("inside");
    let alias = vault.0.join("alias");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("ref.md"), "R").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&dir, &alias).unwrap();
    #[cfg(windows)]
    {
        let status = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg("New-Item -ItemType Junction -Path $env:KA_LINK -Target $env:KA_DEST -ErrorAction Stop | Out-Null")
            .env("KA_LINK", &alias)
            .env("KA_DEST", &dir)
            .status()
            .unwrap();
        assert!(status.success());
    }
    assert!(apply(&vault.0, vec![mv("alias/ref.md", "b.md")], vec![]).is_err());
    assert!(apply(&vault.0, vec![mv("a.md", "alias/b.md")], vec![]).is_err());
    assert!(apply(
        &vault.0,
        vec![mv("a.md", "b.md")],
        vec![edit("alias/ref.md", "R", "R2")],
    )
    .is_err());
    fs::rename(&alias, vault.0.join(CANVAS_DIR)).unwrap();
    assert!(apply(&vault.0, vec![mv("a.md", "b.md")], vec![]).is_err());
    assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    vault.check("a.md", "A");
    vault.check("inside/ref.md", "R");
}
