import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  applyAndWrite,
  asBlockId,
  asLinkId,
  asRevision,
  diffBody,
  DocumentStore,
  InvalidOperation,
  loadVault,
  RevisionConflict,
  syncFile,
  watchVault,
  type Block,
  type Document,
} from "../src/index.ts";

const provenance = {
  agentId: "vault",
  modelId: "filesystem",
  at: "2026-01-01T00:00:00.000Z",
};

const alphaSource = [
  "---",
  'title: "Alpha"',
  "---",
  "<!-- id:a1 -->",
  "Hello",
  "",
].join("\n");

function tempVault(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mad-vault-"));
}

function removeVault(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

function writeAlpha(root: string): string {
  const file = path.join(root, "notes", "alpha.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, alphaSource, "utf8");
  return file;
}

function flat(id: string, text: string, type = "markdown"): Block {
  return { id: asBlockId(id), type, text, children: [] };
}

async function pollDocument(
  store: DocumentStore,
  locator: string,
): Promise<Document | undefined> {
  const deadline = Date.now() + 1000;
  for (;;) {
    const found = store.getByLocator(locator);
    if (found !== undefined) {
      return found;
    }
    if (Date.now() >= deadline) {
      return undefined;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
  }
}

describe("vault", () => {
  test("loadVault seeds notes/alpha.md once at revision 0", () => {
    const root = tempVault();
    try {
      writeAlpha(root);
      fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
      fs.writeFileSync(path.join(root, "node_modules", "pkg", "readme.md"), "skip\n", "utf8");
      fs.mkdirSync(path.join(root, ".git"), { recursive: true });
      fs.writeFileSync(path.join(root, ".git", "config.md"), "skip\n", "utf8");
      fs.mkdirSync(path.join(root, ".mad"), { recursive: true });
      fs.writeFileSync(path.join(root, ".mad", "state.md"), "skip\n", "utf8");
      fs.mkdirSync(path.join(root, "notes", ".mad"), { recursive: true });
      fs.writeFileSync(path.join(root, "notes", ".mad", "secret.md"), "skip\n", "utf8");

      const store = new DocumentStore();
      const loaded = loadVault(root, store);
      assert.equal(loaded.length, 1);
      const document = loaded[0];
      assert.ok(document);
      assert.equal(document.revision, asRevision(0));
      assert.equal(document.locator, "notes/alpha.md");
      assert.equal(document.deleted, false);
      assert.deepEqual(document.properties, { title: "Alpha" });
      assert.equal(document.blocks.length, 1);
      assert.equal(document.blocks[0]?.id, asBlockId("a1"));
      assert.equal(document.blocks[0]?.type, "markdown");
      assert.equal(document.blocks[0]?.text, "Hello");
      assert.equal(store.getByLocator("notes/alpha.md")?.id, document.id);
      assert.equal(store.getByLocator("node_modules/pkg/readme.md"), undefined);
      assert.equal(store.log(document.id).length, 0);
    } finally {
      removeVault(root);
    }
  });

  test("applyAndWrite updates the file and a following sync keeps the revision", () => {
    const root = tempVault();
    try {
      const file = writeAlpha(root);
      const store = new DocumentStore();
      const [created] = loadVault(root, store);
      assert.ok(created);

      const updated = applyAndWrite(root, store, {
        documentId: created.id,
        baseRevision: created.revision,
        provenance,
        operations: [{ type: "update_block", blockId: asBlockId("a1"), text: "Updated" }],
      });
      const disk = fs.readFileSync(file, "utf8");
      assert.match(disk, /<!-- id:a1 -->/);
      assert.match(disk, /Updated/);
      assert.equal(updated.revision, asRevision(1));
      assert.equal(updated.blocks[0]?.id, asBlockId("a1"));
      assert.equal(updated.blocks[0]?.text, "Updated");

      const logLength = store.log(created.id).length;
      const synced = syncFile(root, store, "notes/alpha.md", provenance);
      assert.ok(synced);
      assert.equal(synced.id, created.id);
      assert.equal(synced.revision, asRevision(1));
      assert.equal(synced.blocks[0]?.text, "Updated");
      assert.equal(store.getByLocator("notes/alpha.md")?.revision, asRevision(1));
      assert.equal(store.log(created.id).length, logLength);
    } finally {
      removeVault(root);
    }
  });

  test("syncFile turns a disk edit into one update_block", () => {
    const root = tempVault();
    try {
      const file = writeAlpha(root);
      const store = new DocumentStore();
      const [created] = loadVault(root, store);
      assert.ok(created);

      fs.writeFileSync(file, alphaSource.replace("Hello", "Changed"), "utf8");
      const synced = syncFile(root, store, "notes/alpha.md", provenance);
      assert.ok(synced);
      assert.equal(synced.revision, asRevision(1));
      assert.equal(synced.blocks[0]?.text, "Changed");
      assert.equal(fs.readFileSync(file, "utf8").includes("Changed"), true);

      const records = store.log(created.id);
      assert.equal(records.length, 1);
      const record = records[0];
      assert.ok(record);
      assert.equal(record.kind, "patch");
      if (record.kind !== "patch") {
        return;
      }
      assert.deepEqual(record.operation, {
        type: "update_block",
        blockId: asBlockId("a1"),
        text: "Changed",
      });
    } finally {
      removeVault(root);
    }
  });

  test("syncFile of a deleted file marks the document deleted and frees the locator", () => {
    const root = tempVault();
    try {
      const file = writeAlpha(root);
      const store = new DocumentStore();
      const [created] = loadVault(root, store);
      assert.ok(created);

      fs.rmSync(file);
      const deleted = syncFile(root, store, "notes/alpha.md", provenance);
      assert.ok(deleted);
      assert.equal(deleted.deleted, true);
      assert.equal(deleted.revision, asRevision(1));
      assert.equal(store.getByLocator("notes/alpha.md"), undefined);

      const reused = store.create("notes/alpha.md");
      assert.equal(reused.locator, "notes/alpha.md");
      assert.equal(reused.revision, asRevision(0));
    } finally {
      removeVault(root);
    }
  });

  test("applyAndWrite with a stale revision leaves the file unchanged", () => {
    const root = tempVault();
    try {
      const file = writeAlpha(root);
      const store = new DocumentStore();
      const [created] = loadVault(root, store);
      assert.ok(created);
      const bytes = fs.readFileSync(file);

      assert.throws(
        () =>
          applyAndWrite(root, store, {
            documentId: created.id,
            baseRevision: asRevision(1),
            provenance,
            operations: [{ type: "update_block", blockId: asBlockId("a1"), text: "Nope" }],
          }),
        (error: unknown) => {
          assert.ok(error instanceof RevisionConflict);
          assert.equal(error.documentId, created.id);
          assert.equal(error.expected, asRevision(1));
          assert.equal(error.actual, asRevision(0));
          return true;
        },
      );

      assert.deepEqual(fs.readFileSync(file), bytes);
      const current = store.get(created.id);
      assert.ok(current);
      assert.equal(current.revision, asRevision(0));
      assert.equal(current.blocks[0]?.text, "Hello");
    } finally {
      removeVault(root);
    }
  });

  test("diffBody emits move_block for a swap and delete_link for a removed wikilink", () => {
    const before = {
      properties: {},
      blocks: [flat("a", "Alpha"), flat("b", "Beta")],
      links: [{ id: asLinkId("wiki:a:Page:0:"), kind: "wiki", target: "Page" }],
    };
    const after = {
      properties: {},
      blocks: [flat("b", "Beta"), flat("a", "Alpha")],
      links: [],
    };

    assert.deepEqual(diffBody(before, after), [
      { type: "move_block", blockId: asBlockId("b"), afterId: null },
      { type: "delete_link", linkId: asLinkId("wiki:a:Page:0:") },
    ]);
  });

  test("diffBody orders property edits, flat inserts, and link changes", () => {
    const before = {
      properties: { title: "A", gone: "x", same: true, tags: ["one"] },
      blocks: [flat("a", "One"), flat("b", "Two")],
      links: [
        { id: asLinkId("l1"), kind: "wiki", target: "Page", anchor: "h" },
        { id: asLinkId("l2"), kind: "wiki", target: "Other" },
      ],
    };
    const after = {
      properties: { title: "B", same: true, tags: ["one"], added: 2 },
      blocks: [flat("c", "New"), flat("b", "Two"), flat("a", "One changed", "heading")],
      links: [{ id: asLinkId("l1"), kind: "wiki", target: "Page" }],
    };

    assert.deepEqual(diffBody(before, after), [
      { type: "set_property", key: "gone", value: null },
      { type: "set_property", key: "title", value: "B" },
      { type: "set_property", key: "added", value: 2 },
      { type: "update_block", blockId: asBlockId("a"), text: "One changed", blockType: "heading" },
      { type: "insert_block", block: flat("c", "New") },
      { type: "move_block", blockId: asBlockId("c"), afterId: null },
      { type: "move_block", blockId: asBlockId("b"), afterId: asBlockId("c") },
      { type: "delete_link", linkId: asLinkId("l2") },
      { type: "upsert_link", link: { id: asLinkId("l1"), kind: "wiki", target: "Page" } },
    ]);

    assert.deepEqual(
      diffBody(before, before),
      [],
    );

    const child = flat("child", "Nested");
    assert.throws(
      () =>
        diffBody(
          {
            properties: {},
            blocks: [{ id: asBlockId("a"), type: "markdown", text: "Parent", children: [child] }],
            links: [],
          },
          { properties: {}, blocks: [], links: [] },
        ),
      (error: unknown) => error instanceof InvalidOperation,
    );
  });

  test("watchVault seeds a markdown file created after the watch starts", async () => {
    const root = tempVault();
    const store = new DocumentStore();
    fs.mkdirSync(path.join(root, "notes"), { recursive: true });
    const watcher = watchVault(root, store, provenance);
    try {
      fs.writeFileSync(path.join(root, "notes", "incoming.md"), "Watched\n", "utf8");
      const seeded = await pollDocument(store, "notes/incoming.md");
      assert.ok(seeded);
      assert.equal(seeded.revision, asRevision(0));
      assert.equal(seeded.locator, "notes/incoming.md");
      assert.equal(seeded.blocks[0]?.id, asBlockId("body"));
      assert.equal(seeded.blocks[0]?.text, "Watched");
      assert.equal(store.log(seeded.id).length, 0);
    } finally {
      watcher.close();
      removeVault(root);
    }
  });
});
