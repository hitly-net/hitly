# Building the HITLy Android APK

`scripts/build-android-apk.sh` builds a signed release APK of the mobile app
(`net.hitly.app`, pointed at `https://cloud.hitly.net`) from the current checkout.
It is the only supported way to hand-build an APK; don't edit `apps/mobile/android/`
by hand, the script regenerates it on every run.

## Toolchain

- JDK 17 (Temurin 17.0.x), `JAVA_HOME` set
- Android SDK with platform 36, build-tools 36.0.0, NDK 27.1.12297006, `ANDROID_HOME` set
- Node 24, Yarn 1.22

## Signing

The release key is the one whose SHA-256 fingerprint is published in
`/.well-known/assetlinks.json` for `net.hitly.app`. Never commit it or its passwords,
and never generate a new one (that breaks App Links and in-place upgrades).
Provide it through env vars, or a file referenced by `HITLY_ANDROID_SIGNING_ENV`:

```
HITLY_ANDROID_KEYSTORE_FILE=/path/to/release.jks
HITLY_ANDROID_KEYSTORE_PASSWORD=...
HITLY_ANDROID_KEY_ALIAS=...
HITLY_ANDROID_KEY_PASSWORD=...
```

The script validates these up front but keeps the two passwords out of the
environment of every step it runs except the gradle signing step: `yarn install`,
`expo prebuild`, and any install or prebuild hook never see them.

## Push (google-services.json)

FCM / Expo push needs a Firebase `google-services.json` at build time. The script
does not commit that file (`google-services.json` is already in `.gitignore`).
Point `GOOGLE_SERVICES_JSON` at your copy; the script stages it into
`apps/mobile/google-services.json` before `expo prebuild`, and again into
`apps/mobile/android/app/google-services.json` after the generated tree is
recreated. Wiring `expo.android.googleServicesFile` and `extra.eas.projectId`
in app config is a separate change; the script only makes the file available.

```
GOOGLE_SERVICES_JSON=/path/to/google-services.json
```

If `GOOGLE_SERVICES_JSON` is unset, the script warns and builds without push
(the app can still poll the inbox). If the path is set but the file is missing
or not valid JSON, the script fails. To require push (fail instead of warn when
the variable is unset):

```
HITLY_ANDROID_REQUIRE_PUSH=1
```

Never print or commit the file contents.

## Build

```bash
git checkout <commit>
HITLY_ANDROID_SIGNING_ENV=~/secrets/hitly-android/keystore.env \
HITLY_ANDROID_EXPECTED_CERT_SHA256=<fingerprint from assetlinks.json> \
GOOGLE_SERVICES_JSON=~/secrets/hitly-firebase/google-services.json \
  scripts/build-android-apk.sh
```

Steps the script runs: clear any stale `*.apk` / `*.apk.sha256` from the output dir,
`yarn install --frozen-lockfile`, stage `google-services.json` when provided,
`expo prebuild -p android --clean`, restage the file in the generated
`android/` tree, patch the generated `android/app/build.gradle` (release signing from
env, `versionCode`), set `reactNativeArchitectures` (default `arm64-v8a,x86_64` —
64-bit only, so there is no 32-bit ARM APK and the build will not install on a
32-bit-only device),
`./gradlew assembleRelease`, then `apksigner verify` and the launcher-resource gate
below.

## Launcher-resource gate

A release APK that ships without generated launcher icons installs with the stock
Android robot and is easy to mistake for "working" (issue #205). After signing, the
script runs `aapt2 dump resources` on the APK and fails the build unless the
resource table actually contains the brand artwork, matched by resource **name**
as `mipmap`/`drawable` entries (e.g. `0x7f0d0001 drawable/ic_launcher_monochrome`):

- the launcher icon (`ic_launcher`)
- the round launcher icon (`ic_launcher_round`)
- the adaptive foreground layer (`ic_launcher_foreground`)
- the Android 13 themed monochrome layer (`ic_launcher_monochrome`)

Matching resource names instead of zip paths matters: release builds shorten
resource file names (`res/FGd.png`) and Expo ships the icon layers as `.webp` in
`mipmap`, so grepping `unzip` listings for `res/mipmap-*/ic_launcher.png`-style
paths rejected correct release APKs (issue #304). The gate stays strict — any of
the four names missing (or an unreadable resource table) fails the build.

The layers must come from `apps/mobile/assets/icons/` via `app.json`
(`expo.icon` + `expo.android.adaptiveIcon`); their geometry is guarded by
`apps/mobile/src/app-icons.test.ts`. If the gate fails, fix prebuild's icon
inputs — do not weaken the gate.

Output: `apps/mobile/dist-android/hitly-<versionName>-<sha8>.apk` and its checksum
sidecar `hitly-<versionName>-<sha8>.apk.sha256`, plus the APK SHA-256 and signer
fingerprint on stdout. The sidecar is `sha256sum` format with a bare filename, so
both files go to the GitHub Release together and anyone can check the download:

```sh
sha256sum -c hitly-0.9.0-1a2b3c4d.apk.sha256   # -> ...: OK
```

The sidecar is written only after every gate above passes, so a rejected build
never leaves a publishable pair behind.

- `versionName` comes from `apps/mobile/app.json` (`expo.version`).
- `versionCode` defaults to `git rev-list --count HEAD`, so later commits always upgrade
  in place. Override with `HITLY_ANDROID_VERSION_CODE`.
- Other options: `HITLY_ANDROID_ABIS`, `HITLY_ANDROID_OUT_DIR`, `HITLY_ALLOW_DIRTY=1`,
  `GOOGLE_SERVICES_JSON`, `HITLY_ANDROID_REQUIRE_PUSH=1`.

Not covered: Expo projectId / `googleServicesFile` app-config wiring, and store publishing.

Publishing the APK as a release asset — tagging, the GitHub Release, and uploading the
APK with its checksum — is [Cutting a release](release.md).
