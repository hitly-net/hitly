---
name: hitly-release
description: HITLy npm release and versioning for @hitly SDK packages. Use when the user mentions release, publish, npm, version, changelog, changeset, tag, or cutting a SDK package; when preparing @hitly/core or @hitly/plugin-* for npm; or when asked how packages are versioned.
---

# HITLy release

The npm set is the allowlist in `scripts/sdk-packages.mjs`: `@hitly/core`,
`@hitly/plugin-mastra`, `@hitly/plugin-hermes`, `@hitly/plugin-http`,
`@hitly/plugin-langgraph`, `@hitly/plugin-temporal`. `hitly.role: sdk` is documentation
metadata, not the gate — `@hitly/mail`, `@hitly/mastra-factory-plugin` and
`@hitly/plugin-openshell` carry it but stay private. `yarn check:packages` enforces the
allowlist, so adding or unpublishing a package means editing that file. See
[packages.md](packages.md).

## Versioning (now)

User-facing SDK changes get a changeset. Apps and internal packages do not.

```bash
yarn changeset          # prompt: which SDK packages, patch/minor/major
yarn version-packages   # applies .changeset/*.md → package.json + CHANGELOG
```

Independent versions. `updateInternalDependencies: patch` in `.changeset/config.json`. Ignored packages must stay in that `ignore` list.

Commit the changeset file on the PR that contains the change. Run `version-packages` on release, not on every feature PR.

## Publishing to npm

Publishing is a `workflow_dispatch` on **SDK Release** (`.github/workflows/sdk-release.yml`),
run from `main`. Leave `dry_run` on the first run: it installs, runs `yarn check:packages`,
builds the SDK packages, packs them, smoke-tests the tarballs from a throwaway consumer
(`scripts/smoke-sdk-packages.mjs`), applies the pending changesets and runs the publish in
`--dry-run`. Nothing is uploaded. Re-run with `dry_run: false` to publish.

The real run commits `Version Packages` (the Changesets version bumps and CHANGELOGs) to
`main`, publishes with `npm publish --access public --provenance` (skipping any package
whose exact version is already on the registry, so a half-finished release can be
re-run), then creates the `@hitly/<pkg>@<version>` tags with `yarn changeset git-tag`.

Do not run `changeset publish` or `npm publish` by hand: Changesets 3.0.0 refuses Yarn
Classic, which is this repo's package manager.

One-time setup (Ops): the npm org `hitly` must own the six names. Trusted publishing can
only be configured on a package that already exists, so the first publish runs with the
`NPM_BOOTSTRAP_TOKEN` secret on the `npm` GitHub environment (a short-lived granular
automation token). After the six packages exist, configure each as a Trusted Publisher
for `hitly-net/hitly` / `sdk-release.yml`, then delete that secret — later runs publish
with the runner's OIDC token and `id-token: write`.

## Product release (tagged, per version)

The product version lives on `package.json` (root), `apps/{app,web,mcp,mobile}/package.json`,
`apps/mobile/app.json` (`expo.version`) and `SERVER_VERSION` in `apps/mcp/src/server.ts`.
Set them all to the same `x.y.z`, add a `## v<version>` section to the root `CHANGELOG.md`,
and run `yarn check:release`, which fails on drift, on a tag that disagrees with the code,
and on a version with no changelog section. Do not run `yarn version-packages` to cut a
product release: it consumes the pending changesets, which record SDK intent for the next
npm publish. Tagging, the signed APK build and `gh release create` are maintainer steps —
see [docs/release.md](../../../docs/release.md).

## What never publishes

- `@hitly/app`, `@hitly/web` — applications
- `@hitly/db`, `@hitly/ui` — server/internal
- `@hitly/cloud` — edition stub; the real module is git-only in `hitly-net/hitly-cloud`
- `@hitly/mail`, `@hitly/mastra-factory-plugin`, `@hitly/plugin-openshell` — internal,
  despite `hitly.role: sdk`; they are not in `scripts/sdk-packages.mjs`
- `@hitly/example-*`

Do not publish from the Cloud overlay repo. That repo overlays the app; it is not the npm source.

## Release PR shape

1. Confirm which SDK packages changed (`git diff` + existing `.changeset/` files).
2. Add a changeset if the PR is missing one and the change is user-facing.
3. After merge, run **SDK Release** from `main`: dry run first, then the same workflow
   with `dry_run: false`. It does the versioning, publishing and tagging itself.

Changelog language: user-facing, present tense, like the rest of the repo (“Add Mastra resume helper”), not “I added…”.
