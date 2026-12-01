import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { asBlockId, asLinkId } from "../src/ids.ts";
import {
  MarkdownError,
  parseMarkdown,
  renderMarkdown,
  type MarkdownDocument,
} from "../src/markdown.ts";

function assertMarkdownError(run: () => void): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof MarkdownError);
    assert.equal(error.name, "MarkdownError");
    return true;
  });
}

function assertRoundTrip(document: MarkdownDocument): void {
  const again = parseMarkdown(renderMarkdown(document));
  assert.deepEqual(again.properties, document.properties);
  assert.deepEqual(
    again.blocks.map((block) => block.id),
    document.blocks.map((block) => block.id),
  );
  assert.deepEqual(
    again.blocks.map((block) => block.text),
    document.blocks.map((block) => block.text),
  );
  assert.deepEqual(again.links, document.links);
  assert.deepEqual(again, document);
}

describe("markdown", () => {
  test("round-trips properties, two blocks, and a labeled wikilink", () => {
    const title = 'Say "hi" \\ there';
    const source = [
      "---",
      `title: ${JSON.stringify(title)}`,
      "count: -2.5",
      "published: false",
      "tags:",
      '  - "alpha"',
      '  - "beta"',
      "---",
      "",
      "<!-- id:intro -->",
      "Read [[Guide#start|the guide]] today.",
      "<!-- id:notes -->",
      "Second block.",
      "",
    ].join("\n");

    const document = parseMarkdown(source);
    const expected: MarkdownDocument = {
      properties: {
        title,
        count: -2.5,
        published: false,
        tags: ["alpha", "beta"],
      },
      blocks: [
        {
          id: asBlockId("intro"),
          type: "markdown",
          text: "Read [[Guide#start|the guide]] today.",
          children: [],
        },
        {
          id: asBlockId("notes"),
          type: "markdown",
          text: "Second block.",
          children: [],
        },
      ],
      links: [
        {
          id: asLinkId("wiki:intro:Guide:1:start"),
          kind: "wiki",
          target: "Guide",
          anchor: "start",
        },
      ],
    };

    assert.deepEqual(document, expected);
    assertRoundTrip(document);
  });

  test("a file with no markers becomes one body block", () => {
    const document = parseMarkdown("See [[Note]]\n");

    assert.deepEqual(document.properties, {});
    assert.deepEqual(document.blocks, [
      {
        id: asBlockId("body"),
        type: "markdown",
        text: "See [[Note]]",
        children: [],
      },
    ]);
    assert.deepEqual(document.links, [
      {
        id: asLinkId("wiki:body:Note:0:"),
        kind: "wiki",
        target: "Note",
      },
    ]);
    const link = document.links[0];
    assert.ok(link);
    assert.equal(Object.hasOwn(link, "anchor"), false);
    assertRoundTrip(document);
  });

  test("unclosed frontmatter, a duplicate key, and a duplicate block id throw", () => {
    assertMarkdownError(() => parseMarkdown('---\ntitle: "Hi"\n'));
    assertMarkdownError(() => parseMarkdown('---\ntitle: "Hi"\ntitle: "Ho"\n---\n'));
    assertMarkdownError(() => parseMarkdown("<!-- id:a -->\nOne\n<!-- id:a -->\nTwo\n"));
  });

  test("duplicate wikilinks collapse and a link without an anchor omits it", () => {
    const document = parseMarkdown("<!-- id:note -->\nSee [[Page]] and [[Page]].\n");
    const link = document.links[0];

    assert.equal(document.blocks.length, 1);
    assert.equal(document.blocks[0]?.text, "See [[Page]] and [[Page]].");
    assert.equal(document.links.length, 1);
    assert.ok(link);
    assert.deepEqual(link, {
      id: asLinkId("wiki:note:Page:0:"),
      kind: "wiki",
      target: "Page",
    });
    assert.equal(Object.hasOwn(link, "anchor"), false);
    assertRoundTrip(document);
  });

  test("wikilink ids stay distinct when fields contain colons", () => {
    const document = parseMarkdown(
      [
        "<!-- id:a:b -->",
        "[[c]]",
        "<!-- id:a -->",
        "[[b:c]]",
        "<!-- id:p -->",
        "[[P]] and [[P#]] and [[a:b#c]] and [[a#b:c]]",
        "",
      ].join("\n"),
    );
    const ids = document.links.map((link) => link.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, 6);
  });
});
