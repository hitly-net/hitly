# @hitly/plugin-temporal

Temporal adapter for HITLy: an activity posts an approval, the workflow waits on `condition()`, and HITLy resumes it by signalling `hitly.decision`.

HITLy does not run a Temporal worker. Resume is a single signal, so your worker keeps owning the workflow.

## Install

```bash
npm install @hitly/plugin-temporal @temporalio/client
```

The plugin is already registered in the HITLy app; you only need this package when you build against the adapter directly.

## Ingest payload

POST to `/api/v1/approvals` with an API key:

```json
{
  "plugin": "temporal",
  "projectId": "prj_...",
  "workflowId": "refund-OR-1234",
  "workflowName": "refundWorkflow",
  "address": "localhost:7233",
  "namespace": "default",
  "actionName": "send-refund",
  "args": { "orderId": "OR-1234", "amount": 123.45 },
  "contextMarkdown": "Refund above the auto-approve limit"
}
```

`workflowId` is required. `address` and `namespace` default the resume handle; `signal` is always `hitly.decision` (`HITLY_TEMPORAL_SIGNAL`).

Optional evidence fields: `traceId`, `spanId`, `systemId`, `inventoryId`, `policyId`, `policyRationale`, `riskTier`, `toolName`, `sensitivity`, `dataCategories`.

## Waiting in the workflow

```ts
import { defineSignal, setHandler, condition } from '@temporalio/workflow'

export const hitlyDecisionSignal = defineSignal<[{ decision: string; args?: unknown }]>('hitly.decision')

let decision: string | undefined
setHandler(hitlyDecisionSignal, (payload) => {
  decision = payload.decision
})
const decided = await condition(() => decision !== undefined, '5m')
```

## Resume

HITLy connects to `address` (TLS + `apiKey` when the connection carries a Temporal Cloud token) and sends one signal:

```ts
handle.signal('hitly.decision', { decision: 'accept', args: {}, reason: 'looks right' })
```

The payload always carries `decision`; `args` is included for an edited approval, and `reason` for the reviewer's typed reason. `accept` proceeds, `reject` bails, `edit` proceeds with the reviewer's edited `args`. Addresses are resolved and checked before connecting, and the connection is pinned to the checked IP so the resume cannot be redirected.

## Example

See [examples/temporal](../../examples/temporal) for a runnable refund workflow with a worker and a client.

## Related

- [Temporal approval pattern](https://docs.temporal.io/design-patterns/approval)
- [HITLy Temporal integration](https://hitly.net/integrations/temporal)
