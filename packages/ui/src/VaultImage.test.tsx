/**
 * @vitest-environment jsdom
 */
import { buildVaultIndex, getNote } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoteEditor } from "./NoteEditor";

const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="), c => c.charCodeAt(0));
const create = vi.fn(() => "blob:test");
const revoke = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reader(readVaultImage?: (path: string) => Promise<Uint8Array>, path = "Lab/A.md") {
  const index = buildVaultIndex([
    { path, content: [
      "# Demo", "![推导图](../图示/图%201.png) ![[图示/图 1.png|320]]",
      "![外部](https://example.invalid/track.gif) ![[../../outside.jpg]]",
      "!" + "[拒绝](data:image/png;base64,AA==)", "\x60![[code.png]]\x60", "图片后 [[Topic]]"
    ].join("\r\n") },
    { path: "Topic.md", content: "Topic" }
  ]);
  return <NoteEditor mode="preview" note={getNote(index, path)} index={index} readOnly
    onChange={vi.fn()} onModeChange={vi.fn()} readVaultImage={readVaultImage} />;
}

describe("pictures in local notes", () => {
  it("requires a click, passes only a scoped path, and releases decoded previews on collapse and unmount", async () => {
    const read = vi.fn(async () => png);
    const view = render(reader(read));
    const pictures = screen.getAllByRole("button", { name: /查看图片/ });
    expect(pictures).toHaveLength(2);
    expect(read).not.toHaveBeenCalled();
    expect(document.images).toHaveLength(0);
    fireEvent.click(pictures[0]);
    const img = await screen.findByAltText("推导图");
    expect(read).toHaveBeenCalledExactlyOnceWith("图示/图 1.png");
    expect(img.getAttribute("src")).toBe("blob:test");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: "image/png", size: png.length }));
    fireEvent.click(pictures[0]);
    expect(document.images).toHaveLength(0);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:test");
    fireEvent.click(pictures[1]);
    const resized = await screen.findByAltText("图 1.png");
    expect(resized.getAttribute("width")).toBe("320");
    view.unmount();
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("does not attach a reader to public notes, leak filesystem errors or create URLs for invalid images", async () => {
    const view = render(reader());
    expect(screen.queryByRole("button", { name: /查看图片/ })).toBeNull();
    const read = vi.fn().mockRejectedValueOnce(new Error("unrelated/private/path")).mockResolvedValueOnce(new Uint8Array([60, 62]));
    view.rerender(reader(read));
    const button = screen.getAllByRole("button", { name: /查看图片/ })[0];
    fireEvent.click(button);
    expect((await screen.findByRole("status")).textContent).not.toContain("private");
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/格式/));
    expect(create).not.toHaveBeenCalled();
  });

  it("drops a delayed response when the user opens another note", async () => {
    let finish!: (bytes: Uint8Array) => void;
    const read = vi.fn(() => new Promise<Uint8Array>(resolve => { finish = resolve; }));
    const view = render(reader(read));
    fireEvent.click(screen.getAllByRole("button", { name: /查看图片/ })[0]);
    view.rerender(reader(read, "Other/B.md"));
    finish(png);
    await Promise.resolve();
    expect(create).not.toHaveBeenCalled();
    expect(document.images).toHaveLength(0);
  });
});
