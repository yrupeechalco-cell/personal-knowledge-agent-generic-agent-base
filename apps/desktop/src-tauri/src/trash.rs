//! Desktop commands hold note_write::lock across validation, file moves and index publication.
use super::vault_files::{checked_file, directories, file_exists, metadata, move_new};
use super::{
    ensure_allowed_path, ensure_safe_relative, has_markdown_extension, note_write, now_ms,
    replace_file_atomic, safe_join, TrashEntry, TrashIndex, TRASH_DIR, TRASH_FILES_DIR,
    TRASH_INDEX_FILE, TRASH_RETENTION_MS,
};
use std::{
    collections::HashSet,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

pub(super) fn trash_index_path(root: &Path) -> PathBuf {
    root.join(TRASH_DIR).join(TRASH_INDEX_FILE)
}

fn pending_index_path(root: &Path) -> PathBuf {
    root.join(TRASH_DIR).join(".index.pending")
}

fn validate_name(name: &str) -> Result<(), String> {
    ensure_safe_relative(name)?;
    ensure_allowed_path(name)?;
    if name.contains(['\\', ':', '\0'])
        || name
            .split('/')
            .any(|s| s.is_empty() || s.ends_with(['.', ' ']))
        || !has_markdown_extension(Path::new(name))
    {
        return Err(format!("无效的笔记路径：{name}"));
    }
    Ok(())
}

pub(super) fn checked_note_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    let normalized = name.replace('\\', "/");
    validate_name(&normalized)?;
    // Check the actual spelling for redirects and non-files before canonicalizing the parent.
    file_exists(root, &root.join(&normalized))?;
    safe_join(root, &normalized)
}

fn sanitize_trash_id(value: &str) -> String {
    value
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .chars()
        .take(80)
        .collect::<String>()
}

fn deadline(deleted_at_ms: u64) -> Result<u64, String> {
    deleted_at_ms
        .checked_add(TRASH_RETENTION_MS)
        .ok_or_else(|| "invalid trash retention period".into())
}

fn validate_entry(entry: &TrashEntry) -> Result<(), String> {
    validate_name(&entry.original_path)?;
    let base = format!(
        "{}-{}",
        entry.deleted_at_ms,
        sanitize_trash_id(&entry.original_path)
    );
    let id = &entry.id;
    let suffix = id.strip_prefix(&base).and_then(|s| s.strip_prefix('-'));
    let collision =
        suffix.is_some_and(|s| s.parse::<u32>().is_ok_and(|n| n > 0 && n.to_string() == s));
    let expected = format!("{TRASH_DIR}/{TRASH_FILES_DIR}/{id}/{}", entry.original_path);
    if (*id != base && !collision)
        || entry.trash_path != expected
        || entry.purge_after_ms != deadline(entry.deleted_at_ms)?
    {
        return Err(format!("回收站记录异常，已停止操作：{id}"));
    }
    Ok(())
}

pub(super) fn payload(root: &Path, entry: &TrashEntry) -> Result<(PathBuf, fs::Metadata), String> {
    validate_entry(entry)?;
    let path = root.join(&entry.trash_path);
    let meta = checked_file(root, &path)?
        .ok_or_else(|| format!("回收站文件缺失，已保留记录：{}", path.display()))?;
    Ok((path, meta))
}

fn read_index(root: &Path) -> Result<Option<Vec<u8>>, String> {
    let path = trash_index_path(root);
    if !file_exists(root, &path)? {
        return Ok(None);
    }
    fs::read(path)
        .map(Some)
        .map_err(|e| format!("无法读取回收站索引：{e}"))
}

struct Snapshot {
    original: Option<Vec<u8>>,
    index: TrashIndex,
}

impl Snapshot {
    fn load(root: &Path) -> Result<Self, String> {
        let pending = pending_index_path(root);
        if file_exists(root, &pending)? {
            return Err(format!(
                "回收站有未完成的操作，已暂停读写，请核对暂存索引：{}",
                pending.display()
            ));
        }
        let original = read_index(root)?;
        let index: TrashIndex = match &original {
            None => TrashIndex::default(),
            Some(bytes) => serde_json::from_slice(bytes)
                .map_err(|e| format!("回收站索引损坏，已停止操作：{e}"))?,
        };
        let mut ids = HashSet::new();
        for entry in &index.entries {
            validate_entry(entry)?;
            if !ids.insert(entry.id.to_ascii_lowercase()) {
                return Err(format!("重复的回收站记录：{}", entry.id));
            }
        }
        Ok(Self { original, index })
    }

    fn commit(
        self,
        root: &Path,
        moves: &[(PathBuf, PathBuf)],
        expected: Option<(&str, &str)>,
    ) -> Result<(), String> {
        let destination = trash_index_path(root);
        let pending = pending_index_path(root);
        let bytes = serde_json::to_vec_pretty(&self.index).map_err(|e| e.to_string())?;
        // Exclusive creation also prevents overwriting recovery data from an interrupted move.
        if !directories(root, &root.join(TRASH_DIR), false)? {
            return Err("回收站目录缺失".into());
        }
        let mut file = fs::File::create_new(&pending)
            .map_err(|e| format!("无法暂存回收站索引，请检查 {}：{e}", pending.display()))?;
        let written = file.write_all(&bytes).and_then(|_| file.sync_all());
        drop(file);

        let mut moved = 0;
        let result = (|| {
            written.map_err(|e| format!("无法写入回收站索引：{e}"))?;
            if read_index(root)? != self.original {
                return Err("回收站索引已变更，请重新加载".into());
            }
            for (from, to) in moves {
                if let Some((name, content)) = expected {
                    file_exists(root, from)?;
                    note_write::check_content(from, name, Some(content))?;
                }
                move_new(root, from, to)?;
                moved += 1;
            }
            if read_index(root)? != self.original || !file_exists(root, &pending)? {
                return Err("回收站索引已变更，请重新加载".into());
            }
            if self.original.is_some() {
                replace_file_atomic(&pending, &destination)
            } else {
                move_new(root, &pending, &destination)
            }
        })();
        if let Err(mut error) = result {
            let mut rolled_back = true;
            for (from, to) in moves[..moved].iter().rev() {
                if let Err(e) = move_new(root, to, from) {
                    rolled_back = false;
                    error.push_str(&format!("；无法回滚，请检查 {}：{e}", to.display()));
                }
            }
            if !rolled_back {
                error.push_str(&format!("；已保留暂存索引：{}", pending.display()));
            } else if file_exists(root, &pending)? {
                fs::remove_file(&pending).map_err(|e| format!("{error}；暂存索引清理失败：{e}"))?;
            }
            return Err(error);
        }
        Ok(())
    }
}

pub(super) fn load_trash_index(root: &Path) -> Result<TrashIndex, String> {
    Ok(Snapshot::load(root)?.index)
}

fn reserve_slot(root: &Path, index: &TrashIndex, base: &str) -> Result<String, String> {
    let files = root.join(TRASH_DIR).join(TRASH_FILES_DIR);
    directories(root, &files, true)?;
    let occupied: HashSet<_> = index
        .entries
        .iter()
        .map(|e| e.id.to_ascii_lowercase())
        .collect();
    for n in 0..=u32::MAX {
        let id = if n == 0 {
            base.to_string()
        } else {
            format!("{base}-{n}")
        };
        let slot = files.join(&id);
        if occupied.contains(&id.to_ascii_lowercase()) || metadata(&slot)?.is_some() {
            continue;
        }
        match fs::create_dir(&slot) {
            Ok(()) => return Ok(id),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("无法分配回收站目录".into())
}

pub(super) fn move_note_to_trash(
    root: &Path,
    name: &str,
    full: &Path,
    expected: Option<&str>,
) -> Result<TrashEntry, String> {
    move_at(root, name, full, now_ms()?, expected)
}

#[cfg(test)]
pub(super) fn move_note_to_trash_at(
    root: &Path,
    name: &str,
    full: &Path,
    deleted_at_ms: u64,
) -> Result<TrashEntry, String> {
    move_at(root, name, full, deleted_at_ms, None)
}

fn move_at(
    root: &Path,
    name: &str,
    full: &Path,
    deleted_at_ms: u64,
    expected: Option<&str>,
) -> Result<TrashEntry, String> {
    let mut snapshot = Snapshot::load(root)?;
    let original_path = name.replace('\\', "/");
    if checked_note_path(root, &original_path)? != full || !file_exists(root, full)? {
        return Err(format!("笔记路径异常或文件缺失：{name}"));
    }
    let purge_after_ms = deadline(deleted_at_ms)?;
    let base = format!("{deleted_at_ms}-{}", sanitize_trash_id(&original_path));
    let id = reserve_slot(root, &snapshot.index, &base)?;
    let trash_path = format!("{TRASH_DIR}/{TRASH_FILES_DIR}/{id}/{original_path}");
    let destination = root.join(&trash_path);
    directories(
        root,
        destination.parent().ok_or("invalid trash path")?,
        true,
    )?;
    let entry = TrashEntry {
        id,
        original_path,
        trash_path,
        deleted_at_ms,
        purge_after_ms,
    };
    snapshot.index.entries.push(entry.clone());
    snapshot
        .index
        .entries
        .sort_by_key(|e| std::cmp::Reverse(e.deleted_at_ms));
    let moves = [(full.to_path_buf(), destination)];
    if let Err(error) = snapshot.commit(root, &moves, expected.map(|s| (name, s))) {
        cleanup_empty_parents(root, &moves[0].1);
        return Err(error);
    }
    Ok(entry)
}

fn unique_restore_path(root: &Path, name: &str) -> Result<(String, PathBuf), String> {
    let (stem, extension) = name.rsplit_once('.').ok_or("invalid restore path")?;
    for n in 0..=999 {
        let candidate = if n == 0 {
            name.to_owned()
        } else {
            format!("{stem} restored {n}.{extension}")
        };
        let full = checked_note_path(root, &candidate)?;
        if !file_exists(root, &full)? {
            return Ok((candidate, full));
        }
    }
    Err("could not find a non-conflicting restore path".into())
}

pub(super) fn restore_trash_entry_by_id(root: &Path, id: &str) -> Result<String, String> {
    let mut snapshot = Snapshot::load(root)?;
    let entries = &mut snapshot.index.entries;
    let position = entries
        .iter()
        .position(|entry| entry.id == id)
        .ok_or("trash entry not found or already purged")?;
    let entry = entries.remove(position);
    let (from, _) = payload(root, &entry)?;
    let (restored_path, to) = unique_restore_path(root, &entry.original_path)?;
    directories(root, to.parent().ok_or("invalid restore path")?, true)?;
    let moves = [(from, to)];
    snapshot.commit(root, &moves, None)?;
    cleanup_empty_parents(root, &moves[0].0);
    Ok(restored_path)
}

pub(super) fn purge_expired_trash(root: &Path) -> Result<(), String> {
    purge_expired_trash_at(root, now_ms()?)
}

pub(super) fn purge_expired_trash_at(root: &Path, now: u64) -> Result<(), String> {
    let mut snapshot = Snapshot::load(root)?;
    let mut moves = Vec::new();
    for entry in &snapshot.index.entries {
        if now >= entry.purge_after_ms {
            let (from, meta) = payload(root, entry)?;
            if meta.permissions().readonly() {
                return Err(format!("回收站文件只读，已暂停清理：{}", from.display()));
            }
            let pending = from.with_file_name(".purge.pending");
            moves.push((from, pending));
        }
    }
    if moves.is_empty() {
        return Ok(());
    }

    // A failed index update must still be reversible, including a multi-file purge.
    snapshot
        .index
        .entries
        .retain(|entry| now < entry.purge_after_ms);
    snapshot.commit(root, &moves, None)?;
    for (_, pending) in moves {
        if file_exists(root, &pending)? {
            fs::remove_file(&pending)
                .map_err(|e| format!("无法清理已过期的暂存文件 {}：{e}", pending.display()))?;
            cleanup_empty_parents(root, &pending);
        }
    }
    Ok(())
}

fn cleanup_empty_parents(root: &Path, file: &Path) {
    let files = root.join(TRASH_DIR).join(TRASH_FILES_DIR);
    for dir in file.ancestors().skip(1) {
        if dir == files
            || !dir.starts_with(&files)
            || !matches!(directories(root, dir, false), Ok(true))
        {
            break;
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
    }
}
