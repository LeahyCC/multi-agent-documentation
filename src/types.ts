import type { BlockId, DocumentId, LinkId, Revision } from "./ids.ts";

export type Provenance = {
  readonly agentId: string;
  readonly modelId: string;
  readonly at: string;
};

export type PropertyValue = string | number | boolean | readonly string[];

export type Block = {
  readonly id: BlockId;
  readonly type: string;
  readonly text: string;
  readonly children: readonly Block[];
};

export type Link = {
  readonly id: LinkId;
  readonly kind: string;
  readonly target: string;
  readonly anchor?: string;
};

export type Operation =
  | {
      readonly type: "insert_block";
      readonly block: Block;
      readonly parentId?: BlockId;
      readonly afterId?: BlockId;
    }
  | {
      readonly type: "update_block";
      readonly blockId: BlockId;
      readonly text?: string;
      readonly blockType?: string;
    }
  | {
      readonly type: "move_block";
      readonly blockId: BlockId;
      readonly parentId?: BlockId;
      readonly afterId?: BlockId | null;
    }
  | {
      readonly type: "delete_block";
      readonly blockId: BlockId;
    }
  | {
      readonly type: "set_property";
      readonly key: string;
      readonly value: PropertyValue | null;
    }
  | {
      readonly type: "upsert_link";
      readonly link: Link;
    }
  | {
      readonly type: "delete_link";
      readonly linkId: LinkId;
    }
  | { readonly type: "delete" };

export type DocumentBody = {
  readonly properties: Readonly<Record<string, PropertyValue>>;
  readonly blocks: readonly Block[];
  readonly links: readonly Link[];
};

export type Patch = {
  readonly documentId: DocumentId;
  readonly baseRevision: Revision;
  readonly provenance: Provenance;
  readonly operations: readonly Operation[];
};

export type Document = {
  id: DocumentId;
  locator: string;
  revision: Revision;
  properties: Readonly<Record<string, PropertyValue>>;
  blocks: readonly Block[];
  links: readonly Link[];
  deleted: boolean;
};

export type LogRecord =
  | {
      readonly kind: "patch";
      readonly documentId: DocumentId;
      readonly revision: Revision;
      readonly provenance: Provenance;
      readonly operation: Operation;
    }
  | {
      readonly kind: "relocate";
      readonly documentId: DocumentId;
      readonly revision: Revision;
      readonly provenance: Provenance;
      readonly locator: string;
    };
