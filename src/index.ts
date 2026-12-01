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
export type {
  Block,
  Document,
  Link,
  LogRecord,
  Operation,
  Patch,
  PropertyValue,
  Provenance,
} from "./types.ts";
