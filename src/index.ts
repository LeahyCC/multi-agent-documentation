export {
  DocumentDeleted,
  DocumentNotFound,
  InvalidOperation,
  LocatorTaken,
  RevisionConflict,
} from "./errors.ts";
export { asBlockId, asDocumentId, asLinkId, asRevision } from "./ids.ts";
export type { BlockId, DocumentId, LinkId, Revision } from "./ids.ts";
export { DocumentStore } from "./store.ts";
export { diffBody } from "./diff.ts";
export {
  applyAndWrite,
  loadVault,
  syncFile,
  watchVault,
  writeDocument,
} from "./vault.ts";
export type {
  Block,
  Document,
  DocumentBody,
  Link,
  LogRecord,
  Operation,
  Patch,
  PropertyValue,
  Provenance,
} from "./types.ts";
export { DocsConfigError, matchGlob, parseDocsConfig } from "./docs-config.ts";
export { classifyChanges } from "./classify.ts";
export { checkObligations } from "./check.ts";
export type {
  ChangeType,
  CheckResult,
  DocsConfig,
  FileChange,
  FileSnapshot,
  Finding,
} from "./obligation-types.ts";
