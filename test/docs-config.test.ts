import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DocsConfigError,
  matchGlob,
  parseDocsConfig,
  pathUnder,
} from "../src/docs-config.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const exampleConfig = {
  surfaces: {
    codeComments: {
      include: ["src/**"],
      requireOn: ["public_contract"],
    },
    technical: {
      roots: ["docs/"],
      requireOn: ["public_contract", "schema", "behavior"],
    },
    business: {
      provider: "vault",
      path: "business/",
      requireOn: ["user_visible_behavior", "policy"],
    },
  },
  links: {
    explicit: ["doc_comment_see", "frontmatter_path", "page_property"],
  },
};

function assertConfigError(run: () => void): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof DocsConfigError);
    assert.equal(error.name, "DocsConfigError");
    return true;
  });
}

describe("parseDocsConfig", () => {
  test("parses examples/docs.yaml", () => {
    const source = fs.readFileSync(path.join(repoRoot, "examples", "docs.yaml"), "utf8");
    assert.deepEqual(parseDocsConfig(source), exampleConfig);
  });

  test("keeps quoted text and ignores comments", () => {
    const source = [
      "# full line",
      "links:",
      "  explicit:",
      "    - frontmatter_path # trailing",
      "",
      "surfaces:",
      "  business:",
      "    path: \"a\\\\b\\\"c#keep\" # not a comment",
      "    provider: \"notion\"",
      "    require_on:",
      "      - policy",
      "  technical:",
      "    roots:",
      "      - docs/ # unquoted",
      "    require_on:",
      "      - \"schema\"",
      "  code_comments:",
      "    include:",
      "      - \"src/#keep\"",
      "      - \"lib/*.ts\"",
      "    require_on:",
      "      - public_contract",
      "",
    ].join("\n");
    const parsed = parseDocsConfig(source);
    assert.deepEqual(parsed, {
      surfaces: {
        codeComments: {
          include: ["src/#keep", "lib/*.ts"],
          requireOn: ["public_contract"],
        },
        technical: {
          roots: ["docs/"],
          requireOn: ["schema"],
        },
        business: {
          provider: "notion",
          path: "a\\b\"c#keep",
          requireOn: ["policy"],
        },
      },
      links: {
        explicit: ["frontmatter_path"],
      },
    });
    assert.deepEqual(parseDocsConfig(source.replaceAll("\n", "\r\n")), parsed);
  });

  test("rejects config that is outside the docs.yaml subset", () => {
    assertConfigError(() => parseDocsConfig(""));
    assertConfigError(() => parseDocsConfig("# only a comment\n"));
    assertConfigError(() => parseDocsConfig("surfaces:\n\tcode_comments:\n"));
    assertConfigError(() => parseDocsConfig("surfaces:\n   code_comments:\n"));
    assertConfigError(() => parseDocsConfig("a: b\na: c\n"));
    assertConfigError(() => parseDocsConfig("bad-key: no\n"));
    assertConfigError(() => parseDocsConfig("path: 'vault'\n"));
    assertConfigError(() => parseDocsConfig("path: \"unterminated\n"));
    assertConfigError(() => parseDocsConfig("path: \"bad\\n\"\n"));
    assertConfigError(() => parseDocsConfig(`${validSource()}\nextra: no\n`));

    const duplicateInclude = validSource().replace(
      "    include:\n",
      "    include:\n      - \"src/**\"\n    include:\n",
    );
    assertConfigError(() => parseDocsConfig(duplicateInclude));

    const unknown = validSource().replace(
      "    require_on:\n      - public_contract\n",
      "    extra: no\n    require_on:\n      - public_contract\n",
    );
    assertConfigError(() => parseDocsConfig(unknown));
    assertConfigError(() =>
      parseDocsConfig(validSource().replace("provider: vault", "provider: git")),
    );
    assertConfigError(() =>
      parseDocsConfig(validSource().replace('path: "business/"', 'path: ""')),
    );
    assertConfigError(() =>
      parseDocsConfig(validSource().replace('- "src/**"', '- ""')),
    );
    assertConfigError(() =>
      parseDocsConfig(validSource().replace("- public_contract", "- not_a_change")),
    );
    assertConfigError(() =>
      parseDocsConfig(
        validSource().replace(
          "- doc_comment_see",
          "- doc_comment_see\n    - doc_comment_see",
        ),
      ),
    );
    assertConfigError(() =>
      parseDocsConfig(validSource().replace("- page_property", "- see_also")),
    );
    assertConfigError(() =>
      parseDocsConfig(validSource().replace("    include:\n      - \"src/**\"", '    include: "src/**"')),
    );
    assertConfigError(() =>
      parseDocsConfig(validSource().replace('path: "business/"', "path:\n      - business/")),
    );
    assertConfigError(() => parseDocsConfig(validSource().replace("surfaces:", "surfaces:\n    code_comments:")));
  });
});

describe("matchGlob", () => {
  test("matches one segment or a directory tree", () => {
    assert.equal(matchGlob("src/**", "src/a.ts"), true);
    assert.equal(matchGlob("src/**", "src/a/b.ts"), true);
    assert.equal(matchGlob("src/**", "src"), false);
    assert.equal(matchGlob("src/**", "lib/a.ts"), false);
    assert.equal(matchGlob("src/*.ts", "src/a.ts"), true);
    assert.equal(matchGlob("src/*.ts", "src/a/b.ts"), false);
    assert.equal(matchGlob("src/**/a.ts", "src/a.ts"), true);
    assert.equal(matchGlob("src/**/a.ts", "src/x/y/a.ts"), true);
    assert.equal(matchGlob("src/**/a.ts", "src/x/y/b.ts"), false);
    assert.equal(matchGlob("**/a.ts", "a.ts"), true);
    assert.equal(matchGlob("src/*", "src/a/b.ts"), false);
    assert.equal(matchGlob("src/a+b.ts", "src/a+b.ts"), true);
  });

  test("rejects glob syntax other than * and **", () => {
    assertConfigError(() => matchGlob("src/?.ts", "src/a.ts"));
    assertConfigError(() => matchGlob("src/{a,b}.ts", "src/a.ts"));
    assertConfigError(() => matchGlob("src/[a].ts", "src/a.ts"));
    assertConfigError(() => matchGlob("src\\*.ts", "src/a.ts"));
  });
});

describe("pathUnder", () => {
  test("treats a root with or without a trailing slash as a directory prefix", () => {
    assert.equal(pathUnder("docs/", "docs/guide.md"), true);
    assert.equal(pathUnder("docs", "docs/guide.md"), true);
    assert.equal(pathUnder("docs/", "docs/guide/page.md"), true);
    assert.equal(pathUnder("docs/", "docs"), false);
    assert.equal(pathUnder("docs", "docs"), false);
    assert.equal(pathUnder("docs/", "docs/"), false);
    assert.equal(pathUnder("docs/", "docs-old/x.md"), false);
    assert.equal(pathUnder("docs", "docs-old/x.md"), false);
    assert.equal(pathUnder("business/", "business/policy.md"), true);
    assert.equal(pathUnder("business", "business/policy.md"), true);
    assert.equal(pathUnder("docs/api/", "docs/api/x.md"), true);
    assert.equal(pathUnder("docs/api", "docs/api-v2/x.md"), false);
    assert.equal(pathUnder("docs/", "docs/../README.md"), false);
    assert.equal(pathUnder("business/", "business/../README.md"), false);
  });
});

function validSource(): string {
  return [
    "surfaces:",
    "  code_comments:",
    "    include:",
    "      - \"src/**\"",
    "    require_on:",
    "      - public_contract",
    "  technical:",
    "    roots:",
    "      - \"docs/\"",
    "    require_on:",
    "      - behavior",
    "  business:",
    "    provider: vault",
    "    path: \"business/\"",
    "    require_on:",
    "      - policy",
    "links:",
    "  explicit:",
    "    - doc_comment_see",
    "    - page_property",
    "",
  ].join("\n");
}
