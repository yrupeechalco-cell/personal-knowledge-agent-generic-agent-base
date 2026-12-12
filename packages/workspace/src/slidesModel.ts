import { markdownBody } from "./markdownBody";

export interface MarkdownSlide {
  id: string;
  title: string;
  lines: string[];
}

export function splitMarkdownSlides(content: string): MarkdownSlide[] {
  const slides: MarkdownSlide[] = [];
  let lines: string[] = [];
  let title: string | undefined;
  let fence = "";

  function finishSlide() {
    while (lines.at(-1)?.trim() === "") lines.pop();
    if (!lines.length) return;
    const number = slides.length + 1;
    slides.push({ id: `slide-${number}`, title: title || `Slide ${number}`, lines });
    lines = [];
    title = undefined;
  }

  for (const line of markdownBody(content).split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && /^[ \t]*$/.test(marker[2])) fence = "";
    } else if (marker && (marker[1].startsWith("~") || !marker[2].includes("`"))) {
      fence = marker[1];
    } else if (/^ {0,3}---[ \t]*$/.test(line)) {
      finishSlide();
      continue;
    } else {
      title ??= /^ {0,3}#{1,6}\s+(.*)$/.exec(line)?.[1].replace(/\s+#+\s*$/, "").trim();
    }
    if (lines.length || line.trim()) lines.push(line);
  }
  finishSlide();
  return slides;
}
