import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { diffBody } from "./diff.ts";
import { InvalidOperation } from "./errors.ts";
import { parseMarkdown, renderMarkdown } from "./markdown.ts";
import type { DocumentStore } from "./store.ts";
import type { Document, Patch, Provenance } from "./types.ts";

const skippedSegments = new Set(["node_modules", ".git", ".mad"]);
const watchDelayMs = 30;

export function loadVault(root: string, store: DocumentStore): Document[] {
  const resolvedRoot = path.resolve(root);
  const files: string[] = [];
  collectMarkdown(resolvedRoot, files);

  const located: { file: string; locator: string }[] = [];
  for (const file of files) {
    const locator = toLocator(resolvedRoot, file);
    assertInside(resolvedRoot, locator);
    located.push({ file, locator });
  }
  located.sort((left, right) =>
    left.locator < right.locator ? -1 : left.locator > right.locator ? 1 : 0,
  );

  const documents: Document[] = [];
  for (const entry of located) {
    const source = readFileSync(entry.file, "utf8");
    documents.push(store.seed(entry.locator, parseMarkdown(source)));
  }
  return documents;
}

export function writeDocument(root: string, document: Document): void {
  if (document.deleted) {
    throw new InvalidOperation("Cannot write a deleted document");
  }
  const rendered = renderMarkdown({
    properties: document.properties,
    blocks: document.blocks,
    links: document.links,
  });
  const target = assertInside(root, document.locator);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, rendered, "utf8");
}

export function applyAndWrite(root: string, store: DocumentStore, patch: Patch): Document {
  const next = store.apply(patch);
  if (next.deleted) {
    rmSync(assertInside(root, next.locator), { force: true });
    return next;
  }
  writeDocument(root, next);
  return next;
}

export function syncFile(
  root: string,
  store: DocumentStore,
  locator: string,
  provenance: Provenance,
): Document | undefined {
  const target = assertInside(root, locator);
  let source: string;
  try {
    source = readFileSync(target, "utf8");
  } catch (error: unknown) {
    if (!isNotFound(error)) {
      throw error;
    }
    const current = store.getByLocator(locator);
    if (current === undefined) {
      return undefined;
    }
    return store.apply({
      documentId: current.id,
      baseRevision: current.revision,
      provenance,
      operations: [{ type: "delete" }],
    });
  }

  const parsed = parseMarkdown(source);
  const current = store.getByLocator(locator);
  if (current === undefined) {
    return store.seed(locator, parsed);
  }

  const operations = diffBody(
    {
      properties: current.properties,
      blocks: current.blocks,
      links: current.links,
    },
    parsed,
  );
  if (operations.length === 0) {
    return current;
  }
  return store.apply({
    documentId: current.id,
    baseRevision: current.revision,
    provenance,
    operations,
  });
}

export function watchVault(
  root: string,
  store: DocumentStore,
  provenance: Provenance,
): { close(): void } {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const flush = (): void => {
    timer = undefined;
    const locators = [...pending];
    pending.clear();
    for (const locator of locators) {
      try {
        syncFile(root, store, locator, provenance);
      } catch {
        // One bad file must not stop the watcher.
      }
    }
  };

  const watcher = watch(root, { recursive: true, encoding: "utf8" }, (_event, filename) => {
    if (closed || filename === null) {
      return;
    }
    const locator = filename.replaceAll("\\", "/");
    if (!locator.endsWith(".md")) {
      return;
    }
    pending.add(locator);
    if (timer !== undefined) {
      return;
    }
    timer = setTimeout(flush, watchDelayMs);
  });
  watcher.on("error", () => {
    // A platform watch error should not take down the process.
  });

  return {
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      watcher.close();
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending.clear();
    },
  };
}

function assertInside(root: string, locator: string): string {
  if (!isSafeLocator(locator)) {
    throw new InvalidOperation("Locator must be a relative path inside the vault");
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, ...locator.split("/"));
  const relative = path.relative(resolvedRoot, resolved);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    relative.startsWith("../") ||
    path.isAbsolute(relative)
  ) {
    throw new InvalidOperation("Locator escapes the vault root");
  }
  return resolved;
}

function isSafeLocator(locator: string): boolean {
  if (locator === "" || locator.startsWith("/") || locator.includes("\\") || locator.includes(":")) {
    return false;
  }
  const segments = locator.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      return false;
    }
  }
  return true;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function collectMarkdown(dir: string, files: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (skippedSegments.has(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectMarkdown(full, files);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(full);
    }
  }
}

function toLocator(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}
