# Package map

Copy of the coding-skill map so this skill can load it without leaving the skill directory.

Every workspace `package.json` has `hitly.role`.

| Role | Packages | npm |
| --- | --- | --- |
| `sdk` | `@hitly/core`, `@hitly/plugin-mastra`, `@hitly/plugin-hermes`, `@hitly/plugin-http`, `@hitly/plugin-langgraph`, `@hitly/plugin-temporal` | Yes |
| `sdk` (internal) | `@hitly/mail`, `@hitly/mastra-factory-plugin`, `@hitly/plugin-openshell` | Never — not in `scripts/sdk-packages.mjs` |
| `app` | `@hitly/app`, `@hitly/web` | Never |
| `internal` | `@hitly/db`, `@hitly/ui` | Never |
| `edition-stub` | `@hitly/cloud` | Never |
| `example` | `@hitly/example-mastra`, `@hitly/example-hermes` | Never |

The npm column follows the allowlist in `scripts/sdk-packages.mjs`, not the role: `yarn
check:packages` publishes exactly those six, and every other workspace package must stay
`"private": true` and stay in the `.changeset/config.json` `ignore` list.
