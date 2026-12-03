---
"@hitly/mobile": patch
---

Mobile sign-in always offers Cloud or a hosted instance (hitly#276). Cold start
treated the host left in `hitly.instance` by an earlier build as if it were a
session: with a stored host and no token, the launch went straight to that
host's "Sign in" screen, so an upgrade over an older build had no Cloud/hosted
choice at all — and that screen offered no way back to the chooser, leaving
"sign in on the wrong server, then sign out" as the only exit.

- Mobile: `app/index.tsx` routes by session only. A live token plus a chosen
  instance opens the tabs; anything signed-out opens the chooser. The remembered
  host stays what Add account (`/(auth)?mode=add`) and deep links sign in
  against, so it is a pre-selection and no longer a lock.
- Mobile: the sign-in screen gained **Use a different server** back to the
  chooser, for the deep-link paths (push, approval links) that still land on it
  with a remembered host. Add-account mode keeps **Cancel**. The stashed
  deep-link survives the hop and opens after sign-in as before.
- Mobile: the chooser shows the current HITLy brand tile — the same H-and-check
  mark as the drawer header and the app icon — instead of the retired
  "HUMAN / in the / LOOP" lockup, which was its last live call site and is
  deleted with it.
- Tests: `apps/mobile/src/sign-in-routing.test.ts` pins that the cold-start
  route never sends a signed-out launch to sign-in, that every path into sign-in
  can leave for the chooser, and that Cloud still resolves to
  `https://cloud.hitly.net`;
  `apps/mobile/src/auth-brand.test.ts` pins the chooser's brand asset, and
  `drawer-brand.test.ts` now forbids the retired lockup outright.
- Docs: `docs/mobile.md` states where the remembered host applies.
