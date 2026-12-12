use super::{
    attachment_media_type, vault_files, AgentAttachment, MAX_AGENT_ATTACHMENT_IMAGE_BYTES,
};
use std::{
    collections::hash_map::RandomState, fs::File, hash::BuildHasher, io::Read, path::Path,
    sync::OnceLock,
};

const UNAVAILABLE: &str = "原图文件不可用，请重新选择";
const CHANGED: &str = "原图已更改或校验信息不完整，请重新选择";
const INVALID: &str = "图片内容与文件格式不符";

struct Original {
    file: File,
    media_type: &'static str,
    size: u64,
    revision: String,
}

pub(super) fn select(path: &Path, id: String, name: String) -> Result<AgentAttachment, String> {
    let image = inspect(path)?;
    Ok(AgentAttachment {
        id,
        name,
        kind: "image".into(),
        content: String::new(),
        size: image.size,
        media_type: Some(image.media_type.into()),
        source_path: Some(path.to_str().ok_or(UNAVAILABLE)?.into()),
        image_revision: Some(image.revision),
        truncated: false,
        warning: None,
    })
}

pub(super) fn checked_source(attachment: &AgentAttachment) -> Result<(&str, File), String> {
    let source = attachment.source_path.as_deref().ok_or(UNAVAILABLE)?;
    let revision = attachment.image_revision.as_deref().ok_or(CHANGED)?;
    let image = inspect(Path::new(source))?;
    if revision != image.revision
        || attachment.size != image.size
        || attachment.media_type.as_deref() != Some(image.media_type)
    {
        return Err(CHANGED.into());
    }
    Ok((source, image.file))
}

fn inspect(path: &Path) -> Result<Original, String> {
    if !path.is_absolute() || path.to_str().is_none() {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let mut parts = path.components();
        // Reject UNC/device paths and alternate data streams before touching the filesystem.
        if !matches!(parts.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            || parts.any(|part| part.as_os_str().to_string_lossy().contains(':'))
        {
            return Err(UNAVAILABLE.into());
        }
    }
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let media_type = attachment_media_type(&extension.to_ascii_lowercase())
        .filter(|mime| matches!(*mime, "image/png" | "image/jpeg" | "image/webp"))
        .ok_or("原图仅支持 PNG、JPG、JPEG、WebP 格式")?;
    let root = path.ancestors().last().ok_or(UNAVAILABLE)?;
    vault_files::checked_file(root, path)
        .map_err(|_| UNAVAILABLE)?
        .ok_or(UNAVAILABLE)?;
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
        options.share_mode(FILE_SHARE_READ.0);
    }
    let file = options.open(path).map_err(|_| UNAVAILABLE)?;
    let metadata = file.metadata().map_err(|_| UNAVAILABLE)?;
    let size = metadata.len();
    if size > MAX_AGENT_ATTACHMENT_IMAGE_BYTES {
        return Err("原图超过 20 MB，未读取".into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    (&file)
        .take(MAX_AGENT_ATTACHMENT_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 != size {
        return Err(CHANGED.into());
    }
    if !matches_header(media_type, &bytes) {
        return Err(INVALID.into());
    }

    // Bind this selection to its path and contents for the lifetime of the desktop process.
    static SESSION: OnceLock<RandomState> = OnceLock::new();
    let hash = SESSION.get_or_init(RandomState::new).hash_one((
        path.as_os_str(),
        metadata.modified().ok(),
        metadata.created().ok(),
        &bytes,
    ));
    Ok(Original {
        file,
        media_type,
        size,
        revision: format!("{hash:016x}"),
    })
}

fn matches_header(media_type: &str, bytes: &[u8]) -> bool {
    match media_type {
        "image/png" => {
            bytes.len() >= 45
                && bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
                && bytes[16..20] != [0; 4]
                && bytes[20..24] != [0; 4]
                && bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
        }
        "image/jpeg" => {
            bytes.len() >= 16
                && bytes.starts_with(b"\xff\xd8\xff")
                && bytes.windows(2).any(|marker| marker == b"\xff\xda")
                && bytes.ends_with(b"\xff\xd9")
        }
        "image/webp" => {
            bytes.len() >= 26
                && bytes.starts_with(b"RIFF")
                && bytes[4..8] == (bytes.len() as u32 - 8).to_le_bytes()
                && &bytes[8..12] == b"WEBP"
                && matches!(&bytes[12..16], b"VP8 " | b"VP8L" | b"VP8X")
        }
        _ => false,
    }
}
