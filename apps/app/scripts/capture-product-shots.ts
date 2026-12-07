/**
 * Captures the committed HITLy marketing rasters that hitly.net shows as its
 * social preview card and on the home page:
 *
 *   apps/web/public/marketing/og-default.png   (1200×630 @2x — og:image / twitter:image)
 *   apps/web/public/marketing/product-inbox.png (1280×800 @2x — home-page screenshot)
 *
 * The card must be the real product, so nothing here mocks UI: the script
 * talks to a RUNNING @hitly/app, seeds a synthetic demo account through the
 * product's own surfaces (Better Auth sign-up, REST approval ingest, REST
 * decide), signs in through /login in a real Chromium, and photographs /inbox.
 *
 *   docker compose up -d db
 *   DATABASE_URL=postgres://hitly:hitly@localhost:5432/hitly yarn workspace @hitly/db db:migrate
 *   yarn workspace @hitly/app dev                                  # serves :3001
 *   yarn workspace @hitly/app add -D playwright                    # first run only;
 *   yarn workspace @hitly/app exec playwright install chromium     #   keep it OUT of
 *                                                                  #   package.json/yarn.lock
 *   yarn workspace @hitly/app shots:capture                        # writes the PNGs
 *
 * Environment:
 *   DATABASE_URL              required — the same DSN the app above uses
 *   HITLY_CAPTURE_APP_URL     default http://localhost:3001
 *   HITLY_CAPTURE_OUT_DIR     default <repo>/apps/web/public/marketing
 *
 * Every seeded value is synthetic: demo@hitly.test, invented order ids and
 * amounts, invented campaign counts, example.com/.test callback URLs that are
 * never called (the one decided item is created without a callback URL, so
 * the http plugin skips resume delivery entirely). Re-runs delete the previous
 * demo account first, so the shots stay comparable; timestamps are relative
 * ("just now"), so determinism is best-effort here — unlike the byte-identical
 * brand-icon generator, these files are refreshed whenever the inbox UI moves.
 *
 * It lives in apps/app (writing into apps/web) because seeding needs this
 * app's schema and key helpers; the assets belong to the marketing site.
 */
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import pg from 'pg'
import {
  memberships,
  projectApiKeys,
  projectChannels,
  projectMemberships,
  projects,
  users,
  workspaces,
} from '@hitly/db/schema'
import { generateApiKey, generateResumeSecret } from '../lib/keys'
import { newId } from '../lib/ids'

const APP_URL = (process.env.HITLY_CAPTURE_APP_URL ?? 'http://localhost:3001').replace(/\/$/, '')
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://hitly:hitly@localhost:5432/hitly'
const OUT_DIR =
  process.env.HITLY_CAPTURE_OUT_DIR ??
  resolve(dirname(fileURLToPath(import.meta.url)), '../../../apps/web/public/marketing')

const DEMO = { name: 'HITLy Demo', email: 'demo@hitly.test', password: 'HitlyCapture!23' }

const OG_FILE = 'og-default.png'
const INBOX_FILE = 'product-inbox.png'

type SeedProject = {
  name: string
  description: string
  plugin: 'mastra' | 'http'
}

const SEED_PROJECTS: SeedProject[] = [
  {
    name: 'Support automation',
    description: 'Mastra support agent: refunds, ticket closures, outbound replies.',
    plugin: 'mastra',
  },
  {
    name: 'Growth automation',
    description: 'n8n lifecycle campaigns with a HITLy gate before send.',
    plugin: 'http',
  },
]

/** Approval requests posted through POST /api/v1/approvals with a project key. */
type SeedApproval = {
  project: string
  idempotencyKey: string
  body: Record<string, unknown>
  /** Decided with `decision: 'accept'` after ingest instead of staying pending. */
  decide?: boolean
}

const SEED_APPROVALS: SeedApproval[] = [
  {
    project: 'Support automation',
    idempotencyKey: 'capture-refund-1842',
    body: {
      plugin: 'mastra',
      kind: 'workflow',
      workflowId: 'refund-approval',
      runId: 'run_01JHITLYREFUND1842',
      stepId: 'issue_refund',
      agentName: 'Support agent',
      toolName: 'billing.refund',
      riskTier: 'high',
      policyId: 'refund-over-threshold',
      policyRationale: 'Refunds above the €25 auto-approval threshold need a human.',
      action: {
        name: 'issue_refund',
        args: { orderId: 'ORD-1842', amount: 42.0, currency: 'EUR', reason: 'duplicate charge' },
      },
      suspendPayload: {
        reason: 'Duplicate charge reported by a Pro customer; refund exceeds the auto-approval limit.',
        contextMarkdown:
          'Order **ORD-1842** was charged twice at 09:12 UTC. Stripe reports two `succeeded` charges of €42.00 for the same invoice.',
      },
      // Never contacted: this item stays pending in the screenshot.
      mastraBaseUrl: 'https://mastra.example.test',
    },
  },
  {
    project: 'Support automation',
    idempotencyKey: 'capture-close-ticket-9031',
    body: {
      plugin: 'mastra',
      kind: 'agent',
      agentId: 'support-agent',
      agentName: 'Support agent',
      runId: 'run_01JHITLYCLOSE9031',
      toolCallId: 'call_close_ticket_9031',
      toolName: 'zendesk.close_ticket',
      riskTier: 'medium',
      action: {
        name: 'close_ticket',
        args: { ticketId: 'TCK-9031', resolution: 'duplicate_billing_refund', sendSurvey: false },
      },
      suspendPayload: {
        reason: 'Agent wants to close the ticket once the refund above has been approved.',
      },
      mastraBaseUrl: 'https://mastra.example.test',
    },
  },
  {
    project: 'Growth automation',
    idempotencyKey: 'capture-winback-email',
    body: {
      plugin: 'http',
      runId: 'exec_01JHITLYWINBACK1',
      // An ask_user row: the reviewer answers a typed question, so the inbox
      // titles this row with the headline instead of the action name.
      actionName: 'ask_user',
      prompt: 'Send the December win-back email to 1,240 lapsed customers?',
      answerSchema: {
        type: 'single',
        options: [
          { value: 'send_now', label: 'Send it now' },
          { value: 'send_monday', label: 'Hold until Monday 09:00' },
          { value: 'revise', label: 'Send back for revision' },
        ],
      },
      args: { segment: 'lapsed-2026-11', recipients: 1240, templateId: 'winback-december' },
      metadata: { systemId: 'campaign-tool', environment: 'production', source: 'n8n Wait' },
      // Never contacted: this item stays pending in the screenshot.
      resumeUrl: 'https://n8n.example.test/webhook/hitly/winback',
    },
  },
  {
    project: 'Growth automation',
    idempotencyKey: 'capture-publish-article',
    decide: true,
    body: {
      plugin: 'http',
      runId: 'exec_01JHITLYPUBLISH07',
      actionName: 'publish_article',
      prompt: 'Publish the December product update to hitly.net/blog',
      args: { slug: 'december-product-update', wordCount: 812, scheduledFor: '2026-12-04T09:00:00Z' },
      metadata: { systemId: 'cms', environment: 'production', source: 'n8n Wait' },
      // No resumeUrl on purpose: the http plugin then delivers no callback, so
      // the decision stays `decided` and nothing dials out to an example URL.
    },
  },
]

function log(message: string) {
  console.log(`[shots] ${message}`)
}

function fail(message: string): never {
  console.error(`[shots] ${message}`)
  process.exit(1)
}

async function waitForApp() {
  const deadline = Date.now() + 60_000
  for (;;) {
    try {
      const response = await fetch(`${APP_URL}/login`, { redirect: 'manual' })
      if (response.ok) return
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      fail(
        `no HITLy app at ${APP_URL}. Start the stack first:\n` +
          '  docker compose up -d db\n' +
          '  DATABASE_URL=postgres://hitly:hitly@localhost:5432/hitly yarn workspace @hitly/db db:migrate\n' +
          '  yarn workspace @hitly/app dev',
      )
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
}

/** Remove the demo account from the previous run; everything cascades from it. */
async function resetDemoData(database: ReturnType<typeof drizzle>) {
  const existing = await database
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, DEMO.email))
    .limit(1)
  if (!existing[0]) return
  const owned = await database
    .select({ workspaceId: memberships.workspaceId })
    .from(memberships)
    .where(eq(memberships.userId, existing[0].id))
  if (owned.length > 0) {
    await database.delete(workspaces).where(inArray(workspaces.id, owned.map((row) => row.workspaceId)))
  }
  await database.delete(users).where(eq(users.id, existing[0].id))
  log('removed the previous demo account')
}

async function signUp(): Promise<string> {
  const response = await fetch(`${APP_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP_URL,
      referer: `${APP_URL}/signup`,
    },
    body: JSON.stringify(DEMO),
  })
  if (!response.ok) {
    fail(`sign-up failed with ${response.status}: ${await response.text()}`)
  }
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0])
  if (cookies.length === 0) fail('sign-up returned no session cookie')
  return cookies.join('; ')
}

/**
 * Projects and ingest keys are written with the same column values as
 * lib/project-create.ts (that helper needs the Next tenant scope, so the
 * inserts are reproduced here). The demo address is flagged verified so the
 * unverified-email notice never appears in a screenshot.
 */
async function seedProjectsAndKeys(database: ReturnType<typeof drizzle>, userId: string, workspaceId: string) {
  const keys = new Map<string, string>()
  for (const seed of SEED_PROJECTS) {
    const projectId = newId('prj').slice(0, 36)
    await database.insert(projects).values({
      id: projectId,
      workspaceId,
      name: seed.name,
      description: seed.description,
      plugin: seed.plugin,
      credentials: { plugin: seed.plugin, resumeSecret: generateResumeSecret() },
      defaultAssigneeUserId: userId,
      defaultSlaMinutes: '1440',
    })
    await database.insert(projectMemberships).values({
      id: newId('pm').slice(0, 36),
      workspaceId,
      projectId,
      userId,
      role: 'admin',
    })
    await database.insert(projectChannels).values({
      id: newId('ch').slice(0, 36),
      workspaceId,
      projectId,
      type: 'email',
      config: {},
      enabled: true,
    })
    const generated = generateApiKey()
    await database.insert(projectApiKeys).values({
      id: newId('key').slice(0, 36),
      workspaceId,
      projectId,
      name: 'Capture ingest key',
      hashedKey: generated.hashed,
      prefix: generated.prefix,
    })
    keys.set(seed.name, generated.raw)
  }
  return keys
}

async function ingest(seed: SeedApproval, apiKey: string, projectId: string) {
  const response = await fetch(`${APP_URL}/api/v1/approvals`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      'idempotency-key': seed.idempotencyKey,
      origin: APP_URL,
    },
    body: JSON.stringify({ ...seed.body, projectId }),
  })
  const text = await response.text()
  if (!response.ok) {
    fail(`ingest ${seed.idempotencyKey} failed with ${response.status}: ${text}`)
  }
  const created = JSON.parse(text) as { id: string; status: string }
  log(`ingested ${seed.idempotencyKey} (${created.status})`)
  return created.id
}

async function decide(approvalId: string, cookie: string) {
  const response = await fetch(`${APP_URL}/api/v1/approvals/${approvalId}/decide`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie,
      origin: APP_URL,
      referer: `${APP_URL}/inbox/${approvalId}`,
    },
    body: JSON.stringify({ decision: 'accept' }),
  })
  const text = await response.text()
  if (!response.ok) {
    fail(`decide ${approvalId} failed with ${response.status}: ${text}`)
  }
  const result = JSON.parse(text) as { status: string; resumeError?: string | null }
  if (result.resumeError) fail(`decide ${approvalId} reported a resume error: ${result.resumeError}`)
  log(`decided ${approvalId} (${result.status})`)
}

// playwright is deliberately NOT a package.json dependency: it exists only
// for this manual dev tool, and its postinstall browser download would slow
// down every CI install for a browser CI never launches. It is loaded
// lazily, so the repo typechecks without it; the structural types below
// cover just the surface this script uses.
type ShotPage = {
  goto(url: string, options?: { waitUntil?: string }): Promise<void>
  getByPlaceholder(text: string): { fill(value: string): Promise<void> }
  getByText(text: string): { first(): { waitFor(options?: { timeout?: number }): Promise<void> } }
  locator(selector: string): { click(): Promise<void> }
  waitForURL(predicate: (url: URL) => boolean, options?: { timeout?: number }): Promise<void>
  screenshot(options: { path: string }): Promise<void>
  setViewportSize(size: { width: number; height: number }): Promise<void>
  waitForTimeout(ms: number): Promise<void>
}
type ShotContext = {
  addCookies(cookies: Array<{ name: string; value: string; url: string }>): Promise<void>
  newPage(): Promise<ShotPage>
}
type ShotBrowser = {
  newContext(options: Record<string, unknown>): Promise<ShotContext>
  close(): Promise<void>
}

async function loadChromium(): Promise<{ launch(): Promise<ShotBrowser> }> {
  const moduleName = 'playwright'
  try {
    const mod = (await import(moduleName)) as {
      chromium?: { launch(): Promise<ShotBrowser> }
      default?: { chromium?: { launch(): Promise<ShotBrowser> } }
    }
    const launcher = mod.chromium ?? mod.default?.chromium
    if (!launcher?.launch) {
      fail('playwright was loaded but exposes no chromium launcher — check its version')
    }
    return { launch: () => launcher.launch() }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('[shots]')) throw error
    fail(
      'playwright is not installed. Run: yarn workspace @hitly/app add -D playwright && ' +
        'yarn workspace @hitly/app exec playwright install chromium',
    )
  }
}

async function capture() {
  const chromium = await loadChromium()
  let browser: ShotBrowser
  try {
    browser = await chromium.launch()
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error)
    fail(
      `Chromium failed to launch: ${detail}\n` +
        'If the browser is missing, run: yarn workspace @hitly/app exec playwright install chromium',
    )
  }
  mkdirSync(OUT_DIR, { recursive: true })
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      colorScheme: 'light',
      locale: 'en-US',
      timezoneId: 'UTC',
    })
    await context.addCookies([
      // Light theme, so the card never depends on the runner's preference.
      { name: 'hitly-theme', value: 'light', url: APP_URL },
    ])
    const page = await context.newPage()
    await page.goto(`${APP_URL}/login`, { waitUntil: 'networkidle' })
    await page.getByPlaceholder('Email').fill(DEMO.email)
    await page.getByPlaceholder('Password').fill(DEMO.password)
    await page.locator('button[type="submit"]').click()
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 })

    // The seeded rows must be on screen before the shutter opens: a pending
    // refund, an ask_user question, and the accepted article are the three
    // rows the card is about. Only ask_user rows are titled by their
    // headline, so the others are waited on by their action name.
    await page.goto(`${APP_URL}/inbox`, { waitUntil: 'networkidle' })
    await page.getByText('issue_refund').first().waitFor({ timeout: 15_000 })
    await page.getByText('Send the December win-back email to 1,240 lapsed customers?').first().waitFor({ timeout: 15_000 })
    await page.getByText('publish_article').first().waitFor({ timeout: 15_000 })

    await page.screenshot({ path: join(OUT_DIR, INBOX_FILE) })
    log(`${INBOX_FILE} captured at 1280×800 @2x`)

    await page.setViewportSize({ width: 1200, height: 630 })
    await page.waitForTimeout(250) // let the layout settle at the card aspect
    await page.screenshot({ path: join(OUT_DIR, OG_FILE) })
    log(`${OG_FILE} captured at 1200×630 @2x (2400×1260)`)
  } finally {
    await browser.close()
  }
}

async function main() {
  await waitForApp()
  log(`app reachable at ${APP_URL}`)

  const pool = new pg.Pool({ connectionString: DATABASE_URL })
  const database = drizzle(pool)
  try {
    await resetDemoData(database)
    const sessionCookie = await signUp()
    log(`signed up ${DEMO.email}`)

    const [user] = await database.select().from(users).where(eq(users.email, DEMO.email)).limit(1)
    if (!user) fail('the signed-up demo user is missing')
    await database.update(users).set({ emailVerified: true }).where(eq(users.id, user.id))
    const [workspace] = await database
      .select()
      .from(workspaces)
      .innerJoin(memberships, eq(memberships.workspaceId, workspaces.id))
      .where(eq(memberships.userId, user.id))
      .limit(1)
    if (!workspace) fail('the demo workspace was not bootstrapped')
    const workspaceId = workspace.workspaces.id

    const keys = await seedProjectsAndKeys(database, user.id, workspaceId)
    const projectIds = new Map<string, string>()
    for (const row of await database.select().from(projects).where(eq(projects.workspaceId, workspaceId))) {
      projectIds.set(row.name, row.id)
    }

    const decidedApproval = SEED_APPROVALS.find((seed) => seed.decide)
    for (const seed of SEED_APPROVALS) {
      const apiKey = keys.get(seed.project)
      const projectId = projectIds.get(seed.project)
      if (!apiKey || !projectId) fail(`project ${seed.project} was not seeded`)
      const approvalId = await ingest(seed, apiKey, projectId)
      if (seed === decidedApproval) await decide(approvalId, sessionCookie)
    }

    await capture()
  } finally {
    await pool.end()
  }
  log(`done — ${OG_FILE} and ${INBOX_FILE} written to ${OUT_DIR}`)
}

main().catch((error) => {
  console.error(`[shots] ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exit(1)
})
