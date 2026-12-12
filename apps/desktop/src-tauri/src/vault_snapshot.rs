use super::{has_markdown_extension, is_allowed_path, vault_files, NoteFile, Rules};
use serde::Serialize;
use std::{fs, io::Read, path::Path};

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct VaultSnapshot {
    pub files: Vec<NoteFile>,
    excluded: Vec<Exclusion>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Exclusion {
    path: String,
    allowed: bool,
    reason: &'static str,
}

impl VaultSnapshot {
    pub fn scan(root: &Path, rules: &Rules) -> Result<Self, String> {
        let mut snapshot = Self::default();
        snapshot.collect(root, "", rules)?;
        snapshot.files.sort_by(|a, b| a.path.cmp(&b.path));
        snapshot.excluded.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(snapshot)
    }

    fn exclude(&mut self, path: String, reason: &'static str) {
        self.excluded.push(Exclusion {
            path,
            allowed: false,
            reason,
        });
    }

    fn collect(&mut self, dir: &Path, prefix: &str, rules: &Rules) -> Result<(), String> {
        let entries = fs::read_dir(dir).map_err(|e| e.to_string())?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let relative = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            // Do not disclose names blocked by the built-in safety policy.
            if !is_allowed_path(&relative) {
                continue;
            }
            if rules.ignores(&relative) {
                self.exclude(relative, super::vault_ignore::NAME);
                continue;
            }
            // DirEntry::metadata does not follow links and reuses enumeration data on Windows.
            let meta = match entry.metadata() {
                Ok(meta) if !vault_files::redirected(&meta) => meta,
                _ => {
                    self.exclude(relative, "unreadable");
                    continue;
                }
            };
            if meta.is_dir() {
                if self.collect(&entry.path(), &relative, rules).is_err() {
                    self.exclude(relative, "unreadable");
                }
            } else if has_markdown_extension(Path::new(&relative)) {
                let mut content = String::new();
                if !meta.is_file()
                    || vault_files::open_read(&entry.path())
                        .and_then(|mut file| file.read_to_string(&mut content))
                        .is_err()
                    || content.contains('\0')
                {
                    self.exclude(relative, "unreadable");
                    continue;
                }
                self.files.push(NoteFile {
                    path: relative,
                    content,
                    modified_at: meta.modified().ok().map(|time| format!("{time:?}")),
                });
            }
        }
        Ok(())
    }
}
