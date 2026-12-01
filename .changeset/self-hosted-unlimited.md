---
"@hitly/core": minor
"@hitly/app": patch
---

Self-hosted is unlimited: tier checks are skipped entirely on the OSS edition and for the `self-hosted` workspace plan. Gates and quotas (`limit()`/`checkQuota`) return allowed/unlimited and feature checks (`can()`) return allowed without ever reading `tier_limits` or `tier_entitlements`, so missing rows, empty tables, or an unreachable database can no longer refuse self-hosted actions (creating projects, inviting members, creating API keys, recording decisions). Cloud plans (`solo`/`pro`/`team`/`enterprise`) keep the existing fail-closed behavior, and unknown limit keys or feature names still deny everywhere as coding errors. `@hitly/core` exports `UNLIMITED_PLANS`, `UnlimitedPlan`, and `isUnlimitedPlan()`.
