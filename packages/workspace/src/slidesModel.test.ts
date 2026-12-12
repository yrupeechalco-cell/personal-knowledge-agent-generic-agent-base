import { describe, expect, it } from "vitest";
import { splitMarkdownSlides } from "./slidesModel";

describe("splitMarkdownSlides", () => {
  it("ignores frontmatter and splits on horizontal rules outside code fences", () => {
    const slides = splitMarkdownSlides(
      "---\ntags: [talk]\n---\n# Intro\nHello\n\n---\n\n## Demo\n```md\n---\n```\nDone"
    );
    expect(slides).toHaveLength(2);
    expect(slides[0]).toMatchObject({ id: "slide-1", title: "Intro" });
    expect(slides[1].lines).toContain("---");
  });

  it("returns one slide when no divider exists", () => {
    expect(splitMarkdownSlides("# Only\n\nContent")).toEqual([
      { id: "slide-1", title: "Only", lines: ["# Only", "", "Content"] }
    ]);
  });

  it("strips only the initial header, including an empty one, before splitting slides", () => {
    const body = "# First\r\n---xxx\r\n---\r\n# Last";
    for (const header of ["---\r\n---\r\n", "\uFEFF--- \t\r\n \r\n---\t\r\n", "\uFEFF"]) {
      expect(splitMarkdownSlides(header + body)).toEqual([
        { id: "slide-1", title: "First", lines: ["# First", "---xxx"] },
        { id: "slide-2", title: "Last", lines: ["# Last"] }
      ]);
    }
    expect(splitMarkdownSlides("\uFEFF---\r\ntags: [talk]\r\n--- ")).toEqual([]);
    expect(splitMarkdownSlides("---\n---")).toEqual([]);
    expect(splitMarkdownSlides(" \n\t\n")).toEqual([]);
  });

  it("keeps a fence's type and length until a standalone matching close", () => {
    const lines = [
      "  ````md", "# Example", "~~~", "---", "```", "---", "````js", "---", "   ````` \t",
      "~~~js", "```", "---", "    ~~~", "---", "~~~", "## Real"
    ];
    expect(splitMarkdownSlides([...lines, "  --- \t", "~~~", "# Sample", "---"].join("\r\n"))).toEqual([
      { id: "slide-1", title: "Real", lines },
      { id: "slide-2", title: "Slide 2", lines: ["~~~", "# Sample", "---"] }
    ]);
  });

  it("preserves indented code without interpreting its rules or fence markers", () => {
    const lines = ["    # Example", "    ---", "\t---", "    ```md", "  # Actual  "];
    expect(splitMarkdownSlides([...lines, "---", "End"].join("\n"))).toEqual([
      { id: "slide-1", title: "Actual", lines },
      { id: "slide-2", title: "Slide 2", lines: ["End"] }
    ]);
  });
});
