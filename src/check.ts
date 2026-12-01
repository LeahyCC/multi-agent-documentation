import {
  classifyChanges,
  commentMask,
  commentRange,
  diffLines,
  exportsIn,
  fieldAt,
  isCodeSurface,
  normalizeNewlines,
} from "./classify.ts";
import type { ExportSite, LineDiff } from "./classify.ts";
import { matchGlob, pathUnder } from "./docs-config.ts";
import { MarkdownError, parseMarkdown } from "./markdown.ts";
import type {
  ChangeType,
  CheckResult,
  DocsConfig,
  FileChange,
  FileSnapshot,
  Finding,
  LinkKind,
} from "./obligation-types.ts";
import type { PropertyValue } from "./types.ts";

const commentObligationTypes: readonly ChangeType[] = [
  "behavior",
  "policy",
  "decision",
  "user_visible_behavior",
];

const technicalPageTypes: readonly ChangeType[] = [
  "public_contract",
  "schema",
  "behavior",
  "policy",
  "user_visible_behavior",
];

const sampleFence = /^(?:sample:|sample )(\S+)#([A-Za-z0-9._:-]+)$/;

type SeeProperty =
  | { readonly ok: true; readonly targets: readonly string[] }
  | { readonly ok: false; readonly message: string };

type TechnicalPage = {
  readonly path: string;
  readonly changed: boolean;
  readonly seeTargets: readonly string[];
};

export function checkObligations(
  config: DocsConfig,
  before: FileSnapshot,
  after: FileSnapshot,
): CheckResult {
  const findings: Finding[] = [];
  const pages = technicalPages(config, before, after);
  const businessUpdated = businessDocsChanged(config, before, after);
  const adrUpdated = adrWasUpdated(config, before, after);

  for (const change of classifyChanges(config, before, after)) {
    checkCodeComments(config, before, after, change, findings);
    checkTechnical(config, after, change, pages, adrUpdated, findings);
    checkBusiness(config, change, businessUpdated, findings);
  }
  checkLinks(config, after, findings);
  checkSamples(config, after, findings);
  return complete(findings);
}

function checkCodeComments(
  config: DocsConfig,
  before: FileSnapshot,
  after: FileSnapshot,
  change: FileChange,
  findings: Finding[],
): void {
  if (change.status === "deleted" || !isCodeSurface(config, change.path)) {
    return;
  }
  const required = config.surfaces.codeComments.requireOn;
  if (!change.changeTypes.some((type) => required.includes(type))) {
    return;
  }
  const diff = diffLines(before[change.path], after[change.path]);
  if (hasRequiredType(change, required, "public_contract")) {
    checkExportComments(diff, change.path, findings);
  }
  if (hasRequiredType(change, required, "schema")) {
    checkFieldComments(diff, change.path, findings);
  }
  const commentsChanged = commentLineChanged(diff);
  for (const type of commentObligationTypes) {
    if (!hasRequiredType(change, required, type) || commentsChanged) {
      continue;
    }
    addFinding(
      findings,
      "fail",
      "stale_contract",
      change.path,
      `Comment in ${change.path} was not updated for ${type}`,
    );
  }
}

function checkExportComments(diff: LineDiff, path: string, findings: Finding[]): void {
  const beforeSites = exportsIn(diff.beforeLines);
  for (const site of exportsIn(diff.afterLines)) {
    const earlier = beforeSites.filter((candidate) => candidate.name === site.name);
    const changed =
      signatureTouched(site, diff.added) ||
      earlier.some((candidate) => signatureTouched(candidate, diff.removed));
    if (!changed) {
      continue;
    }
    const afterRange = commentRange(diff.afterLines, site.index);
    const beforeRange =
      earlier[0] === undefined ? [] : commentRange(diff.beforeLines, earlier[0].index);
    if (
      afterRange.length === 0 ||
      !rangesDiffer(afterRange, diff.added, beforeRange, diff.removed)
    ) {
      addFinding(findings, "fail", "stale_contract", path, docCommentMessage(site.name));
    }
  }
}

function signatureTouched(site: ExportSite, edits: ReadonlySet<number>): boolean {
  for (let index = site.index; index <= site.end; index += 1) {
    if (edits.has(index)) {
      return true;
    }
  }
  return false;
}

function checkFieldComments(diff: LineDiff, path: string, findings: Finding[]): void {
  for (const index of diff.added) {
    const field = fieldAt(diff.afterLines, index);
    if (field === undefined) {
      continue;
    }
    const afterRange = commentRange(diff.afterLines, index);
    const beforeIndex = findBeforeField(diff, field.name, field.typeName);
    const beforeRange =
      beforeIndex === undefined ? [] : commentRange(diff.beforeLines, beforeIndex);
    if (!rangesDiffer(afterRange, diff.added, beforeRange, diff.removed)) {
      addFinding(
        findings,
        "fail",
        "stale_contract",
        path,
        `Comment for ${field.name} was not updated`,
      );
    }
  }
}

function checkTechnical(
  config: DocsConfig,
  after: FileSnapshot,
  change: FileChange,
  pages: readonly TechnicalPage[],
  adrUpdated: boolean,
  findings: Finding[],
): void {
  if (change.status === "deleted") {
    return;
  }
  const required = config.surfaces.technical.requireOn;
  const needsPage = technicalPageTypes.some((type) => hasRequiredType(change, required, type));
  if (needsPage) {
    const text = after[change.path];
    if (text !== undefined) {
      const status = technicalPageStatus(pages, change.path, codeSeenPages(text));
      if (status === "missing") {
        addFinding(
          findings,
          "fail",
          "stale_contract",
          change.path,
          `No technical page links to ${change.path}`,
        );
      } else if (status === "stale") {
        addFinding(
          findings,
          "fail",
          "stale_contract",
          change.path,
          `Technical page for ${change.path} was not updated`,
        );
      }
    }
  }
  if (hasRequiredType(change, required, "decision") && !adrUpdated) {
    addFinding(
      findings,
      "fail",
      "stale_contract",
      change.path,
      `No ADR was added for ${change.path}`,
    );
  }
}

function checkBusiness(
  config: DocsConfig,
  change: FileChange,
  businessUpdated: boolean,
  findings: Finding[],
): void {
  if (businessUpdated) {
    return;
  }
  for (const type of change.changeTypes) {
    if (!config.surfaces.business.requireOn.includes(type)) {
      continue;
    }
    addFinding(
      findings,
      "warn",
      "business_gap",
      change.path,
      `Business docs were not updated for ${type} in ${change.path}`,
    );
  }
}

function checkLinks(config: DocsConfig, after: FileSnapshot, findings: Finding[]): void {
  if (linkEnabled(config, "doc_comment_see")) {
    for (const path of Object.keys(after)) {
      if (!isCodeSurface(config, path)) {
        continue;
      }
      const text = after[path];
      if (text === undefined) {
        continue;
      }
      for (const target of seeTokens(text)) {
        if (!seeResolves(after, target)) {
          addFinding(findings, "fail", "broken_link", path, `@see ${target} does not resolve`);
        }
      }
    }
  }
  if (linkEnabled(config, "frontmatter_path")) {
    checkSeeProperties(technicalMarkdown(config, after), after, findings);
  }
  if (linkEnabled(config, "page_property")) {
    checkSeeProperties(businessMarkdown(config, after), after, findings);
  }
}

function checkSeeProperties(
  paths: readonly string[],
  after: FileSnapshot,
  findings: Finding[],
): void {
  for (const path of paths) {
    const text = after[path];
    if (text === undefined) {
      continue;
    }
    const see = readSeeProperty(path, normalizeNewlines(text));
    if (!see.ok) {
      addFinding(findings, "fail", "broken_link", path, see.message);
      continue;
    }
    for (const target of see.targets) {
      if (!seeResolves(after, target)) {
        addFinding(findings, "fail", "broken_link", path, `@see ${target} does not resolve`);
      }
    }
  }
}

function checkSamples(config: DocsConfig, after: FileSnapshot, findings: Finding[]): void {
  for (const path of Object.keys(after)) {
    if (!isTechnicalMarkdown(config, path) && !isBusinessMarkdown(config, path)) {
      continue;
    }
    const text = after[path];
    if (text === undefined) {
      continue;
    }
    checkSamplesInFile(path, normalizeNewlines(text), after, findings);
  }
}

function checkSamplesInFile(
  path: string,
  text: string,
  after: FileSnapshot,
  findings: Finding[],
): void {
  const lines = text.split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined || !line.startsWith("```")) {
      index += 1;
      continue;
    }
    const info = line.slice(3);
    const body: string[] = [];
    index += 1;
    while (index < lines.length && lines[index] !== "```") {
      const bodyLine = lines[index];
      if (bodyLine !== undefined) {
        body.push(bodyLine);
      }
      index += 1;
    }
    if (index < lines.length) {
      index += 1;
    }
    const match = sampleFence.exec(info);
    const sourcePath = match?.[1];
    const name = match?.[2];
    if (sourcePath === undefined || name === undefined) {
      continue;
    }
    const source = after[sourcePath];
    if (source === undefined || !sampleBodyEquals(source, name, body.join("\n"))) {
      addFinding(
        findings,
        "fail",
        "sample_mismatch",
        path,
        `Sample ${name} does not match ${sourcePath}`,
      );
    }
  }
}

function technicalPages(
  config: DocsConfig,
  before: FileSnapshot,
  after: FileSnapshot,
): TechnicalPage[] {
  const pages: TechnicalPage[] = [];
  for (const path of technicalMarkdown(config, after)) {
    const text = after[path];
    if (text === undefined) {
      continue;
    }
    const normalized = normalizeNewlines(text);
    const see = readSeeProperty(path, normalized);
    pages.push({
      path,
      changed: fileChanged(before, path, normalized),
      seeTargets: see.ok ? see.targets : [],
    });
  }
  return pages;
}

function technicalPageStatus(
  pages: readonly TechnicalPage[],
  codePath: string,
  seenPages: ReadonlySet<string>,
): "missing" | "stale" | "ok" {
  let covers = false;
  let updated = false;
  for (const page of pages) {
    if (!pageCovers(page, codePath, seenPages)) {
      continue;
    }
    covers = true;
    if (page.changed) {
      updated = true;
    }
  }
  if (!covers) {
    return "missing";
  }
  if (!updated) {
    return "stale";
  }
  return "ok";
}

function pageCovers(page: TechnicalPage, codePath: string, seenPages: ReadonlySet<string>): boolean {
  if (seenPages.has(page.path)) {
    return true;
  }
  for (const target of page.seeTargets) {
    if (pathOf(target) === codePath) {
      return true;
    }
  }
  return false;
}

function businessDocsChanged(config: DocsConfig, before: FileSnapshot, after: FileSnapshot): boolean {
  for (const path of businessMarkdown(config, after)) {
    const text = after[path];
    if (text !== undefined && fileChanged(before, path, text)) {
      return true;
    }
  }
  return false;
}

function adrWasUpdated(config: DocsConfig, before: FileSnapshot, after: FileSnapshot): boolean {
  for (const path of Object.keys(after)) {
    if (!isUnderTechnicalRoot(config, path) || !isAdrPath(path)) {
      continue;
    }
    const text = after[path];
    if (text !== undefined && fileChanged(before, path, text)) {
      return true;
    }
  }
  return false;
}

function readSeeProperty(path: string, text: string): SeeProperty {
  let properties: Readonly<Record<string, PropertyValue>>;
  try {
    properties = parseMarkdown(text).properties;
  } catch (error) {
    if (error instanceof MarkdownError) {
      return { ok: false, message: `Could not parse frontmatter in ${path}` };
    }
    throw error;
  }
  const see = properties["see"];
  if (see === undefined || typeof see === "boolean") {
    return { ok: true, targets: [] };
  }
  if (typeof see === "number") {
    return { ok: false, message: `see in ${path} is not a path` };
  }
  if (typeof see === "string") {
    return { ok: true, targets: [see] };
  }
  const targets: string[] = [];
  for (const item of see) {
    if (typeof item === "string") {
      targets.push(item);
    }
  }
  return { ok: true, targets };
}

function seeResolves(after: FileSnapshot, target: string): boolean {
  const text = after[pathOf(target)];
  if (text === undefined) {
    return false;
  }
  const anchor = anchorOf(target);
  if (anchor === undefined) {
    return true;
  }
  return anchorResolves(normalizeNewlines(text), anchor);
}

function anchorResolves(text: string, anchor: string): boolean {
  if (anchor.length === 0) {
    return false;
  }
  if (text.includes(`<!-- id:${anchor} -->`)) {
    return true;
  }
  for (const line of text.split("\n")) {
    const title = headingTitle(line);
    if (title !== undefined && headingSlug(title) === anchor) {
      return true;
    }
  }
  return false;
}

function headingTitle(line: string): string | undefined {
  const match = /^(#{1,6})\s+(.*)$/.exec(line);
  if (match === null) {
    return undefined;
  }
  return match[2] ?? "";
}

function headingSlug(title: string): string {
  const stripped = title.trim().replace(/\s+#+\s*$/, "");
  return stripped.toLowerCase().replaceAll(" ", "-").replace(/[^a-z0-9-]/g, "");
}

function seeTokens(text: string): string[] {
  const targets: string[] = [];
  for (const match of normalizeNewlines(text).matchAll(/@see\s+(\S+)/g)) {
    const target = match[1];
    if (target !== undefined) {
      targets.push(target);
    }
  }
  return targets;
}

function codeSeenPages(text: string): ReadonlySet<string> {
  const pages = new Set<string>();
  for (const target of seeTokens(text)) {
    pages.add(pathOf(target));
  }
  return pages;
}

function sampleBodyEquals(source: string, name: string, body: string): boolean {
  const lines = normalizeNewlines(source).split("\n");
  const start = lines.indexOf(`// sample:begin ${name}`);
  if (start < 0) {
    return false;
  }
  const endMarker = `// sample:end ${name}`;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index] === endMarker) {
      return lines.slice(start + 1, index).join("\n") === body;
    }
  }
  return false;
}

function commentLineChanged(diff: LineDiff): boolean {
  const beforeComments = commentMask(diff.beforeLines);
  const afterComments = commentMask(diff.afterLines);
  for (const index of diff.removed) {
    if (beforeComments[index] === true) {
      return true;
    }
  }
  for (const index of diff.added) {
    if (afterComments[index] === true) {
      return true;
    }
  }
  return false;
}

function findBeforeField(diff: LineDiff, name: string, typeName: string): number | undefined {
  let fallback: number | undefined;
  for (let index = 0; index < diff.beforeLines.length; index += 1) {
    const field = fieldAt(diff.beforeLines, index);
    if (field === undefined || field.name !== name || field.typeName !== typeName) {
      continue;
    }
    if (diff.removed.has(index)) {
      return index;
    }
    if (fallback === undefined) {
      fallback = index;
    }
  }
  return fallback;
}

function rangesDiffer(
  afterRange: readonly number[],
  added: ReadonlySet<number>,
  beforeRange: readonly number[],
  removed: ReadonlySet<number>,
): boolean {
  for (const index of afterRange) {
    if (added.has(index)) {
      return true;
    }
  }
  for (const index of beforeRange) {
    if (removed.has(index)) {
      return true;
    }
  }
  return false;
}

function hasRequiredType(
  change: FileChange,
  required: readonly ChangeType[],
  type: ChangeType,
): boolean {
  return change.changeTypes.includes(type) && required.includes(type);
}

function linkEnabled(config: DocsConfig, kind: LinkKind): boolean {
  return config.links.explicit.includes(kind);
}

function fileChanged(before: FileSnapshot, path: string, afterText: string): boolean {
  const previous = before[path];
  if (previous === undefined) {
    return true;
  }
  return normalizeNewlines(previous) !== normalizeNewlines(afterText);
}

function technicalMarkdown(config: DocsConfig, after: FileSnapshot): string[] {
  const paths: string[] = [];
  for (const path of Object.keys(after)) {
    if (isTechnicalMarkdown(config, path)) {
      paths.push(path);
    }
  }
  return paths;
}

function businessMarkdown(config: DocsConfig, after: FileSnapshot): string[] {
  const paths: string[] = [];
  for (const path of Object.keys(after)) {
    if (isBusinessMarkdown(config, path)) {
      paths.push(path);
    }
  }
  return paths;
}

function isTechnicalMarkdown(config: DocsConfig, path: string): boolean {
  return path.endsWith(".md") && isUnderTechnicalRoot(config, path);
}

function isBusinessMarkdown(config: DocsConfig, path: string): boolean {
  return path.endsWith(".md") && pathUnder(config.surfaces.business.path, path);
}

function isUnderTechnicalRoot(config: DocsConfig, path: string): boolean {
  for (const root of config.surfaces.technical.roots) {
    if (pathUnder(root, path)) {
      return true;
    }
  }
  return false;
}

function isAdrPath(path: string): boolean {
  return matchGlob("**/adr/**", path) || fileName(path).startsWith("ADR");
}

function fileName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? path : path.slice(slash + 1);
}

function pathOf(target: string): string {
  const hash = target.indexOf("#");
  return hash === -1 ? target : target.slice(0, hash);
}

function anchorOf(target: string): string | undefined {
  const hash = target.indexOf("#");
  if (hash === -1) {
    return undefined;
  }
  return target.slice(hash + 1);
}

function docCommentMessage(name: string): string {
  return `Doc comment for ${name} was not updated`;
}

function addFinding(
  findings: Finding[],
  severity: Finding["severity"],
  code: Finding["code"],
  path: string,
  message: string,
): void {
  findings.push({ severity, code, path, message });
}

function complete(findings: readonly Finding[]): CheckResult {
  const sorted = findings.slice().sort(compareFindings);
  const unique: Finding[] = [];
  for (const item of sorted) {
    const previous = unique[unique.length - 1];
    if (
      previous !== undefined &&
      previous.path === item.path &&
      previous.code === item.code &&
      previous.message === item.message
    ) {
      continue;
    }
    unique.push(item);
  }
  return { ok: unique.every((item) => item.severity !== "fail"), findings: unique };
}

function compareFindings(left: Finding, right: Finding): number {
  return compareText(left.path, right.path)
    || compareText(left.code, right.code)
    || compareText(left.message, right.message);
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
