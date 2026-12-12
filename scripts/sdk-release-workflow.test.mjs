import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Guards the release-credential window in `.github/workflows/sdk-release.yml`.
 *
 * The job writes an npm registry credential to `~/.npmrc`, and npm hands that file to
 * every script it runs — so a token written early is readable by `yarn install`'s
 * lifecycle scripts and by the scratch `npm install` in the tarball smoke test. These
 * tests pin what keeps it out of their reach:
 *
 * - the credential is carried by exactly one step, and that step sits immediately before
 *   publishing and never runs in a dry run;
 * - nothing else anywhere in the file mentions the credential — not another step, and not
 *   a job-level or workflow-level `env` (a `NODE_AUTH_TOKEN` on the job would put the
 *   token back into install, build and smoke, which is the regression this guards);
 * - the dependency, build, smoke and version steps, and the version-bump push, all
 *   precede it, and the credential file is deleted again once publishing is done;
 * - the surrounding safety rails are the ones the credential window assumes: manual
 *   trigger only, the two permissions and no more, no `registry-url` on `setup-node`, a
 *   main guard that actually refuses, and provenance checks that still run in a dry run.
 *
 * Dependency-free by design (like the other `scripts/*.test.mjs`): the workflow is read
 * with an indentation scanner rather than a YAML parser so `node --test` runs without
 * `node_modules`.
 */

const WORKFLOW = join(import.meta.dirname, '..', '.github', 'workflows', 'sdk-release.yml')
const DRY_RUN_GATE = '!inputs.dry_run'
const STEP_ITEM = /^ {6}- /

/**
 * Every way the registry credential can reach the job. Only the one credential step may
 * mention any of them, anywhere in the file: the whole file outside that step is scanned
 * for these, so the token cannot reappear as a job-level or workflow-level `env`, or on
 * a step that runs dependency code.
 */
const CREDENTIAL_MARKERS = ['NPM_BOOTSTRAP_TOKEN', 'NODE_AUTH_TOKEN', 'secrets.', '_authToken']

const source = readFileSync(WORKFLOW, 'utf8')
const lines = source.split('\n')
const stepsStart = lines.findIndex((line) => /^ {4}steps:\s*$/.test(line))
assert.notEqual(stepsStart, -1, 'the workflow must have a job `steps:` block')

/**
 * Drop YAML comments. The file explains the credential rule in prose that names the
 * secret and the npmrc key, and that documentation must not read as a credential
 * reference. A `#` only starts a comment when nothing but whitespace precedes it, which
 * is YAML's own rule.
 */
function stripComments(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n')
}

/** The offending line, so a failure names what to fix rather than just the marker. */
function offender(text) {
  const hit = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => CREDENTIAL_MARKERS.some((marker) => line.includes(marker)))
  return hit ?? 'no matching line'
}

/** A step of the `publish` job: its header, its lines, and the range of lines it spans. */
function parseSteps() {
  const steps = []
  let current = null
  // A comment sitting directly above a step documents that step, so it travels with it
  // rather than with the step it follows.
  let pending = []
  for (let index = stepsStart + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') continue
    if (STEP_ITEM.test(line)) {
      current = {
        header: line.trim(),
        block: [...pending.map((entry) => entry.text), line].join('\n'),
        first: pending.length > 0 ? pending[0].index : index,
        last: index,
      }
      pending = []
      steps.push(current)
      continue
    }
    const indent = line.length - line.trimStart().length
    if (indent < 6) break // the steps region is over
    if (!current) continue
    if (line.trimStart().startsWith('#') && indent < 8) {
      pending.push({ text: line, index })
      continue
    }
    current.block += `\n${line}`
    current.last = index
  }
  return steps
}

const steps = parseSteps()

function nameOf(step) {
  const named = step.header.match(/^- name:\s*(.+)$/)
  if (named) return named[1].trim()
  const used = step.header.match(/^- uses:\s*(.+)$/)
  return used ? used[1].trim() : step.header
}

/** The step-level condition, normalised so `${{ !inputs.dry_run }}` === `!inputs.dry_run`. */
function conditionOf(step) {
  const raw = step.block.match(/^ {8}if:\s*(.+)$/m)
  return raw ? raw[1].replace(/\$\{\{|\}\}/g, '').trim() : ''
}

function indexOfName(name) {
  const index = steps.findIndex((step) => nameOf(step) === name)
  assert.notEqual(index, -1, `the workflow must still contain a step named "${name}"`)
  return index
}

/** The real publish, as opposed to the `--dry-run` rehearsal of it. */
function isRealPublish(step) {
  return step.block.includes('publish:sdk') && !step.block.includes('--dry-run')
}

function isRehearsal(step) {
  return step.block.includes('publish:sdk') && step.block.includes('--dry-run')
}

/** A top-level YAML block (`on:`, `permissions:`) as text, comments included. */
function topLevelBlock(key) {
  const start = lines.findIndex((line) => line.startsWith(`${key}:`))
  assert.notEqual(start, -1, `the workflow must have a top-level \`${key}:\` block`)
  const body = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') continue
    if (line.length === line.trimStart().length) break // back to column 0: block is over
    body.push(line)
  }
  return body.join('\n')
}

const credentialSteps = steps.filter((step) =>
  CREDENTIAL_MARKERS.some((marker) => step.block.includes(marker)),
)

/** Everything past the single-step rule would make "the credential step" meaningless. */
function theCredentialStep() {
  assert.equal(
    credentialSteps.length,
    1,
    'exactly one step may carry the registry credential, found: ' +
      `${credentialSteps.map(nameOf).join(', ') || 'none'}`,
  )
  return credentialSteps[0]
}

test('every step of the publish job is discovered', () => {
  assert.equal(
    steps.length,
    lines.filter((line) => STEP_ITEM.test(line)).length,
    'the scanner must see every step item in the file',
  )
  for (const step of steps) assert.notEqual(nameOf(step), '', 'every step needs a name or a uses')
})

test('one step carries the registry credential, gated on a real release', () => {
  const [credential] = [theCredentialStep()]
  assert.match(
    credential.block,
    /secrets\.NPM_BOOTSTRAP_TOKEN/,
    'the credential step must read the secret itself, so no other step loads it',
  )
  assert.match(
    credential.block,
    /_authToken/,
    'the credential step must be the one that writes the npmrc auth token',
  )
  assert.equal(
    conditionOf(credential),
    DRY_RUN_GATE,
    `"${nameOf(credential)}" must be gated on ${DRY_RUN_GATE}: a rehearsal publishes nothing ` +
      'and must never load the secret',
  )
})

test('the credential step sits immediately before publishing', () => {
  const credential = theCredentialStep()
  const index = steps.indexOf(credential)
  const next = steps[index + 1]
  assert.ok(
    next && isRealPublish(next),
    `"${nameOf(credential)}" must be followed by the real publish step, found ` +
      `"${next ? nameOf(next) : 'end of the job'}"`,
  )
})

test('no other step in the job mentions the registry credential', () => {
  const credential = theCredentialStep()
  const outside = stripComments(
    lines.filter((_, index) => index < credential.first || index > credential.last).join('\n'),
  )
  for (const marker of CREDENTIAL_MARKERS) {
    assert.ok(
      !outside.includes(marker),
      `"${marker}" appears outside "${nameOf(credential)}", so a second place would hand the ` +
        `credential to a step that runs dependency code. Offending line: ${offender(outside)}`,
    )
  }
})

test('no workflow-level or job-level env carries the registry credential', () => {
  const header = stripComments(lines.slice(0, stepsStart).join('\n'))
  for (const marker of CREDENTIAL_MARKERS) {
    assert.ok(
      !header.includes(marker),
      `"${marker}" appears in the workflow or job header. A job-level env such as ` +
        `NODE_AUTH_TOKEN would put the token back into install, build and smoke. Offending ` +
        `line: ${offender(header)}`,
    )
  }
})

test('install, build, smoke and version steps run without the credential', () => {
  const credential = theCredentialStep()
  const credentialIndex = steps.indexOf(credential)
  const mustPrecede = [
    'Install dependencies',
    'Guard SDK package shape',
    'Build SDK packages',
    'Smoke-test the packaged tarballs',
    'Apply pending changesets',
    'Check the packages npm would receive',
  ]
  for (const name of mustPrecede) {
    const index = indexOfName(name)
    assert.ok(
      index < credentialIndex,
      `"${name}" runs dependency and pack scripts and must come before the credential step ` +
        `(saw ${index} vs ${credentialIndex})`,
    )
  }
})

test('the version bump is pushed before the credential is written', () => {
  const credential = theCredentialStep()
  const pushIndex = indexOfName('Commit and push the version bump')
  const credentialIndex = steps.indexOf(credential)
  assert.ok(
    pushIndex < credentialIndex,
    'the version-bump push must precede the credential step, so the token never outlives a ' +
      `step that can still fail the release (saw push ${pushIndex} vs credential ${credentialIndex})`,
  )
  const publishIndex = steps.findIndex(isRealPublish)
  assert.ok(
    publishIndex > pushIndex,
    'the version bump must be on the remote before anything is published from it',
  )
})

test('the credential file is deleted again once publishing is done', () => {
  const cleanupIndex = steps.findIndex(
    (step) => step.block.includes('.npmrc') && /\brm\b/.test(step.block),
  )
  assert.notEqual(
    cleanupIndex,
    -1,
    'a step must delete ~/.npmrc after publishing, so the credential does not sit in the ' +
      'home directory while the release is tagged and pushed',
  )
  const publishIndex = steps.findIndex(isRealPublish)
  assert.ok(
    cleanupIndex > publishIndex,
    `"${nameOf(steps[cleanupIndex])}" must run after the publish step, not before it`,
  )
  const tagIndex = steps.findIndex((step) => step.block.includes('changeset git-tag'))
  assert.ok(
    tagIndex === -1 || cleanupIndex < tagIndex,
    `"${nameOf(steps[cleanupIndex])}" must run before the tag step`,
  )
  assert.equal(
    conditionOf(steps[cleanupIndex]),
    DRY_RUN_GATE,
    'only a real release writes the credential, so only a real release needs to remove it',
  )
})

test('a dry run touches neither the credential nor the publish path', () => {
  for (const step of steps) {
    const touchesRegistry =
      step.block.includes('secrets.') || isRealPublish(step) || step.block.includes('git push')
    if (!touchesRegistry) continue
    assert.equal(
      conditionOf(step),
      DRY_RUN_GATE,
      `"${nameOf(step)}" can reach the registry or push, so it must be gated on ${DRY_RUN_GATE}`,
    )
  }
})

test('the workflow stays manual-only', () => {
  const triggers = [...topLevelBlock('on').matchAll(/^ {2}([A-Za-z_-]+):/gm)].map(
    (match) => match[1],
  )
  assert.deepEqual(
    triggers,
    ['workflow_dispatch'],
    'a release must stay a deliberate act: an automated trigger would run the publish path, ' +
      'and its credential, without a person choosing to release',
  )
})

test('the job holds only the permissions the release needs', () => {
  const scopes = [...topLevelBlock('permissions').matchAll(/^ {2}([A-Za-z_-]+):\s*(\S+)/gm)].map(
    (match) => `${match[1]}: ${match[2]}`,
  )
  assert.deepEqual(
    scopes.sort(),
    ['contents: write', 'id-token: write'],
    'the version-bump push needs contents: write and npm provenance needs id-token: write, and ' +
      'a credential-bearing job must not hold any more than that',
  )
})

test('setup-node is not handed a registry url', () => {
  const setupNode = steps.find((step) => step.block.includes('actions/setup-node'))
  assert.ok(setupNode, 'the workflow must still set up Node')
  assert.ok(
    !setupNode.block.includes('registry-url'),
    'setup-node must not be given registry-url: it writes an always-present npmrc auth line, ' +
      'and an empty token makes npm fail instead of falling back to trusted publishing',
  )
})

test('the main guard really refuses anything but main', () => {
  const guards = steps.filter((step) => step.block.includes('refs/heads/main'))
  assert.equal(guards.length, 1, 'exactly one step may gate the release on the branch')
  const [guard] = guards
  assert.equal(
    conditionOf(guard),
    DRY_RUN_GATE,
    `"${nameOf(guard)}" is the release guard and must run on every real release`,
  )
  assert.match(
    guard.block,
    /GITHUB_REF/,
    `"${nameOf(guard)}" must compare the ref it is running on, not just mention the branch name ` +
      'in passing — a guard that only prints refs/heads/main releases from any branch',
  )
  assert.match(guard.block, /exit 1/, `"${nameOf(guard)}" must fail the job, not warn`)
})

test('provenance is checked in a dry run and the dry run rehearses the publish', () => {
  const provenanceIndex = indexOfName('Check provenance preconditions')
  assert.equal(
    conditionOf(steps[provenanceIndex]),
    '',
    'provenance preconditions must also be checked in a dry run, so a release that would fail ' +
      'fails the rehearsal too',
  )
  assert.ok(
    steps.some(isRehearsal),
    'the dry run must still rehearse the publish so it proves the release path',
  )
})

test('the version step is a no-op when no changeset is pending', () => {
  const step = steps[indexOfName('Apply pending changesets')]
  assert.match(step.block, /yarn version-packages/, 'the step must still apply changesets')
  // `changeset version` exits 1 on "No unreleased changesets found", so a re-run after a
  // failed release — the bump is already on main — would die here unless the run is
  // conditional on a changeset actually being pending.
  assert.match(
    step.block,
    /if\b[\s\S]*then[\s\S]*yarn version-packages/,
    'yarn version-packages must run only under a guard, not unconditionally',
  )
  assert.match(
    step.block,
    /\.changeset/,
    'the guard must look for pending changeset files in .changeset',
  )
  assert.match(
    step.block,
    /README\.md/,
    'the guard must not count .changeset/README.md as a pending changeset',
  )
})

test('the version-bump commit is skipped when there is nothing to commit', () => {
  const step = steps[indexOfName('Commit and push the version bump')]
  const staged = step.block.match(/git add -- ([^\n]+)/)
  assert.ok(staged, 'the step must stage its paths with `git add -- <paths>`')
  const guarded = step.block.match(/if ! git diff --quiet[^\n]*-- ([^;]+); then/)
  assert.ok(
    guarded,
    'git commit must run only under a `git diff --quiet` guard, so a re-run whose bump is ' +
      'already on main does not fail on an empty commit',
  )
  assert.match(step.block, /git diff --quiet[^\n]*; then[\s\S]*git commit/)
  assert.deepEqual(
    guarded[1].trim().split(/\s+/).sort(),
    staged[1].trim().split(/\s+/).sort(),
    'the nothing-to-commit guard must cover exactly the paths the commit stages, so a bump ' +
      'that only deletes changesets still gets committed',
  )
})
