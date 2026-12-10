# @hitly/plugin-mastra

Mastra adapter: ingest a suspend payload, resume the origin run after a HITLy decision.

## Install

```bash
npm install @hitly/plugin-mastra
```

Install this in your Mastra project — `@mastra/core` is a peer you already have. The
adapter is also registered in the HITLy app, so nothing extra is needed on the HITLy
side; `@hitly/core` (the envelope types) comes in as a dependency.

Supports:

- **Workflows** — `POST /api/workflows/:workflowId/resume-async` (waits for the run result)
- **Agents** — `POST /api/agents/:agentId/resume-stream` after a tool calls `suspend()`

Resume returns `{ resumeData, status, body }` so HITLy can store the origin response on the inbox item.

`signHitlyResume` attaches a `hitly` proof on `resumeData`. Mastra Zod `resumeSchema` strips unknown keys by default, so origin steps must use `.passthrough()` (or include `hitly`) before `verifyHitlyResume`.

