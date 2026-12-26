import { articleProfileFromNote, formatProfileDate, parseNote } from "@knowledge-agent/core";
import { describe, expect, it } from "vitest";
import { archiveMarkdown, archiveRequest, localPlan, parseArchive, safeFileStem } from "./learningArchive";

const source = {
  title: "课堂观察", text: "周一共有十人到场。\n观察记录未注明班级。",
  url: "https://example.org/private", notice: "Hidden notice"
};
const result = {
  title: "周一出勤", summary: "周一有十人到场。", category: "课堂记录", tags: ["#出勤", "出勤"],
  outline: ["到场人数为十人。", "班级未知。"], quote: "十人到场", question: "应到人数是多少？"
};
const response = JSON.stringify(result);

describe("archiveRequest", () => {
  it.each([true, false])("isolates one untrusted input, English: %s", english => {
    const input = { ...source, path: "local.md", notes: ["Hidden note"] };
    const request = archiveRequest(input, "deepseek-v4-flash", english);
    expect(request.model).toBe("deepseek-v4-flash");
    expect(request.messages).toHaveLength(1);
    expect(request.messages[0].role).toBe("user");
    expect(JSON.parse(request.messages[0].content)).toEqual({ title: input.title, text: input.text });
    expect(request.system).toContain(english ? "verbatim" : "逐字");
    expect(request.system).toContain('"outline":');
    expect(request.tools).toBeUndefined();
    expect(JSON.stringify(request)).not.toMatch(/example\.org|Hidden|local\.md|codex/i);
  });

  it("rejects other providers and oversized input without truncation", () => {
    const text = "x".repeat(24000);
    expect(() => archiveRequest(source, "codex:gpt", true)).toThrow(/DeepSeek/);
    expect(archiveRequest({ ...source, text }, "deepseek-v4-pro", true).messages[0].content).toContain(text);
    expect(() => archiveRequest({ ...source, text: text + " " }, "deepseek-v4-pro", false)).toThrow(/24000/);
  });
});

describe("parseArchive", () => {
  it("constructs sections from plain data, never model Markdown", () => {
    const plan = parseArchive("```json\n" + response + "\n```", source, false);
    expect(plan.tags).toEqual(["出勤"]);
    expect(plan.body).toBe("## 提纲\n\n- 到场人数为十人。\n- 班级未知。\n\n## 原文证据\n\n> 十人到场\n\n## 思考问题\n\n应到人数是多少？");
    const body = parseArchive(JSON.stringify({ ...result, body: "![](https://bad)" }), source, true).body;
    expect(body).toContain("## Outline");
    expect(body).toContain("## Evidence");
    expect(body).toContain("## Question");
    expect(body).not.toContain("bad");
  });

  it("does not infer conclusions from titles or insufficient material", () => {
    for (const text of ["  ", source.title]) {
      const plan = parseArchive(response, { ...source, text }, true);
      expect(plan.title).toBe(source.title);
      expect(plan.summary).toContain("not enough");
      expect(plan.body).not.toContain(result.quote);
    }
    const sparse = JSON.stringify({ ...result, outline: [], quote: "" });
    expect(parseArchive(sparse, source, false).summary).toContain("不足");
  });

  it.each(["课堂观察", "十 人到场", "十一人到场"])("rejects nonliteral evidence %s", quote => {
    expect(() => parseArchive(JSON.stringify({ ...result, quote }), source, true)).toThrow(/quote/);
  });

  it.each([
    { title: "![[private]]" }, { tags: ["[x](javascript:alert(1))"] }, { summary: "https://bad" },
    { category: "a\n---" }, { outline: ["<img src=x>"] }, { question: "![x](//bad)" },
    { tags: [null] }, { outline: "text" }, { quote: "![](https://bad)" },
    { summary: "First. Second." }, { summary: "第一句。第二句。" }
  ])("rejects unsafe or malformed fields %j", fields => {
    const text = source.text + "![](https://bad)";
    expect(() => parseArchive(JSON.stringify({ ...result, ...fields }), { ...source, text }, false)).toThrow();
  });

  it("rejects invalid JSON", () => {
    expect(() => parseArchive("not JSON", source, true)).toThrow(/Invalid/);
  });
});

describe("archiveMarkdown", () => {
  it("round trips the typed profile and leaves edits, inline tags and line endings intact", () => {
    const plan = parseArchive(response, source, true);
    plan.body = "  edited #inline\r\n\r\n---\r\n  ";
    plan.summary = 'Observation: "Monday"\nsource: hidden';
    const content = archiveMarkdown(plan, source, true);
    expect(content.endsWith("# " + plan.title + "\n\n" + plan.body)).toBe(true);
    expect(content).not.toContain(source.text);
    expect(content).not.toContain(source.notice);
    const note = parseNote({ path: "test.md", content });
    expect(note.frontmatter.tags).toEqual(["出勤"]);
    expect(articleProfileFromNote(note)).toMatchObject({
      documentType: "Learning note", summary: plan.summary, category: plan.category,
      source: source.url, created: formatProfileDate(new Date()), keywords: expect.arrayContaining(["出勤", "inline"])
    });
  });

  it("preserves offline text and omits unsafe source metadata", () => {
    const plan = localPlan(source, false);
    expect(plan.body).toBe(source.text);
    expect(plan.summary).toBe("周一共有十人到场。");
    for (const url of ["", "file:///private", "javascript:bad", "https://secret@example.org"]) {
      const content = archiveMarkdown(plan, { ...source, url }, false);
      expect(content.endsWith(source.text)).toBe(true);
      expect(content).toContain("学习笔记");
      expect(content).not.toMatch(/private|javascript|secret/);
    }
  });

  it.each(["![](https://bad)", "![[//bad]]", "<IMG src=//bad>", "![x][id]\n[id]: https://bad", "![id]\n[id]: //bad"])(
    "blocks offline image embeds %s without modifying the draft", text => {
      const plan = localPlan({ ...source, text }, true);
      expect(plan.body).toBe(text);
      expect(() => archiveMarkdown(plan, source, true)).toThrow(/image/);
    }
  );
});

describe("safeFileStem", () => {
  it.each(["...", "  ", "AUX.txt", "con .md", "LPT³", "COM1", "CONOUT$", "../a\\b:?*<>|", "x".repeat(79) + "𠮷"])(
    "returns a portable single name for %s", title => {
      const stem = safeFileStem(title);
      expect(stem.length).toBeGreaterThan(0);
      expect(stem.length).toBeLessThanOrEqual(80);
      expect(stem).not.toMatch(/^(?:aux|con|lpt³|com1|conout\$) *(?:\.|$)|[<>:"/\\|?*\p{Cs}]|^[. ]|[. ]$/iu);
    }
  );
  it("keeps readable multilingual titles", () => {
    expect(safeFileStem("  课堂笔记 2.1  ")).toBe("课堂笔记 2.1");
  });
});
