---
"@hitly/core": minor
---

Evidence: adds the `delegated` event type and the optional `delegation` block on an evidence event (`hitl-spec` 4.1). One event is appended for every hand-off of an open work item — who delegated it, who held it before, who received it, and the optional note — so the chain shows how the item reached the reviewer who decided it. `delegated` is appended to `EvidenceEventType` and `EvidenceEvent.delegation` is additive; the `hitly.evidence.v1` spec string and every existing event shape are unchanged.
