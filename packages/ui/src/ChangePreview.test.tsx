/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ChangePreview } from "./ChangePreview";

afterEach(cleanup);

it("separates non-adjacent changes and preserves literal text", () => {
  render(<ChangePreview before={"a\nb\nc\nd"} after={"a\n<before>\nc\n# 新内容"} />);
  const text = document.querySelector("pre")!.textContent;
  expect(text).toContain("第 2 行\n- b\n+ <before>");
  expect(text).toContain("第 4 行\n- d\n+ # 新内容");
  expect(text).not.toContain("- c");
});

it("makes a long line available in full and can collapse it again", () => {
  render(<ChangePreview after={"x".repeat(2401) + "final"} />);
  const pre = document.querySelector("pre")!;
  expect(pre.textContent).not.toContain("final");
  const toggle = screen.getByRole("button");
  fireEvent.click(toggle);
  expect(pre.textContent).toContain("final");
  fireEvent.click(toggle);
  expect(pre.textContent).not.toContain("final");
});

it("bounds work on large replacements and shows the entire text on request", () => {
  render(<ChangePreview before={"removed\n".repeat(900)} after={"added\n".repeat(800) + "last"} />);
  expect(screen.getByText("大段替换，按区段显示")).toBeTruthy();
  fireEvent.click(screen.getByRole("button"));
  const text = document.querySelector("pre")!.textContent!;
  expect(text).toContain("+ last");
  expect(text.match(/- removed/g)).toHaveLength(900);
});

it("distinguishes newline style from removed blank lines", () => {
  const { rerender } = render(<ChangePreview before={"a\r\nb"} after={"a\nb"} />);
  expect(screen.getByText("仅换行格式变化")).toBeTruthy();
  rerender(<ChangePreview before={"a\n\nb"} after={"a\nb"} />);
  expect(document.querySelector("pre")!.textContent).toContain("第 2 行\n- ");
});
