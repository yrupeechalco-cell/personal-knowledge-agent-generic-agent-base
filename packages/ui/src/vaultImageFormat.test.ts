import { describe, expect, it } from "vitest";
import { vaultImageFormat } from "./vaultImageFormat";

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

// Synthetic headers only, all 321 x 259. The UI handles pixel decoding.
const png = Uint8Array.of(
  137, ...ascii("PNG\r\n\x1a\n"), 0, 0, 0, 13, ...ascii("IHDR"),
  0, 0, 1, 65, 0, 0, 1, 3, 8, 6, 0, 0, 0, 0xab, 0x9e, 0xb6, 0x56
);
const gif = (version: string) => Uint8Array.of(...ascii(version), 65, 1, 3, 1, 0, 0, 0);
const sof = [0xff, 0xc0, 0, 11, 8, 1, 3, 1, 65, 1, 1, 0x11, 0];
const jpg = Uint8Array.of(0xff, 0xd8, ...sof);
const progressive = Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0, 4, 0xff, 0xc0, 0xff, 0xff, 0xc2, ...sof.slice(2));

function webp(tag: string, ...data: number[]) {
  const pad = data.length % 2 ? [0] : [];
  return Uint8Array.of(
    ...ascii("RIFF"), 12 + data.length + pad.length, 0, 0, 0, ...ascii("WEBP" + tag),
    data.length, 0, 0, 0, ...data, ...pad
  );
}

const vp8 = webp("VP8 ", 0x10, 0, 0, 0x9d, 1, 0x2a, 65, 1, 3, 1);
const vp8l = webp("VP8L", 0x2f, 0x40, 0x81, 0x40, 0x10);
const vp8x = webp("VP8X", 0, 0, 0, 0, 64, 1, 0, 2, 1, 0);

describe("vaultImageFormat", () => {
  it.each([
    ["dir/a.b.PNG", png, "image/png"],
    ["a.jpg", jpg, "image/jpeg"],
    ["a.JpEg", progressive, "image/jpeg"],
    ["87.gif", gif("GIF87a"), "image/gif"],
    ["89.GIF", gif("GIF89a"), "image/gif"],
    ["vp8.webp", vp8, "image/webp"],
    ["vp8l.webp", vp8l, "image/webp"],
    ["vp8x.WEBP", vp8x, "image/webp"]
  ] as const)("reads %s within its view and rejects every truncated prefix", (path, header, type) => {
    const bytes = Uint8Array.of(0, ...header, 0).subarray(1, -1);
    expect(vaultImageFormat(path, bytes)).toEqual({ type, width: 321, height: 259 });
    for (let end = 0; end < bytes.length; end++) {
      expect(vaultImageFormat(path, bytes.subarray(0, end))).toBeUndefined();
    }
  });

  it("requires the final extension to match the file signature", () => {
    for (const path of ["", "png", "a.png.txt", "a.svg", "a.gif", "a.webp", "a.jpg"]) {
      expect(vaultImageFormat(path, png)).toBeUndefined();
    }
    expect(vaultImageFormat("a.png", jpg)).toBeUndefined();
    expect(vaultImageFormat("a.gif", gif("GIF90a"))).toBeUndefined();
  });

  it.each([
    ["png", png, 7, 0], ["png", png, 11, 12], ["png", png, 12, 0],
    ["png", png, 16, 128], ["png", png, 24, 4], ["png", png, 26, 1],
    ["jpg", jpg, 3, 0xc4], ["jpg", jpg, 5, 1], ["jpg", jpg, 11, 3],
    ["jpg", progressive, 13, 3],
    ["webp", vp8, 0, 0], ["webp", vp8, 4, 10], ["webp", vp8, 8, 0],
    ["webp", vp8, 15, 0], ["webp", vp8, 16, 9], ["webp", vp8, 20, 0x11],
    ["webp", vp8, 20, 0], ["webp", vp8, 20, 0x18], ["webp", vp8, 21, 1],
    ["webp", vp8, 23, 0], ["webp", vp8l, 20, 0], ["webp", vp8l, 24, 0x20],
    ["webp", vp8x, 16, 11], ["webp", vp8x, 20, 0x80], ["webp", vp8x, 26, 1]
  ] as const)("rejects malformed %s header %#", (ext, header, offset, value) => {
    const bytes = header.slice();
    bytes[offset] = value;
    expect(vaultImageFormat("a." + ext, bytes)).toBeUndefined();
  });

  it("never scans for JPEG dimensions inside metadata or beyond SOS or EOI", () => {
    for (const segment of [[0xe1, 0, 15], [0xda, 0, 2], [0xd9], [0xe1, 0xff, 0xff]]) {
      expect(vaultImageFormat("a.jpg", Uint8Array.of(0xff, 0xd8, 0xff, ...segment, ...sof))).toBeUndefined();
    }
  });

  it("limits bytes by the view, not its backing buffer", () => {
    const bytes = new Uint8Array(8 * 1024 * 1024 + 1);
    bytes.set(png);
    expect(vaultImageFormat("a.png", bytes.subarray(0, -1))?.type).toBe("image/png");
    expect(vaultImageFormat("a.png", bytes)).toBeUndefined();
  });

  it.each([
    [8192, 1, true], [1, 8192, true], [4000, 4000, true],
    [0, 1, false], [1, 0, false], [8193, 1, false], [1, 8193, false], [4001, 4000, false]
  ] as const)("checks dimensions %i x %i", (width, height, allowed) => {
    const bytes = gif("GIF89a");
    const view = new DataView(bytes.buffer);
    view.setUint16(6, width, true);
    view.setUint16(8, height, true);
    expect(Boolean(vaultImageFormat("a.gif", bytes))).toBe(allowed);
  });
});
