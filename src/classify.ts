import { matchGlob } from "./docs-config.ts";
import { changeTypes } from "./obligation-types.ts";
import type {
  ChangeType,
  DocsConfig,
  FileChange,
  FileSnapshot,
  FileStatus,
} from "./obligation-types.ts";

const exportLine =
  /^\s*export\s+(?:default\s+)?(?:async\s+)?(function\*|function|class|const|let|var|type|interface|enum)\b(?:\s+(\w+))?/;
const methodLine =
  /^\s+(?:(?:public|private|protected|static|async|readonly|get|set|override)\s+)*(\w+)\s*(?:<[^>\n]*>)?\s*\(/;
const methodKeywords = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "function",
]);
const fieldLine = /^\s+(?:readonly\s+)?(\w+)\??\s*:/;
const typeExportLine = /^export\s+(?:interface|type)\s+(\w+)/;

export type LineDiff = {
  readonly beforeLines: readonly string[];
  readonly afterLines: readonly string[];
  readonly added: ReadonlySet<number>;
  readonly removed: ReadonlySet<number>;
};

export type ExportSite = {
  readonly name: string;
  readonly index: number;
  readonly end: number;
};

export type SchemaField = {
  readonly name: string;
  readonly typeName: string;
};

export function classifyChanges(
  config: DocsConfig,
  before: FileSnapshot,
  after: FileSnapshot,
): readonly FileChange[] {
  const changes: FileChange[] = [];
  for (const path of unionPaths(before, after)) {
    const previous = before[path];
    const next = after[path];
    if (previous === undefined && next === undefined) {
      continue;
    }
    if (previous !== undefined && next === undefined) {
      changes.push(toChange(config, path, "deleted", previous, undefined));
      continue;
    }
    if (previous === undefined && next !== undefined) {
      changes.push(toChange(config, path, "added", undefined, next));
      continue;
    }
    if (previous !== undefined && next !== undefined) {
      if (normalizeNewlines(previous) === normalizeNewlines(next)) {
        continue;
      }
      changes.push(toChange(config, path, "modified", previous, next));
    }
  }
  changes.sort((left, right) => compareText(left.path, right.path));
  return changes;
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function diffLines(before: string | undefined, after: string | undefined): LineDiff {
  const beforeLines = before === undefined ? [] : normalizeNewlines(before).split("\n");
  const afterLines = after === undefined ? [] : normalizeNewlines(after).split("\n");
  const { added, removed } = lineChanges(beforeLines, afterLines);
  return { beforeLines, afterLines, added, removed };
}

export function isCodeSurface(config: DocsConfig, path: string): boolean {
  for (const pattern of config.surfaces.codeComments.include) {
    if (matchGlob(pattern, path)) {
      return true;
    }
  }
  return false;
}

export function exportsIn(lines: readonly string[]): readonly ExportSite[] {
  const sites: ExportSite[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) {
      continue;
    }
    const name = exportName(line);
    if (name === undefined) {
      continue;
    }
    const end = signatureEnd(lines, index);
    sites.push({ name, index, end });
    if (/^\s*export\s+(?:default\s+)?class\b/.test(line)) {
      for (const method of classMethods(lines, end)) {
        sites.push(method);
      }
    }
  }
  return sites;
}

export function fieldAt(lines: readonly string[], index: number): SchemaField | undefined {
  const line = lines[index];
  if (line === undefined) {
    return undefined;
  }
  const name = fieldLine.exec(line)?.[1];
  if (name === undefined) {
    return undefined;
  }
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const current = lines[cursor];
    if (current === undefined) {
      continue;
    }
    if (current === "}") {
      return undefined;
    }
    const typeName = typeExportLine.exec(current)?.[1];
    if (typeName !== undefined) {
      return { name, typeName };
    }
  }
  return undefined;
}

export function commentRange(lines: readonly string[], index: number): readonly number[] {
  let cursor = index - 1;
  while (cursor >= 0) {
    const line = lines[cursor];
    if (line === undefined || line.trim() !== "") {
      break;
    }
    cursor -= 1;
  }
  if (cursor < 0) {
    return [];
  }
  const line = lines[cursor];
  if (line === undefined) {
    return [];
  }
  if (line.endsWith("*/")) {
    const end = cursor;
    for (let start = end; start >= 0; start -= 1) {
      const current = lines[start];
      if (current !== undefined && current.includes("/**")) {
        const range: number[] = [];
        for (let at = start; at <= end; at += 1) {
          range.push(at);
        }
        return range;
      }
    }
    return [];
  }
  if (/^\s*\/\//.test(line)) {
    return [cursor];
  }
  return [];
}

export function isDocBlock(lines: readonly string[], range: readonly number[]): boolean {
  const firstIndex = range[0];
  const lastIndex = range[range.length - 1];
  if (firstIndex === undefined || lastIndex === undefined) {
    return false;
  }
  const first = lines[firstIndex];
  const last = lines[lastIndex];
  if (first === undefined || last === undefined) {
    return false;
  }
  return first.includes("/**") && last.endsWith("*/");
}

export function commentMask(lines: readonly string[]): readonly boolean[] {
  const mask: boolean[] = [];
  let inBlock = false;
  for (const line of lines) {
    if (inBlock) {
      mask.push(true);
      if (line.includes("*/")) {
        inBlock = false;
      }
      continue;
    }
    if (/^\s*\/\//.test(line)) {
      mask.push(true);
      continue;
    }
    if (/^\s*\/\*/.test(line)) {
      mask.push(true);
      if (blockRemainsOpen(line)) {
        inBlock = true;
      }
      continue;
    }
    if (/^\s*\*/.test(line)) {
      mask.push(true);
      continue;
    }
    mask.push(false);
  }
  return mask;
}

function toChange(
  config: DocsConfig,
  path: string,
  status: FileStatus,
  beforeText: string | undefined,
  afterText: string | undefined,
): FileChange {
  if (!isCodeSurface(config, path)) {
    return { path, status, changeTypes: [] };
  }
  if (status === "deleted") {
    return { path, status, changeTypes: ["rename_or_delete"] };
  }
  return { path, status, changeTypes: detectChangeTypes(diffLines(beforeText, afterText)) };
}

function detectChangeTypes(diff: LineDiff): readonly ChangeType[] {
  const beforeComments = commentMask(diff.beforeLines);
  const afterComments = commentMask(diff.afterLines);
  const publicContract =
    signatureChanged(exportsIn(diff.afterLines), diff.added) ||
    signatureChanged(exportsIn(diff.beforeLines), diff.removed);
  let schema = false;
  let behavior = false;
  let policy = false;
  let decision = false;
  let userVisible = false;

  for (const index of diff.added) {
    const line = diff.afterLines[index];
    if (line === undefined) {
      continue;
    }
    if (fieldAt(diff.afterLines, index) !== undefined) {
      schema = true;
    }
    if (isBehaviorLine(diff.afterLines, index, afterComments)) {
      behavior = true;
    }
    if (line.includes("@policy")) {
      policy = true;
    }
    if (line.includes("@decision")) {
      decision = true;
    }
    if (line.includes("@user-visible")) {
      userVisible = true;
    }
  }

  for (const index of diff.removed) {
    const line = diff.beforeLines[index];
    if (line === undefined) {
      continue;
    }
    if (isBehaviorLine(diff.beforeLines, index, beforeComments)) {
      behavior = true;
    }
    if (line.includes("@policy")) {
      policy = true;
    }
    if (line.includes("@decision")) {
      decision = true;
    }
    if (line.includes("@user-visible")) {
      userVisible = true;
    }
  }

  const enabled: Record<ChangeType, boolean> = {
    public_contract: publicContract,
    schema,
    behavior,
    policy,
    rename_or_delete: false,
    decision,
    user_visible_behavior: userVisible,
  };
  const types: ChangeType[] = [];
  for (const type of changeTypes) {
    if (enabled[type]) {
      types.push(type);
    }
  }
  return types;
}

function isBehaviorLine(
  lines: readonly string[],
  index: number,
  comments: readonly boolean[],
): boolean {
  const line = lines[index];
  if (line === undefined || line.trim() === "") {
    return false;
  }
  if (comments[index] === true) {
    return false;
  }
  if (exportName(line) !== undefined) {
    return false;
  }
  if (fieldAt(lines, index) !== undefined) {
    return false;
  }
  return true;
}

function signatureChanged(sites: readonly ExportSite[], edits: ReadonlySet<number>): boolean {
  for (const site of sites) {
    for (let index = site.index; index <= site.end; index += 1) {
      if (edits.has(index)) {
        return true;
      }
    }
  }
  return false;
}

function signatureEnd(lines: readonly string[], start: number): number {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote = "";
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    for (let cursor = 0; cursor < line.length; cursor += 1) {
      const char = line[cursor] ?? "";
      if (quote !== "") {
        if (char === "\\") {
          cursor += 1;
          continue;
        }
        if (char === quote) {
          quote = "";
        }
        continue;
      }
      if (char === "/" && line[cursor + 1] === "/") {
        break;
      }
      if (char === "\"" || char === "'" || char === "`") {
        quote = char;
        continue;
      }
      if (char === "(") {
        paren += 1;
      } else if (char === ")") {
        paren = Math.max(0, paren - 1);
      } else if (char === "[") {
        bracket += 1;
      } else if (char === "]") {
        bracket = Math.max(0, bracket - 1);
      } else if (char === "{") {
        if (paren === 0 && brace === 0 && bracket === 0) {
          return index;
        }
        brace += 1;
      } else if (char === "}") {
        brace = Math.max(0, brace - 1);
      } else if ((char === ";" || char === "=") && paren === 0 && brace === 0 && bracket === 0) {
        return index;
      }
    }
    if (paren === 0 && brace === 0 && bracket === 0 && quote === "") {
      return index;
    }
  }
  return lines.length - 1;
}

function classMethods(lines: readonly string[], braceLine: number): readonly ExportSite[] {
  const sites: ExportSite[] = [];
  let depth = 1;
  for (let index = braceLine + 1; index < lines.length && depth > 0; index += 1) {
    const line = lines[index] ?? "";
    if (depth === 1) {
      const name = methodName(line);
      if (name !== undefined) {
        sites.push({ name, index, end: index });
      }
    }
    depth += braceDelta(line);
  }
  return sites;
}

function methodName(line: string): string | undefined {
  const name = methodLine.exec(line)?.[1];
  if (name === undefined || methodKeywords.has(name)) {
    return undefined;
  }
  return name;
}

function braceDelta(line: string): number {
  let delta = 0;
  let quote = "";
  for (let cursor = 0; cursor < line.length; cursor += 1) {
    const char = line[cursor] ?? "";
    if (quote !== "") {
      if (char === "\\") {
        cursor += 1;
        continue;
      }
      if (char === quote) {
        quote = "";
      }
      continue;
    }
    if (char === "/" && line[cursor + 1] === "/") {
      break;
    }
    if (char === "\"" || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") {
      delta += 1;
    } else if (char === "}") {
      delta -= 1;
    }
  }
  return delta;
}

function exportName(line: string): string | undefined {
  const match = exportLine.exec(line);
  if (match === null) {
    return undefined;
  }
  return match[2] ?? "default";
}

function blockRemainsOpen(line: string): boolean {
  const openAt = line.indexOf("/*");
  if (openAt < 0) {
    return false;
  }
  return line.indexOf("*/", openAt + 2) < 0;
}

function unionPaths(before: FileSnapshot, after: FileSnapshot): string[] {
  const paths = new Set<string>();
  for (const path of Object.keys(before)) {
    paths.add(path);
  }
  for (const path of Object.keys(after)) {
    paths.add(path);
  }
  return [...paths];
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

// Matching equal lines is always part of some longest common subsequence, so
// identical neighbors stay paired in order. Ties drop the before line.
function lineChanges(
  beforeLines: readonly string[],
  afterLines: readonly string[],
): { readonly added: ReadonlySet<number>; readonly removed: ReadonlySet<number> } {
  const rowCount = beforeLines.length + 1;
  const columnCount = afterLines.length + 1;
  const scores = new Array<number>(rowCount * columnCount).fill(0);
  const scoreAt = (row: number, column: number): number => scores[row * columnCount + column] ?? 0;
  const setScore = (row: number, column: number, score: number): void => {
    scores[row * columnCount + column] = score;
  };

  for (let row = beforeLines.length - 1; row >= 0; row -= 1) {
    for (let column = afterLines.length - 1; column >= 0; column -= 1) {
      const beforeLine = beforeLines[row];
      const afterLine = afterLines[column];
      if (beforeLine !== undefined && beforeLine === afterLine) {
        setScore(row, column, scoreAt(row + 1, column + 1) + 1);
      } else {
        setScore(row, column, Math.max(scoreAt(row + 1, column), scoreAt(row, column + 1)));
      }
    }
  }

  const added = new Set<number>();
  const removed = new Set<number>();
  let row = 0;
  let column = 0;
  while (row < beforeLines.length && column < afterLines.length) {
    const beforeLine = beforeLines[row];
    const afterLine = afterLines[column];
    if (beforeLine !== undefined && beforeLine === afterLine) {
      row += 1;
      column += 1;
      continue;
    }
    if (scoreAt(row + 1, column) >= scoreAt(row, column + 1)) {
      removed.add(row);
      row += 1;
    } else {
      added.add(column);
      column += 1;
    }
  }
  while (row < beforeLines.length) {
    removed.add(row);
    row += 1;
  }
  while (column < afterLines.length) {
    added.add(column);
    column += 1;
  }
  return { added, removed };
}
