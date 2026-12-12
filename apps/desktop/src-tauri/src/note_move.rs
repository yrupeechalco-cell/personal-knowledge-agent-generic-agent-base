//! The caller holds note_write::lock. Other processes can still change the vault.
use super::vault_files::{checked_file, directories, file_exists, move_new};
use super::{ensure_allowed_path, ensure_safe_relative, note_write, now_ms, PathMove, CANVAS_DIR};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::SystemTime,
};

#[derive(serde::Deserialize)]
pub(super) struct LinkEdit {
    pub path: String,
    pub before: String,
    pub after: String,
}

impl LinkEdit {
    fn preserve_format(&mut self) {
        // Some editors return normalized text. Never normalize the comparison snapshot.
        const BOM: char = '\u{feff}';
        if self.before.starts_with(BOM) && !self.after.starts_with(BOM) {
            self.after.insert(0, BOM);
        }
        if !self.after.contains('\r')
            && self.before.contains("\r\n")
            && self.before.matches('\n').count() == self.before.matches("\r\n").count()
        {
            self.after = self.after.replace('\n', "\r\n");
        }
    }
}

struct Change {
    from: PathBuf,
    to: PathBuf,
    version: (u64, SystemTime),
    edit: Option<LinkEdit>,
}

fn note_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    ensure_safe_relative(name)?;
    ensure_allowed_path(name)?;
    if name.contains([':', '\0'])
        || name
            .split('/')
            .any(|s| s.is_empty() || s.starts_with('.') || s.ends_with(['.', ' ']))
        || !Path::new(name)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
    {
        return Err("无效的 Markdown 笔记路径".into());
    }
    let path = root.join(name);
    checked_file(root, &path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
        for part in path.ancestors().take_while(|p| *p != root) {
            if super::vault_files::metadata(part)?
                .is_some_and(|m| m.file_attributes() & FILE_ATTRIBUTE_HIDDEN.0 != 0)
            {
                return Err("不能移动或编辑隐藏笔记".into());
            }
        }
    }
    Ok(path)
}

fn version(root: &Path, path: &Path) -> Result<(u64, SystemTime), String> {
    let meta = checked_file(root, path)?.ok_or("要移动或编辑的笔记已不存在")?;
    Ok((meta.len(), meta.modified().map_err(|e| e.to_string())?))
}

impl Change {
    fn check(&self, root: &Path, file: &Path, published: bool) -> Result<(), String> {
        let current = version(root, file)?;
        if let Some(edit) = &self.edit {
            let text = if published { &edit.after } else { &edit.before };
            note_write::check_content(file, &edit.path, Some(text))
        } else if current == self.version {
            Ok(())
        } else {
            Err("移动期间笔记已变更，请重新加载".into())
        }
    }
}

fn plan(root: &Path, moves: Vec<PathMove>, edits: Vec<LinkEdit>) -> Result<Vec<Change>, String> {
    let mut sources = HashSet::new();
    let mut targets = HashMap::new();
    let mut changes = Vec::with_capacity(moves.len());
    for item in moves {
        let from = item.from.replace('\\', "/");
        let to = item.to.replace('\\', "/");
        let source = note_path(root, &from)?;
        let target = note_path(root, &to)?;
        if from == to {
            continue;
        }
        if !sources.insert(from.to_lowercase())
            || targets.insert(to.to_lowercase(), changes.len()).is_some()
        {
            return Err("移动的源路径或目标路径重复".into());
        }
        changes.push(Change {
            version: version(root, &source)?,
            from: source,
            to: target,
            edit: None,
        });
    }

    for (key, &index) in &targets {
        if !sources.contains(key) && file_exists(root, &changes[index].to)? {
            return Err("移动目标已存在，未覆盖".into());
        }
    }

    // Match final names to their original owners before looking up any reference text.
    for mut edit in edits {
        edit.path = edit.path.replace('\\', "/");
        let path = note_path(root, &edit.path)?;
        let key = edit.path.to_lowercase();
        let change = if let Some(&index) = targets.get(&key) {
            &mut changes[index]
        } else {
            if sources.contains(&key) {
                return Err("引用修改不能指向已移走的路径".into());
            }
            targets.insert(key, changes.len());
            changes.push(Change {
                version: version(root, &path)?,
                from: path.clone(),
                to: path.clone(),
                edit: None,
            });
            changes.last_mut().unwrap()
        };
        if change.to != path || change.edit.is_some() {
            return Err("引用修改路径重复或与最终路径不符".into());
        }
        note_write::check_content(&change.from, &edit.path, Some(&edit.before))?;
        edit.preserve_format();
        change.edit = Some(edit);
    }
    Ok(changes)
}

fn reserve(root: &Path) -> Result<PathBuf, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let parent = root.join(CANVAS_DIR).join("transactions");
    directories(root, &parent, true)?;
    let dir = parent.join(format!(
        "move-{}-{}-{}",
        now_ms()?,
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&dir).map_err(|e| format!("无法创建移动暂存目录：{e}"))?;
    Ok(dir)
}

struct Slot {
    change: Change,
    original: PathBuf,
    output: PathBuf,
}

impl Slot {
    fn new(dir: &Path, index: usize, change: Change) -> Self {
        let original = dir.join(format!("{index}.md"));
        let output = if change.edit.is_some() {
            dir.join(format!("{index}.new"))
        } else {
            original.clone()
        };
        Self {
            change,
            original,
            output,
        }
    }

    fn prepare(&self, root: &Path) -> Result<(), String> {
        if let Some(edit) = &self.change.edit {
            if !directories(root, self.output.parent().unwrap(), false)? {
                return Err("移动暂存目录已不存在".into());
            }
            let mut file = fs::File::create_new(&self.output).map_err(|e| e.to_string())?;
            file.write_all(edit.after.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|e| format!("无法暂存引用修改：{e}"))?;
        }
        Ok(())
    }

    fn publish(&self, root: &Path) -> Result<(), String> {
        directories(root, self.change.to.parent().unwrap(), true)?;
        self.change.check(root, &self.original, false)?;
        if self.change.edit.is_some() {
            self.change.check(root, &self.output, true)?;
        }
        move_new(root, &self.output, &self.change.to)
    }
}

fn rollback(root: &Path, staged: &[Slot], published: usize) -> bool {
    // A cycle may occupy every original name. Vacate all destinations first.
    let mut complete = true;
    let mut originals = Vec::with_capacity(staged.len());
    for (index, slot) in staged.iter().enumerate().rev() {
        if index < published
            && slot
                .change
                .check(root, &slot.change.to, true)
                .and_then(|_| move_new(root, &slot.change.to, &slot.output))
                .is_err()
        {
            complete = false;
            // An unedited original left its slot at publication. It may now be occupied
            // by another process, so only restore it if we reclaimed it ourselves.
            if slot.change.edit.is_none() {
                continue;
            }
        }
        originals.push(slot);
    }
    for slot in originals {
        if move_new(root, &slot.original, &slot.change.from).is_err() {
            complete = false;
        }
    }
    complete
}

fn cleanup(root: &Path, dir: &Path, prepared: &[Slot], committed: bool) -> Result<(), String> {
    for slot in prepared {
        if slot.change.edit.is_some() {
            let file = if committed {
                &slot.original
            } else {
                &slot.output
            };
            slot.change.check(root, file, !committed)?;
            fs::remove_file(file).map_err(|e| e.to_string())?;
        }
    }
    // Never recursively delete the workspace: an unrecognized file may be recovery data.
    if directories(root, dir, false)? {
        fs::remove_dir(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
pub(super) enum Phase {
    Prepared,
    Staged(usize),
    Published(usize),
}

pub(super) fn apply(root: &Path, moves: Vec<PathMove>, edits: Vec<LinkEdit>) -> Result<(), String> {
    run(
        root,
        moves,
        edits,
        #[cfg(test)]
        |_| {},
    )
}

pub(super) fn run(
    root: &Path,
    moves: Vec<PathMove>,
    edits: Vec<LinkEdit>,
    #[cfg(test)] mut checkpoint: impl FnMut(Phase),
) -> Result<(), String> {
    let changes = plan(root, moves, edits)?;
    if changes.is_empty() {
        return Ok(());
    }
    let dir = reserve(root)?;
    let slots: Vec<_> = changes
        .into_iter()
        .enumerate()
        .map(|(index, change)| Slot::new(&dir, index, change))
        .collect();
    let mut prepared = 0;
    let mut staged = 0;
    let mut published = 0;
    let result: Result<(), String> = (|| {
        for slot in &slots {
            slot.prepare(root)?;
            prepared += 1;
        }
        #[cfg(test)]
        checkpoint(Phase::Prepared);
        for slot in &slots {
            slot.change.check(root, &slot.change.from, false)?;
            move_new(root, &slot.change.from, &slot.original)?;
            staged += 1;
            #[cfg(test)]
            checkpoint(Phase::Staged(staged));
        }
        for slot in &slots {
            slot.publish(root)?;
            published += 1;
            #[cfg(test)]
            checkpoint(Phase::Published(published));
        }
        for slot in &slots {
            slot.change.check(root, &slot.change.to, true)?;
            if slot.change.edit.is_some() {
                slot.change.check(root, &slot.original, false)?;
            }
        }
        Ok(())
    })();

    if let Err(error) = &result {
        if !rollback(root, &slots[..staged], published) {
            return Err(format!(
                "{error}；回滚不完整，请检查保留的暂存目录：{}",
                dir.display()
            ));
        }
    }
    if let Err(error) = cleanup(root, &dir, &slots[..prepared], result.is_ok()) {
        let state = result.err().unwrap_or_else(|| "笔记移动已提交".into());
        return Err(format!(
            "{state}；暂存清理失败：{error}，请检查 {}",
            dir.display()
        ));
    }
    result
}
