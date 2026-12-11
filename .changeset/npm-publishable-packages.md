---
"@hitly/core": patch
"@hitly/plugin-mastra": patch
"@hitly/plugin-langgraph": patch
"@hitly/plugin-temporal": patch
"@hitly/plugin-http": patch
"@hitly/plugin-hermes": patch
---

Publish the SDK packages to npm. Each now ships a compiled `dist/` build with type declarations and `exports` that point at it, so `npm install @hitly/core @hitly/plugin-mastra` (or `-langgraph`, `-temporal`, `-http`, `-hermes`) works in any Node project instead of requiring the monorepo or copied source. Internal dependencies moved from `*` to caret ranges so the installed set stays coherent.
