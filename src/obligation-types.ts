export const changeTypes = [
  "public_contract",
  "schema",
  "behavior",
  "policy",
  "rename_or_delete",
  "decision",
  "user_visible_behavior",
] as const;

export type ChangeType = (typeof changeTypes)[number];

export const linkKinds = ["doc_comment_see", "frontmatter_path", "page_property"] as const;

export type LinkKind = (typeof linkKinds)[number];

export type DocsConfig = {
  readonly surfaces: {
    readonly codeComments: {
      readonly include: readonly string[];
      readonly requireOn: readonly ChangeType[];
    };
    readonly technical: {
      readonly roots: readonly string[];
      readonly requireOn: readonly ChangeType[];
    };
    readonly business: {
      readonly provider: "vault" | "notion";
      readonly path: string;
      readonly requireOn: readonly ChangeType[];
    };
  };
  readonly links: {
    readonly explicit: readonly LinkKind[];
  };
};

/** Path to file text. Paths use forward slashes and no leading slash. */
export type FileSnapshot = Readonly<Record<string, string>>;

export type FindingCode = "stale_contract" | "broken_link" | "sample_mismatch" | "business_gap";

export type Finding = {
  readonly severity: "fail" | "warn";
  readonly code: FindingCode;
  readonly path: string;
  readonly message: string;
};

export type CheckResult = {
  readonly ok: boolean;
  readonly findings: readonly Finding[];
};

export type FileStatus = "added" | "modified" | "deleted";

export type FileChange = {
  readonly path: string;
  readonly status: FileStatus;
  readonly changeTypes: readonly ChangeType[];
};
