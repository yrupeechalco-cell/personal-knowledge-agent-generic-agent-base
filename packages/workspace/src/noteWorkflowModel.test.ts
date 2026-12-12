import { describe, expect, it } from "vitest";
import { parseNote } from "@knowledge-agent/core";
import {
  expandTemplate,
  formatDailyPath,
  normalizeNoteWorkflowSettings,
  notesInTemplateFolder,
  stripTemplateFrontmatter
} from "./noteWorkflowModel";

describe("note workflow model", () => {
  it("normalizes safe local template and daily-note settings", () => {
    expect(normalizeNoteWorkflowSettings({
      templatesFolder: "Work\\Templates",
      dailyFolder: "Journal/",
      dailyFormat: "YYYY/MM/DD",
      dailyTemplatePath: "Work/Templates/Daily"
    })).toEqual({
      templatesFolder: "Work/Templates",
      dailyFolder: "Journal",
      dailyFormat: "YYYY-MM-DD",
      dailyTemplatePath: "Work/Templates/Daily.md"
    });
  });

  it("builds a configured daily path and expands template variables", () => {
    const date = new Date(2026, 6, 24, 9, 5);
    const settings = normalizeNoteWorkflowSettings({ dailyFolder: "日记", dailyFormat: "YYYY年MM月DD日" });

    expect(formatDailyPath(settings, date)).toBe("日记/2026年07月24日.md");
    expect(expandTemplate("# {{title}}\n{{date}} {{time}}", "日记/今天.md", date)).toBe("# 今天\n2026-07-24 09:05");
  });

  it("inserts titles literally and expands only tokens from the template", () => {
    const title = "$&-$$-$`-$'-{{date}}-{{TIME}}-{{title}}";
    const template = "{{Title}} / {{DATE}} {{time}} / {{title}} / {{other}}";
    expect(expandTemplate(template, `Notes/${title}.MD`, new Date(2026, 6, 24, 9, 5)))
      .toBe(`${title} / 2026-07-24 09:05 / ${title} / {{other}}`);
  });

  it("accepts empty and padded headers without consuming a later rule", () => {
    expect(stripTemplateFrontmatter("---\n---\n# Intro\n---\nEnd")).toBe("# Intro\n---\nEnd");
    expect(stripTemplateFrontmatter("\uFEFF--- \t\r\n \t\r\n---\t\r\nBody")).toBe("Body");
    expect(stripTemplateFrontmatter("---\r\ntype: demo\r\n---")).toBe("");
    expect(stripTemplateFrontmatter("---\n---")).toBe("");
    expect(stripTemplateFrontmatter(" \r\n\t ")).toBe("");
  });

  it("keeps partial delimiters and unclosed headers intact", () => {
    for (const text of ["---xxx\ntype: demo\n---\nBody", "---\ntype: demo\n---xxx\nBody", "---\ntype: demo"]) {
      expect(stripTemplateFrontmatter(text)).toBe(text);
    }
  });

  it("trims only surrounding blank lines, preserving indentation, hard breaks and line endings", () => {
    const body = "    code\r\n\tmore\r\n\r\nText  ";
    expect(stripTemplateFrontmatter(`\uFEFF---\r\ntype: demo\r\n---\r\n \t\r\n${body}\r\n\t`)).toBe(body);
    expect(stripTemplateFrontmatter(`\uFEFF${body}`)).toBe(body);
  });

  it("lists templates inside the configured folder and strips template metadata", () => {
    const notes = [
      parseNote({ path: "模板/会议.md", content: "---\ntype: template\n---\n# {{title}}" }),
      parseNote({ path: "笔记/会议.md", content: "# Meeting" })
    ];

    expect(notesInTemplateFolder(notes, "模板").map((note) => note.path)).toEqual(["模板/会议.md"]);
    expect(stripTemplateFrontmatter(notes[0].content)).toBe("# {{title}}");
  });
});
