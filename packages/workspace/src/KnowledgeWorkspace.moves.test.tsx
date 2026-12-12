/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSafetyManifest, type NoteFile } from "@knowledge-agent/core";
import { KnowledgeWorkspace, type KnowledgeWorkspaceAdapter, type LoadedVault } from "./KnowledgeWorkspace";

vi.mock("./TagKnowledgeMap", () => ({ TagKnowledgeMap: () => null }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const samples = [
  { path: "Home.md", content: "# Home\n[[Course/Topic#Intro|Read]]" },
  { path: "Course/Topic.md", content: "# Topic\n## Intro" },
  { path: "Course/Week/Title.md", content: "## Nested" },
  { path: "Archive/Index.md", content: "# Index" }
];

function start(files: NoteFile[] = samples) {
  const load = (next: NoteFile[]): LoadedVault => ({
    files: next, sourceName: "Library", sourceKind: "desktop",
    safetyManifest: buildSafetyManifest(next.map((file) => file.path))
  });
  let update!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
  const write = vi.fn(async () => ({ message: "saved" }));
  const move = vi.fn<NonNullable<KnowledgeWorkspaceAdapter["moveNotes"]>>(async (moves, edits = []) => {
    const rows = files.map((file) => {
      const path = moves.find((m) => m.from === file.path)?.to ?? file.path;
      return { path, content: edits.find((edit) => edit.path === path)?.after ?? file.content };
    });
    return { message: "moved", files: rows };
  });
  const adapter: KnowledgeWorkspaceAdapter = {
    canOpenVault: true, loadInitialVault: () => load(files), openVault: vi.fn(),
    moveNotes: move, writeChanges: write,
    watchVault: (notify) => { update = notify; return () => {}; }
  };
  render(<KnowledgeWorkspace adapter={adapter} />);
  return { write, move, refresh: (next: NoteFile[]) => act(() => update(load(next), [])) };
}

async function action(target: string, name: string) {
  fireEvent.contextMenu((await screen.findAllByTitle(target))[0]);
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

describe("moves and linked notes", () => {
  it("reviews linked text and cancels the entire rename without writing", async () => {
    const { write, move } = start();
    vi.spyOn(window, "prompt").mockReturnValue("Course/Plan.md");
    await action("Course/Topic.md", "重命名");
    const dialog = await screen.findByRole("dialog", { name: "检查移动与引用" });
    expect(dialog.textContent).toContain("Home.md");
    expect(dialog.textContent).toContain("[[Course/Plan#Intro|Read]]");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(move).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("protects a concurrent edit from a changed disk snapshot returned by a move", async () => {
    const { move, write } = start();
    let finish!: (result: { message: string; files: NoteFile[] }) => void;
    move.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(await screen.findByTitle("Home.md"));
    fireEvent.keyDown(window, { key: "e", ctrlKey: true });
    vi.spyOn(window, "prompt").mockReturnValue("Archive/Renamed.md");
    await action("Archive/Index.md", "重命名");
    await waitFor(() => expect(move).toHaveBeenCalledOnce());
    const edit = (value: string) => fireEvent.change(screen.getByLabelText("Markdown 编辑器"), { target: { value } });
    edit("unsaved local version");
    await act(async () => finish({ message: "moved", files: [
      { path: "Home.md", content: "external version" }, samples[1], samples[2], { ...samples[3], path: "Archive/Renamed.md" }
    ] }));
    expect((screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement).value).toBe("unsaved local version");
    expect(screen.getByText(/保存冲突/)).toBeTruthy();
    fireEvent.click(screen.getAllByTitle("Course/Topic.md")[0]);
    edit("no conflict");
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write).toHaveBeenCalledWith([{ kind: "modified", path: samples[1].path, before: samples[1].content, after: "no conflict" }]);
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    expect(screen.getByText(/磁盘版本已变化/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "写回本地" }).hasAttribute("disabled")).toBe(true);
  });

  it("keeps folder hierarchy and commits changed references together with the paths", async () => {
    const { move, write } = start();
    await action("Course", "剪切");
    await action("Archive", "粘贴到这里");
    fireEvent.click(await screen.findByRole("button", { name: "移动并更新引用" }));
    await waitFor(() => expect(move).toHaveBeenCalledOnce());
    const [moves, edits] = move.mock.calls[0];
    expect(moves).toEqual(expect.arrayContaining([
      { from: "Course/Topic.md", to: "Archive/Course/Topic.md" },
      { from: "Course/Week/Title.md", to: "Archive/Course/Week/Title.md" }
    ]));
    expect(edits).toEqual([{ path: "Home.md", before: samples[0].content, after: "# Home\n[[Archive/Course/Topic#Intro|Read]]" }]);
    expect(write).not.toHaveBeenCalled();
    expect(await screen.findByTitle("Archive/Course")).toBeTruthy();
  });

  it("invalidates approval when the source has changed in the meantime", async () => {
    const { refresh, move } = start();
    vi.spyOn(window, "prompt").mockReturnValue("Course/Plan.md");
    await action("Course/Topic.md", "重命名");
    const confirm = await screen.findByRole("button", { name: "移动并更新引用" });
    refresh([{ path: "Home.md", content: "changed" }, ...samples.slice(1)]);
    fireEvent.click(confirm);
    await screen.findByText(/文档已变化/);
    expect(move).not.toHaveBeenCalled();
  });

  it("does not flatten a copied folder, move into itself, or accept unsafe paths", async () => {
    const { move } = start();
    await action("Course", "剪切");
    await action("Course/Week", "粘贴到这里");
    expect(move).not.toHaveBeenCalled();
    vi.spyOn(window, "prompt").mockReturnValue("../Secret.md");
    await action("Course/Topic.md", "重命名");
    expect(move).not.toHaveBeenCalled();
    await action("Course", "复制");
    await action("Archive", "粘贴到这里");
    expect(await screen.findByTitle("Archive/Course/Week")).toBeTruthy();
    expect(screen.getByTitle("Course/Week")).toBeTruthy();
  });
});
