---
"@hitly/mcp": patch
---

Browser connector clients can now reach `/mcp`. The Origin gate allows the connector browser origins by default — ChatGPT (`https://chatgpt.com`), Claude (`https://claude.ai`, `https://claude.com`) and Grok (`https://grok.com`) — `OPTIONS /mcp` answers the browser's CORS preflight with `204`, and `POST` responses to an allowed origin (the `401` OAuth challenge included) echo the canonical origin with `WWW-Authenticate` and `Mcp-Session-Id` exposed; before this, the browser routes were refused (`403`/`405`) before any credential was considered. `HITLY_MCP_ALLOWED_ORIGINS` still only *adds* origins; the defaults cannot be dropped. Matching is exact — suffix, subdomain, wrong-scheme and wrong-port lookalikes keep getting `403` — and CORS responses never echo a disallowed origin, a wildcard, or `Access-Control-Allow-Credentials`; authentication and the loopback Host check are unchanged.
