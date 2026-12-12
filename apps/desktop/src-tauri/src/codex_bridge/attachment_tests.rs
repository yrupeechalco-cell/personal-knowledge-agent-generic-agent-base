use super::*;
use crate::{
    build_agent_attachment_selection, read_agent_attachment, AgentAttachment,
    MAX_AGENT_ATTACHMENT_IMAGE_BYTES,
};
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

// One red RGB pixel, no text.
const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
    0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 0, 0, 3, 1,
    1, 0, 201, 254, 146, 239, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

// A 2x2 lossless WebP and a one-pixel grayscale JPEG.
const WEBP: &[u8] = &[
    82, 73, 70, 70, 28, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 76, 15, 0, 0, 0, 47, 1, 64, 0, 0, 7,
    16, 245, 143, 254, 7, 34, 162, 255, 1, 0,
];

fn jpeg() -> Vec<u8> {
    let mut bytes = vec![255, 216, 255, 219, 0, 67, 0];
    bytes.extend([1; 64]);
    bytes.extend([
        255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 196, 0, 38, 0, 1,
    ]);
    bytes.extend([0; 16]);
    bytes.extend([16, 1]);
    bytes.extend([0; 16]);
    bytes.extend([255, 218, 0, 8, 1, 1, 0, 0, 63, 0, 63, 255, 217]);
    bytes
}

struct Picture(PathBuf);

impl Picture {
    fn new() -> Self {
        Self::with_bytes("PNG", PNG)
    }

    fn with_bytes(ext: &str, bytes: &[u8]) -> Self {
        static SERIAL: AtomicUsize = AtomicUsize::new(0);
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = env::temp_dir().join(format!(
            "synthetic-{}-{stamp}-{serial}.{ext}",
            std::process::id()
        ));
        fs::write(&path, bytes).unwrap();
        Self(path)
    }

    fn select(&self) -> AgentAttachment {
        read_agent_attachment(&self.0, 0, true).unwrap()
    }
}

impl Drop for Picture {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn request_with(attachment: AgentAttachment) -> ModelRequest {
    serde_json::from_value(json!({
        "system": "Answer briefly.",
        "messages": [{ "role": "user", "content": "Describe this." }],
        "model": "codex:vision",
        "attachments": [attachment]
    }))
    .unwrap()
}

fn models() -> Value {
    json!({"result": {"data": [
        {"id": "vision", "inputModalities": ["text", "image"], "isDefault": true},
        {"id": "text", "inputModalities": ["text"]},
        {"id": "unknown"}
    ]}})
}

#[test]
fn ocr_only_stays_text_after_switching_to_vision() {
    let picture = Picture::new();
    let attachment = serde_json::from_value(json!({
        "id": "ocr", "name": "pixel.png", "kind": "image-ocr", "content": "OCR text",
        "mediaType": "image/png", "size": PNG.len(), "sourcePath": picture.0, "truncated": false
    }))
    .unwrap();
    let mut request = request_with(attachment);
    for kind in ["image-ocr", "text", "document"] {
        request.attachments.as_mut().unwrap()[0].kind = kind.into();
        let input = build_turn_input(&request, &models()).unwrap();
        assert_eq!(input.items.len(), 1);
        assert_eq!(input.items[0]["text"], "user: Describe this.");
    }
}

#[test]
fn original_selection_accepts_a_picture_without_ocr_text() {
    let picture = Picture::new();
    let selection = build_agent_attachment_selection(vec![picture.0.clone()], true);
    assert!(selection.issues.is_empty(), "{:?}", selection.issues);
    let image = &selection.attachments[0];
    assert_eq!(image.kind, "image");
    assert!(image.content.is_empty());
    assert_eq!(image.media_type.as_deref(), Some("image/png"));
    assert_eq!(image.source_path.as_deref(), picture.0.to_str());
    let wire = serde_json::to_value(image).unwrap();
    assert!(!wire["imageRevision"].as_str().unwrap().is_empty());
    assert!(!image.truncated && image.warning.is_none());
    let input = build_turn_input(&request_with(image.clone()), &models()).unwrap();
    assert_eq!(input.model, "vision");
    assert_eq!(input.items.len(), 2);
    assert_eq!(
        input.items[0],
        json!({"type": "text", "text": "user: Describe this.", "text_elements": []})
    );
    assert_eq!(
        input.items[1],
        json!({"type": "localImage", "path": picture.0})
    );
}

#[test]
fn default_ocr_does_not_fall_back_to_pixels_on_empty_text() {
    let picture = Picture::new();
    let selection = build_agent_attachment_selection(vec![picture.0.clone()], false);
    assert!(selection.attachments.is_empty());
    assert_eq!(selection.issues.len(), 1);
}

#[test]
fn original_selection_checks_format_and_extension() {
    let jpeg = jpeg();
    for (ext, bytes, mime) in [
        ("jpg", jpeg.as_slice(), "image/jpeg"),
        ("JPEG", jpeg.as_slice(), "image/jpeg"),
        ("webp", WEBP, "image/webp"),
    ] {
        let picture = Picture::with_bytes(ext, bytes);
        let image = picture.select();
        assert_eq!(image.media_type.as_deref(), Some(mime));
        assert!(build_turn_input(&request_with(image), &models()).is_ok());
    }
    for (ext, bytes) in [
        ("png", b"plain text".as_slice()),
        ("png", &PNG[..8]),
        ("jpg", b"\xff\xd8\xff"),
        ("jpeg", PNG),
        ("webp", b"RIFF1234WEBP"),
        ("webp", &[]),
        ("gif", PNG),
    ] {
        let picture = Picture::with_bytes(ext, bytes);
        assert!(read_agent_attachment(&picture.0, 0, true).is_err(), "{ext}");
    }
}

#[test]
fn originals_require_the_exact_selected_vision_model() {
    let picture = Picture::new();
    let mut request = request_with(picture.select());
    let input = build_turn_input(&request, &models()).unwrap();
    assert!(input
        .check_thread_model(&json!({"result": {"model": "vision"}}))
        .is_ok());
    assert!(input
        .check_thread_model(&json!({"result": {"model": "text"}}))
        .is_err());
    assert!(input.check_thread_model(&json!({"result": {}})).is_err());
    for model in [
        Some("codex:text"),
        Some("codex:unknown"),
        Some("codex:missing"),
        None,
    ] {
        request.model = model.map(str::to_owned);
        assert!(build_turn_input(&request, &models()).is_err());
    }
    let mut changed = models();
    changed["result"]["data"][0]["inputModalities"] = json!(["text"]);
    request.model = Some("codex:vision".into());
    assert!(build_turn_input(&request, &changed).is_err());
}

#[test]
fn missing_or_replaced_original_aborts_the_whole_turn() {
    let first = Picture::new();
    let second = Picture::new();
    let mut request = request_with(first.select());
    request.attachments.as_mut().unwrap().push(second.select());
    let modified = fs::metadata(&second.0).unwrap().modified().unwrap();
    let mut other = PNG.to_vec();
    // Replace the IDAT payload and CRC with a darker red, preserving length.
    other[44..57].copy_from_slice(&[168, 103, 96, 0, 0, 1, 129, 0, 128, 58, 48, 157, 164]);
    fs::write(&second.0, other).unwrap();
    fs::File::options()
        .write(true)
        .open(&second.0)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    assert_eq!(
        fs::metadata(&second.0).unwrap().modified().unwrap(),
        modified
    );
    assert_eq!(second.select().size, PNG.len() as u64);
    assert!(build_turn_input(&request, &models()).is_err());
    fs::remove_file(&second.0).unwrap();
    assert!(build_turn_input(&request, &models()).is_err());
}

#[cfg(windows)]
#[test]
fn validated_image_is_readable_but_not_writable_during_the_turn() {
    let picture = Picture::new();
    let request = request_with(picture.select());
    let input = build_turn_input(&request, &models()).unwrap();
    let writer = || fs::File::options().write(true).open(&picture.0);
    assert_eq!(fs::read(&picture.0).unwrap(), PNG);
    assert!(writer().is_err());
    drop(input);
    assert!(writer().is_ok());
}

#[test]
fn missing_or_inconsistent_image_metadata_is_not_consent() {
    let picture = Picture::new();
    let other = Picture::new();
    for (field, value) in [
        ("sourcePath", Value::Null),
        ("sourcePath", json!("relative.png")),
        ("sourcePath", json!(other.0)),
        ("mediaType", json!("image/jpeg")),
        ("size", json!(1)),
        ("imageRevision", Value::Null),
        ("imageRevision", json!("stale")),
    ] {
        let mut image = serde_json::to_value(picture.select()).unwrap();
        image[field] = value;
        let request = request_with(serde_json::from_value(image).unwrap());
        assert!(build_turn_input(&request, &models()).is_err(), "{field}");
    }
}

#[test]
fn image_size_limit_is_inclusive_and_checked_again_at_send() {
    let mut bytes = jpeg();
    bytes.pop();
    bytes.resize(MAX_AGENT_ATTACHMENT_IMAGE_BYTES as usize - 1, 0xff);
    bytes.push(0xd9);
    let picture = Picture::with_bytes("jpg", &bytes);
    let request = request_with(picture.select());
    assert!(build_turn_input(&request, &models()).is_ok());
    fs::OpenOptions::new()
        .write(true)
        .open(&picture.0)
        .unwrap()
        .set_len(MAX_AGENT_ATTACHMENT_IMAGE_BYTES + 1)
        .unwrap();
    let too_large = "原图超过 20 MB，未读取";
    assert_eq!(
        read_agent_attachment(&picture.0, 0, true).err().unwrap(),
        too_large
    );
    assert_eq!(
        build_turn_input(&request, &models()).err().unwrap(),
        too_large
    );
}
