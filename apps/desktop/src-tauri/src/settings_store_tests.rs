use super::{now_ms, settings_store as store, AppSettings};
use std::{
    cell::Cell,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Barrier,
    },
    thread,
};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "knowledge-agent-settings-{}-{}-{}",
            std::process::id(),
            now_ms().unwrap(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn path(&self) -> PathBuf {
        self.0.join("settings.json")
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn vault(name: &str) -> AppSettings {
    AppSettings {
        vault_path: Some(name.into()),
        ..Default::default()
    }
}

#[test]
fn only_missing_settings_start_with_defaults() {
    let dir = Fixture::new();
    let path = dir.path();
    assert!(store::load(&path).unwrap().vault_path.is_none());
    for bad in [&b"{broken"[..], br#"{"model":42}"#, b"\xff\xfe"] {
        fs::write(&path, bad).unwrap();
        assert!(store::load(&path).is_err());
        assert!(store::save(&path, vault("new")).is_err());
        assert!(
            store::save_model(&path, "local".into(), "offline".into(), "daily".into()).is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), bad);
    }
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(store::load(&path).is_err());
    assert!(store::save(&path, vault("new")).is_err());
    assert!(path.is_dir());
}

#[test]
fn unreadable_settings_prevent_credential_side_effects() {
    let dir = Fixture::new();
    let path = dir.path();
    fs::write(&path, b"{").unwrap();
    let touched = Cell::new(false);
    for configured in [true, false] {
        let result = store::change_key(&path, configured, || {
            touched.set(true);
            Ok(())
        });
        assert!(!touched.get());
        assert!(result.is_err());
    }
    let result = store::validate(
        &path,
        || {
            touched.set(true);
            Ok(Some("synthetic".into()))
        },
        |_| panic!("validation must not start"),
    );
    assert!(!touched.get());
    assert!(result.is_err());
    assert_eq!(fs::read(&path).unwrap(), b"{");
}

#[test]
fn concurrent_path_and_model_saves_preserve_both_changes() {
    let dir = Fixture::new();
    let path = dir.path();
    fs::write(
        &path,
        "\u{feff}{\"githubRepo\":\"demo\",\"vaultPath\":\"old\"}",
    )
    .unwrap();
    for i in 0..8 {
        let name = format!("vault-{i}");
        let model = if i % 2 == 0 { "offline" } else { "codex:demo" };
        let start = Barrier::new(2);
        thread::scope(|scope| {
            let worker = scope.spawn(|| {
                start.wait();
                store::save_model(&path, "local".into(), model.into(), "linker".into())
            });
            start.wait();
            store::save(&path, vault(&name)).unwrap();
            worker.join().unwrap().unwrap();
        });
        let latest = store::load(&path).unwrap();
        assert_eq!(latest.vault_path.as_deref(), Some(name.as_str()));
        assert_eq!(latest.github_repo.as_deref(), Some("demo"));
        assert_eq!(latest.model.as_deref(), Some(model));
        assert_eq!(latest.model_provider.as_deref(), Some("local"));
        assert_eq!(latest.agent_mode.as_deref(), Some("linker"));
    }
}

#[test]
fn staging_never_reuses_a_shared_file_and_cleans_up_failed_replacements() {
    let dir = Fixture::new();
    let path = dir.path();
    let other = path.with_extension("json.tmp");
    fs::write(&other, b"someone else").unwrap();
    store::save(&path, vault("new")).unwrap();
    assert_eq!(fs::read(&other).unwrap(), b"someone else");

    let blocked = dir.0.join("blocked");
    fs::create_dir(&blocked).unwrap();
    let count = || fs::read_dir(&dir.0).unwrap().count();
    let before = count();
    assert!(store::write_atomic(&blocked, b"test").is_err());
    assert_eq!(count(), before);
}

#[test]
fn validation_cannot_mark_a_replaced_or_deleted_key_valid() {
    let dir = Fixture::new();
    let path = dir.path();
    for replacement in [Some("second"), None] {
        store::change_key(&path, true, || Ok(())).unwrap();
        let key = Cell::new(Some("first"));
        let result = store::validate(
            &path,
            || Ok(key.get().map(str::to_owned)),
            |_| {
                store::change_key(&path, replacement.is_some(), || {
                    key.set(replacement);
                    Ok(())
                })?;
                Ok("valid".into())
            },
        );
        assert!(result.is_err());
        let latest = store::load(&path).unwrap();
        assert_eq!(
            latest.deep_seek_api_key_configured,
            Some(replacement.is_some())
        );
        assert_eq!(
            latest.deep_seek_api_key_status.as_deref(),
            Some("unchecked")
        );
        assert_eq!(latest.deep_seek_api_key_validated_at_ms, None);
    }
}

#[test]
fn validation_rechecks_the_key_even_with_identical_metadata() {
    let dir = Fixture::new();
    let path = dir.path();
    store::save(&path, vault("initial")).unwrap();
    let before = fs::read(&path).unwrap();
    let key = Cell::new("first");
    let result = store::validate(
        &path,
        || Ok(Some(key.get().into())),
        |_| {
            key.set("second");
            Ok("invalid".into())
        },
    );
    assert!(result.is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn late_validation_cannot_overwrite_a_newer_result_for_the_same_key() {
    let dir = Fixture::new();
    let path = dir.path();
    let read_key = || Ok(Some("synthetic".into()));
    let result = store::validate(&path, read_key, |_| {
        store::validate(&path, read_key, |_| Ok("valid".into()))?;
        Ok("invalid".into())
    });
    assert!(result.is_err());
    let latest = store::load(&path).unwrap();
    assert_eq!(latest.deep_seek_api_key_status.as_deref(), Some("valid"));
}

#[test]
fn validation_merges_unrelated_changes_without_holding_a_network_lock() {
    let dir = Fixture::new();
    let path = dir.path();
    store::validate(
        &path,
        || Ok(Some("synthetic".into())),
        |_| {
            store::save(&path, vault("latest"))?;
            Ok("valid".into())
        },
    )
    .unwrap();
    let latest = store::load(&path).unwrap();
    assert_eq!(latest.vault_path.as_deref(), Some("latest"));
    assert_eq!(latest.deep_seek_api_key_status.as_deref(), Some("valid"));
    assert!(latest.deep_seek_api_key_validated_at_ms.is_some());
}
