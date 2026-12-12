use super::{
    note_write, now_ms, replace_file_atomic, vault_files, Rules, CANVAS_DIR, CANVAS_FILE,
    MAX_CANVAS_BYTES,
};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io::{Read, Write},
    path::Path,
};

#[derive(Serialize)]
pub(super) struct Snapshot {
    pub document: Value,
    pub revision: String,
}

// An optimistic concurrency token, never a persistent identifier or signature.
fn revision(bytes: &[u8]) -> String {
    let mut hash = DefaultHasher::new();
    bytes.hash(&mut hash);
    format!("{:016x}", hash.finish())
}

fn read(root: &Path, target: &Path) -> Result<Option<Vec<u8>>, String> {
    let Some(metadata) = vault_files::checked_file(root, target)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    if metadata.len() <= MAX_CANVAS_BYTES as u64 {
        vault_files::open_read(target)
            .and_then(|f| f.take(MAX_CANVAS_BYTES as u64 + 1).read_to_end(&mut bytes))
            .map_err(|e| e.to_string())?;
        if bytes.len() <= MAX_CANVAS_BYTES {
            return Ok(Some(bytes));
        }
    }
    Err("画布文件超过 5 MiB 限制。".into())
}

pub(super) fn load(root: &Path) -> Result<Option<Snapshot>, String> {
    let _lock = note_write::lock()?;
    Rules::load(root)?.check_ignore(&format!("{CANVAS_DIR}/{CANVAS_FILE}"))?;
    let Some(bytes) = read(root, &root.join(CANVAS_DIR).join(CANVAS_FILE))? else {
        return Ok(None);
    };
    Ok(Some(Snapshot {
        revision: revision(&bytes),
        document: serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
    }))
}

pub(super) fn save(
    root: &Path,
    document: &Value,
    expected: Option<String>,
) -> Result<String, String> {
    if document["version"] != 1 || !document["cards"].is_array() {
        return Err("画布格式不兼容，已阻止写入。".into());
    }
    let bytes = serde_json::to_vec_pretty(document).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_CANVAS_BYTES {
        return Err("画布文件超过 5 MiB 限制。".into());
    }
    let _lock = note_write::lock()?;
    Rules::load(root)?.check_ignore(&format!("{CANVAS_DIR}/{CANVAS_FILE}"))?;
    let dir = root.join(CANVAS_DIR);
    let target = dir.join(CANVAS_FILE);
    vault_files::directories(root, &dir, true)?;
    let pending = dir.join(format!(".canvas-{}-{}.tmp", std::process::id(), now_ms()?));
    let mut file = fs::File::create_new(&pending).map_err(|e| e.to_string())?;
    let written = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = (|| {
        written.map_err(|e| e.to_string())?;
        let actual = read(root, &target)?.as_deref().map(revision);
        if actual != expected {
            return Err("磁盘上的画布已变更，未覆盖原文件。".into());
        }
        if expected.is_some() {
            replace_file_atomic(&pending, &target)?;
        } else {
            vault_files::move_new(root, &pending, &target)?;
        }
        Ok(revision(&bytes))
    })();
    if result.is_err() && matches!(vault_files::file_exists(root, &pending), Ok(true)) {
        let _ = fs::remove_file(pending);
    }
    result
}
