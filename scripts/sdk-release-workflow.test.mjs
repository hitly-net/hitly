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
 * tests pin the two rules that keep it out of their reach: the credential is written by
 * exactly one step, and that step sits immediately before publishing and never runs in a
 * dry run.
 *
 * Dependency-free by design (like the other `scripts/*.test.mjs`): the workflow is read
 * with an indentation scanner rather than a YAML parser so `node --test` runs without
 * `node_modules`.
 */

const WORKFLOW = join(import.meta.dirname, '..', '.github', 'workflows', 'sdk-release.yml')
const DRY_RUN_GATE = '!inputs.dry_run'
const STEP_ITEM = /^ {6}- /

const source = readFileSync(WORKFLOW, 'utf8')
const lines = source.split('\n')
const stepsStart = lines.findIndex((line) => /^ {4}steps:\s*$/.test(line))
assert.notEqual(stepsStart, -1, 'the workflow must have a job `steps:` block')

/** A step of the `publish` job: its header line plus every line that belongs to it. */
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
      current = { header: line.trim(), block: [...pending, line].join('\n') }
      pending = []
      steps.push(current)
      continue
    }
    const indent = line.length - line.trimStart().length
    if (indent < 6) break // the steps region is over
    if (!current) continue
    if (line.trimStart().startsWith('#') && indent < 8) {
      pending.push(line)
      continue
    }
    current.block += `\n${line}`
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

const credentialSteps = steps.filter((step) => step.block.includes('NPM_BOOTSTRAP_TOKEN'))

test('every step of the publish job is discovered', () => {
  assert.equal(
    steps.length,
    lines.filter((line) => STEP_ITEM.test(line)).length,
    'the scanner must see every step item in the file',
  )
  for (const step of steps) assert.notEqual(nameOf(step), '', 'every step needs a name or a uses')
})

test('one step writes the registry credential, gated on a real release', () => {
  assert.equal(
    credentialSteps.length,
    1,
    'exactly one step may reference NPM_BOOTSTRAP_TOKEN, found: ' +
      `${credentialSteps.map(nameOf).join(', ') || 'none'}`,
  )
  const [credential] = credentialSteps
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
  const [credential] = credentialSteps
  const index = steps.indexOf(credential)
  const next = steps[index + 1]
  assert.ok(
    next && isRealPublish(next),
    `"${nameOf(credential)}" must be followed by the real publish step, found ` +
      `"${next ? nameOf(next) : 'end of the job'}"`,
  )
})

test('nothing earlier in the job touches a secret or an auth token', () => {
  const [credential] = credentialSteps
  const earlier = steps.slice(0, steps.indexOf(credential))
  for (const step of earlier) {
    assert.ok(
      !step.block.includes('secrets.'),
      `"${nameOf(step)}" runs before the credential step and must not reference a secret`,
    )
    assert.ok(
      !step.block.includes('_authToken'),
      `"${nameOf(step)}" runs before the credential step and must not write an auth token`,
    )
  }
})

test('install, build, smoke and version steps run without the credential', () => {
  const [credential] = credentialSteps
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

test('the trigger, permissions, main guard and provenance checks are intact', () => {
  const jobHeader = lines.slice(0, stepsStart).join('\n')
  assert.match(source, /^on:\n {2}workflow_dispatch:$/m, 'the workflow stays manual-only')
  assert.match(jobHeader, /^ {4}environment: npm\b/m, 'the job stays bound to the npm environment')
  assert.match(source, /^ {2}contents: write\b/m, 'the version-bump push still needs contents: write')
  assert.match(source, /^ {2}id-token: write\b/m, 'npm provenance still needs id-token: write')

  const provenanceIndex = indexOfName('Check provenance preconditions')
  assert.equal(
    conditionOf(steps[provenanceIndex]),
    '',
    'provenance preconditions must also be checked in a dry run, so a release that would fail ' +
      'fails the rehearsal too',
  )
  assert.ok(
    steps.some((step) => conditionOf(step) === DRY_RUN_GATE && step.block.includes('refs/heads/main')),
    'a real release must still be refused from anything but main',
  )
  assert.ok(
    steps.some(isRehearsal),
    'the dry run must still rehearse the publish so it proves the release path',
  )
})
