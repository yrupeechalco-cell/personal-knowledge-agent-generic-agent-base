// Match core's frontmatter boundaries without parsing or rewriting the body.
export function markdownBody(content: string): string {
  const text = content.replace(/^\uFEFF/, "");
  const opening = /^---[ \t]*\r?\n/.exec(text);
  if (!opening) return text;

  const closing = /^---[ \t]*(?:\r?\n|$)/gm;
  closing.lastIndex = opening[0].length;
  return closing.test(text) ? text.slice(closing.lastIndex) : text;
}
