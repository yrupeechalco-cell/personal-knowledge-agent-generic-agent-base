function image(type: string, width: number, height: number) {
  if (width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16_000_000) {
    return { type, width, height };
  }
}

function jpeg(view: DataView) {
  if (view.getUint16(0) !== 0xffd8) return;
  let offset = 2;
  while (offset < view.byteLength) {
    if (view.getUint8(offset++) !== 0xff) return;
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset + 3 > view.byteLength) return;
    const marker = view.getUint8(offset++);
    // Stop before restart markers, a second SOI, EOI or scan data.
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xda)) return;
    const size = view.getUint16(offset);
    if (size < 2 || offset + size > view.byteLength) return;
    if (marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 11 || size !== 8 + 3 * view.getUint8(offset + 7)) return;
      const precision = view.getUint8(offset + 2);
      if (precision < 2 || precision > 16 || (marker === 0xc0 && precision !== 8)) return;
      const lossless = [0xc3, 0xc7, 0xcb, 0xcf].includes(marker);
      if (!lossless && precision !== 8 && precision !== 12) return;
      return image("image/jpeg", view.getUint16(offset + 5), view.getUint16(offset + 3));
    }
    offset += size;
  }
}

// Validate the dimension header only. The browser still has to decode the image.
export function vaultImageFormat(
  path: string,
  bytes: Uint8Array
): { type: string; width: number; height: number } | undefined {
  if (typeof path !== "string" || !(bytes instanceof Uint8Array)) return;
  const length = bytes.byteLength;
  if (length < 13 || length > 8 * 1024 * 1024) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  const matches = (offset: number, tag: string) =>
    String.fromCharCode(...bytes.subarray(offset, offset + tag.length)) === tag;
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();

  if (ext === ".jpg" || ext === ".jpeg") return jpeg(view);
  if (ext === ".gif" && (matches(0, "GIF87a") || matches(0, "GIF89a"))) {
    return image("image/gif", view.getUint16(6, true), view.getUint16(8, true));
  }
  if (ext === ".png") {
    if (length < 33 || !matches(0, "\x89PNG\r\n\x1a\n")) return;
    if (view.getUint32(8) !== 13 || !matches(12, "IHDR")) return;
    const depths: Record<number, number[]> = {
      0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16]
    };
    if (!depths[view.getUint8(25)]?.includes(view.getUint8(24))) return;
    if (view.getUint16(26) !== 0 || view.getUint8(28) > 1) return;
    return image("image/png", view.getUint32(16), view.getUint32(20));
  }

  if (ext !== ".webp" || length < 20 || !matches(0, "RIFF") || !matches(8, "WEBP")) return;
  const size = view.getUint32(16, true);
  if (view.getUint32(4, true) !== length - 8 || 20 + size + (size % 2) > length) return;
  const uint24 = (pos: number) => view.getUint16(pos, true) + view.getUint8(pos + 2) * 65536;
  if (matches(12, "VP8 ") && size >= 10) {
    // Visible key frame, profile 0-3, with its first partition inside the chunk.
    const tag = uint24(20);
    if ((tag & 0x19) !== 0x10 || (tag >>> 5) > size - 10 || !matches(23, "\x9d\x01\x2a")) return;
    return image("image/webp", view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  if (matches(12, "VP8L") && size >= 5 && view.getUint8(20) === 0x2f) {
    const bits = view.getUint32(21, true);
    if (bits >>> 29) return; // Only lossless version 0 is defined.
    return image("image/webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (matches(12, "VP8X") && size === 10) {
    if (view.getUint32(20, true) & ~0x3e) return; // Reserved fields must be zero.
    return image("image/webp", uint24(24) + 1, uint24(27) + 1);
  }
}
