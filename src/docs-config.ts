import { changeTypes, linkKinds } from "./obligation-types.ts";
import type { ChangeType, DocsConfig, LinkKind } from "./obligation-types.ts";

const spacesPerIndent = 2;
const keyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const tokenPattern = /^[A-Za-z0-9_./-]+$/;
const providers = ["vault", "notion"] as const;
const rejectedGlobCharacters = new Set<string>(["?", "[", "]", "{", "}", "\\"]);

type Provider = (typeof providers)[number];

export class DocsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocsConfigError";
  }
}

type YamlMap = {
  readonly kind: "map";
  readonly entries: ReadonlyMap<string, YamlNode>;
};

type YamlList = {
  readonly kind: "list";
  readonly items: readonly string[];
};

type YamlString = {
  readonly kind: "string";
  readonly value: string;
};

type YamlNode = YamlMap | YamlList | YamlString;

type KeyLine = {
  readonly kind: "key";
  readonly line: number;
  readonly indent: number;
  readonly key: string;
  readonly scalar: string | null;
};

type ItemLine = {
  readonly kind: "item";
  readonly line: number;
  readonly indent: number;
  readonly value: string;
};

type LogicalLine = KeyLine | ItemLine;

type MapParsed = {
  readonly node: YamlMap;
  readonly next: number;
};

type NodeParsed = {
  readonly node: YamlNode;
  readonly next: number;
};

export function parseDocsConfig(source: string): DocsConfig {
  const lines = lex(source);
  const first = lines[0];
  if (first === undefined) {
    throw new DocsConfigError("docs config is empty");
  }
  if (first.indent !== 0 || first.kind !== "key") {
    throw new DocsConfigError(`line ${String(first.line)}: docs config must be a map`);
  }
  const parsed = parseMap(lines, 0, 0);
  const extra = lines[parsed.next];
  if (extra !== undefined) {
    throw new DocsConfigError(`line ${String(extra.line)}: unexpected content`);
  }
  return configFromMap(parsed.node);
}

export function matchGlob(pattern: string, path: string): boolean {
  for (const character of pattern) {
    if (rejectedGlobCharacters.has(character)) {
      throw new DocsConfigError(`invalid glob pattern: ${pattern}`);
    }
  }
  return segmentsMatch(pattern.split("/"), path.split("/"));
}

export function pathUnder(root: string, path: string): boolean {
  const prefix = stripTrailingSlashes(root);
  if (prefix.length === 0 || hasDotSegment(prefix) || hasDotSegment(path)) {
    return false;
  }
  const boundary = `${prefix}/`;
  return path.startsWith(boundary) && path.length > boundary.length;
}

function hasDotSegment(path: string): boolean {
  return path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

function configFromMap(root: YamlMap): DocsConfig {
  const top = knownEntries(root, "", ["surfaces", "links"]);
  const surfaces = knownEntries(asMap(top, "surfaces", "surfaces"), "surfaces", [
    "code_comments",
    "technical",
    "business",
  ]);
  const links = knownEntries(asMap(top, "links", "links"), "links", ["explicit"]);
  const codeComments = knownEntries(
    asMap(surfaces, "code_comments", "surfaces.code_comments"),
    "surfaces.code_comments",
    ["include", "require_on"],
  );
  const technical = knownEntries(
    asMap(surfaces, "technical", "surfaces.technical"),
    "surfaces.technical",
    ["roots", "require_on"],
  );
  const business = knownEntries(
    asMap(surfaces, "business", "surfaces.business"),
    "surfaces.business",
    ["provider", "path", "require_on"],
  );

  return {
    surfaces: {
      codeComments: {
        include: nonEmptyList(codeComments, "include", "surfaces.code_comments.include"),
        requireOn: changeTypeList(codeComments, "require_on", "surfaces.code_comments.require_on"),
      },
      technical: {
        roots: nonEmptyList(technical, "roots", "surfaces.technical.roots"),
        requireOn: changeTypeList(technical, "require_on", "surfaces.technical.require_on"),
      },
      business: {
        provider: providerValue(business),
        path: businessPath(business),
        requireOn: changeTypeList(business, "require_on", "surfaces.business.require_on"),
      },
    },
    links: {
      explicit: explicitLinks(links),
    },
  };
}

function knownEntries(
  node: YamlMap,
  label: string,
  keys: readonly string[],
): ReadonlyMap<string, YamlNode> {
  for (const key of node.entries.keys()) {
    if (!keys.includes(key)) {
      throw new DocsConfigError(`unknown key ${qualify(label, key)}`);
    }
  }
  for (const key of keys) {
    if (!node.entries.has(key)) {
      throw new DocsConfigError(`missing key ${qualify(label, key)}`);
    }
  }
  return node.entries;
}

function asMap(entries: ReadonlyMap<string, YamlNode>, key: string, label: string): YamlMap {
  const node = nodeAt(entries, key, label);
  if (node.kind !== "map") {
    throw new DocsConfigError(`${label} must be a map`);
  }
  return node;
}

function nonEmptyList(
  entries: ReadonlyMap<string, YamlNode>,
  key: string,
  label: string,
): readonly string[] {
  const items = stringList(entries, key, label);
  if (items.length === 0 || items.some((item) => item.length === 0)) {
    throw new DocsConfigError(`${label} must be non-empty`);
  }
  return items;
}

function changeTypeList(
  entries: ReadonlyMap<string, YamlNode>,
  key: string,
  label: string,
): readonly ChangeType[] {
  const values: ChangeType[] = [];
  for (const item of stringList(entries, key, label)) {
    if (!isChangeType(item)) {
      throw new DocsConfigError(`${label} has unknown change type ${item}`);
    }
    values.push(item);
  }
  return values;
}

function providerValue(entries: ReadonlyMap<string, YamlNode>): Provider {
  const value = stringValue(entries, "provider", "surfaces.business.provider");
  if (!isProvider(value)) {
    throw new DocsConfigError(`surfaces.business.provider must be ${providers.join(" or ")}`);
  }
  return value;
}

function businessPath(entries: ReadonlyMap<string, YamlNode>): string {
  const value = stringValue(entries, "path", "surfaces.business.path");
  if (value.length === 0) {
    throw new DocsConfigError("surfaces.business.path must be non-empty");
  }
  return value;
}

function explicitLinks(entries: ReadonlyMap<string, YamlNode>): readonly LinkKind[] {
  const seen = new Set<LinkKind>();
  const values: LinkKind[] = [];
  for (const item of stringList(entries, "explicit", "links.explicit")) {
    if (!isLinkKind(item)) {
      throw new DocsConfigError(`links.explicit has unknown link kind ${item}`);
    }
    if (seen.has(item)) {
      throw new DocsConfigError(`links.explicit has duplicate ${item}`);
    }
    seen.add(item);
    values.push(item);
  }
  return values;
}

function stringList(
  entries: ReadonlyMap<string, YamlNode>,
  key: string,
  label: string,
): readonly string[] {
  const node = nodeAt(entries, key, label);
  if (node.kind !== "list") {
    throw new DocsConfigError(`${label} must be a list`);
  }
  return node.items;
}

function stringValue(
  entries: ReadonlyMap<string, YamlNode>,
  key: string,
  label: string,
): string {
  const node = nodeAt(entries, key, label);
  if (node.kind !== "string") {
    throw new DocsConfigError(`${label} must be a string`);
  }
  return node.value;
}

function nodeAt(entries: ReadonlyMap<string, YamlNode>, key: string, label: string): YamlNode {
  const node = entries.get(key);
  if (node === undefined) {
    throw new DocsConfigError(`missing key ${label}`);
  }
  return node;
}

function qualify(label: string, key: string): string {
  if (label.length === 0) {
    return key;
  }
  return `${label}.${key}`;
}

function isChangeType(value: string): value is ChangeType {
  for (const changeType of changeTypes) {
    if (changeType === value) {
      return true;
    }
  }
  return false;
}

function isLinkKind(value: string): value is LinkKind {
  for (const linkKind of linkKinds) {
    if (linkKind === value) {
      return true;
    }
  }
  return false;
}

function isProvider(value: string): value is Provider {
  for (const provider of providers) {
    if (provider === value) {
      return true;
    }
  }
  return false;
}

function lex(source: string): LogicalLine[] {
  const text = source.startsWith("\uFEFF") ? source.slice(1) : source;
  const rawLines = text.split(/\r\n|\n|\r/);
  const lines: LogicalLine[] = [];
  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index];
    if (raw === undefined) {
      continue;
    }
    const line = index + 1;
    if (raw.includes("\t")) {
      throw new DocsConfigError(`line ${String(line)}: tabs are not allowed`);
    }
    const stripped = stripComment(raw).trimEnd();
    if (stripped.trim().length === 0) {
      continue;
    }
    const indent = indentLevel(stripped, line);
    const body = stripped.slice(indent * spacesPerIndent);
    lines.push(parseBody(body, indent, line));
  }
  return lines;
}

function stripComment(line: string): string {
  let inString = false;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === undefined) {
      break;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (character === "\\") {
        escaped = true;
        continue;
      }
      if (character === "\"") {
        inString = false;
      }
      continue;
    }
    if (character === "\"") {
      inString = true;
      continue;
    }
    if (character === "#") {
      return line.slice(0, index);
    }
  }
  return line;
}

function indentLevel(line: string, lineNumber: number): number {
  let spaces = 0;
  while (line[spaces] === " ") {
    spaces += 1;
  }
  if (spaces % spacesPerIndent !== 0) {
    throw new DocsConfigError(
      `line ${String(lineNumber)}: indentation must be two spaces per level`,
    );
  }
  return spaces / spacesPerIndent;
}

function parseBody(body: string, indent: number, line: number): LogicalLine {
  if (body.startsWith("-")) {
    if (!body.startsWith("- ")) {
      throw new DocsConfigError(`line ${String(line)}: expected a list value`);
    }
    const raw = body.slice("- ".length).trim();
    if (raw.length === 0) {
      throw new DocsConfigError(`line ${String(line)}: expected a list value`);
    }
    return { kind: "item", line, indent, value: parseScalar(raw, line) };
  }
  const colon = body.indexOf(":");
  if (colon <= 0) {
    throw new DocsConfigError(`line ${String(line)}: expected a key`);
  }
  const key = body.slice(0, colon);
  if (!keyPattern.test(key)) {
    throw new DocsConfigError(`line ${String(line)}: invalid key`);
  }
  const rawValue = body.slice(colon + 1).trim();
  const scalar = rawValue.length === 0 ? null : parseScalar(rawValue, line);
  return { kind: "key", line, indent, key, scalar };
}

function parseScalar(text: string, line: number): string {
  if (text.startsWith("\"")) {
    return parseQuoted(text, line);
  }
  if (tokenPattern.test(text)) {
    return text;
  }
  throw new DocsConfigError(`line ${String(line)}: invalid value`);
}

function parseQuoted(text: string, line: number): string {
  let value = "";
  let closed = false;
  for (let index = 1; index < text.length; index += 1) {
    const character = text[index];
    if (character === undefined) {
      break;
    }
    if (character === "\\") {
      const escaped = text[index + 1];
      if (escaped !== "\"" && escaped !== "\\") {
        throw new DocsConfigError(`line ${String(line)}: invalid escape`);
      }
      value += escaped;
      index += 1;
      continue;
    }
    if (character === "\"") {
      if (index !== text.length - 1) {
        throw new DocsConfigError(`line ${String(line)}: unexpected trailing content`);
      }
      closed = true;
      break;
    }
    value += character;
  }
  if (!closed) {
    throw new DocsConfigError(`line ${String(line)}: unterminated string`);
  }
  return value;
}

function parseMap(lines: readonly LogicalLine[], start: number, indent: number): MapParsed {
  const entries = new Map<string, YamlNode>();
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined || line.indent < indent) {
      break;
    }
    if (line.indent > indent) {
      throw new DocsConfigError(`line ${String(line.line)}: unexpected indent`);
    }
    if (line.kind !== "key") {
      throw new DocsConfigError(`line ${String(line.line)}: expected a key`);
    }
    if (entries.has(line.key)) {
      throw new DocsConfigError(`line ${String(line.line)}: duplicate key ${line.key}`);
    }
    if (line.scalar !== null) {
      entries.set(line.key, { kind: "string", value: line.scalar });
      index += 1;
      continue;
    }
    const child = parseNested(lines, index + 1, indent + 1, line);
    entries.set(line.key, child.node);
    index = child.next;
  }
  return { node: { kind: "map", entries }, next: index };
}

function parseNested(
  lines: readonly LogicalLine[],
  start: number,
  indent: number,
  parent: KeyLine,
): NodeParsed {
  const line = lines[start];
  if (line === undefined || line.indent < indent) {
    throw new DocsConfigError(`line ${String(parent.line)}: expected a nested value`);
  }
  if (line.indent > indent) {
    throw new DocsConfigError(`line ${String(line.line)}: indentation must increase by one level`);
  }
  if (line.kind === "item") {
    return parseList(lines, start, indent);
  }
  return parseMap(lines, start, indent);
}

function parseList(lines: readonly LogicalLine[], start: number, indent: number): NodeParsed {
  const items: string[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined || line.indent < indent) {
      break;
    }
    if (line.indent > indent) {
      throw new DocsConfigError(`line ${String(line.line)}: unexpected indent`);
    }
    if (line.kind !== "item") {
      throw new DocsConfigError(`line ${String(line.line)}: expected a list item`);
    }
    items.push(line.value);
    index += 1;
  }
  return { node: { kind: "list", items }, next: index };
}

function segmentsMatch(pattern: readonly string[], path: readonly string[]): boolean {
  const memo = new Map<string, boolean>();

  function visit(patternIndex: number, segmentIndex: number): boolean {
    const key = `${String(patternIndex)}:${String(segmentIndex)}`;
    const cached = memo.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const matched = matchAt(patternIndex, segmentIndex);
    memo.set(key, matched);
    return matched;
  }

  function matchAt(patternIndex: number, segmentIndex: number): boolean {
    if (patternIndex === pattern.length) {
      return segmentIndex === path.length;
    }
    const segment = pattern[patternIndex];
    if (segment === undefined) {
      return segmentIndex === path.length;
    }
    if (segment === "**") {
      // A final ** is everything inside the parent, so it needs one segment.
      // ** before another segment matches zero or more segments.
      if (patternIndex === pattern.length - 1) {
        return segmentIndex < path.length;
      }
      for (let next = segmentIndex; next <= path.length; next += 1) {
        if (visit(patternIndex + 1, next)) {
          return true;
        }
      }
      return false;
    }
    const pathSegment = path[segmentIndex];
    if (pathSegment === undefined || !matchSegment(segment, pathSegment)) {
      return false;
    }
    return visit(patternIndex + 1, segmentIndex + 1);
  }

  return visit(0, 0);
}

function matchSegment(pattern: string, segment: string): boolean {
  const memo = new Map<string, boolean>();

  function visit(patternIndex: number, segmentIndex: number): boolean {
    const key = `${String(patternIndex)}:${String(segmentIndex)}`;
    const cached = memo.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const matched = matchAt(patternIndex, segmentIndex);
    memo.set(key, matched);
    return matched;
  }

  function matchAt(patternIndex: number, segmentIndex: number): boolean {
    if (patternIndex === pattern.length) {
      return segmentIndex === segment.length;
    }
    const patternChar = pattern[patternIndex];
    if (patternChar === undefined) {
      return segmentIndex === segment.length;
    }
    if (patternChar === "*") {
      for (let next = segmentIndex; next <= segment.length; next += 1) {
        if (visit(patternIndex + 1, next)) {
          return true;
        }
      }
      return false;
    }
    const segmentChar = segment[segmentIndex];
    if (segmentChar === undefined || patternChar !== segmentChar) {
      return false;
    }
    return visit(patternIndex + 1, segmentIndex + 1);
  }

  return visit(0, 0);
}

function stripTrailingSlashes(root: string): string {
  let end = root.length;
  while (end > 0 && root[end - 1] === "/") {
    end -= 1;
  }
  return root.slice(0, end);
}
