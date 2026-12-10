# Cutting a release

Who ships HITLy: a maintainer with the release keystore and push access to
`hitly-net/hitly`. Everything here runs from a normal checkout on a machine with
the [Android toolchain](android-apk-build.md) installed. The keystore never
leaves that machine, and nothing is uploaded to Expo or EAS — the APK is built
from source and published as a GitHub Release asset.

The product version is a single number shared by seven places: the root, `apps/app`,
`apps/web`, `apps/mcp` and `apps/mobile` `package.json`s, `expo.version` in
`apps/mobile/app.json`, and `SERVER_VERSION` in `apps/mcp/src/server.ts`. `yarn
check:release` checks all of them, requires a `## v<version>` section in
[`CHANGELOG.md`](../CHANGELOG.md), and refuses a tag that disagrees with the code.
Run it first; the test suite runs it too, so a version that drifted fails CI.

SDK packages (`@hitly/core` and the `@hitly/plugin-*` adapters) are published to npm on
their own schedule: Changesets versions them, and the **SDK Release** workflow
(`.github/workflows/sdk-release.yml`) builds, smoke-tests and publishes them with npm
provenance. They are not part of this runbook — see the `hitly-release` skill.

## 1. Land the version bump

The release PR changes the seven version fields and adds the changelog section, and
must be green on `main` before tagging. Nothing else in the repo is versioned here:
`packages/*` and `examples/*` keep their own versions.

```bash
yarn check:release   # version agreement, changelog section, no stale status labels
```

## 2. Tag the merged commit

Tag `main`, not a feature branch, so the tag is the commit CI verified. The guard
runs on the tag commit itself and fails if the tag and the code disagree.

```bash
git fetch origin main
git switch -c release-v0.9.0 origin/main
# sanity: still agrees
yarn check:release
git tag -a v0.9.0 -m "v0.9.0"
git push origin v0.9.0
```

## 3. Build the signed APK

From the tagged commit. Signing material comes from the environment described in
[Build the Android APK](android-apk-build.md); pin the expected signing certificate
so a misconfigured machine cannot publish an APK signed with the wrong key.

Get the certificate fingerprint once, from the keystore, and keep it. The build
compares the signer against it and stops if the machine is pointed at another key:

```bash
# Placeholder — fill in the SHA-256 your keystore prints, and put the same value
# in HITLY_ANDROID_EXPECTED_CERT_SHA256 below.
"$ANDROID_HOME"/build-tools/*/apksigner verify --print-certs some-previous-release.apk
# Certificate SHA-256 digest: <64 hex — this is the value>
```

The changelog promises push, so a release build must fail rather than ship an APK
with no Firebase config: pass the `google-services.json` from the mobile project's
Firebase app and require it.

```bash
export HITLY_ANDROID_KEYSTORE_FILE=~/secrets/hitly-release.jks
export HITLY_ANDROID_KEYSTORE_PASSWORD=…
export HITLY_ANDROID_KEY_ALIAS=…
export HITLY_ANDROID_KEY_PASSWORD=…
export HITLY_ANDROID_EXPECTED_CERT_SHA256=<64 hex from apksigner above>
export GOOGLE_SERVICES_JSON=~/secrets/mobile/google-services.json
export HITLY_ANDROID_REQUIRE_PUSH=1
export JAVA_HOME=… ANDROID_HOME=…

git checkout v0.9.0
scripts/build-android-apk.sh

# The signing passwords are only needed by the build's gradle signing step; drop
# them from this shell before publishing so nothing later — `gh release create`
# included — inherits them.
unset HITLY_ANDROID_KEYSTORE_PASSWORD HITLY_ANDROID_KEY_PASSWORD
```

The script clears any `*.apk` / `*.apk.sha256` left in `apps/mobile/dist-android/`
before building, so a previous release's file cannot be uploaded by mistake. It
stops before gradle if `GOOGLE_SERVICES_JSON` is missing or unreadable while push
is required. What it leaves behind — `hitly-0.9.0-<sha8>.apk` and
`hitly-0.9.0-<sha8>.apk.sha256` — is the pair that passed the signature check, the
launcher-resource gate, and the checksum sidecar.

Both are built for 64-bit ABIs only (`arm64-v8a` for phones, `x86_64` for
emulators). There is no 32-bit ARM build, so the APK will not install on a
32-bit-only device.

## 4. Publish the GitHub Release

Release notes are that version's section of `CHANGELOG.md` — the changelog is the
source of truth, and the [docs](https://hitly.net/docs/releases) point here.

```bash
awk '/^## v0\.9\.0/{f=1;next} /^## v/{f=0} f' CHANGELOG.md > /tmp/release-v0.9.0.md

gh release create v0.9.0 \
  --title "HITLy v0.9.0" \
  --notes-file /tmp/release-v0.9.0.md \
  apps/mobile/dist-android/hitly-0.9.0-*.apk \
  apps/mobile/dist-android/hitly-0.9.0-*.apk.sha256
```

## 5. Verify what reviewers will download

From a clean directory, as a reviewer would:

```bash
gh release download v0.9.0 --dir /tmp/hitly-check
cd /tmp/hitly-check
sha256sum -c hitly-0.9.0-*.apk.sha256                      # -> ...: OK
"$ANDROID_HOME"/build-tools/*/apksigner verify --print-certs hitly-0.9.0-*.apk
```

The certificate fingerprint must equal `HITLY_ANDROID_EXPECTED_CERT_SHA256`. If it
does not, delete the release and rebuild — do not re-upload the same file.

Then check the public surfaces agree: [releases](https://github.com/hitly-net/hitly/releases)
lists the APK and the checksum; the MCP server reports `0.9.0` in `initialize`;
`https://hitly.net/docs/releases` describes the same version.

## If a release goes out wrong

Delete the asset (`gh release delete-asset v0.9.0 <file> --yes`), fix the build, and
upload the corrected file. If the APK itself was signed or built wrong, delete the
release and the tag (`gh release delete v0.9.0 --yes`, `git tag -d v0.9.0`,
`git push origin :refs/tags/v0.9.0`), then redo steps 2–5 from a new commit — never
move a tag that has been published.
