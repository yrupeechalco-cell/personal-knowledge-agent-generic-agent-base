/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { selectBrowserAgentAttachments } from "./KnowledgeAgentWebApp";

afterEach(() => vi.restoreAllMocks());

function choose(files: File[]) {
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
    Object.defineProperty(this, "files", { value: files });
    this.dispatchEvent(new Event(files.length ? "change" : "cancel"));
  });
}

it("handles cancel without waiting for a focus event", async () => {
  choose([]);
  expect(await selectBrowserAgentAttachments()).toEqual({ attachments: [], issues: [] });
});

it("reads only eligible text, isolates read errors and clips without splitting a code point", async () => {
  const good = new File(["a".repeat(11999) + "𠮷x"], "notes.md");
  const broken = new File(["broken"], "unavailable.md");
  const privateFile = new File(["skip"], "secret.txt");
  const large = new File(["skip"], "large.md");
  const inspect = vi.fn();
  Object.defineProperty(large, "size", { value: 2 * 1024 * 1024 + 1 });
  Object.defineProperty(large, "text", { value: inspect });
  Object.defineProperty(privateFile, "text", { value: inspect });
  Object.defineProperty(broken, "text", { value: async () => { throw new Error("Synthetic failure"); } });
  choose([large, broken, privateFile, good, new File(["skip"], "image.png")]);
  const { attachments, issues } = await selectBrowserAgentAttachments();
  expect(inspect).not.toHaveBeenCalled();
  expect(issues).toHaveLength(4);
  expect(attachments).toHaveLength(1);
  expect(attachments[0].name).toBe("notes.md");
  expect(attachments[0].content).toBe("a".repeat(11999) + "𠮷");
  expect(attachments[0].truncated).toBe(true);
});
