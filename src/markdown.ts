import { InvalidOperation } from "./errors.ts";
import { asBlockId, asLinkId, type BlockId, type LinkId } from "./ids.ts";
import type { Block, Link, PropertyValue } from "./types.ts";

export class MarkdownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarkdownError";
  }
}

export type MarkdownDocument = {
  readonly properties: Readonly<Record<string, PropertyValue>>;
  readonly blocks: readonly Block[];
  readonly links: readonly Link[];
};

const RESERVED_PROPERTY_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const BLOCK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const MARKER_LINE = /^<!-- id:([A-Za-z0-9][A-Za-z0-9._:-]*) -->$/;
const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const PROPERTY_LINE = /^([^\s:]+):(.*)$/;
const LIST_ITEM_LINE = /^  - (.*)$/;

type SourceLine = {
  readonly text: string;
  readonly start: number;
  readonly contentEnd: number;
};

type Frontmatter = {
  readonly properties: Record<string, PropertyValue>;
  readonly bodyLine: number;
};

export function parseMarkdown(source: string): MarkdownDocument {
  const lines = linesOf(source);
  const frontmatter = takeFrontmatter(lines);
  const body = parseBody(source, lines, frontmatter.bodyLine);
  return {
    properties: frontmatter.properties,
    blocks: body.blocks,
    links: body.links,
  };
}

export function renderMarkdown(document: MarkdownDocument): string {
  const rendered = `${renderProperties(document.properties)}${renderBlocks(document.blocks)}`;
  return rendered.endsWith("\n") ? rendered : `${rendered}\n`;
}

function linesOf(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  for (let index = 0; index <= source.length; index += 1) {
    if (index !== source.length && source.charAt(index) !== "\n") {
      continue;
    }
    let contentEnd = index;
    if (contentEnd > start && source.charAt(contentEnd - 1) === "\r") {
      contentEnd -= 1;
    }
    lines.push({
      text: source.slice(start, contentEnd),
      start,
      contentEnd,
    });
    start = index + 1;
    if (index === source.length) {
      break;
    }
  }
  return lines;
}

function takeFrontmatter(lines: readonly SourceLine[]): Frontmatter {
  const first = lines[0];
  if (first === undefined || first.text !== "---") {
    return { properties: {}, bodyLine: 0 };
  }
  let close = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.text === "---") {
      close = index;
      break;
    }
  }
  if (close < 0) {
    throw new MarkdownError("Unclosed frontmatter");
  }
  return {
    properties: parseProperties(lines.slice(1, close)),
    bodyLine: close + 1,
  };
}

function parseProperties(lines: readonly SourceLine[]): Record<string, PropertyValue> {
  const properties: Record<string, PropertyValue> = {};
  let listKey: string | undefined;
  let listItems: string[] | undefined;

  const finishList = (): void => {
    if (listKey === undefined || listItems === undefined) {
      return;
    }
    properties[listKey] = listItems;
    listKey = undefined;
    listItems = undefined;
  };

  for (const line of lines) {
    if (line.text.trim() === "") {
      continue;
    }
    const item = LIST_ITEM_LINE.exec(line.text);
    if (item) {
      if (listKey === undefined || listItems === undefined) {
        throw new MarkdownError("List item without a list key");
      }
      const quoted = item[1];
      if (quoted === undefined) {
        throw new MarkdownError("Invalid list item");
      }
      listItems.push(parseQuotedString(quoted.trim()));
      continue;
    }

    finishList();
    const entry = PROPERTY_LINE.exec(line.text);
    if (!entry) {
      throw new MarkdownError(`Invalid frontmatter entry: ${line.text}`);
    }
    const key = entry[1];
    const rest = entry[2];
    if (key === undefined || rest === undefined) {
      throw new MarkdownError(`Invalid frontmatter entry: ${line.text}`);
    }
    assertPropertyKey(key);
    if (Object.hasOwn(properties, key)) {
      throw new MarkdownError(`Duplicate property key: ${key}`);
    }
    if (rest.trim() === "") {
      listKey = key;
      listItems = [];
      continue;
    }
    if (!/^\s/.test(rest)) {
      throw new MarkdownError(`Invalid frontmatter entry: ${line.text}`);
    }
    properties[key] = parseScalar(rest.trim());
  }

  finishList();
  return properties;
}

function parseScalar(value: string): PropertyValue {
  if (value.startsWith('"')) {
    return parseQuotedString(value);
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  if (NUMBER_PATTERN.test(value)) {
    return readNumber(value);
  }
  throw new MarkdownError(`Invalid property value: ${value}`);
}

function parseQuotedString(value: string): string {
  if (!value.startsWith('"')) {
    throw new MarkdownError("Expected a quoted string");
  }
  let result = "";
  let closed = false;
  for (let index = 1; index < value.length; index += 1) {
    const char = value.charAt(index);
    if (char === '"') {
      if (value.slice(index + 1).trim() !== "") {
        throw new MarkdownError("Unexpected characters after a quoted string");
      }
      closed = true;
      break;
    }
    if (char === "\\") {
      const next = value.charAt(index + 1);
      if (next !== "\\" && next !== '"') {
        throw new MarkdownError("Invalid string escape");
      }
      result += next;
      index += 1;
      continue;
    }
    result += char;
  }
  if (!closed) {
    throw new MarkdownError("Unterminated string");
  }
  return result;
}

function readNumber(token: string): number {
  if (!NUMBER_PATTERN.test(token)) {
    throw new MarkdownError(`Invalid number: ${token}`);
  }
  return Number(canonicalNumber(Number(token)));
}

function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new MarkdownError("Number must be finite");
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  const rendered = String(normalized);
  if (!NUMBER_PATTERN.test(rendered)) {
    throw new MarkdownError(`Number cannot be rendered: ${rendered}`);
  }
  return rendered;
}

function parseBody(
  source: string,
  lines: readonly SourceLine[],
  bodyLine: number,
): { blocks: Block[]; links: Link[] } {
  const markers: { line: number; id: string }[] = [];
  for (let index = bodyLine; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) {
      continue;
    }
    const match = MARKER_LINE.exec(line.text);
    if (!match) {
      continue;
    }
    const id = match[1];
    if (id === undefined || !BLOCK_ID_PATTERN.test(id)) {
      throw new MarkdownError("Invalid block id");
    }
    markers.push({ line: index, id });
  }

  if (markers.length === 0) {
    const text = stripOneEdgeNewline(source.slice(bodyStart(lines, bodyLine, source)));
    return {
      blocks: [makeBlock("body", text)],
      links: collectLinks("body", text),
    };
  }

  const first = markers[0];
  if (first === undefined) {
    throw new MarkdownError("Missing block marker");
  }
  const firstLine = lines[first.line];
  if (firstLine === undefined) {
    throw new MarkdownError("Missing block marker");
  }
  const preamble = source.slice(bodyStart(lines, bodyLine, source), firstLine.start);
  if (!/^\s*$/.test(preamble)) {
    throw new MarkdownError("Text before the first block marker");
  }

  const seen = new Set<string>();
  const blocks: Block[] = [];
  const links: Link[] = [];
  for (let index = 0; index < markers.length; index += 1) {
    const marker = markers[index];
    if (marker === undefined) {
      continue;
    }
    if (seen.has(marker.id)) {
      throw new MarkdownError(`Duplicate block id: ${marker.id}`);
    }
    seen.add(marker.id);
    const line = lines[marker.line];
    if (line === undefined) {
      throw new MarkdownError("Missing block marker");
    }
    const next = markers[index + 1];
    const nextLine = next === undefined ? undefined : lines[next.line];
    const sliceEnd = nextLine === undefined ? source.length : nextLine.start;
    const text = stripOneEdgeNewline(source.slice(line.contentEnd, sliceEnd));
    blocks.push(makeBlock(marker.id, text));
    links.push(...collectLinks(marker.id, text));
  }
  return { blocks, links };
}

function bodyStart(lines: readonly SourceLine[], bodyLine: number, source: string): number {
  return lines[bodyLine]?.start ?? source.length;
}

// Marker slices include the newline that ends the marker line and the newline
// written after the text. Removing one from each end restores the block text.
function stripOneEdgeNewline(value: string): string {
  let result = value;
  if (result.startsWith("\r\n")) {
    result = result.slice(2);
  } else if (result.startsWith("\n")) {
    result = result.slice(1);
  }
  if (result.endsWith("\r\n")) {
    result = result.slice(0, -2);
  } else if (result.endsWith("\n")) {
    result = result.slice(0, -1);
  }
  return result;
}

function makeBlock(id: string, text: string): Block {
  return {
    id: brandId(id, asBlockId),
    type: "markdown",
    text,
    children: [],
  };
}

function collectLinks(block: string, text: string): Link[] {
  const links: Link[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/\[\[([^\[\]\n]*)\]\]/g)) {
    const link = wikiLink(block, match[1] ?? "");
    if (seen.has(link.id)) {
      continue;
    }
    seen.add(link.id);
    links.push(link);
  }
  return links;
}

function wikiLinkId(block: string, target: string, anchor: string | undefined): string {
  const flag = anchor === undefined ? "0" : "1";
  const anchorText = anchor ?? "";
  return `wiki:${encodeURIComponent(block)}:${encodeURIComponent(target)}:${flag}:${encodeURIComponent(anchorText)}`;
}

function wikiLink(block: string, inner: string): Link {
  const pipe = inner.indexOf("|");
  const reference = pipe === -1 ? inner : inner.slice(0, pipe);
  const hash = reference.indexOf("#");
  const target = (hash === -1 ? reference : reference.slice(0, hash)).trim();
  if (target === "") {
    throw new MarkdownError("Wikilink target is empty");
  }
  const anchor = hash === -1 ? undefined : reference.slice(hash + 1).trim();
  const id = brandId(wikiLinkId(block, target, anchor), asLinkId);
  if (anchor === undefined) {
    return { id, kind: "wiki", target };
  }
  return { id, kind: "wiki", target, anchor };
}

function renderProperties(properties: Readonly<Record<string, PropertyValue>>): string {
  const keys = Object.keys(properties);
  if (keys.length === 0) {
    return "";
  }
  let rendered = "---\n";
  for (const key of keys) {
    const value = properties[key];
    if (value === undefined) {
      throw new MarkdownError(`Missing property value: ${key}`);
    }
    rendered += renderProperty(key, value);
  }
  rendered += "---\n";
  return rendered;
}

function renderProperty(key: string, value: PropertyValue): string {
  assertRenderableKey(key);
  if (typeof value === "string") {
    return `${key}: ${quoteString(value)}\n`;
  }
  if (typeof value === "number") {
    return `${key}: ${canonicalNumber(value)}\n`;
  }
  if (typeof value === "boolean") {
    return `${key}: ${value ? "true" : "false"}\n`;
  }
  if (!Array.isArray(value)) {
    throw new MarkdownError("Unsupported property value");
  }
  let rendered = `${key}:\n`;
  for (const item of value) {
    if (typeof item !== "string") {
      throw new MarkdownError("List items must be strings");
    }
    rendered += `  - ${quoteString(item)}\n`;
  }
  return rendered;
}

function renderBlocks(blocks: readonly Block[]): string {
  let rendered = "";
  for (const block of blocks) {
    if (block.children.length > 0) {
      throw new MarkdownError("Nested blocks cannot be rendered");
    }
    if (typeof block.text !== "string") {
      throw new MarkdownError("Block text must be a string");
    }
    if (!BLOCK_ID_PATTERN.test(block.id)) {
      throw new MarkdownError("Invalid block id");
    }
    rendered += `<!-- id:${block.id} -->\n${block.text}\n`;
  }
  return rendered;
}

function quoteString(value: string): string {
  if (value.includes("\n") || value.includes("\r")) {
    throw new MarkdownError("Property strings cannot contain line breaks");
  }
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${escaped}"`;
}

function assertPropertyKey(key: string): void {
  if (key.length === 0) {
    throw new MarkdownError("Property key must be non-empty");
  }
  if (RESERVED_PROPERTY_KEYS.has(key)) {
    throw new MarkdownError("Property key is reserved");
  }
}

function assertRenderableKey(key: string): void {
  assertPropertyKey(key);
  if (/\s|:/.test(key)) {
    throw new MarkdownError("Invalid property key");
  }
}

function brandId<T extends string>(value: string, brand: (value: string) => T): T {
  try {
    return brand(value);
  } catch (error) {
    if (error instanceof InvalidOperation) {
      throw new MarkdownError(error.message);
    }
    throw error;
  }
}
