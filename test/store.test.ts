import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  asBlockId,
  asDocumentId,
  asLinkId,
  asRevision,
  DocumentDeleted,
  DocumentStore,
  InvalidOperation,
  LocatorTaken,
  RevisionConflict,
  type Block,
  type DocumentId,
  type Operation,
  type Patch,
  type Revision,
} from "../src/index.ts";

const provenance = {
  agentId: "agent",
  modelId: "model",
  at: "2026-01-01T00:00:00.000Z",
};

function block(
  id: string,
  type: string,
  text: string,
  children: readonly Block[] = [],
): Block {
  return {
    id: asBlockId(id),
    type,
    text,
    children,
  };
}

function makePatch(
  documentId: DocumentId,
  baseRevision: Revision,
  operations: readonly Operation[],
): Patch {
  return { documentId, baseRevision, provenance, operations };
}

function expectThrow<T extends Error>(
  run: () => unknown,
  isType: (error: unknown) => error is T,
  check?: (error: T) => void,
): void {
  assert.throws(run, (error: unknown) => {
    if (!isType(error)) {
      const name = error instanceof Error ? error.name : typeof error;
      assert.fail(`unexpected ${name}`);
    }
    check?.(error);
    return true;
  });
}

function stored(store: DocumentStore, id: DocumentId) {
  const document = store.get(id);
  assert.ok(document);
  return document;
}

describe("DocumentStore", () => {
  test("create returns revision 0 and rejects a taken or empty locator", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");

    assert.equal(created.locator, "docs/alpha.md");
    assert.equal(created.revision, asRevision(0));
    assert.equal(created.deleted, false);
    assert.notEqual(created.id, "");
    assert.deepEqual(created.blocks, []);
    assert.deepEqual(created.links, []);
    assert.deepEqual(created.properties, {});
    assert.deepEqual(store.get(created.id), created);
    assert.deepEqual(store.getByLocator("docs/alpha.md"), created);

    expectThrow(
      () => store.create("docs/alpha.md"),
      (error: unknown): error is LocatorTaken => error instanceof LocatorTaken,
      (error) => {
        assert.equal(error.locator, "docs/alpha.md");
      },
    );
    assert.deepEqual(store.getByLocator("docs/alpha.md"), created);

    expectThrow(
      () => store.create(""),
      (error: unknown): error is InvalidOperation =>
        error instanceof InvalidOperation,
    );
    assert.deepEqual(store.getByLocator("docs/alpha.md"), created);
  });

  test("apply appends a block and rejects a stale revision", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const updated = store.apply(
      makePatch(created.id, asRevision(0), [
        { type: "insert_block", block: block("a", "paragraph", "Alpha") },
      ]),
    );

    assert.equal(updated.revision, asRevision(1));
    assert.deepEqual(updated.blocks, [block("a", "paragraph", "Alpha")]);

    expectThrow(
      () =>
        store.apply(
          makePatch(created.id, asRevision(0), [
            { type: "insert_block", block: block("b", "paragraph", "Beta") },
          ]),
        ),
      (error: unknown): error is RevisionConflict =>
        error instanceof RevisionConflict,
      (error) => {
        assert.equal(error.documentId, created.id);
        assert.equal(error.expected, asRevision(0));
        assert.equal(error.actual, asRevision(1));
      },
    );

    const current = stored(store, created.id);
    assert.equal(current.revision, asRevision(1));
    assert.deepEqual(current.blocks, [block("a", "paragraph", "Alpha")]);

    const records = store.log(created.id);
    assert.equal(records.length, 1);
    const record = records[0];
    assert.ok(record);
    if (record.kind !== "patch") {
      assert.fail("expected a patch log record");
    }
    assert.equal(record.documentId, created.id);
    assert.equal(record.revision, asRevision(1));
    assert.deepEqual(record.provenance, provenance);
    assert.deepEqual(record.operation, {
      type: "insert_block",
      block: block("a", "paragraph", "Alpha"),
    });
  });

  test("apply is atomic when a later operation is invalid", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");

    expectThrow(
      () =>
        store.apply(
          makePatch(created.id, asRevision(0), [
            { type: "insert_block", block: block("a", "paragraph", "Alpha") },
            {
              type: "update_block",
              blockId: asBlockId("missing"),
              text: "nope",
            },
          ]),
        ),
      (error: unknown): error is InvalidOperation =>
        error instanceof InvalidOperation,
    );

    const current = stored(store, created.id);
    assert.equal(current.revision, asRevision(0));
    assert.deepEqual(current.blocks, []);
    assert.deepEqual(store.log(created.id), []);
  });

  test("inserts, updates text and type, and moves blocks", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const edited = store.apply(
      makePatch(created.id, asRevision(0), [
        { type: "insert_block", block: block("a", "paragraph", "Alpha") },
        {
          type: "insert_block",
          block: block("b", "paragraph", "Beta"),
          afterId: asBlockId("a"),
        },
        {
          type: "insert_block",
          block: block("e", "paragraph", "Epsilon"),
          afterId: asBlockId("a"),
        },
        {
          type: "insert_block",
          block: block("c", "paragraph", "Child", [
            block("d", "paragraph", "Descendant"),
          ]),
          parentId: asBlockId("a"),
        },
        {
          type: "update_block",
          blockId: asBlockId("c"),
          text: "Child updated",
          blockType: "heading",
        },
      ]),
    );

    assert.equal(edited.revision, asRevision(1));
    assert.deepEqual(edited.blocks, [
      block("a", "paragraph", "Alpha", [
        block("c", "heading", "Child updated", [
          block("d", "paragraph", "Descendant"),
        ]),
      ]),
      block("e", "paragraph", "Epsilon"),
      block("b", "paragraph", "Beta"),
    ]);

    const moved = store.apply(
      makePatch(created.id, edited.revision, [
        {
          type: "move_block",
          blockId: asBlockId("b"),
          afterId: null,
        },
      ]),
    );
    const atRootStart = [
      block("b", "paragraph", "Beta"),
      block("a", "paragraph", "Alpha", [
        block("c", "heading", "Child updated", [
          block("d", "paragraph", "Descendant"),
        ]),
      ]),
      block("e", "paragraph", "Epsilon"),
    ];
    assert.equal(moved.revision, asRevision(2));
    assert.deepEqual(moved.blocks, atRootStart);

    expectThrow(
      () =>
        store.apply(
          makePatch(created.id, moved.revision, [
            {
              type: "move_block",
              blockId: asBlockId("a"),
              parentId: asBlockId("d"),
            },
          ]),
        ),
      (error: unknown): error is InvalidOperation =>
        error instanceof InvalidOperation,
    );

    const current = stored(store, created.id);
    assert.equal(current.revision, asRevision(2));
    assert.deepEqual(current.blocks, atRootStart);
  });

  test("set_property sets a value and null removes the key", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const withProperties = store.apply(
      makePatch(created.id, asRevision(0), [
        { type: "set_property", key: "title", value: "Notes" },
        { type: "set_property", key: "tags", value: ["phase-1"] },
      ]),
    );

    assert.equal(withProperties.revision, asRevision(1));
    assert.equal(withProperties.properties["title"], "Notes");
    assert.deepEqual(withProperties.properties["tags"], ["phase-1"]);

    const removed = store.apply(
      makePatch(created.id, withProperties.revision, [
        { type: "set_property", key: "title", value: null },
      ]),
    );
    assert.equal(removed.properties["title"], undefined);
    assert.deepEqual(removed.properties["tags"], ["phase-1"]);
    assert.deepEqual(stored(store, created.id).properties, removed.properties);
  });

  test("upsert_link inserts and replaces the same link in place", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const inserted = store.apply(
      makePatch(created.id, asRevision(0), [
        {
          type: "upsert_link",
          link: { id: asLinkId("see"), kind: "see", target: "old.md" },
        },
        {
          type: "upsert_link",
          link: { id: asLinkId("ref"), kind: "ref", target: "other.md" },
        },
      ]),
    );

    assert.deepEqual(inserted.links, [
      { id: asLinkId("see"), kind: "see", target: "old.md" },
      { id: asLinkId("ref"), kind: "ref", target: "other.md" },
    ]);

    const replaced = store.apply(
      makePatch(created.id, inserted.revision, [
        {
          type: "upsert_link",
          link: {
            id: asLinkId("see"),
            kind: "mention",
            target: "new.md",
            anchor: "top",
          },
        },
      ]),
    );

    assert.equal(replaced.links.length, 2);
    assert.deepEqual(replaced.links[0], {
      id: asLinkId("see"),
      kind: "mention",
      target: "new.md",
      anchor: "top",
    });
    assert.deepEqual(replaced.links[1], {
      id: asLinkId("ref"),
      kind: "ref",
      target: "other.md",
    });
    assert.deepEqual(stored(store, created.id).links, replaced.links);
  });

  test("delete frees the locator and rejects a later apply", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const deleted = store.apply(
      makePatch(created.id, asRevision(0), [{ type: "delete" }]),
    );

    assert.equal(deleted.deleted, true);
    assert.equal(deleted.revision, asRevision(1));
    assert.equal(store.getByLocator("docs/alpha.md"), undefined);
    assert.deepEqual(stored(store, created.id), deleted);

    const reused = store.create("docs/alpha.md");
    assert.notEqual(reused.id, created.id);
    assert.equal(reused.deleted, false);
    assert.equal(reused.revision, asRevision(0));
    assert.equal(store.getByLocator("docs/alpha.md")?.id, reused.id);
    assert.equal(stored(store, created.id).deleted, true);

    expectThrow(
      () =>
        store.apply(
          makePatch(created.id, deleted.revision, [
            { type: "insert_block", block: block("a", "paragraph", "Nope") },
          ]),
        ),
      (error: unknown): error is DocumentDeleted =>
        error instanceof DocumentDeleted,
      (error) => {
        assert.equal(error.documentId, created.id);
      },
    );

    assert.equal(stored(store, created.id).deleted, true);
    assert.equal(store.getByLocator("docs/alpha.md")?.id, reused.id);
  });

  test("relocate updates the locator and rejects conflicts", () => {
    const store = new DocumentStore();
    const created = store.create("docs/old.md");
    const moved = store.relocate(
      created.id,
      "docs/new.md",
      asRevision(0),
      provenance,
    );

    assert.equal(moved.revision, asRevision(1));
    assert.equal(moved.locator, "docs/new.md");
    assert.equal(store.getByLocator("docs/old.md"), undefined);
    assert.equal(store.getByLocator("docs/new.md")?.id, created.id);
    assert.deepEqual(stored(store, created.id), moved);

    const other = store.create("docs/taken.md");
    expectThrow(
      () =>
        store.relocate(created.id, "docs/taken.md", moved.revision, provenance),
      (error: unknown): error is LocatorTaken => error instanceof LocatorTaken,
      (error) => {
        assert.equal(error.locator, "docs/taken.md");
      },
    );

    const afterTaken = stored(store, created.id);
    assert.equal(afterTaken.locator, "docs/new.md");
    assert.equal(afterTaken.revision, asRevision(1));
    assert.equal(store.getByLocator("docs/new.md")?.id, created.id);
    assert.equal(store.getByLocator("docs/taken.md")?.id, other.id);
    assert.equal(stored(store, other.id).revision, asRevision(0));

    expectThrow(
      () =>
        store.relocate(
          created.id,
          "docs/elsewhere.md",
          asRevision(0),
          provenance,
        ),
      (error: unknown): error is RevisionConflict =>
        error instanceof RevisionConflict,
      (error) => {
        assert.equal(error.documentId, created.id);
        assert.equal(error.expected, asRevision(0));
        assert.equal(error.actual, asRevision(1));
      },
    );

    const afterStale = stored(store, created.id);
    assert.equal(afterStale.locator, "docs/new.md");
    assert.equal(afterStale.revision, asRevision(1));
    assert.equal(store.getByLocator("docs/new.md")?.id, created.id);
    assert.equal(store.getByLocator("docs/elsewhere.md"), undefined);
  });

  test("mutating a returned document does not change a later get", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const returned = store.apply(
      makePatch(created.id, asRevision(0), [
        { type: "insert_block", block: block("a", "paragraph", "original") },
      ]),
    );
    const existing = returned.blocks[0];
    assert.ok(existing);

    Object.assign(existing, { text: "tampered" });
    // Returned blocks are typed readonly. Push on the copy the store handed back.
    (returned.blocks as Block[]).push(block("extra", "paragraph", "extra"));

    assert.equal(existing.text, "tampered");
    assert.equal(returned.blocks.length, 2);

    const later = stored(store, created.id);
    assert.equal(later.blocks.length, 1);
    assert.equal(later.blocks[0]?.text, "original");
    assert.deepEqual(later.blocks, [block("a", "paragraph", "original")]);
  });

  test("log with no argument returns records for two documents in call order", () => {
    const store = new DocumentStore();
    const first = store.create("docs/one.md");
    const second = store.create("docs/two.md");

    store.apply(
      makePatch(first.id, asRevision(0), [
        { type: "insert_block", block: block("a", "paragraph", "One") },
      ]),
    );
    store.apply(
      makePatch(second.id, asRevision(0), [
        { type: "insert_block", block: block("b", "paragraph", "Two") },
      ]),
    );

    const records = store.log();
    assert.deepEqual(
      records.map((record) => record.documentId),
      [first.id, second.id],
    );
    assert.deepEqual(
      records.map((record) => record.kind),
      ["patch", "patch"],
    );
    assert.deepEqual(store.log(asDocumentId("missing-document")), []);
  });

  test("delete must be the only operation in a patch", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");

    expectThrow(
      () =>
        store.apply(
          makePatch(created.id, asRevision(0), [
            { type: "insert_block", block: block("a", "paragraph", "Alpha") },
            { type: "delete" },
          ]),
        ),
      (error: unknown): error is InvalidOperation =>
        error instanceof InvalidOperation,
    );

    const current = stored(store, created.id);
    assert.equal(current.deleted, false);
    assert.equal(current.revision, asRevision(0));
    assert.deepEqual(current.blocks, []);
    assert.equal(store.getByLocator("docs/alpha.md")?.id, created.id);
    assert.deepEqual(store.log(created.id), []);
  });

  test("a non-cloneable operation does not publish", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const operation = {
      type: "insert_block" as const,
      block: block("a", "paragraph", "Alpha"),
      extra() {
        return 1;
      },
    };

    expectThrow(
      () => store.apply(makePatch(created.id, asRevision(0), [operation])),
      (error: unknown): error is InvalidOperation => error instanceof InvalidOperation,
    );

    const current = stored(store, created.id);
    assert.equal(current.revision, asRevision(0));
    assert.deepEqual(current.blocks, []);
    assert.deepEqual(store.log(created.id), []);
    assert.equal(store.getByLocator("docs/alpha.md")?.id, created.id);
  });

  test("a cyclic block tree does not publish", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");
    const children: Block[] = [];
    const root = block("a", "paragraph", "Alpha", children);
    children.push(root);

    expectThrow(
      () =>
        store.apply(
          makePatch(created.id, asRevision(0), [{ type: "insert_block", block: root }]),
        ),
      (error: unknown): error is InvalidOperation => error instanceof InvalidOperation,
    );

    assert.equal(stored(store, created.id).revision, asRevision(0));
    assert.deepEqual(store.log(created.id), []);
  });

  test("reserved property keys are rejected", () => {
    const store = new DocumentStore();
    const created = store.create("docs/alpha.md");

    expectThrow(
      () =>
        store.apply(
          makePatch(created.id, asRevision(0), [
            { type: "set_property", key: "__proto__", value: "x" },
          ]),
        ),
      (error: unknown): error is InvalidOperation => error instanceof InvalidOperation,
    );

    assert.deepEqual(stored(store, created.id).properties, {});
    assert.equal(stored(store, created.id).revision, asRevision(0));
  });

  test("seed stores a body at revision 0 and delete_block removes a subtree", () => {
    const store = new DocumentStore();
    const seeded = store.seed("docs/alpha.md", {
      properties: { title: "Alpha" },
      blocks: [block("a", "markdown", "Hello", [block("child", "markdown", "Nested")])],
      links: [{ id: asLinkId("link-1"), kind: "wiki", target: "Beta" }],
    });

    assert.equal(seeded.revision, asRevision(0));
    assert.equal(seeded.properties.title, "Alpha");
    assert.equal(seeded.blocks[0]?.text, "Hello");
    assert.equal(seeded.blocks[0]?.children[0]?.text, "Nested");
    assert.equal(seeded.links[0]?.target, "Beta");
    assert.deepEqual(store.log(seeded.id), []);

    expectThrow(
      () => store.seed("docs/alpha.md", { properties: {}, blocks: [], links: [] }),
      (error: unknown): error is LocatorTaken => error instanceof LocatorTaken,
    );

    const deleted = store.apply(
      makePatch(seeded.id, asRevision(0), [
        { type: "delete_block", blockId: asBlockId("a") },
        { type: "delete_link", linkId: asLinkId("link-1") },
      ]),
    );
    assert.equal(deleted.revision, asRevision(1));
    assert.deepEqual(deleted.blocks, []);
    assert.deepEqual(deleted.links, []);

    expectThrow(
      () =>
        store.apply(
          makePatch(seeded.id, asRevision(1), [
            { type: "delete_block", blockId: asBlockId("missing") },
          ]),
        ),
      (error: unknown): error is InvalidOperation => error instanceof InvalidOperation,
    );
    assert.equal(stored(store, seeded.id).revision, asRevision(1));
  });
});
