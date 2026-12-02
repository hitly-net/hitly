# Website (`apps/web`)

## Purpose

The public `hitly.net` site: marketing pages plus the documentation site.
It is not part of the approval data path; it exists to explain and sell the
product and to serve machine-readable surfaces for agents.

## Where it lives

- `apps/web/app/` - marketing routes: root landing page, `pricing`,
  `integrations` (per-origin pages), `privacy`, `terms`. `/cloud`
  permanently redirects to the hosted app at `https://cloud.hitly.net`
  (see `WEB_REDIRECTS` in `next.config.mjs`) and stays out of robots.
- `apps/web/app/docs` - fumadocs-powered documentation; content lives in
  `apps/web/content/docs` with navigation defined in `content/docs/meta.json`
  (index, self-host, inbox, envelope, trace, s3, api, mcp, projects,
  governance, mobile).
- `apps/web/app/agents.md`, `agents.txt`, `llms.txt`, `llms-full.txt` -
  agent-readable surfaces; `llms.txt` is generated from the docs sources.
- `apps/web/app/robots.ts`, `sitemap.ts` - crawl policy and sitemap.
- `apps/web/lib/` - site helpers (e.g. agents content builder).

## Key interfaces

- Static/marketing pages rendered by Next.js.
- Documentation content as MDX under `content/docs`.

## How it talks to the others

- Marketing CTAs (header, footer, homepage hero, pricing) link to the
  hosted HITLy™ Cloud app at `https://cloud.hitly.net` (hardcoded in
  `apps/web/lib/cloud.ts`); the site holds no database connection of its
  own and exposes no hosted endpoints.

## Configuration (variable names only)

None. The Cloud origin is a constant, not an environment variable.
