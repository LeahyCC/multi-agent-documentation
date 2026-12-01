# TODO

Pick up at phase 4. `npm test` and `npm run typecheck` should be green before new work.

## Done

1. **Store.** In-memory documents, revisions, locator map, operation log. A stale `baseRevision` conflicts and writes nothing.
2. **Vault.** A folder of markdown. Frontmatter is properties, `<!-- id:... -->` markers are blocks, wikilinks are links. `loadVault` seeds revision 0. `applyAndWrite` writes a patch. `syncFile` turns a human edit into operations.
3. **Check.** `docs.yaml` plus two snapshots. No model. A changed export must update its doc comment and a linked technical page. A broken `@see` or a sample fence that does not match `// sample:begin` / `// sample:end` fails. `@user-visible` and `@policy` warn when `business/` does not change.

## Next

4. **Process.** `serve` on localhost. SQLite in the data directory replaces the in-memory store for identities, revisions, and the log. Document API: get, lexical search, patch, backlinks. The vault watcher keeps running inside this process.
5. **Model loop.** One OpenAI-compatible adapter and a capability probe (no tools, JSON tools, or native tools). The loop emits the same document operations. Run it once against a local server and once against a hosted API, on the same vault. Provenance stores the configured agent id and model id.
6. **CI.** A pull request workflow commits comment and technical-doc edits, posts business edits as a proposal, and publishes a status check. Skip drafts and a `skip-docs` label. A later push re-checks only documents touched since the last run.
7. **Notion.** A second provider with an explicit lossiness list. Accepting a business proposal applies the operations there. The phase 5 loop runs against the vault and against Notion without changing tools.

## Do not lose

- Link-only edits do not survive a vault round trip. The file stores wikilinks in block text, and the next sync rebuilds the link list from that text.
- `applyAndWrite` updates the store before render. A document the renderer rejects can leave the store ahead of the file.
- The watcher syncs every `.md` path. `loadVault` skips `node_modules`, `.git`, and `.mad`.
- The obligation check is a line heuristic, not a TypeScript parser. `export { name }` is not a public contract. A signature is the export through the opening `{`, `=`, or `;`.
- Business warnings do not fail the check. Notion is not called yet. A `notion` provider in `docs.yaml` still reads the `path` folder.
