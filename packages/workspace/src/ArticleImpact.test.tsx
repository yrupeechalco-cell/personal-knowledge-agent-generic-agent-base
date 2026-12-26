/** @vitest-environment jsdom */
import { buildVaultIndex } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArticleImpact, articleImpactRows, citationStats } from "./ArticleImpact";

const index = buildVaultIndex([
  { path: "汽车.md", content: "# 造车\n[[引擎]] [[引擎]] [[汽车]] [[缺失]]\n[[车轮]]" },
  { path: "引擎.md", content: "# 引擎\r\n`[[润滑]]`\r\n降低磨损：[[润滑]]" },
  { path: "车轮.md", content: "[磨损](润滑.md)" },
  { path: "润滑.md", content: "# 材料\n#机械 [[汽车]]" },
  { path: "无关.md", content: "# 旁注\n#机械" }
]);

afterEach(cleanup);
describe("article impact", () => {
  it("ranks distinct citations, excluding loops, missing links and shared tags", () => {
    const stats = citationStats(index);
    expect(stats[0]).toMatchObject({ path: "润滑.md", incoming: 2, outgoing: 1 });
    expect(stats.find((n) => n.path === "汽车.md")).toMatchObject({ incoming: 1, outgoing: 2 });
    expect(stats.at(-1)).toMatchObject({ path: "无关.md", incoming: 0, outgoing: 0 });
  });
  it("traces two hops, retaining both routes and prioritizing direct evidence", () => {
    const rows = articleImpactRows(index, "汽车.md", "out");
    expect(rows.map((r) => r.path)).toEqual(["引擎.md", "车轮.md", "润滑.md"]);
    expect(rows[2].via).toEqual(["引擎.md", "车轮.md"]);
    expect(articleImpactRows(index, "润滑.md", "in").find((r) => r.path === "引擎.md"))
      .toMatchObject({ citations: [{ source: "引擎.md", line: 3, excerpt: "降低磨损：[[润滑]]" }] });
    const direct = buildVaultIndex([...index.notes.slice(1), { path: "汽车.md", content: "[[引擎]] [[润滑]]" }]);
    expect(articleImpactRows(direct, "汽车.md", "out")).toHaveLength(2);
    expect(articleImpactRows(direct, "汽车.md", "out")[1].via).toEqual([]);
  });
  it("opens evidence at the original line, including an indirect route", () => {
    const onCitation = vi.fn();
    render(<ArticleImpact index={index} path="汽车.md" onFocusPath={vi.fn()} onCitation={onCitation} />);
    fireEvent.click(screen.getByRole("button", { name: /引用了什么/ }));
    fireEvent.click(screen.getByText("降低磨损：[[润滑]]"));
    expect(onCitation).toHaveBeenCalledWith("引擎.md", undefined, 3);
    fireEvent.click(screen.getByText(/更多路径/));
    fireEvent.click(screen.getByText("[磨损](润滑.md)"));
    expect(onCitation).toHaveBeenCalledWith("车轮.md", undefined, 1);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "无关" } });
    expect(screen.queryByText("降低磨损：[[润滑]]")).toBeNull();
  });
});
