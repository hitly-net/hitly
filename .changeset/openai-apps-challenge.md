---
"@hitly/mcp": patch
---

Serves the OpenAI Apps directory domain-verification challenge: `GET /.well-known/openai-apps-challenge` now returns `HITLY_OPENAI_APPS_CHALLENGE_TOKEN` as plain text, unauthenticated and unredirected, so a submission of the HITLy connector to the ChatGPT directory can prove it owns `mcp.hitly.net`. Unset (the default) answers `404`, and the token never reaches the request log. The web app serves the same path from the same variable name, so one secret covers both hostnames.
