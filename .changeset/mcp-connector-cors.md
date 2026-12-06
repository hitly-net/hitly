---
"@hitly/mcp": patch
---

Browser connector clients can now reach `/mcp`. The Origin gate allows the connector browser origins by default — ChatGPT (`https://chatgpt.com`), Claude (`https://claude.ai`, `https://claude.com`) and Grok (`https://grok.com`) — and `OPTIONS /mcp` answers the browser's CORS preflight with `204` and the right headers; before this, both were refused (`403`/`405`) before any credential was considered. `HITLY_MCP_ALLOWED_ORIGINS` still only *adds* origins; the defaults cannot be dropped. Foreign origins keep getting `403`, and CORS responses never echo a disallowed origin or a wildcard — authentication, credentials and the loopback Host check are unchanged.
