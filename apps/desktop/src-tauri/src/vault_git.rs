use super::{vault_files, Rules};
use std::{
    collections::HashSet,
    io::{BufRead, BufReader},
    path::Path,
    process::{Command, Stdio},
};

fn command(root: &Path) -> Result<Command, String> {
    // Never let Git walk up into an unrelated repository containing this vault.
    if vault_files::metadata(&root.join(".git"))?.is_none() {
        return Err("知识库根目录不是 Git 仓库".into());
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(root)
        .args(["--literal-pathspecs", "--no-replace-objects"]);
    Ok(cmd)
}

fn run(root: &Path, args: &[&str]) -> Result<String, String> {
    let output = command(root)?
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("Git 命令执行失败".into());
    }
    String::from_utf8(output.stdout).map_err(|_| "Git 输出不是 UTF-8 文本".into())
}

pub(super) fn status(root: &Path) -> Result<String, String> {
    let rules = Rules::load(root)?;
    // No rename pairs or collapsed directories: each NUL record names exactly one path.
    let records = run(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=all",
        ],
    )?;
    filter_status(root, &rules, &records)
}

pub(super) fn filter_status(root: &Path, rules: &Rules, records: &str) -> Result<String, String> {
    let mut visible = Vec::new();
    for record in records.split_terminator('\0') {
        let name = record.get(3..).ok_or("无法识别 Git 状态")?;
        if rules.check(name).is_ok() && vault_files::checked_file(root, &root.join(name)).is_ok() {
            visible.push(record);
        }
    }
    Ok(visible.join("\n"))
}

pub(super) fn check_paths(root: &Path, rules: &Rules, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("未选择要提交的文件".into());
    }
    for name in paths {
        rules.check(name)?;
        vault_files::checked_file(root, &root.join(name))?;
    }
    Ok(())
}

// Even a literal path to a now-deleted directory would stage all its descendants.
pub(super) fn check_index(paths: &[String], records: &str) -> Result<(), String> {
    let selected: HashSet<_> = paths.iter().map(String::as_str).collect();
    if records
        .split_terminator('\0')
        .any(|name| !selected.contains(name))
    {
        return Err("Git 路径匹配到未选中的文件".into());
    }
    Ok(())
}

pub(super) fn commit(root: &Path, paths: Vec<String>, message: &str) -> Result<String, String> {
    let paths: Vec<_> = paths
        .into_iter()
        .map(|path| path.replace('\\', "/"))
        .collect();
    check_paths(root, &Rules::load(root)?, &paths)?;
    let with_paths = |command: &[&str]| {
        let mut args = command.to_vec();
        args.push("--");
        args.extend(paths.iter().map(String::as_str));
        run(root, &args)
    };
    check_index(&paths, &with_paths(&["ls-files", "-z"])?)?;
    with_paths(&["add"])?;
    // Other, possibly excluded, files may already be staged by a different client.
    with_paths(&["commit", "--only", "-m", message])
}

pub(super) fn check_history(rules: &Rules, input: impl BufRead) -> Result<(), String> {
    for record in input.split(0) {
        let bytes = record.map_err(|e| e.to_string())?;
        if !bytes.is_empty() {
            let name = std::str::from_utf8(&bytes).map_err(|_| "无法确认 Git 历史路径")?;
            rules.check(name)?;
        }
    }
    Ok(())
}

pub(super) fn push(root: &Path) -> Result<String, String> {
    let rules = Rules::load(root)?;
    // Push cannot be path-scoped. Inspect names only, including deleted files and
    // both sides of merges, across the refs Git could select for a default push.
    let mut history = command(root)?
        .args([
            "log",
            "--all",
            "--root",
            "-m",
            "--no-renames",
            "--format=",
            "--name-only",
            "-z",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let result = check_history(&rules, BufReader::new(history.stdout.take().unwrap()));
    if result.is_err() {
        let _ = history.kill();
    }
    let status = history.wait().map_err(|e| e.to_string())?;
    result?;
    if !status.success() {
        return Err("无法检查 Git 历史，已停止推送".into());
    }
    run(root, &["push"])
}
