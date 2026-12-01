import { randomUUID } from "node:crypto";

import {
  DocumentDeleted,
  DocumentNotFound,
  InvalidOperation,
  LocatorTaken,
  RevisionConflict,
} from "./errors.ts";
import {
  asBlockId,
  asDocumentId,
  asLinkId,
  asRevision,
  type BlockId,
  type DocumentId,
  type LinkId,
  type Revision,
} from "./ids.ts";
import type {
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

type MutableBlock = {
  id: BlockId;
  type: string;
  text: string;
  children: MutableBlock[];
};

type StoredLink = {
  id: LinkId;
  kind: string;
  target: string;
  anchor?: string;
};

type StoredDocument = {
  id: DocumentId;
  locator: string;
  revision: Revision;
  properties: Map<string, PropertyValue>;
  blocks: MutableBlock[];
  links: StoredLink[];
  deleted: boolean;
};

type BlockLocation = {
  list: MutableBlock[];
  index: number;
};

function assertProvenance(provenance: Provenance): void {
  if (typeof provenance.agentId !== "string" || provenance.agentId.length === 0) {
    throw new InvalidOperation("Provenance agentId must be non-empty");
  }
  if (typeof provenance.modelId !== "string" || provenance.modelId.length === 0) {
    throw new InvalidOperation("Provenance modelId must be non-empty");
  }
  if (typeof provenance.at !== "string" || Number.isNaN(Date.parse(provenance.at))) {
    throw new InvalidOperation("Provenance at must be a parseable date");
  }
}

function copyProvenance(provenance: Provenance): Provenance {
  return {
    agentId: provenance.agentId,
    modelId: provenance.modelId,
    at: provenance.at,
  };
}

function copyPropertyValue(value: PropertyValue): PropertyValue {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return value.slice();
}

function assertPropertyValue(value: PropertyValue): PropertyValue {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (!Array.isArray(value)) {
    throw new InvalidOperation(
      "Property value must be a string, number, boolean, or string array",
    );
  }
  const copy: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new InvalidOperation(
        "Property value must be a string, number, boolean, or string array",
      );
    }
    copy.push(item);
  }
  return copy;
}

const reservedPropertyKeys = new Set(["__proto__", "constructor", "prototype"]);

function snapshotInsertedBlock(
  block: Block,
  document: StoredDocument,
  seen: Set<string>,
  path: WeakSet<object>,
): MutableBlock {
  if (typeof block !== "object" || block === null) {
    throw new InvalidOperation("Block must be an object");
  }
  if (path.has(block)) {
    throw new InvalidOperation("Block tree contains a cycle");
  }
  if (typeof block.id !== "string") {
    throw new InvalidOperation("Block id must be non-empty");
  }
  const id = asBlockId(block.id);
  if (typeof block.type !== "string" || typeof block.text !== "string") {
    throw new InvalidOperation("Block type and text must be strings");
  }
  if (!Array.isArray(block.children)) {
    throw new InvalidOperation("Block children must be an array");
  }
  if (seen.has(id) || findBlock(document.blocks, id) !== undefined) {
    throw new InvalidOperation(
      seen.has(id) ? "Block ids in the inserted tree must be unique" : `Block id already exists: ${id}`,
    );
  }
  seen.add(id);
  path.add(block);
  const children: MutableBlock[] = [];
  for (const child of block.children) {
    children.push(snapshotInsertedBlock(child, document, seen, path));
  }
  path.delete(block);
  return { id, type: block.type, text: block.text, children };
}

function cloneOperation(operation: Operation): Operation {
  try {
    return structuredClone(operation);
  } catch {
    throw new InvalidOperation("Operation must be cloneable data");
  }
}

function copyBlock(block: MutableBlock): Block {
  return {
    id: block.id,
    type: block.type,
    text: block.text,
    children: block.children.map(copyBlock),
  };
}

function cloneBlocks(blocks: readonly MutableBlock[]): MutableBlock[] {
  return blocks.map(copyMutableBlock);
}

function copyMutableBlock(block: MutableBlock): MutableBlock {
  return {
    id: block.id,
    type: block.type,
    text: block.text,
    children: cloneBlocks(block.children),
  };
}

function findBlock(blocks: readonly MutableBlock[], id: BlockId): MutableBlock | undefined {
  for (const block of blocks) {
    if (block.id === id) {
      return block;
    }
    const nested = findBlock(block.children, id);
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

function findLocation(blocks: MutableBlock[], id: BlockId): BlockLocation | undefined {
  const index = blocks.findIndex((block) => block.id === id);
  if (index !== -1) {
    return { list: blocks, index };
  }
  for (const block of blocks) {
    const nested = findLocation(block.children, id);
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

function containsBlock(block: MutableBlock, id: BlockId): boolean {
  for (const child of block.children) {
    if (child.id === id || containsBlock(child, id)) {
      return true;
    }
  }
  return false;
}

function targetList(document: StoredDocument, parentId: BlockId | undefined): MutableBlock[] {
  if (parentId === undefined) {
    return document.blocks;
  }
  const parent = findBlock(document.blocks, parentId);
  if (parent === undefined) {
    throw new InvalidOperation(`Parent block not found: ${parentId}`);
  }
  return parent.children;
}

function insertIntoList(list: MutableBlock[], block: MutableBlock, afterId: BlockId | undefined): void {
  if (afterId === undefined) {
    list.push(block);
    return;
  }
  const index = list.findIndex((entry) => entry.id === afterId);
  if (index === -1) {
    throw new InvalidOperation("afterId is not a direct member of the target list");
  }
  list.splice(index + 1, 0, block);
}

function applyInsert(
  document: StoredDocument,
  operation: Extract<Operation, { type: "insert_block" }>,
): void {
  const snapshot = snapshotInsertedBlock(operation.block, document, new Set(), new WeakSet());
  const list = targetList(document, operation.parentId);
  insertIntoList(list, snapshot, operation.afterId);
}

function applyUpdate(
  document: StoredDocument,
  operation: Extract<Operation, { type: "update_block" }>,
): void {
  const block = findBlock(document.blocks, operation.blockId);
  if (block === undefined) {
    throw new InvalidOperation(`Block not found: ${operation.blockId}`);
  }
  const hasText = Object.hasOwn(operation, "text");
  const hasBlockType = Object.hasOwn(operation, "blockType");
  if (!hasText && !hasBlockType) {
    throw new InvalidOperation("update_block requires text or blockType");
  }
  if (hasText) {
    if (typeof operation.text !== "string") {
      throw new InvalidOperation("update_block text must be a string");
    }
    block.text = operation.text;
  }
  if (hasBlockType) {
    if (typeof operation.blockType !== "string") {
      throw new InvalidOperation("update_block blockType must be a string");
    }
    block.type = operation.blockType;
  }
}

function detach(location: BlockLocation): MutableBlock {
  const removed = location.list.splice(location.index, 1);
  const block = removed[0];
  if (block === undefined) {
    throw new InvalidOperation("Block not found");
  }
  return block;
}

function applyMove(
  document: StoredDocument,
  operation: Extract<Operation, { type: "move_block" }>,
): void {
  const location = findLocation(document.blocks, operation.blockId);
  if (location === undefined) {
    throw new InvalidOperation(`Block not found: ${operation.blockId}`);
  }
  const moving = location.list[location.index];
  if (moving === undefined) {
    throw new InvalidOperation(`Block not found: ${operation.blockId}`);
  }
  if (operation.parentId !== undefined) {
    if (operation.parentId === operation.blockId || containsBlock(moving, operation.parentId)) {
      throw new InvalidOperation("Cannot move a block under itself or its descendant");
    }
    if (findBlock(document.blocks, operation.parentId) === undefined) {
      throw new InvalidOperation(`Parent block not found: ${operation.parentId}`);
    }
  }

  const afterId = operation.afterId;
  if (afterId !== undefined && afterId !== null && afterId === operation.blockId) {
    throw new InvalidOperation("afterId must not be the moved block");
  }

  // Detach before insert so a move within the same list uses the post-removal indexes.
  const block = detach(location);
  const list = targetList(document, operation.parentId);
  if (afterId === null) {
    list.unshift(block);
    return;
  }
  insertIntoList(list, block, afterId);
}

function applySetProperty(
  document: StoredDocument,
  operation: Extract<Operation, { type: "set_property" }>,
): void {
  if (typeof operation.key !== "string" || operation.key.trim() === "") {
    throw new InvalidOperation("Property key must be non-empty");
  }
  if (reservedPropertyKeys.has(operation.key)) {
    throw new InvalidOperation("Property key is reserved");
  }
  if (operation.value === null) {
    document.properties.delete(operation.key);
    return;
  }
  document.properties.set(operation.key, assertPropertyValue(operation.value));
}

function storeLink(link: Link): StoredLink {
  if (typeof link !== "object" || link === null) {
    throw new InvalidOperation("Link must be an object");
  }
  if (typeof link.id !== "string") {
    throw new InvalidOperation("Link id must be non-empty");
  }
  const id = asLinkId(link.id);
  if (typeof link.kind !== "string" || link.kind.length === 0) {
    throw new InvalidOperation("Link kind must be non-empty");
  }
  if (typeof link.target !== "string" || link.target.length === 0) {
    throw new InvalidOperation("Link target must be non-empty");
  }
  const stored: StoredLink = { id, kind: link.kind, target: link.target };
  if (Object.hasOwn(link, "anchor")) {
    if (typeof link.anchor !== "string") {
      throw new InvalidOperation("Link anchor must be a string");
    }
    stored.anchor = link.anchor;
  }
  return stored;
}

function applyDeleteBlock(
  document: StoredDocument,
  operation: Extract<Operation, { type: "delete_block" }>,
): void {
  const location = findLocation(document.blocks, operation.blockId);
  if (location === undefined) {
    throw new InvalidOperation(`Block not found: ${operation.blockId}`);
  }
  location.list.splice(location.index, 1);
}

function applyDeleteLink(
  document: StoredDocument,
  operation: Extract<Operation, { type: "delete_link" }>,
): void {
  const index = document.links.findIndex((link) => link.id === operation.linkId);
  if (index === -1) {
    throw new InvalidOperation(`Link not found: ${operation.linkId}`);
  }
  document.links.splice(index, 1);
}

function propertiesFromRecord(
  record: Readonly<Record<string, PropertyValue>>,
): Map<string, PropertyValue> {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw new InvalidOperation("Properties must be an object");
  }
  const properties = new Map<string, PropertyValue>();
  for (const key of Object.keys(record)) {
    if (key.trim() === "" || reservedPropertyKeys.has(key)) {
      throw new InvalidOperation(
        key.trim() === "" ? "Property key must be non-empty" : "Property key is reserved",
      );
    }
    const value = record[key];
    if (value === undefined) {
      throw new InvalidOperation(
        "Property value must be a string, number, boolean, or string array",
      );
    }
    properties.set(key, assertPropertyValue(value));
  }
  return properties;
}

function applyUpsertLink(
  document: StoredDocument,
  operation: Extract<Operation, { type: "upsert_link" }>,
): void {
  const stored = storeLink(operation.link);
  const index = document.links.findIndex((link) => link.id === stored.id);
  if (index === -1) {
    document.links.push(stored);
    return;
  }
  document.links[index] = stored;
}

function applyOperation(document: StoredDocument, operation: Operation): void {
  switch (operation.type) {
    case "insert_block":
      applyInsert(document, operation);
      return;
    case "update_block":
      applyUpdate(document, operation);
      return;
    case "move_block":
      applyMove(document, operation);
      return;
    case "delete_block":
      applyDeleteBlock(document, operation);
      return;
    case "set_property":
      applySetProperty(document, operation);
      return;
    case "upsert_link":
      applyUpsertLink(document, operation);
      return;
    case "delete_link":
      applyDeleteLink(document, operation);
      return;
    case "delete":
      document.deleted = true;
      return;
    default:
      throw new InvalidOperation("Unknown operation type");
  }
}

function copyLink(link: StoredLink): Link {
  if (link.anchor === undefined) {
    return { id: link.id, kind: link.kind, target: link.target };
  }
  return { id: link.id, kind: link.kind, target: link.target, anchor: link.anchor };
}

function cloneLink(link: StoredLink): StoredLink {
  if (link.anchor === undefined) {
    return { id: link.id, kind: link.kind, target: link.target };
  }
  return { id: link.id, kind: link.kind, target: link.target, anchor: link.anchor };
}

function cloneProperties(properties: ReadonlyMap<string, PropertyValue>): Map<string, PropertyValue> {
  const copy = new Map<string, PropertyValue>();
  for (const [key, value] of properties) {
    copy.set(key, copyPropertyValue(value));
  }
  return copy;
}

function cloneDocument(document: StoredDocument): StoredDocument {
  return {
    id: document.id,
    locator: document.locator,
    revision: document.revision,
    properties: cloneProperties(document.properties),
    blocks: cloneBlocks(document.blocks),
    links: document.links.map(cloneLink),
    deleted: document.deleted,
  };
}

function toDocument(document: StoredDocument): Document {
  const properties: Record<string, PropertyValue> = {};
  for (const [key, value] of document.properties) {
    properties[key] = copyPropertyValue(value);
  }
  return {
    id: document.id,
    locator: document.locator,
    revision: document.revision,
    properties,
    blocks: document.blocks.map(copyBlock),
    links: document.links.map(copyLink),
    deleted: document.deleted,
  };
}

function assertLocator(locator: string): void {
  if (typeof locator !== "string" || locator === "") {
    throw new InvalidOperation("Locator must be non-empty");
  }
}

export class DocumentStore {
  readonly #documents = new Map<DocumentId, StoredDocument>();
  readonly #locators = new Map<string, DocumentId>();
  readonly #log: LogRecord[] = [];

  create(locator: string): Document {
    assertLocator(locator);
    if (this.#locators.has(locator)) {
      throw new LocatorTaken(locator);
    }
    const document: StoredDocument = {
      id: asDocumentId(randomUUID()),
      locator,
      revision: asRevision(0),
      properties: new Map(),
      blocks: [],
      links: [],
      deleted: false,
    };
    this.#documents.set(document.id, document);
    this.#locators.set(locator, document.id);
    return toDocument(document);
  }

  seed(locator: string, body: DocumentBody): Document {
    assertLocator(locator);
    if (this.#locators.has(locator)) {
      throw new LocatorTaken(locator);
    }
    if (!Array.isArray(body.blocks) || !Array.isArray(body.links)) {
      throw new InvalidOperation("Seed blocks and links must be arrays");
    }
    const document: StoredDocument = {
      id: asDocumentId(randomUUID()),
      locator,
      revision: asRevision(0),
      properties: propertiesFromRecord(body.properties),
      blocks: [],
      links: [],
      deleted: false,
    };
    for (const block of body.blocks) {
      document.blocks.push(snapshotInsertedBlock(block, document, new Set(), new WeakSet()));
    }
    const seenLinks = new Set<string>();
    for (const link of body.links) {
      const stored = storeLink(link);
      if (seenLinks.has(stored.id)) {
        throw new InvalidOperation("Link ids must be unique");
      }
      seenLinks.add(stored.id);
      document.links.push(stored);
    }
    this.#documents.set(document.id, document);
    this.#locators.set(locator, document.id);
    return toDocument(document);
  }

  get(id: DocumentId): Document | undefined {
    const document = this.#documents.get(id);
    if (document === undefined) {
      return undefined;
    }
    return toDocument(document);
  }

  getByLocator(locator: string): Document | undefined {
    const id = this.#locators.get(locator);
    if (id === undefined) {
      return undefined;
    }
    const document = this.#documents.get(id);
    if (document === undefined || document.deleted) {
      return undefined;
    }
    return toDocument(document);
  }

  relocate(
    id: DocumentId,
    locator: string,
    baseRevision: Revision,
    provenance: Provenance,
  ): Document {
    const existing = this.#requireLive(id, baseRevision);
    assertLocator(locator);
    assertProvenance(provenance);
    const owner = this.#locators.get(locator);
    if (owner !== undefined && owner !== id) {
      throw new LocatorTaken(locator);
    }
    if (existing.locator !== locator) {
      this.#locators.delete(existing.locator);
      existing.locator = locator;
      this.#locators.set(locator, id);
    }
    const revision = asRevision(existing.revision + 1);
    existing.revision = revision;
    this.#log.push({
      kind: "relocate",
      documentId: id,
      revision,
      provenance: copyProvenance(provenance),
      locator,
    });
    return toDocument(existing);
  }

  apply(patch: Patch): Document {
    const existing = this.#requireLive(patch.documentId, patch.baseRevision);
    if (!Array.isArray(patch.operations) || patch.operations.length === 0) {
      throw new InvalidOperation("Patch must contain at least one operation");
    }
    assertProvenance(patch.provenance);
    const deletes = patch.operations.filter((operation) => operation.type === "delete");
    if (deletes.length > 0 && patch.operations.length !== 1) {
      throw new InvalidOperation("delete must be the only operation");
    }

    const draft = cloneDocument(existing);
    for (const operation of patch.operations) {
      applyOperation(draft, operation);
    }

    const logged: Operation[] = [];
    for (const operation of patch.operations) {
      logged.push(cloneOperation(operation));
    }

    const revision = asRevision(draft.revision + 1);
    draft.revision = revision;
    if (draft.deleted) {
      this.#locators.delete(draft.locator);
    }
    this.#documents.set(draft.id, draft);
    for (const operation of logged) {
      this.#log.push({
        kind: "patch",
        documentId: draft.id,
        revision,
        provenance: copyProvenance(patch.provenance),
        operation,
      });
    }
    return toDocument(draft);
  }

  log(documentId?: DocumentId): readonly LogRecord[] {
    const records =
      documentId === undefined
        ? this.#log
        : this.#log.filter((record) => record.documentId === documentId);
    return records.map((record) => structuredClone(record));
  }

  #requireLive(id: DocumentId, baseRevision: Revision): StoredDocument {
    const existing = this.#documents.get(id);
    if (existing === undefined) {
      throw new DocumentNotFound(id);
    }
    if (existing.deleted) {
      throw new DocumentDeleted(id);
    }
    if (existing.revision !== baseRevision) {
      throw new RevisionConflict(id, baseRevision, existing.revision);
    }
    return existing;
  }
}
