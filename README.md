# multi-agent-documentation

Keeps code comments, internal technical docs, and internal business docs current when code changes.

A pull request runs one process. It reads the diff, finds the comments and pages that still describe the old behavior, and proposes the smallest edit.

```
diff → classify → obligations → patches
                   code comments    commit on the branch
                   technical docs   commit on the branch
                   business docs    proposal on the pull request
```

## Point it at a repository

Copy [examples/docs.yaml](examples/docs.yaml) to the root of the repository you want checked. That file names which paths are comments, technical docs, and business docs, and which change types each surface must follow.

Copy [examples/mad.yaml](examples/mad.yaml) to `mad.yaml` beside the process. Set the vault path and the model endpoint there. Tokens stay in the environment. `mad.yaml` is gitignored.

The check fails when a public contract changed and the doc comment or the linked technical page still describes the old one, when a link does not resolve, or when a sample no longer matches the code it shows. A business update with no accepted proposal warns and does not block the merge.

A comment that only restates the next line is not required, and the run does not add one.

## Layout

Decisions and contracts: [docs/foundation.md](docs/foundation.md).

The core is an in-memory document store in `src/`. From a checkout:

```
npm install
npm test
npm run typecheck
```

License: [MIT](LICENSE), copyright held by contributors.
