import type { DocumentId, Revision } from "./ids.ts";

export class RevisionConflict extends Error {
  readonly documentId: DocumentId;
  readonly expected: Revision;
  readonly actual: Revision;

  constructor(documentId: DocumentId, expected: Revision, actual: Revision) {
    super(
      `Revision conflict for ${documentId}: expected ${String(expected)}, actual ${String(actual)}`,
    );
    this.name = "RevisionConflict";
    this.documentId = documentId;
    this.expected = expected;
    this.actual = actual;
  }
}

export class DocumentNotFound extends Error {
  readonly documentId: DocumentId;

  constructor(documentId: DocumentId) {
    super(`Document not found: ${documentId}`);
    this.name = "DocumentNotFound";
    this.documentId = documentId;
  }
}

export class DocumentDeleted extends Error {
  readonly documentId: DocumentId;

  constructor(documentId: DocumentId) {
    super(`Document deleted: ${documentId}`);
    this.name = "DocumentDeleted";
    this.documentId = documentId;
  }
}

export class LocatorTaken extends Error {
  readonly locator: string;

  constructor(locator: string) {
    super(`Locator taken: ${locator}`);
    this.name = "LocatorTaken";
    this.locator = locator;
  }
}

export class InvalidOperation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidOperation";
  }
}
