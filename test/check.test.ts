import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { checkObligations, parseDocsConfig, type FileSnapshot } from "../src/index.ts";

const config = parseDocsConfig(readFileSync(new URL("../examples/docs.yaml", import.meta.url), "utf8"));

function files(entries: Readonly<Record<string, readonly string[]>>): FileSnapshot {
  const snapshot: Record<string, string> = {};
  for (const [path, lines] of Object.entries(entries)) {
    snapshot[path] = lines.join("\n");
  }
  return snapshot;
}

describe("check", () => {
  test("a changed export without a doc comment update fails", () => {
    const before = files({
      "src/alpha.ts": [
        "/**",
        " * Adds numbers.",
        " */",
        "export function alpha(left: number): number {",
        "  return left;",
        "}",
      ],
    });
    const after = files({
      "src/alpha.ts": [
        "/**",
        " * Adds numbers.",
        " */",
        "export function alpha(left: number, right: number): number {",
        "  return left;",
        "}",
      ],
    });

    const result = checkObligations(config, before, after);

    assert.equal(result.ok, false);
    assert.deepEqual(result.findings, [
      {
        severity: "fail",
        code: "stale_contract",
        path: "src/alpha.ts",
        message: "Doc comment for alpha was not updated",
      },
      {
        severity: "fail",
        code: "stale_contract",
        path: "src/alpha.ts",
        message: "No technical page links to src/alpha.ts",
      },
    ]);
  });

  test("an updated doc comment and technical page pass", () => {
    const before = files({
      "src/alpha.ts": [
        "/**",
        " * Returns the first value.",
        " */",
        "export function alpha(): number {",
        "  return 1;",
        "}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "Old contract."],
    });
    const after = files({
      "src/alpha.ts": [
        "/**",
        " * Returns the sum of both values.",
        " */",
        "export function alpha(left: number): number {",
        "  return 1;",
        "}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "New contract."],
    });

    const result = checkObligations(config, before, after);

    assert.equal(result.ok, true);
    assert.deepEqual(result.findings, []);
  });

  test("an unresolved @see fails broken_link", () => {
    const snapshot = files({
      "src/alpha.ts": ["/**", " * @see docs/missing.md", " */", "export function alpha(): void {}"],
    });

    const result = checkObligations(config, snapshot, snapshot);

    assert.equal(result.ok, false);
    assert.deepEqual(result.findings, [
      {
        severity: "fail",
        code: "broken_link",
        path: "src/alpha.ts",
        message: "@see docs/missing.md does not resolve",
      },
    ]);
  });

  test("a sample fence that differs from its source fails sample_mismatch", () => {
    const snapshot = files({
      "src/alpha.ts": ["// sample:begin demo", "return true;", "// sample:end demo"],
      "docs/api.md": ["```sample:src/alpha.ts#demo", "return false;", "```"],
    });

    const result = checkObligations(config, snapshot, snapshot);

    assert.equal(result.ok, false);
    assert.deepEqual(result.findings, [
      {
        severity: "fail",
        code: "sample_mismatch",
        path: "docs/api.md",
        message: "Sample demo does not match src/alpha.ts",
      },
    ]);
  });

  test("a user-visible signature change without business docs warns", () => {
    const before = files({
      "src/alpha.ts": [
        "/**",
        " * @user-visible Customers see the old total.",
        " */",
        "export function alpha(): void {",
        "  return;",
        "}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "Old total."],
    });
    const after = files({
      "src/alpha.ts": [
        "/**",
        " * @user-visible Customers see the new total.",
        " */",
        "export function alpha(value: number): void {",
        "  return;",
        "}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "New total."],
    });

    const result = checkObligations(config, before, after);

    assert.equal(result.ok, true);
    assert.deepEqual(result.findings, [
      {
        severity: "warn",
        code: "business_gap",
        path: "src/alpha.ts",
        message: "Business docs were not updated for user_visible_behavior in src/alpha.ts",
      },
    ]);
  });

  test("a comment-only edit of a non-export file emits no findings", () => {
    const before = files({
      "src/util.ts": ["const value = 1;", "// note"],
    });
    const after = files({
      "src/util.ts": ["const value = 1;", "// note revised"],
    });

    const result = checkObligations(config, before, after);

    assert.equal(result.ok, true);
    assert.deepEqual(result.findings, []);
  });

  test("a multiline signature change with the same doc comment fails", () => {
    const before = files({
      "src/alpha.ts": [
        "/**",
        " * Adds numbers.",
        " */",
        "export function alpha(",
        "  left: number,",
        "): number {",
        "  return left;",
        "}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "Old."],
    });
    const after = files({
      "src/alpha.ts": [
        "/**",
        " * Adds numbers.",
        " */",
        "export function alpha(",
        "  left: number,",
        "  right: number,",
        "): number {",
        "  return left;",
        "}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "New."],
    });

    const result = checkObligations(config, before, after);

    assert.equal(result.ok, false);
    assert.deepEqual(result.findings, [
      {
        severity: "fail",
        code: "stale_contract",
        path: "src/alpha.ts",
        message: "Doc comment for alpha was not updated",
      },
    ]);
  });

  test("a path that climbs out of docs is not a technical update", () => {
    const before = files({
      "src/alpha.ts": [
        "/**",
        " * Old.",
        " */",
        "export function alpha(): void {}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "Old."],
    });
    const after = files({
      "src/alpha.ts": [
        "/**",
        " * New.",
        " */",
        "export function alpha(value: number): void {}",
      ],
      "docs/api.md": ["---", 'see: "src/alpha.ts"', "---", "Old."],
      "docs/../README.md": ["---", 'see: "src/alpha.ts"', "---", "Not in docs."],
    });

    const result = checkObligations(config, before, after);

    assert.equal(result.ok, false);
    assert.ok(
      result.findings.some((finding) => finding.message === "Technical page for src/alpha.ts was not updated"),
    );
  });

  test("a heading with a closing marker resolves", () => {
    const snapshot = files({
      "src/alpha.ts": ["/**", " * @see docs/api.md#intro", " */", "const value = 1;"],
      "docs/api.md": ["## Intro ##", "", "Text."],
    });

    const result = checkObligations(config, snapshot, snapshot);

    assert.equal(result.ok, true);
    assert.deepEqual(result.findings, []);
  });
});
