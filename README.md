# HITLy

**v0.9.0** — HITLy™ Cloud is open for sign-up at [cloud.hitly.net/signup](https://cloud.hitly.net/signup);
self-host is Apache-2.0. [Changelog](./CHANGELOG.md) ·
[Releases and downloads](https://github.com/hitly-net/hitly/releases) (signed Android APK + SHA-256 checksum)

HITLy is the human-in-the-loop inbox for Mastra, LangGraph, Hermes Agent, HTTP / n8n / Make, and Temporal.

The origin keeps its pause. A reviewer decides in HITLy. The original run resumes with a Signed resume*. Use it when an agent would send, spend, or write.

*Mastra and LangGraph plugins only.

Apache-2.0. Self-host this repo. Hosted HITLy™ Cloud (billing, SSO) is self-serve at [cloud.hitly.net](https://cloud.hitly.net/signup).

## What you can do

- Put send, spend, and write behind an inbox card, not a chat prompt
- Resume the same Mastra run, LangGraph thread, Hermes command, or HTTP Wait
- Keep an audit: requested, decided, resumed
- Review in the web inbox or the Expo app

| Origin | Pause | Resume |
| --- | --- | --- |
| Mastra | `suspend()` | `run.resume()` / `bail()` |
| LangGraph | `interrupt()` | `Command({ resume })` |
| Hermes Agent | approval transport / `kanban_block` | POST `{ decision, id, metadata }` to `resumeUrl` |
| HTTP, n8n, Make | `resumeUrl` | POST decision JSON |
| Temporal | `condition()` | signal `hitly.decision` (`workflowId`) |

## Quickstart

```bash
yarn install
cp apps/app/.env.example apps/app/.env.local
yarn db:up
yarn db:migrate
yarn dev:app
```

Inbox at http://localhost:3001. `yarn db:up` starts Postgres 16 via Docker.

## Links

- [Documentation](https://hitly.net/docs)
- [Self-host guide](https://hitly.net/docs/self-host) — local run, Postgres setup, editions
- [Request your data](./docs/data-request.md) — UK GDPR data requests from Settings → Profile
- [Child accounts](./docs/child-protection.md) — ops runbook: report route, suspend/delete by id, audit
- [Integrations](https://hitly.net/integrations) — [Mastra](https://hitly.net/integrations/mastra), [LangGraph](https://hitly.net/integrations/langgraph), [Hermes](https://hitly.net/integrations/hermes), [HTTP / n8n](https://hitly.net/integrations/http), [Temporal](https://hitly.net/integrations/temporal)
- [AGENT.md](./AGENT.md) — wire an existing agent
- Examples: `examples/mastra`, `examples/langgraph`, `examples/hermes`, `examples/temporal`, `examples/n8n`, `examples/notion`

Inbox: http://localhost:3001
