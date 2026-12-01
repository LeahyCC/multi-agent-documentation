import { InvalidOperation } from "./errors.ts";

declare const brand: unique symbol;

type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type DocumentId = Brand<string, "DocumentId">;
export type BlockId = Brand<string, "BlockId">;
export type LinkId = Brand<string, "LinkId">;
export type Revision = Brand<number, "Revision">;

function assertTaggedString(value: string, message: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new InvalidOperation(message);
  }
}

export function asDocumentId(value: string): DocumentId {
  assertTaggedString(value, "Document id must be non-empty");
  return value as DocumentId;
}

export function asBlockId(value: string): BlockId {
  assertTaggedString(value, "Block id must be non-empty");
  return value as BlockId;
}

export function asLinkId(value: string): LinkId {
  assertTaggedString(value, "Link id must be non-empty");
  return value as LinkId;
}

export function asRevision(value: number): Revision {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new InvalidOperation("Revision must be a non-negative integer");
  }
  return value as Revision;
}
