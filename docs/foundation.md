# Foundation

This project is a drift pipeline. A code change classifies into obligation types. Each documentation surface either gets a patch or the check reports it.

```
Agent loop
  → Model port          one chat completion API, any local or hosted server
  → Document API        search, read, patch, link
  → Obligation map      change type → surface → required or not

Document service        no model imports
  identities, revisions, operation log, provenance
  → Vault provider      a folder of markdown
  → Notion provider     pages and databases
```

The repository under check is the vault for code comments and for technical docs that live in that repository. Business pages may live in that same tree or in Notion.

## Surfaces

| Surface | Default place | A current page |
|---|---|---|
| Code comments | Source files in the pull request | The comment matches the contract, the invariant, or the reason the code is there. Comments whose subject is gone are deleted. |
| Internal technical | `docs/` | Architecture, interfaces, data models, runbooks, and behavior statements match the code. A changed decision adds a new ADR. Older ADRs stay. |
| Internal business | `business/`, or Notion | SOPs, policies, glossaries, and product rules change when a user-visible rule, role, or term changes. |

## Obligations

| Change type | Code comments | Technical | Business |
|---|---|---|---|
| `public_contract` | Required | Required | Only when the change is user-visible |
| `schema` | Required on the field | Required | Required when the field is a business term |
| `behavior` | Required at the rule | Required | Required when a user-visible rule changed |
| `policy` | Required at the rule | Required | Required |
| `rename_or_delete` | Delete dead comments | Update links and pages | Update a glossary entry when the term changed |
| `decision` | | Add an ADR | |

Empty cells are not an obligation. `docs.yaml` in the repository under check may narrow `require_on` per surface. See [examples/docs.yaml](../examples/docs.yaml).

## Writes

A write is a list of operations against a `baseRevision`:

- `insert_block`
- `update_block`
- `move_block`
- `delete_block`
- `set_property`
- `upsert_link`
- `delete_link`
- `delete`

`delete_block` removes that block and the blocks nested under it. `delete_link` removes one link. A vault uses both when a human edit drops a paragraph or a wikilink. Loading a file seeds the document at revision 0 and does not write a log entry.

A revision mismatch returns a conflict. The caller sends a new patch. Provenance on each operation stores an agent id and a model id. Those ids are labels configured for the run, not account names from a developer machine.

Prose is a markdown tree plus a property bag. A provider lists which constructs it can round-trip. Callers read that list.

Every document has a stable id. A file path or a hosted page id is a locator stored beside it. Renames update the locator.

Links resolve only through explicit marks: a `@see` in a doc comment, a path in frontmatter, or a property on the hosted page. The run may suggest a mark when none exists. It edits a page only after a mark resolves.

## Ports

A provider implements list, get, apply operations, and watch. It reports what it supports, including hierarchy, databases, block edit, comments, watch, assets, and permissions. An operation the active provider cannot do returns that limit on the error.

A model binding implements complete, and embed when search needs it. It reports context size, tool calling (`none`, `json`, or `native`), structured output, embeddings, vision, and streaming. Tool calls from the agent loop use the document operations above. Search works with no embed binding.

The document service does not import a model. Embedding, when configured, goes through the embed function on the model port.

## Run

One process serves the document API, watches the vault, and runs the agent loop. State is a SQLite file in the data directory. The example service config is [examples/mad.yaml](../examples/mad.yaml).

A container runs that same process. Mount the vault and the data directory. Point the model `base_url` at a server the container can reach. The model process stays outside the default container so it can use the host GPU.

## CI

On pull request open and on later pushes, skip drafts and a `skip-docs` label. Read the diff, the pull request body, and the linked issue. Re-check documents touched since the last run.

Deliver comment edits and technical doc edits as commits on the branch. Deliver business edits as operations plus a summary on the pull request. Business edits wait until a person accepts them.

Fail the check when:

- a `public_contract` change leaves the doc comment or the linked technical page describing the old contract
- a configured link does not resolve
- a sample no longer matches the code it shows

Warn, and do not fail, when a business obligation has no accepted proposal.

The check reads `docs.yaml` and compares two snapshots of the repository. It does not call a model. A changed `export` signature is a public contract: the doc comment above it must change, and a technical page linked with `@see` or frontmatter `see` must change. `@user-visible` and `@policy` mark business change types. A `sample` fence must match the marked source lines.

Secret scanning, dependency alerts, test generation, and general code review stay in other steps of the workflow. This process reads their output when a workflow passes it in. It does not reimplement those scanners.

## Language

The core is TypeScript, run on Node. The document store keeps identities, revisions, the operation log, and the locator map in memory. The vault provider reads and writes a folder of markdown. The obligation check compares two snapshots against `docs.yaml`. SQLite and the model port come later.

The license is MIT, copyright held by contributors, so the tree can be published without a personal owner.
