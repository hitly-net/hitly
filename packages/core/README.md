# @hitly/core

Canonical HITLy types: `ApprovalEnvelope`, plugin interface, and edition entitlements.

Published to npm under Apache-2.0:

```bash
npm install @hitly/core
```

Two subpaths are exported as well — `@hitly/core/address-classify` (sorting an IP
address into `public`, `private` or `multicast`, with no Node imports so it runs in any
runtime) and `@hitly/core/destination-check` (validating and pinning an outbound target
the server contacts because of stored configuration; Node only). Both are used by the
`@hitly/plugin-*` adapters.

The published files are the TypeScript build output in `dist/`, produced by
`tsconfig.build.json`. Inside the HITLy monorepo the same output is what consumers
resolve, so run `yarn build:sdk` after changing this package. Releases are versioned by
Changesets and published by the **SDK Release** workflow with npm provenance — see
`.changeset/README.md`.
