use super::{
    normalize_agent_mode, normalize_model_name, now_ms, parse_json_document, replace_file_atomic,
    AppSettings,
};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

pub(super) fn load(path: &Path) -> Result<AppSettings, String> {
    match fs::read_to_string(path) {
        Ok(text) => parse_json_document(&text),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(AppSettings::default()),
        Err(error) => Err(format!("Cannot read desktop settings: {error}")),
    }
}

// Lock a stable sibling: replacing settings.json changes the file being locked.
fn lock(path: &Path) -> Result<fs::File, String> {
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))
        .map_err(|error| format!("Cannot open desktop settings lock: {error}"))?;
    file.lock()
        .map_err(|error| format!("Cannot lock desktop settings: {error}"))?;
    Ok(file)
}

// Reading a credential can also migrate its legacy storage.
pub(super) fn snapshot<T>(
    path: &Path,
    read_credential: impl FnOnce() -> Result<T, String>,
) -> Result<(AppSettings, T), String> {
    let _lock = lock(path)?;
    Ok((load(path)?, read_credential()?))
}

pub(super) fn key_snapshot(
    path: &Path,
    read_key: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<(AppSettings, String), String> {
    let (settings, key) = snapshot(path, read_key)?;
    let key = key.ok_or_else(|| "DeepSeek API key is not configured".to_string())?;
    Ok((settings, key))
}

fn update(
    path: &Path,
    edit: impl FnOnce(AppSettings) -> Result<AppSettings, String>,
) -> Result<(), String> {
    let _lock = lock(path)?;
    let settings = edit(load(path)?)?;
    let bytes = serde_json::to_vec_pretty(&settings).map_err(|error| error.to_string())?;
    write_atomic(path, &bytes)
}

pub(super) fn save(path: &Path, settings: AppSettings) -> Result<(), String> {
    update(path, |existing| {
        Ok(AppSettings {
            vault_path: settings.vault_path.or(existing.vault_path),
            github_repo: settings.github_repo.or(existing.github_repo),
            model_provider: settings.model_provider.or(existing.model_provider),
            model: settings.model.or(existing.model),
            agent_mode: settings.agent_mode.or(existing.agent_mode),
            deep_seek_api_key_configured: settings
                .deep_seek_api_key_configured
                .or(existing.deep_seek_api_key_configured),
            deep_seek_api_key_updated_at_ms: settings
                .deep_seek_api_key_updated_at_ms
                .or(existing.deep_seek_api_key_updated_at_ms),
            deep_seek_api_key_status: settings
                .deep_seek_api_key_status
                .or(existing.deep_seek_api_key_status),
            deep_seek_api_key_validated_at_ms: settings
                .deep_seek_api_key_validated_at_ms
                .or(existing.deep_seek_api_key_validated_at_ms),
        })
    })
}

pub(super) fn save_model(
    path: &Path,
    provider: String,
    model: String,
    agent_mode: String,
) -> Result<(), String> {
    let provider = if provider.trim().is_empty() {
        "deepseek".to_string()
    } else {
        provider
    };
    save(
        path,
        AppSettings {
            model_provider: Some(provider),
            model: Some(normalize_model_name(Some(model))),
            agent_mode: Some(normalize_agent_mode(Some(agent_mode))),
            ..AppSettings::default()
        },
    )
}

pub(super) fn change_key(
    path: &Path,
    configured: bool,
    change: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    update(path, |mut settings| {
        if configured {
            settings.model_provider = Some("deepseek".to_string());
            settings.deep_seek_api_key_updated_at_ms = Some(now_ms()?);
        } else {
            settings.deep_seek_api_key_updated_at_ms = None;
        }
        settings.deep_seek_api_key_configured = Some(configured);
        settings.deep_seek_api_key_status = Some("unchecked".to_string());
        settings.deep_seek_api_key_validated_at_ms = None;
        change()?;
        Ok(settings)
    })
}

pub(super) fn validate(
    path: &Path,
    read_key: impl Fn() -> Result<Option<String>, String>,
    check: impl FnOnce(&str) -> Result<String, String>,
) -> Result<(), String> {
    let (before, key) = key_snapshot(path, &read_key)?;
    let status = check(&key)?;

    // Do not hold the lock over HTTP. Compare the actual key too: timestamps can collide.
    update(path, |mut current| {
        if current.deep_seek_api_key_updated_at_ms != before.deep_seek_api_key_updated_at_ms
            || current.deep_seek_api_key_configured != before.deep_seek_api_key_configured
            || current.deep_seek_api_key_validated_at_ms != before.deep_seek_api_key_validated_at_ms
            || read_key()?.as_deref() != Some(key.as_str())
        {
            return Err("DeepSeek credential changed during validation; please retry".to_string());
        }
        current.deep_seek_api_key_status = Some(status);
        current.deep_seek_api_key_validated_at_ms = Some(now_ms()?);
        Ok(current)
    })
}

pub(super) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let temp = path.with_file_name(format!(
        ".knowledge-agent-settings-{}-{}-{}.tmp",
        std::process::id(),
        now_ms()?,
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = fs::File::create_new(&temp).map_err(|error| error.to_string())?;
    let written = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = written
        .map_err(|error| error.to_string())
        .and_then(|()| replace_file_atomic(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
