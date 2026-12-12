/**
 * @vitest-environment jsdom
 */
import { expect, it, vi } from "vitest";
import { createLocalFileInput, pickLocalSnapshot } from "./localFilePicker";
import { createWebVaultAdapter } from "./vaultSources";

it("reads only the requested snapshot image with FileReader when arrayBuffer is unavailable", async () => {
  const note = new File(["# Note"], "Note.md");
  const image = new File([new Uint8Array([0, 255])], "Chart.gif");
  const rules = new File(["*.jpg"], ".kbignore");
  for (const file of [note, image, rules]) Object.defineProperty(file, "arrayBuffer", { value: undefined });
  const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
    Object.defineProperty(this, "files", { value: [note, image, rules] });
    this.dispatchEvent(new Event("change"));
  });
  const read = vi.spyOn(FileReader.prototype, "readAsArrayBuffer");
  try {
    const adapter = createWebVaultAdapter(window);
    await adapter.openVault();
    expect(read.mock.calls.map(([file]) => file)).toEqual([rules, note]);
    await expect(adapter.readVaultImage("Chart.gif")).resolves.toEqual(new Uint8Array([0, 255]));
    expect(read.mock.calls.map(([file]) => file)).toEqual([rules, note, rules, image]);
  } finally {
    click.mockRestore();
    read.mockRestore();
  }
});

it("can load a native file input via FileReader without File.arrayBuffer() or lossy decoding", async () => {
  const input = createLocalFileInput(window);
  expect(input).toBeInstanceOf(HTMLInputElement);
  if (!input) throw new Error("Missing file input");
  const note = new File(["# Example"], "Example.md", { lastModified: 0 });
  Object.defineProperty(note, "arrayBuffer", { value: undefined });
  const invalid = new File([new Uint8Array([0xff])], "Invalid.md");
  const rules = new File(["skip.md"], ".kbignore");
  Object.defineProperty(input, "files", { value: [note, new File([""], "Secret.md"), new File([""], "skip.md"), invalid, rules] });
  vi.spyOn(input, "click").mockImplementation(() => input.dispatchEvent(new Event("change")));
  const read = vi.spyOn(FileReader.prototype, "readAsArrayBuffer");
  try {
    const result = await pickLocalSnapshot(window, input);
    expect(read.mock.calls.map(([file]) => file)).toEqual([rules, note, invalid]);
    expect(result.files).toMatchObject([{ path: "Example.md", content: "# Example" }]);
    expect(result.safetyManifest.excluded).toContainEqual({ path: "Invalid.md", allowed: false, reason: "unreadable" });
  } finally {
    read.mockRestore();
  }
});
