# HITLy Changesets

The npm packages — `@hitly/core` and the five `@hitly/plugin-*` adapters listed in
`scripts/sdk-packages.mjs` — are versioned here. Run `yarn changeset` on a PR that
changes one of them. Everything else (apps, `@hitly/db`, `@hitly/ui`, `@hitly/mail`,
`@hitly/mastra-factory-plugin`, `@hitly/plugin-openshell`, the examples) is in the
`ignore` list in `config.json` and never reaches npm.

```bash
yarn changeset          # record intent on the PR
yarn version-packages   # release time only: applies changesets, writes CHANGELOGs
```

Two rules keep `yarn version-packages` from aborting at release time, and
`yarn check:packages` (the first thing `yarn test` does, so it runs on every PR) enforces
both: a changeset must not mix a
published package with one changesets skips, and every non-published package must be in
the `ignore` list.

Publishing is a `workflow_dispatch` on **SDK Release** (`.github/workflows/sdk-release.yml`),
which runs the gates, versions, packs, smoke-tests the tarballs from a fresh consumer,
and publishes with npm provenance. Do not `npm publish` by hand. See
`.cursor/skills/hitly-release/SKILL.md`.
