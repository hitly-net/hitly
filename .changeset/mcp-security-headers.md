---
"@hitly/mcp": patch
---

Security headers on every MCP response: enforced `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, and `Strict-Transport-Security: max-age=300`. Self-hosters on plain HTTP can drop HSTS with `HITLY_MCP_HSTS=off` (or set a custom value verbatim); the CSP and nosniff headers are always on.
