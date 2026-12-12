import { getNote, type NoteLinkSpan, type ParsedNote, type VaultIndex } from "@knowledge-agent/core";
import { createElement, Fragment, type ReactNode } from "react";
import { VaultImage } from "./VaultImage";
import { INLINE_TOKEN, type PreviewBlock, type PreviewLine } from "./markdownPreview";

export interface InlinePreviewOptions {
  note?: ParsedNote;
  index?: VaultIndex;
  onSelectGraphNode?(path: string, heading?: string): void;
  resolveNote?(target: string): ParsedNote | undefined;
  readVaultImage?(path: string): Promise<Uint8Array>;
  renderCitation?(link: NoteLinkSpan, following: string): ReactNode;
  t?: (source: string, values?: Record<string, string | number>) => string;
  footnotes?: Map<string, string>;
  onToggleTask?(offset: number, checked: boolean): void;
}

export function renderBlocks(blocks: PreviewBlock[], options: InlinePreviewOptions): ReactNode[] {
  const inline = (line: PreviewLine) => renderInlineMarkdownNodes(line, options);
  return blocks.map((block, key) => {
    switch (block.kind) {
      case "paragraph":
        return (
          <p key={key}>
            {block.lines.map((line, i) => (
              <Fragment key={line.start}>
                {i > 0 ? <br /> : null}<span data-source-line={line.number}>{inline(line)}</span>
              </Fragment>
            ))}
          </p>
        );
      case "heading":
        return createElement(
          `h${block.level}`,
          { key, "data-outline-line": block.title.number, "data-source-line": block.title.number },
          inline(block.title)
        );
      case "code":
        return (
          <pre className="markdown-code-block" data-language={block.language} data-source-line={block.line} key={key}>
            <code>{block.text.split("\n").map((text, i) => (
              <Fragment key={i}>
                {i > 0 ? "\n" : null}<span data-source-line={block.line + i + 1}>{text}</span>
              </Fragment>
            ))}</code>
          </pre>
        );
      case "quote":
        return <blockquote key={key}>{renderBlocks(block.blocks, options)}</blockquote>;
      case "list": {
        const List = block.start === undefined ? "ul" : "ol";
        return (
          <List key={key} start={block.start}>
            {block.items.map(({ content, checked, taskOffset, children }) => (
              <li className={checked === undefined ? undefined : "markdown-task"} data-checked={checked} data-source-line={content.number} key={content.start}>
                {checked !== undefined ? (
                  <input
                    aria-label={content.text || options.t?.("待办事项")}
                    checked={checked}
                    disabled={!options.onToggleTask}
                    onChange={(event) => {
                      if (taskOffset !== undefined) options.onToggleTask?.(taskOffset, event.currentTarget.checked);
                    }}
                    type="checkbox"
                  />
                ) : null}
                {inline(content)}
                {renderBlocks(children, options)}
              </li>
            ))}
          </List>
        );
      }
      case "table":
        return (
          <div className="markdown-table-wrapper" key={key}>
            <table>
              <thead>
                <tr data-source-line={block.header[0].number}>
                  {block.header.map((cell, col) => (
                    <th data-align={block.align[col]} key={cell.start} scope="col">{inline(cell)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row) => (
                  <tr data-source-line={row[0].number} key={row[0].start}>
                    {row.map((cell, col) => (
                      <td data-align={block.align[col]} key={cell.start}>{inline(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

function previewLink(link: NoteLinkSpan, options: InlinePreviewOptions): { resolved?: ParsedNote; destination?: string } {
  if (link.unresolved) {
    return link.unresolved === "missing-name" && link.type === "wikilink" ? { destination: link.target } : {};
  }
  if (!link.target) return { resolved: options.note, destination: options.note?.path };
  if (options.index) {
    const resolved = link.resolvedPath ? getNote(options.index, link.resolvedPath) : undefined;
    return { resolved, destination: resolved?.path };
  }
  const resolved = options.resolveNote?.(link.resolvedPath ?? link.target);
  return { resolved, destination: link.resolvedPath ?? resolved?.path ?? link.target };
}

export function renderInlineMarkdownNodes(
  { text, start, links }: PreviewLine,
  options: InlinePreviewOptions
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const link of links) {
    if (link.start < start || link.end > start + text.length) continue;
    const position = link.start - start;
    if (position > cursor) nodes.push(...renderInlineText(text.slice(cursor, position), options, `${start}:${cursor}`));
    if (options.renderCitation) {
      const end = link.end - start;
      nodes.push(<Fragment key={link.start}>{options.renderCitation(link, text.slice(end, end + 40))}</Fragment>);
      cursor = end;
      continue;
    }
    if (link.imagePath && options.readVaultImage) {
      nodes.push(<VaultImage key={link.start + ":" + link.imagePath} path={link.imagePath}
        alias={link.alias} read={options.readVaultImage} />);
      cursor = link.end - start;
      continue;
    }
    const { target, heading, alias } = link;
    const embedded = link.type === "embed";
    const { resolved, destination } = previewLink(link, options);
    const display = alias || target || heading;
    const translate = options.t ?? ((source: string) => source);
    nodes.push(
      <span
        className={`wikilink-with-preview${resolved ? " resolved" : " unresolved"}${embedded ? " embedded" : ""}`}
        key={link.start}
      >
        <button
          disabled={!destination}
          onClick={() => {
            if (!destination) return;
            if (heading) options.onSelectGraphNode?.(destination, heading);
            else options.onSelectGraphNode?.(destination);
          }}
          title={resolved ? resolved.path : translate("未解析：{target}", { target })}
          type="button"
        >
          {embedded ? "↳ " : ""}
          {display}
          {heading && target && link.type !== "markdown" ? ` › ${heading}` : ""}
        </button>
        <span className="wikilink-page-preview" role="tooltip">
          <strong>{resolved?.title ?? display}</strong>
          <small>{resolved?.path ?? (destination ? translate("尚未创建的笔记") : translate("未解析：{target}", { target }))}</small>
          <span className="wikilink-preview-excerpt">
            {resolved ? resolved.excerpt : destination ? translate("点击可创建并打开这篇笔记。") : null}
          </span>
          {resolved?.tags.length ? (
            <span className="wikilink-preview-tags">
              {resolved.tags.slice(0, 4).map((tag) => <em key={tag}>#{tag}</em>)}
            </span>
          ) : null}
        </span>
      </span>
    );
    cursor = link.end - start;
  }
  if (cursor < text.length) nodes.push(...renderInlineText(text.slice(cursor), options, `${start}:${cursor}`));
  return nodes;
}

function renderInlineText(text: string, options: InlinePreviewOptions, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(INLINE_TOKEN)) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const code = match.groups?.code;
    const id = match.groups?.id?.trim();
    if (code !== undefined) {
      nodes.push(<code key={`${keyPrefix}:${match.index}`}>{code}</code>);
    } else if (match.groups?.strong) {
      nodes.push(<strong key={`${keyPrefix}:${match.index}`}>{match.groups.strong}</strong>);
    } else if (match.groups?.strike) {
      nodes.push(<del key={`${keyPrefix}:${match.index}`}>{match.groups.strike}</del>);
    } else if (!id || !options.footnotes?.has(id)) {
      nodes.push(match[0] === "\\|" ? "|" : match[0]);
    } else {
      const safeId = safeFootnoteId(id);
      nodes.push(
        <sup className="footnote-reference" data-footnote-ref={safeId} key={`${keyPrefix}:${match.index}`}>
          <button
            onClick={() => document.getElementById(`footnote-${safeId}`)?.scrollIntoView({ block: "center" })}
            title={options.footnotes.get(id)}
            type="button"
          >
            {id}
          </button>
        </sup>
      );
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

export function safeFootnoteId(id: string): string {
  return encodeURIComponent(id).replace(/%/g, "_");
}
