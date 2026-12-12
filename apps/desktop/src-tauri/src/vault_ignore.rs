//! One immutable set of root rules per operation. Never cache across vault changes.
use super::{ensure_allowed_path, ensure_safe_relative, is_allowed_path, vault_files};
use std::{io::Read, path::Path};

pub(super) const NAME: &str = ".kbignore";
const MAX_BYTES: u64 = 64 * 1024;
const MAX_RULES: usize = 512;

#[derive(Default)]
pub(super) struct Rules {
    patterns: Vec<Vec<String>>,
}

impl Rules {
    pub fn load(root: &Path) -> Result<Self, String> {
        let file = root.join(NAME);
        let Some(meta) = vault_files::checked_file(root, &file)
            .map_err(|e| format!("无法检查 .kbignore：{e}"))?
        else {
            return Ok(Self::default());
        };
        let mut bytes = Vec::new();
        if meta.len() <= MAX_BYTES {
            vault_files::open_read(&file)
                .and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes))
                .map_err(|e| format!("无法读取 .kbignore：{e}"))?;
        }
        if meta.len() > MAX_BYTES || bytes.len() as u64 > MAX_BYTES {
            return Err(".kbignore 超过 64 KiB".into());
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| ".kbignore 必须是 UTF-8 文本")?;
        Self::parse(text.strip_prefix('\u{feff}').unwrap_or(text))
    }

    fn parse(text: &str) -> Result<Self, String> {
        let mut patterns = Vec::new();
        for (index, line) in text.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if patterns.len() == MAX_RULES {
                return Err(".kbignore 超过 512 条规则".into());
            }
            let normalized = line.replace('\\', "/");
            let body = normalized.strip_prefix('/').unwrap_or(&normalized);
            let body = body.strip_suffix('/').unwrap_or(body);
            let drive = matches!(body.as_bytes(), [b'a'..=b'z' | b'A'..=b'Z', b':', ..]);
            if line.starts_with('!')
                || line.contains('\0')
                || drive
                || body.split('/').any(|part| matches!(part, "" | "." | ".."))
            {
                return Err(format!(".kbignore 第 {} 行规则无效", index + 1));
            }
            let mut pattern = Vec::new();
            if !normalized.starts_with('/') && !body.contains('/') {
                pattern.push("**".to_owned());
            }
            pattern.extend(body.split('/').map(str::to_owned));
            patterns.push(pattern);
        }
        Ok(Self { patterns })
    }

    pub fn ignores(&self, path: &str) -> bool {
        self.patterns.iter().any(|pattern| {
            glob(
                pattern.iter().map(String::as_str),
                path.split(['/', '\\']),
                "**",
                matches_segment,
                true,
            )
        })
    }

    pub fn allows(&self, path: &str) -> bool {
        is_allowed_path(path) && !self.ignores(path)
    }

    pub fn check_ignore(&self, path: &str) -> Result<(), String> {
        if self.ignores(path) {
            return Err(format!("路径已被 .kbignore 排除：{path}"));
        }
        Ok(())
    }

    pub fn check(&self, path: &str) -> Result<(), String> {
        ensure_safe_relative(path)?;
        ensure_allowed_path(path)?;
        self.check_ignore(path)
    }
}

fn matches_segment(pattern: &str, text: &str) -> bool {
    if pattern.eq_ignore_ascii_case(text) {
        return true;
    }
    glob(
        pattern.chars(),
        text.chars(),
        '*',
        |p, c| p == '?' || p == c || p.to_lowercase().eq(c.to_lowercase()),
        false,
    )
}

// The same wildcard algorithm works on Unicode scalars (*) and whole components (**).
// Only the last star needs a retry position. A matched path prefix excludes descendants.
fn glob<T: Copy + PartialEq, I: Iterator<Item = T> + Clone, J: Iterator<Item = T> + Clone>(
    mut pattern: I,
    mut input: J,
    star: T,
    matches: impl Fn(T, T) -> bool,
    prefix: bool,
) -> bool {
    let mut retry: Option<(I, J)> = None;
    loop {
        let token = pattern.next();
        if token.is_none() && (prefix || input.clone().next().is_none()) {
            return true;
        }
        if token == Some(star) {
            retry = Some((pattern.clone(), input.clone()));
        } else if token.zip(input.next()).is_some_and(|(p, v)| matches(p, v)) {
            continue;
        } else if let Some((after_star, start)) = &mut retry {
            if start.next().is_none() {
                return false;
            }
            pattern = after_star.clone();
            input = start.clone();
        } else {
            return false;
        }
    }
}
