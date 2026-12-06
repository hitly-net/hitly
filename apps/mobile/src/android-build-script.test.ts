import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// scripts/build-android-apk.sh drives expo prebuild + gradle, neither of which
// exists in CI or on most laptops. Same pattern as ios-build-script.test.ts:
// run the real script against a throwaway repo whose toolchain is stub
// binaries, and assert what it did — including the #205 launcher-resource
// gate that refuses an APK without the brand's launcher artwork.

const srcDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(srcDir, '..', '..', '..')
const scriptPath = join(repoRoot, 'scripts', 'build-android-apk.sh')
const docsPath = join(repoRoot, 'docs', 'android-apk-build.md')

const GOOD_CERT = 'aabbccdd00112233aabbccdd00112233aabbccdd00112233aabbccdd00112233'

// Release-shaped `aapt2 dump resources` output: zip paths are shortened by
// the release optimizer and Expo ships the icon layers as .webp in mipmap,
// which is exactly what tripped the old zip-path gate (issue #304).
const BASE_RESOURCES = [
  '--- package ID: 0x7f',
  '  resource 0x7f0e0000 mipmap/ic_launcher (anydpi-v26) (file) res/aa.xml type=XML',
  '  resource 0x7f0e0000 mipmap/ic_launcher (mdpi) (file) res/ab.png type=PNG',
  '  resource 0x7f0e0001 mipmap/ic_launcher_round (mdpi) (file) res/ac.webp type=WEBP',
  '  resource 0x7f0d0000 drawable/ic_launcher_foreground (xxhdpi) (file) res/ad.webp type=WEBP',
  '  resource 0x7f0d0001 drawable/ic_launcher_monochrome (xxhdpi) (file) res/ae.webp type=WEBP',
]

function writeExec(path: string, body: string) {
  writeFileSync(path, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, { encoding: 'utf8', mode: 0o755 })
  chmodSync(path, 0o755)
}

function git(cwd: string, args: string[]) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${(r.stderr || r.stdout || '').slice(0, 400)}`)
}

/** Fake checkout with just enough shape for the script's git/node steps. */
function initRepo(tmp: string): string {
  const repo = join(tmp, 'repo')
  mkdirSync(join(repo, 'apps', 'mobile'), { recursive: true })
  writeFileSync(
    join(repo, 'apps', 'mobile', 'package.json'),
    `${JSON.stringify({ name: '@hitly/mobile', private: true, version: '0.0.2' }, null, 2)}\n`,
  )
  writeFileSync(
    join(repo, 'apps', 'mobile', 'app.json'),
    `${JSON.stringify({ expo: { name: 'HITLy', slug: 'hitly', version: '0.0.2' } }, null, 2)}\n`,
  )
  writeFileSync(join(repo, '.gitignore'), 'apps/mobile/android/\napps/mobile/dist-android/\n')
  git(repo, ['init', '-q'])
  git(repo, ['config', 'user.email', 'android-script-test@example.com'])
  git(repo, ['config', 'user.name', 'android-script-test'])
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-qm', 'init'])
  return repo
}

/** `expo prebuild` stand-in: generate the android/ tree gradle expects. */
function writeStubs(bin: string, rec: string) {
  const log = join(rec, 'commands.log')
  writeExec(
    join(bin, 'yarn'),
    `echo "yarn $*" >> "${log}"
if [[ -n "\${HITLY_ANDROID_KEYSTORE_PASSWORD:-}" || -n "\${HITLY_ANDROID_KEY_PASSWORD:-}" ]]; then
  echo "yarn:saw-password" >> "${log}"
else
  echo "yarn:no-password" >> "${log}"
fi`,
  )
  writeExec(
    join(bin, 'npx'),
    `echo "npx $*" >> "${log}"
if [[ -n "\${HITLY_ANDROID_KEYSTORE_PASSWORD:-}" || -n "\${HITLY_ANDROID_KEY_PASSWORD:-}" ]]; then
  echo "npx:saw-password" >> "${log}"
else
  echo "npx:no-password" >> "${log}"
fi
if [[ " $* " == *" prebuild "* ]]; then
  android="\${HITLY_REPO_ROOT}/apps/mobile/android"
  mkdir -p "\${android}/app"
  cat > "\${android}/app/build.gradle" <<'GRADLE'
android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
        }
    }
    defaultConfig {
        versionCode 1
        versionName "0.0.2"
    }
}
GRADLE
  : > "\${android}/gradle.properties"
  cat > "\${android}/gradlew" <<'GRADLEW'
#!/usr/bin/env bash
set -euo pipefail
echo "gradlew $*" >> "${log}"
if [[ -n "\${HITLY_ANDROID_KEYSTORE_PASSWORD:-}" || -n "\${HITLY_ANDROID_KEY_PASSWORD:-}" ]]; then
  echo "gradlew:saw-password" >> "${log}"
else
  echo "gradlew:no-password" >> "${log}"
fi
mkdir -p app/build/outputs/apk/release
printf 'PK\\x03\\x04fake-apk' > app/build/outputs/apk/release/app-release.apk
GRADLEW
  chmod +x "\${android}/gradlew"
fi`,
  )
  // apksigner and aapt2 are resolved via $ANDROID_HOME/build-tools/*, not PATH.
  const sdk = join(rec, 'sdk', 'build-tools', '36.0.0')
  mkdirSync(sdk, { recursive: true })
  writeExec(
    join(sdk, 'apksigner'),
    `echo "apksigner $*" >> "${log}"
if [[ " $* " == *"--print-certs"* ]]; then
  echo "Signer #1 certificate SHA-256 digest: ${GOOD_CERT}"
fi`,
  )
  // aapt2 dump resources prints the resource table the test asked for.
  writeExec(
    join(sdk, 'aapt2'),
    `echo "aapt2 $*" >> "${log}"
if [[ " $* " == *"dump resources"* ]]; then
  cat "\${HITLY_TEST_AAPT2_RESOURCES}"
fi`,
  )
}

type RunResult = { status: number | null; stdout: string; stderr: string; log: string; apkDir: string }

function runScript(tmp: string, resources: string[], extraEnv: Record<string, string | null> = {}): RunResult {
  const repo = initRepo(tmp)
  const bin = join(tmp, 'bin')
  const rec = join(tmp, 'rec')
  const outDir = join(tmp, 'out')
  mkdirSync(bin, { recursive: true })
  mkdirSync(rec, { recursive: true })
  mkdirSync(join(tmp, 'java'), { recursive: true })
  writeStubs(bin, rec)

  const keystore = join(tmp, 'release.jks')
  writeFileSync(keystore, 'not-a-real-keystore')
  const apkList = join(tmp, 'aapt2-resources.txt')
  writeFileSync(apkList, `${resources.join('\n')}\n`)

  const env: Record<string, string> = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HITLY_REPO_ROOT: repo,
    HITLY_ANDROID_SIGNING_ENV: '',
    GOOGLE_SERVICES_JSON: '',
    JAVA_HOME: join(tmp, 'java'),
    ANDROID_HOME: join(rec, 'sdk'),
    HITLY_ANDROID_KEYSTORE_FILE: keystore,
    HITLY_ANDROID_KEYSTORE_PASSWORD: 'test-keystore-password',
    HITLY_ANDROID_KEY_ALIAS: 'hitly-release',
    HITLY_ANDROID_KEY_PASSWORD: 'test-key-password',
    HITLY_ANDROID_OUT_DIR: outDir,
    HITLY_ANDROID_VERSION_CODE: '4242',
    HITLY_ANDROID_EXPECTED_CERT_SHA256: GOOD_CERT.toUpperCase().replace(/(.{2})(?!$)/g, '$1:'),
    HITLY_TEST_AAPT2_RESOURCES: apkList,
  }
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === null) delete env[key]
    else env[key] = value
  }

  const r = spawnSync('bash', [scriptPath], {
    encoding: 'utf8',
    env,
  })
  const log = existsSync(join(rec, 'commands.log')) ? readFileSync(join(rec, 'commands.log'), 'utf8') : ''
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, log, apkDir: outDir }
}

test('build script exists and is documented', () => {
  assert.ok(existsSync(scriptPath), 'scripts/build-android-apk.sh missing')
  const docs = readFileSync(docsPath, 'utf8')
  assert.match(docs, /scripts\/build-android-apk\.sh/)
  assert.match(docs, /Launcher-resource gate/i)
  assert.match(docs, /aapt2 dump resources/)
  assert.match(docs, /ic_launcher_foreground/)
  assert.match(docs, /ic_launcher_monochrome/)
  assert.match(docs, /\.apk\.sha256/)
  assert.match(docs, /sha256sum -c/)
})

test('the release runbook pins the steps that keep a release honest', () => {
  const runbook = readFileSync(join(repoRoot, 'docs', 'release.md'), 'utf8')
  // The changelog promises push, so the runbook has to make a push-less build fail.
  assert.match(runbook, /GOOGLE_SERVICES_JSON/)
  assert.match(runbook, /HITLY_ANDROID_REQUIRE_PUSH=1/)
  // A machine pointed at the wrong keystore must not be able to publish.
  assert.match(runbook, /HITLY_ANDROID_EXPECTED_CERT_SHA256/)
  assert.match(runbook, /apksigner verify --print-certs/)
  // Annotated tag, pushed before the Release exists.
  assert.match(runbook, /git tag -a v0\.9\.0/)
  assert.match(runbook, /git push origin v0\.9\.0/)
  assert.match(runbook, /gh release create v0\.9\.0/)
  assert.match(runbook, /64-bit/)
  // Issue #300: the runbook must not leave the signing passwords exported in the
  // shell that goes on to publish.
  assert.match(runbook, /unset HITLY_ANDROID_KEYSTORE_PASSWORD HITLY_ANDROID_KEY_PASSWORD/)
  assert.ok(
    runbook.indexOf('unset HITLY_ANDROID_KEYSTORE_PASSWORD') < runbook.indexOf('gh release create v0.9.0'),
    'the runbook must drop the signing passwords before gh release create',
  )
})

test('happy path: prebuild --clean, assembleRelease, verified APK with launcher resources', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES())
  assert.equal(r.status, 0, `script failed: ${r.stderr.slice(0, 600)}`)
  assert.match(r.log, /npx expo prebuild --platform android --no-install --clean/)
  assert.match(r.log, /gradlew --no-daemon assembleRelease/)
  assert.match(r.log, /apksigner verify/)
  assert.match(r.log, /aapt2 dump resources/)
  const produced = readdirNames(r.apkDir).sort()
  const apkPattern = /^hitly-0\.0\.2-[0-9a-f]{8}\.apk$/
  assert.deepEqual(produced.filter((n) => apkPattern.test(n) || apkPattern.test(n.replace(/\.sha256$/, ''))), produced,
    `unexpected output dir contents: ${produced.join(', ')}`)
  const apk = produced.find((n) => apkPattern.test(n))
  assert.ok(apk, 'no APK produced')
  assert.deepEqual(produced, [apk, `${apk}.sha256`], 'expected the APK and its checksum sidecar')
  // The sidecar is what a reviewer runs against the downloaded asset, so it has
  // to verify from the download directory with no path massaging.
  const check = spawnSync('sha256sum', ['-c', `${apk}.sha256`], { cwd: r.apkDir, encoding: 'utf8' })
  assert.equal(check.status, 0, `sha256sum -c failed: ${check.stdout}${check.stderr}`)
  assert.match(r.stdout, /launcher:.*resource names verified by aapt2/)
  assert.match(r.stdout, /checksum:.*\.apk\.sha256/)
  // Signing material must never reach build output.
  assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /test-keystore-password|test-key-password/)
})

// Issue #300: the signing passwords must only ever exist in the environment of the
// gradle signing step — never in yarn install, expo prebuild, or any hook they run.
function assertPasswordsOnlyReachGradle(r: RunResult): void {
  assert.match(r.log, /yarn:no-password/, 'yarn install must not see the signing passwords')
  assert.doesNotMatch(r.log, /yarn:saw-password/)
  assert.match(r.log, /npx:no-password/, 'expo prebuild must not see the signing passwords')
  assert.doesNotMatch(r.log, /npx:saw-password/)
  assert.match(r.log, /gradlew:saw-password/, 'gradle must still receive the signing passwords')
}

test('signing passwords in the parent env stay out of yarn install and expo prebuild', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES())
  assert.equal(r.status, 0, `script failed: ${r.stderr.slice(0, 600)}`)
  assertPasswordsOnlyReachGradle(r)
})

test('signing passwords from HITLY_ANDROID_SIGNING_ENV stay out of yarn install and expo prebuild', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  // The signing env file is sourced under `set -a`, which auto-exports everything
  // it contains — the containment must cover this path too.
  const signingEnvFile = join(tmp, 'keystore.env')
  writeFileSync(
    signingEnvFile,
    [
      `HITLY_ANDROID_KEYSTORE_FILE=${join(tmp, 'release.jks')}`,
      'HITLY_ANDROID_KEYSTORE_PASSWORD=file-keystore-password',
      'HITLY_ANDROID_KEY_ALIAS=hitly-release',
      'HITLY_ANDROID_KEY_PASSWORD=file-key-password',
      '',
    ].join('\n'),
  )
  const r = runScript(tmp, GOOD_APK_RESOURCES(), {
    HITLY_ANDROID_SIGNING_ENV: signingEnvFile,
    HITLY_ANDROID_KEYSTORE_FILE: null,
    HITLY_ANDROID_KEYSTORE_PASSWORD: null,
    HITLY_ANDROID_KEY_ALIAS: null,
    HITLY_ANDROID_KEY_PASSWORD: null,
  })
  assert.equal(r.status, 0, `script failed: ${r.stderr.slice(0, 600)}`)
  assertPasswordsOnlyReachGradle(r)
  assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /file-keystore-password|file-key-password/)
})

test('gate fails when the APK has no ic_launcher resource', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES().filter((l) => !/mipmap\/ic_launcher[ (]/.test(l)))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no launcher icon resource ic_launcher\b/)
  assertNothingPublishable(r.apkDir)
})

test('gate fails when the APK has no ic_launcher_round resource', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES().filter((l) => !/mipmap\/ic_launcher_round/.test(l)))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no launcher icon resource ic_launcher_round/)
  assertNothingPublishable(r.apkDir)
})

test('gate fails when the APK has no ic_launcher_foreground resource', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES().filter((l) => !/ic_launcher_foreground/.test(l)))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no adaptive foreground layer resource ic_launcher_foreground/)
  assertNothingPublishable(r.apkDir)
})

test('gate fails when the APK has no ic_launcher_monochrome resource', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES().filter((l) => !/ic_launcher_monochrome/.test(l)))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no themed monochrome layer resource ic_launcher_monochrome/)
  assertNothingPublishable(r.apkDir)
})

// The gate must fail closed if the resource table cannot be read at all, not
// treat an empty dump as "no launcher resources requested".
test('gate fails when aapt2 produces no resource table', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, ['--- package ID: 0x7f'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no launcher icon resource ic_launcher\b/)
  assertNothingPublishable(r.apkDir)
})

// Issue #311: a real `aapt2 dump resources` is ~1.4 MB. grep -q exits at the
// first match, so with a dump well over the pipe buffer (64 KB on Linux) the
// writer died of SIGPIPE and `set -o pipefail` turned that into status 141 —
// the gate read a present resource as missing and rejected a correct release
// APK. This dump is larger than the real one and all four launcher resources
// sit near the start, so grep exits while ~1.5 MB is still unwritten and the
// false failure is deterministic.
test('gate passes on a large resource dump with the launcher resources near the start', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const filler = Array.from(
    { length: 20000 },
    (_, i) =>
      `  resource 0x7f0f${(i % 0x10000).toString(16).padStart(4, '0')} string/filler_${i} (mdpi) (file) res/f${i}.png type=PNG`,
  )
  const r = runScript(tmp, [...GOOD_APK_RESOURCES(), ...filler])
  assert.equal(r.status, 0, `script false-failed on a large dump: ${r.stderr.slice(0, 600)}`)
  assert.match(r.stdout, /launcher:.*resource names verified by aapt2/)
  const produced = readdirNames(r.apkDir).sort()
  assert.equal(produced.length, 2, `expected only the APK and its sidecar, got ${produced.join(', ')}`)
})

test('gate fails when the signer does not match the expected cert', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES(), {
    HITLY_ANDROID_EXPECTED_CERT_SHA256: 'ff'.repeat(32),
  })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /does not match HITLY_ANDROID_EXPECTED_CERT_SHA256/)
  assertNothingPublishable(r.apkDir)
})

// A release is published by copying whatever is in the output dir, so nothing
// may survive a rejected build: not the APK, and above all not a checksum that
// would pass against a different file.
function assertNothingPublishable(dir: string) {
  const left = readdirNames(dir).filter((n) => n.endsWith('.apk') || n.endsWith('.apk.sha256'))
  assert.deepEqual(left, [], `rejected build left ${left.join(', ')} in the output dir`)
}

test('the checksum sidecar is sha256sum format and verifies from any directory', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES())
  assert.equal(r.status, 0, `script failed: ${r.stderr.slice(0, 600)}`)
  const apk = readdirNames(r.apkDir).find((n) => n.endsWith('.apk'))
  assert.ok(apk)
  const sidecar = readFileSync(join(r.apkDir, `${apk}.sha256`), 'utf8')
  // Bare basename, two spaces, no leading path — what `sha256sum` itself writes,
  // and the only form that survives being downloaded next to the APK.
  assert.match(sidecar, /^[0-9a-f]{64} {2}[^\s/\\]+\.apk\n$/)
  const downloadDir = join(tmp, 'download')
  mkdirSync(downloadDir)
  for (const name of [apk, `${apk}.sha256`]) {
    writeFileSync(join(downloadDir, name), readFileSync(join(r.apkDir, name)))
  }
  const check = spawnSync('sha256sum', ['-c', `${apk}.sha256`], { cwd: downloadDir, encoding: 'utf8' })
  assert.equal(check.status, 0, `verification failed away from the build dir: ${check.stdout}${check.stderr}`)
  assert.match(check.stdout, /OK/)
  // A tampered APK must not verify.
  writeFileSync(join(downloadDir, apk), 'tampered')
  const tampered = spawnSync('sha256sum', ['-c', `${apk}.sha256`], { cwd: downloadDir, encoding: 'utf8' })
  assert.equal(tampered.status, 1, 'a modified APK must fail checksum verification')
})

test('a previous build is cleared from the output dir before building', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const staleApk = join(tmp, 'out', 'hitly-0.0.1-00000000.apk')
  mkdirSync(join(tmp, 'out'), { recursive: true })
  writeFileSync(staleApk, 'an APK from some earlier release')
  writeFileSync(`${staleApk}.sha256`, `${'0'.repeat(64)}  hitly-0.0.1-00000000.apk\n`)
  const r = runScript(tmp, GOOD_APK_RESOURCES())
  assert.equal(r.status, 0, `script failed: ${r.stderr.slice(0, 600)}`)
  const produced = readdirNames(r.apkDir)
  assert.ok(!produced.includes('hitly-0.0.1-00000000.apk'), 'the stale APK survived the build')
  assert.ok(!produced.includes('hitly-0.0.1-00000000.apk.sha256'), 'the stale checksum survived the build')
  assert.equal(produced.length, 2, `expected only this build's pair, got ${produced.join(', ')}`)
})

test('the build is skipped when push is required and no Firebase config is given', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const r = runScript(tmp, GOOD_APK_RESOURCES(), {
    HITLY_ANDROID_REQUIRE_PUSH: '1',
    GOOGLE_SERVICES_JSON: '',
  })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /push is required \(HITLY_ANDROID_REQUIRE_PUSH=1\)/)
  assertNothingPublishable(r.apkDir)
  // Failing before the toolchain runs is the point: no half-build, no wasted gradle.
  assert.doesNotMatch(r.log, /assembleRelease/)
})

test('the build is skipped when the required Firebase config cannot be read or parsed', () => {
  const missingTmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const missing = runScript(missingTmp, GOOD_APK_RESOURCES(), {
    HITLY_ANDROID_REQUIRE_PUSH: '1',
    GOOGLE_SERVICES_JSON: join(missingTmp, 'nope', 'google-services.json'),
  })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /GOOGLE_SERVICES_JSON is not readable/)
  assertNothingPublishable(missing.apkDir)

  const badTmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const bad = join(badTmp, 'google-services.json')
  writeFileSync(bad, '{not json')
  const r = runScript(badTmp, GOOD_APK_RESOURCES(), {
    HITLY_ANDROID_REQUIRE_PUSH: '1',
    GOOGLE_SERVICES_JSON: bad,
  })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /not valid JSON/)
  assertNothingPublishable(r.apkDir)
})

test('with a Firebase config the build ships push', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hitly-android-build-'))
  const gs = join(tmp, 'google-services.json')
  writeFileSync(gs, JSON.stringify({ project_info: { project_id: 'hitly-mobile' } }))
  const r = runScript(tmp, GOOD_APK_RESOURCES(), {
    HITLY_ANDROID_REQUIRE_PUSH: '1',
    GOOGLE_SERVICES_JSON: gs,
  })
  assert.equal(r.status, 0, `script failed: ${r.stderr.slice(0, 600)}`)
  assert.match(r.stdout, /FCM config:.*google-services\.json staged/)
  assert.ok(existsSync(join(tmp, 'repo', 'apps', 'mobile', 'google-services.json')))
  assert.ok(existsSync(join(tmp, 'repo', 'apps', 'mobile', 'android', 'app', 'google-services.json')))
})

function GOOD_APK_RESOURCES(): string[] {
  return [...BASE_RESOURCES]
}

function readdirNames(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir) : []
}
