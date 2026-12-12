/**
 * @vitest-environment jsdom
 */
import { expect, it, vi } from "vitest";
import { createLocalFileInput, pickLocalSnapshot } from "./localFilePicker";

it("can load a native file input via FileReader without File.text()", async () => {
  const input = createLocalFileInput(window);
  expect(input).toBeInstanceOf(HTMLInputElement);
  if (!input) throw new Error("Missing file input");
  const note = new File(["# Example"], "Example.md", { lastModified: 0 });
  Object.defineProperty(note, "text", { value: undefined });
  Object.defineProperty(input, "files", { value: [note, new File([""], "Secret.md")] });
  vi.spyOn(input, "click").mockImplementation(() => input.dispatchEvent(new Event("change")));
  const read = vi.spyOn(FileReader.prototype, "readAsText");
  try {
    const result = await pickLocalSnapshot(window, input);
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(note);
    expect(result.files).toMatchObject([{ path: "Example.md", content: "# Example" }]);
  } finally {
    read.mockRestore();
  }
});
