import { InvalidOperation } from "./errors.ts";
import type { BlockId } from "./ids.ts";
import type { MarkdownDocument } from "./markdown.ts";
import type { Block, Link, Operation, PropertyValue } from "./types.ts";

export function diffBody(before: MarkdownDocument, after: MarkdownDocument): Operation[] {
  assertFlat(before);
  assertFlat(after);

  const operations: Operation[] = [];
  appendPropertyOps(operations, before, after);
  appendBlockOps(operations, before, after);
  appendLinkOps(operations, before, after);
  return operations;
}

function assertFlat(document: MarkdownDocument): void {
  for (const block of document.blocks) {
    if (block.children.length > 0) {
      throw new InvalidOperation("Blocks must be flat");
    }
  }
}

function propertyValuesEqual(left: PropertyValue, right: PropertyValue): boolean {
  if (typeof left === "string" || typeof left === "boolean") {
    return left === right;
  }
  if (typeof left === "number") {
    return typeof right === "number" && Object.is(left, right);
  }
  if (!Array.isArray(right) || left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function copyProperty(value: PropertyValue): PropertyValue {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return value.slice();
}

function appendPropertyOps(
  operations: Operation[],
  before: MarkdownDocument,
  after: MarkdownDocument,
): void {
  for (const key of Object.keys(before.properties)) {
    if (!Object.hasOwn(after.properties, key)) {
      operations.push({ type: "set_property", key, value: null });
    }
  }
  for (const key of Object.keys(after.properties)) {
    const value = after.properties[key];
    if (value === undefined) {
      continue;
    }
    const previous = before.properties[key];
    if (previous !== undefined && propertyValuesEqual(previous, value)) {
      continue;
    }
    operations.push({ type: "set_property", key, value: copyProperty(value) });
  }
}

function blockCopy(block: Block): Block {
  return {
    id: block.id,
    type: block.type,
    text: block.text,
    children: [],
  };
}

function insertOperation(block: Block, afterId?: BlockId): Operation {
  const flat = blockCopy(block);
  if (afterId === undefined) {
    return { type: "insert_block", block: flat };
  }
  return { type: "insert_block", block: flat, afterId };
}

function updateOperation(
  blockId: BlockId,
  text: string | undefined,
  blockType: string | undefined,
): Operation {
  if (text !== undefined && blockType !== undefined) {
    return { type: "update_block", blockId, text, blockType };
  }
  if (text !== undefined) {
    return { type: "update_block", blockId, text };
  }
  if (blockType !== undefined) {
    return { type: "update_block", blockId, blockType };
  }
  throw new InvalidOperation("update_block requires text or blockType");
}

function appendBlockOps(
  operations: Operation[],
  before: MarkdownDocument,
  after: MarkdownDocument,
): void {
  const afterById = new Map<string, Block>();
  for (const block of after.blocks) {
    afterById.set(block.id, block);
  }

  const working: BlockId[] = [];
  for (const block of before.blocks) {
    if (!afterById.has(block.id)) {
      operations.push({ type: "delete_block", blockId: block.id });
      continue;
    }
    working.push(block.id);
  }

  for (const block of before.blocks) {
    const next = afterById.get(block.id);
    if (next === undefined) {
      continue;
    }
    const textChanged = block.text !== next.text;
    const typeChanged = block.type !== next.type;
    if (!textChanged && !typeChanged) {
      continue;
    }
    operations.push(
      updateOperation(
        block.id,
        textChanged ? next.text : undefined,
        typeChanged ? next.type : undefined,
      ),
    );
  }

  for (let index = 0; index < after.blocks.length; index += 1) {
    const block = after.blocks[index];
    if (block === undefined) {
      throw new InvalidOperation("Block list is missing an entry");
    }
    const from = working.indexOf(block.id);
    if (from === -1) {
      placeInsert(operations, working, index, block);
      continue;
    }
    if (from === index) {
      continue;
    }
    placeMove(operations, working, index, block.id, from);
  }
}

function placeInsert(
  operations: Operation[],
  working: BlockId[],
  index: number,
  block: Block,
): void {
  if (index === 0 && working.length === 0) {
    operations.push(insertOperation(block));
    working.push(block.id);
    return;
  }
  if (index === 0) {
    // insert_block can append, or insert after a sibling. It cannot target
    // index 0 of a non-empty list, so append and then move to the start.
    operations.push(insertOperation(block));
    operations.push({ type: "move_block", blockId: block.id, afterId: null });
    working.unshift(block.id);
    return;
  }
  const afterId = working[index - 1];
  if (afterId === undefined) {
    throw new InvalidOperation("Insert target is missing");
  }
  operations.push(insertOperation(block, afterId));
  working.splice(index, 0, block.id);
}

function placeMove(
  operations: Operation[],
  working: BlockId[],
  index: number,
  blockId: BlockId,
  from: number,
): void {
  if (index === 0) {
    operations.push({ type: "move_block", blockId, afterId: null });
  } else {
    const afterId = working[index - 1];
    if (afterId === undefined) {
      throw new InvalidOperation("Move target is missing");
    }
    operations.push({ type: "move_block", blockId, afterId });
  }
  working.splice(from, 1);
  working.splice(index, 0, blockId);
}

function anchorsEqual(left: Link, right: Link): boolean {
  const leftHas = Object.hasOwn(left, "anchor");
  const rightHas = Object.hasOwn(right, "anchor");
  if (leftHas !== rightHas) {
    return false;
  }
  if (!leftHas) {
    return true;
  }
  return left.anchor === right.anchor;
}

function sameLink(left: Link, right: Link): boolean {
  return left.kind === right.kind && left.target === right.target && anchorsEqual(left, right);
}

function upsertOperation(link: Link): Operation {
  if (Object.hasOwn(link, "anchor") && typeof link.anchor === "string") {
    return {
      type: "upsert_link",
      link: {
        id: link.id,
        kind: link.kind,
        target: link.target,
        anchor: link.anchor,
      },
    };
  }
  return {
    type: "upsert_link",
    link: { id: link.id, kind: link.kind, target: link.target },
  };
}

function appendLinkOps(
  operations: Operation[],
  before: MarkdownDocument,
  after: MarkdownDocument,
): void {
  const afterIds = new Set<string>();
  for (const link of after.links) {
    afterIds.add(link.id);
  }
  for (const link of before.links) {
    if (!afterIds.has(link.id)) {
      operations.push({ type: "delete_link", linkId: link.id });
    }
  }

  const beforeById = new Map<string, Link>();
  for (const link of before.links) {
    beforeById.set(link.id, link);
  }
  for (const link of after.links) {
    const previous = beforeById.get(link.id);
    if (previous !== undefined && sameLink(previous, link)) {
      continue;
    }
    operations.push(upsertOperation(link));
  }
}
