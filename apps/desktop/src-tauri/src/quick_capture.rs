use tauri::AppHandle;

#[tauri::command]
pub fn set_capture_hotkey(app: AppHandle, enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    return win::set_hotkey(app, enabled);
    #[cfg(not(windows))]
    {
        let _ = app;
        if enabled {
            Err("截图快捷键仅支持 Windows / Capture hotkey requires Windows".into())
        } else {
            Ok(())
        }
    }
}

#[tauri::command]
pub fn start_capture(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    return win::start(app, false);
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("截图仅支持 Windows / Capture requires Windows".into())
    }
}

#[tauri::command]
pub async fn ocr_pasted_png(bytes: Vec<u8>) -> Result<String, String> {
    #[cfg(windows)]
    return win::paste(bytes).await;
    #[cfg(not(windows))]
    {
        let _ = bytes;
        Err("粘贴识别仅支持 Windows / Paste OCR requires Windows".into())
    }
}

#[cfg(windows)]
mod win {
    use super::AppHandle;
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Mutex,
        },
        thread,
        time::{Duration, Instant},
    };
    use tauri::{Emitter, Manager};
    use windows::{
        core::{w, PWSTR},
        Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, SoftwareBitmap},
        Media::Ocr::OcrEngine,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
        Win32::{
            Foundation::{CloseHandle, LPARAM, WPARAM},
            Graphics::Gdi::*,
            System::{
                DataExchange::*,
                Ole::CF_BITMAP,
                Threading::*,
                WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
            },
            UI::{Input::KeyboardAndMouse::*, Shell::ShellExecuteW, WindowsAndMessaging::*},
        },
    };

    const ID: i32 = 1;
    const HOTKEY_ERROR: &str =
        "无法注册 Ctrl+Alt+S，请检查快捷键冲突 / Cannot register Ctrl+Alt+S; check for conflicts";
    const UNAVAILABLE: &str = "无法使用 Windows 截图工具 / Windows Snipping Tool unavailable";
    const CANCELLED: &str = "截图已取消或超时 / Capture cancelled or timed out";
    const OCR_ERROR: &str =
        "Windows 文字识别失败，请检查语言包 / Windows OCR failed; check language packs";
    const IMAGE_ERROR: &str = "无法读取截图，请缩小选区重试 / Cannot read snip; try a smaller area";

    struct Listener {
        id: u32,
        thread: thread::JoinHandle<()>,
    }
    static LISTENER: Mutex<Option<Listener>> = Mutex::new(None);
    static BUSY: AtomicBool = AtomicBool::new(false);

    pub(super) fn set_hotkey(app: AppHandle, enabled: bool) -> Result<(), String> {
        let mut slot = LISTENER.lock().map_err(|_| HOTKEY_ERROR)?;
        if slot
            .as_ref()
            .is_some_and(|listener| listener.thread.is_finished())
        {
            *slot = None;
        }
        if !enabled {
            if let Some(listener) = slot.as_ref() {
                unsafe { PostThreadMessageW(listener.id, WM_QUIT, WPARAM(0), LPARAM(0)) }
                    .map_err(|_| "快捷键关闭失败 / Cannot disable shortcut")?;
                if let Some(listener) = slot.take() {
                    let _ = listener.thread.join();
                }
            }
            return Ok(());
        }
        if slot.is_some() {
            return Ok(());
        }

        // Thread hotkeys must be registered, pumped and removed on the same thread.
        let (tx, rx) = mpsc::channel();
        let thread = thread::Builder::new()
            .spawn(move || unsafe {
                let mut msg = MSG::default();
                let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
                if RegisterHotKey(
                    None,
                    ID,
                    MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
                    VK_S.0.into(),
                )
                .is_err()
                {
                    return;
                }
                if tx.send(GetCurrentThreadId()).is_ok() {
                    while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                        if msg.message == WM_HOTKEY && msg.wParam.0 == ID as usize {
                            let _ = start(app.clone(), true);
                        }
                    }
                }
                let _ = UnregisterHotKey(None, ID);
            })
            .map_err(|_| HOTKEY_ERROR)?;
        let id = rx.recv().map_err(|_| HOTKEY_ERROR)?;
        *slot = Some(Listener { id, thread });
        Ok(())
    }

    #[derive(Clone, serde::Serialize)]
    struct Capture {
        text: String,
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<&'static str>,
    }

    struct CaptureGuard(&'static AtomicBool);
    impl Drop for CaptureGuard {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    pub(super) fn start(app: AppHandle, hotkey: bool) -> Result<(), String> {
        if BUSY.swap(true, Ordering::Acquire) {
            return Err("正在截图 / Capture already in progress".into());
        }
        let guard = CaptureGuard(&BUSY);
        let title = if hotkey {
            let mut buf = [0; 512];
            let n = unsafe { GetWindowTextW(GetForegroundWindow(), &mut buf) };
            String::from_utf16_lossy(&buf[..n as usize])
        } else {
            String::new()
        };
        thread::Builder::new()
            .spawn(move || {
                let result = with_winrt(snip_and_read);
                drop(guard);
                let payload = match result {
                    Ok(text) => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                        Capture {
                            text,
                            title,
                            error: None,
                        }
                    }
                    Err(error) => Capture {
                        text: String::new(),
                        title: String::new(),
                        error: Some(error),
                    },
                };
                let _ = app.emit_to("main", "learning-capture", payload);
            })
            .map(|_| ())
            .map_err(|_| UNAVAILABLE.to_owned())
    }

    type Step<T> = Result<T, &'static str>;

    fn with_winrt<T>(run: impl FnOnce() -> Step<T>) -> Step<T> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| OCR_ERROR)?;
        let result = run();
        unsafe { RoUninitialize() };
        result
    }

    const MAX_PNG: usize = 16 * 1024 * 1024;
    const INVALID_PNG: &str =
        "请粘贴有效的 PNG 图片（不超过 16 MiB） / Paste a valid PNG up to 16 MiB";

    pub(super) async fn paste(bytes: Vec<u8>) -> Result<String, String> {
        static PASTING: AtomicBool = AtomicBool::new(false);
        let dimensions = png_dimensions(&bytes)?;
        if PASTING.swap(true, Ordering::Acquire) {
            return Err("正在识别图片 / Paste OCR already in progress".into());
        }
        let guard = CaptureGuard(&PASTING);
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            with_winrt(|| {
                let limit = OcrEngine::MaxImageDimension().map_err(|_| OCR_ERROR)?;
                if dimensions.0.max(dimensions.1) > limit {
                    return Err(IMAGE_ERROR);
                }
                let bitmap = decode_png(&bytes, dimensions)?;
                let engine =
                    OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| OCR_ERROR)?;
                recognize(&engine, &bitmap)
            })
        })
        .await
        .map_err(|_| OCR_ERROR)?
        .map_err(String::from)
    }

    fn png_dimensions(bytes: &[u8]) -> Step<(u32, u32)> {
        if !(57..=MAX_PNG).contains(&bytes.len())
            || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            || !bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
        {
            return Err(INVALID_PNG);
        }
        let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
        let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
        pixel_bytes(width as i32, height as i32, 8192)?;
        Ok((width, height))
    }

    // Windows can return a partial bitmap even when the PNG image data is corrupt.
    fn validate_png_chunks(bytes: &[u8]) -> Step<()> {
        const CRC_TABLE: [u32; 256] = {
            let mut table = [0; 256];
            let mut i = 0;
            while i < table.len() {
                let mut crc = i as u32;
                let mut bit = 0;
                while bit < 8 {
                    crc = (crc >> 1) ^ if crc & 1 != 0 { 0xedb8_8320 } else { 0 };
                    bit += 1;
                }
                table[i] = crc;
                i += 1;
            }
            table
        };

        let mut remaining = bytes.get(8..).ok_or(INVALID_PNG)?;
        let mut has_data = false;
        while remaining.len() >= 12 {
            let len = u32::from_be_bytes(remaining[..4].try_into().unwrap()) as usize;
            if len > remaining.len() - 12 {
                return Err(INVALID_PNG);
            }
            // PNG checksums cover the four-byte chunk type and its data, not the length.
            let crc = remaining[4..8 + len].iter().fold(u32::MAX, |crc, &byte| {
                (crc >> 8) ^ CRC_TABLE[(crc as u8 ^ byte) as usize]
            });
            if (!crc).to_be_bytes() != remaining[8 + len..12 + len] {
                return Err(INVALID_PNG);
            }
            match &remaining[4..8] {
                b"IDAT" => has_data |= len != 0,
                b"IEND" if has_data && len == 0 && remaining.len() == 12 => return Ok(()),
                b"IEND" => return Err(INVALID_PNG),
                _ => {}
            }
            remaining = &remaining[12 + len..];
        }
        Err(INVALID_PNG)
    }

    fn decode_png(bytes: &[u8], expected: (u32, u32)) -> Step<SoftwareBitmap> {
        validate_png_chunks(bytes)?;
        let stream = InMemoryRandomAccessStream::new().map_err(|_| INVALID_PNG)?;
        let writer = DataWriter::new().map_err(|_| INVALID_PNG)?;
        writer.WriteBytes(bytes).map_err(|_| INVALID_PNG)?;
        let buffer = writer.DetachBuffer().map_err(|_| INVALID_PNG)?;
        let written = stream
            .WriteAsync(&buffer)
            .and_then(|op| op.get())
            .map_err(|_| INVALID_PNG)?;
        if written as usize != bytes.len() {
            return Err(INVALID_PNG);
        }
        stream.Seek(0).map_err(|_| INVALID_PNG)?;
        let codec = BitmapDecoder::PngDecoderId().map_err(|_| INVALID_PNG)?;
        let decoder = BitmapDecoder::CreateWithIdAsync(codec, &stream)
            .and_then(|op| op.get())
            .map_err(|_| INVALID_PNG)?;
        if (decoder.PixelWidth().ok(), decoder.PixelHeight().ok())
            != (Some(expected.0), Some(expected.1))
        {
            return Err(INVALID_PNG);
        }
        decoder
            .GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore)
            .and_then(|op| op.get())
            .map_err(|_| INVALID_PNG)
    }

    fn snip_and_read() -> Step<String> {
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| OCR_ERROR)?;
        let limit = OcrEngine::MaxImageDimension().map_err(|_| OCR_ERROR)?;
        let before = unsafe { GetClipboardSequenceNumber() };
        if before == 0 {
            return Err(UNAVAILABLE);
        }
        // The unpackaged desktop build needs the clipboard flow, not a package-bound file token.
        let launch = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                w!("ms-screenclip:?type=snapshot&clippingMode=Rectangle"),
                None,
                None,
                SW_SHOWNORMAL,
            )
        };
        if launch.0 as isize <= 32 {
            return Err(UNAVAILABLE);
        }
        let deadline = Instant::now() + Duration::from_secs(20);
        let (width, height, pixels) = loop {
            thread::sleep(Duration::from_millis(40));
            if Instant::now() >= deadline || unsafe { GetAsyncKeyState(VK_ESCAPE.0.into()) } < 0 {
                return Err(CANCELLED);
            }
            let sequence = unsafe { GetClipboardSequenceNumber() };
            if sequence == before || sequence == 0 {
                continue;
            }
            if unsafe { OpenClipboard(None) }.is_err() {
                continue;
            }
            let image = read_snip(sequence, limit);
            unsafe { CloseClipboard() }.map_err(|_| IMAGE_ERROR)?;
            break image?;
        };

        let writer = DataWriter::new().map_err(|_| IMAGE_ERROR)?;
        writer.WriteBytes(&pixels).map_err(|_| IMAGE_ERROR)?;
        drop(pixels);
        let buffer = writer.DetachBuffer().map_err(|_| IMAGE_ERROR)?;
        let bitmap =
            SoftwareBitmap::CreateCopyFromBuffer(&buffer, BitmapPixelFormat::Bgra8, width, height)
                .map_err(|_| IMAGE_ERROR)?;
        recognize(&engine, &bitmap)
    }

    fn recognize(engine: &OcrEngine, bitmap: &SoftwareBitmap) -> Step<String> {
        let text = engine
            .RecognizeAsync(bitmap)
            .and_then(|task| task.get())
            .and_then(|result| result.Text())
            .map_err(|_| OCR_ERROR)?
            .to_string();
        if text.trim().is_empty() {
            return Err("未识别到文字 / No text detected");
        }
        Ok(text)
    }

    fn snip_source(path: &str) -> bool {
        let exe = path.rsplit('\\').next().unwrap_or_default();
        [
            "SnippingTool.exe",
            "ScreenClippingHost.exe",
            "ScreenSketch.exe",
        ]
        .iter()
        .any(|name| exe.eq_ignore_ascii_case(name))
    }

    fn owner_is_snipper() -> windows::core::Result<bool> {
        unsafe {
            let mut pid = 0;
            GetWindowThreadProcessId(GetClipboardOwner()?, Some(&mut pid));
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)?;
            let mut path = [0; 1024];
            let mut len = path.len() as u32;
            let query = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(path.as_mut_ptr()),
                &mut len,
            );
            CloseHandle(process)?;
            query?;
            Ok(snip_source(&String::from_utf16_lossy(
                &path[..len as usize],
            )))
        }
    }

    fn pixel_bytes(width: i32, height: i32, limit: u32) -> Step<usize> {
        if width <= 0 || height <= 0 || width.max(height) as u32 > limit {
            return Err(IMAGE_ERROR);
        }
        (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .filter(|n| *n <= 64 * 1024 * 1024)
            .ok_or(IMAGE_ERROR)
    }

    // Called only with the clipboard locked. The borrowed HBITMAP belongs to Windows.
    fn read_snip(sequence: u32, limit: u32) -> Step<(i32, i32, Vec<u8>)> {
        unsafe {
            if GetClipboardSequenceNumber() != sequence || !owner_is_snipper().unwrap_or(false) {
                return Err(CANCELLED);
            }
            let handle = GetClipboardData(CF_BITMAP.0.into()).map_err(|_| IMAGE_ERROR)?;
            let mut bmp = BITMAP::default();
            let size = std::mem::size_of::<BITMAP>() as i32;
            if GetObjectW(
                HGDIOBJ(handle.0),
                size,
                Some(std::ptr::addr_of_mut!(bmp).cast()),
            ) != size
            {
                return Err(IMAGE_ERROR);
            }
            let (width, height) = (bmp.bmWidth, bmp.bmHeight);
            let mut pixels = vec![0u8; pixel_bytes(width, height, limit)?];
            let mut info = BITMAPINFO::default();
            info.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top-down BGRA rows
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let dc = GetDC(None);
            if dc.is_invalid() {
                return Err(IMAGE_ERROR);
            }
            let rows = GetDIBits(
                dc,
                HBITMAP(handle.0),
                0,
                height as u32,
                Some(pixels.as_mut_ptr().cast()),
                &mut info,
                DIB_RGB_COLORS,
            );
            ReleaseDC(None, dc);
            if rows != height {
                return Err(IMAGE_ERROR);
            }
            Ok((width, height, pixels))
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const PNG: &[u8] = &[
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
            8, 4, 0, 0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99, 100, 248, 15,
            0, 1, 5, 1, 1, 39, 24, 227, 102, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
        ];

        #[test]
        fn paste_preflight_rejects_bad_headers_and_limits() {
            assert_eq!(png_dimensions(PNG), Ok((1, 1)));
            for index in [0, 11, 12, 19, 23, 67] {
                let mut bad = PNG.to_vec();
                bad[index] ^= 1;
                assert!(png_dimensions(&bad).is_err());
            }
            assert!(png_dimensions(&PNG[..20]).is_err());
            let mut large = PNG.to_vec();
            large[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
            assert!(png_dimensions(&large).is_err());
            let mut oversized = PNG.to_vec();
            oversized.resize(MAX_PNG + 1 - 12, 0);
            oversized.extend_from_slice(&PNG[56..]);
            assert_eq!(png_dimensions(&oversized), Err(INVALID_PNG));
        }

        #[test]
        fn paste_rejects_invalid_chunk_lengths_and_missing_image_data() {
            let mut bad = PNG.to_vec();
            bad[33..37].fill(0xff);
            assert_eq!(validate_png_chunks(&bad), Err(INVALID_PNG));
            bad.drain(33..56);
            assert_eq!(validate_png_chunks(&bad), Err(INVALID_PNG));
            assert_eq!(validate_png_chunks(&PNG[..67]), Err(INVALID_PNG));
        }

        #[test]
        fn paste_decoder_checks_png_content_in_memory() {
            with_winrt(|| {
                let bitmap = decode_png(PNG, (1, 1))?;
                assert_eq!(bitmap.PixelWidth().unwrap(), 1);
                assert!(decode_png(PNG, (2, 1)).is_err());
                let mut broken = PNG.to_vec();
                broken[41..52].fill(0);
                assert!(decode_png(&broken, (1, 1)).is_err());
                Ok(())
            })
            .unwrap();
        }

        #[test]
        fn only_known_snipping_owners() {
            assert!(snip_source(r"C:\Windows\System32\SnippingTool.exe"));
            assert!(snip_source(r"C:\Windows\SystemApps\SCREENCLIPPINGHOST.EXE"));
            assert!(!snip_source(r"C:\other\NotSnippingTool.exe"));
            assert!(!snip_source("browser.exe"));
            assert!(!snip_source(""));
        }

        #[test]
        fn bounds_before_allocating_pixels() {
            assert_eq!(pixel_bytes(640, 480, 4096), Ok(640 * 480 * 4));
            for (w, h) in [(0, 8), (2, -1), (4097, 1), (1, 5000)] {
                assert!(pixel_bytes(w, h, 4096).is_err());
            }
            assert!(pixel_bytes(i32::MAX, i32::MAX, u32::MAX).is_err());
        }

        #[test]
        fn success_payload_omits_error() {
            let value = serde_json::to_value(Capture {
                text: "示例".into(),
                title: "Lesson".into(),
                error: None,
            })
            .unwrap();
            assert_eq!(value, serde_json::json!({"text":"示例","title":"Lesson"}));
        }
    }
}
