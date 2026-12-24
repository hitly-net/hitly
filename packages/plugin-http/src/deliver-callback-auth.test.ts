import { describe, it, mock } from 'node:test'
import { strict as assert } from 'node:assert'
import type { OriginRef } from '@hitly/core'
import { DestinationCheckError, globalFetchTransport, setDestinationCheckTestHooks } from '@hitly/core/destination-check'
import {
  buildSignatureHeaders,
  containsSecretValue,
  deliverHttpCallback,
  deliverHttpLifecycleEvent,
  httpPlugin,
  signBody,
  verifyStandardWebhookSignature,
  verifyHubSignature256,
  HEADER_HUB_SIGNATURE_256,
  HEADER_WEBHOOK_ID,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_TIMESTAMP,
} from './index.ts'

/**
 * Delivery-path behaviour of registered callbacks (issue #222, Project settings
 * → Callbacks): the auth comes from the project's registry at DELIVERY time,
 * is additive with the HITLy headers, loses to a per-request cbAuthToken on
 * `authorization`, never leaks the stored secret, and an unregistered URL keeps
 * the pre-#222 behaviour exactly.
 */
setDestinationCheckTestHooks({
  resolve: async () => [{ address: '203.0.113.10' }],
  transport: globalFetchTransport,
})

const REGISTERED_URL = 'https://hooks.example.com/hitly'
const UNREGISTERED_URL = 'https://hooks.example.com/other'
const BEARER_SECRET = 'sk_live_registered_bearer_secret'
const SW_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILBoZOmcl7kmhqg0bz+XVZY8='
const HUB_SECRET = "It's a Secret to Everybody"
const WEBHOOK_SECRET = 'whsec_test_signing_secret_m0h'
const PER_REQUEST_TOKEN = 'cb_tok_super_secret_do_not_echo'
const RAW_BODY = '{"decision":"accept","id":"apr_1","metadata":{"runId":"run_1"}}'

interface CapturedRequest {
  url: string
  headers: Headers
  body: string
}

function captureFetch(status = 200, body = '{}'): CapturedRequest[] {
  const requests: CapturedRequest[] = []
  mock.method(globalThis, 'fetch', async (url: unknown, init?: any) => {
    requests.push({
      url: String(url),
      headers: new Headers(init?.headers ?? {}),
      body: String(init?.body ?? ''),
    })
    return new Response(body, { status })
  })
  return requests
}

function registry(...entries: Array<{ url: string; authMode: string; secret: string }>): Record<string, unknown> {
  return { plugin: 'http', registeredCallbacks: entries.map((entry, i) => ({ id: `cbx_${i}`, createdAt: 1_735_000_000, ...entry })) }
}

function origin(resumeUrl: string, extra: Record<string, unknown> = {}): OriginRef {
  return {
    plugin: 'http',
    projectId: 'prj_1',
    runId: 'run_1',
    resumeHandle: { resumeUrl, approvalId: 'apr_1', metadata: { pageId: 'p1' }, ...extra },
  }
}

/** The HITLy signature headers must survive every registered-callback mode. */
function assertHitlyHeadersIntact(request: CapturedRequest, eventId: string): void {
  const signature = request.headers.get('x-hitly-signature')
  const timestamp = request.headers.get('x-hitly-timestamp')
  assert.ok(signature && timestamp, 'x-hitly-* signature headers must still be sent')
  assert.equal(request.headers.get('x-hitly-event-id'), eventId)
  assert.equal(signature, signBody(WEBHOOK_SECRET, Number(timestamp), request.body), 'HITLy signature must cover the delivered bytes')
}

describe('registered callback delivery (issue #222)', () => {
  describe('deliverHttpCallback with registered auth', () => {
    it('bearer mode authenticates with the registered secret', async () => {
      const requests = captureFetch()
      try {
        const result = await deliverHttpCallback({
          resumeUrl: REGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_bearer',
          signingSecret: WEBHOOK_SECRET,
          callbackAuth: { authMode: 'bearer', secret: BEARER_SECRET },
        })
        assert.equal(result.response.status, 200)
        assert.equal(requests.length, 1)
        assert.equal(requests[0]!.headers.get('authorization'), `Bearer ${BEARER_SECRET}`)
        assert.equal(requests[0]!.headers.get('content-type'), 'application/json')
        assert.equal(requests[0]!.body, RAW_BODY)
        assertHitlyHeadersIntact(requests[0]!, 'evt_bearer')
      } finally {
        mock.restoreAll()
      }
    })

    it('standard-webhooks mode verifies over the delivered bytes, additively with x-hitly-*', async () => {
      const requests = captureFetch()
      try {
        await deliverHttpCallback({
          resumeUrl: REGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_sw',
          signingSecret: WEBHOOK_SECRET,
          callbackAuth: { authMode: 'standard-webhooks', secret: SW_SECRET },
        })
        const request = requests[0]!
        const headers = request.headers
        assert.equal(headers.get(HEADER_WEBHOOK_ID), 'evt_sw')
        assert.equal(headers.get(HEADER_WEBHOOK_TIMESTAMP), headers.get('x-hitly-timestamp'), 'one timestamp per attempt')
        assert.equal(headers.get('authorization'), null, 'signature modes must not claim the authorization header')
        assert.deepEqual(
          verifyStandardWebhookSignature({
            secret: SW_SECRET,
            rawBody: request.body,
            webhookIdHeader: headers.get(HEADER_WEBHOOK_ID),
            timestampHeader: headers.get(HEADER_WEBHOOK_TIMESTAMP),
            signatureHeader: headers.get(HEADER_WEBHOOK_SIGNATURE),
          }),
          { ok: true, timestampSeconds: Number(headers.get(HEADER_WEBHOOK_TIMESTAMP)) },
        )
        assertHitlyHeadersIntact(request, 'evt_sw')
      } finally {
        mock.restoreAll()
      }
    })

    it('hub-signature-256 mode verifies over the delivered bytes, additively with x-hitly-*', async () => {
      const requests = captureFetch()
      try {
        await deliverHttpCallback({
          resumeUrl: REGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_hub',
          signingSecret: WEBHOOK_SECRET,
          callbackAuth: { authMode: 'hub-signature-256', secret: HUB_SECRET },
        })
        const request = requests[0]!
        assert.equal(request.headers.get('authorization'), null)
        assert.deepEqual(
          verifyHubSignature256({ secret: HUB_SECRET, rawBody: request.body, signatureHeader: request.headers.get(HEADER_HUB_SIGNATURE_256) }),
          { ok: true },
        )
        assertHitlyHeadersIntact(request, 'evt_hub')
      } finally {
        mock.restoreAll()
      }
    })

    it('still sends x-hitly-event-id when the project has no webhook signing key', async () => {
      const requests = captureFetch()
      try {
        await deliverHttpCallback({
          resumeUrl: REGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_nosign',
          callbackAuth: { authMode: 'hub-signature-256', secret: HUB_SECRET },
        })
        assert.equal(requests[0]!.headers.get('x-hitly-event-id'), 'evt_nosign')
        assert.equal(requests[0]!.headers.get('x-hitly-signature'), null)
        assert.deepEqual(
          verifyHubSignature256({
            secret: HUB_SECRET,
            rawBody: requests[0]!.body,
            signatureHeader: requests[0]!.headers.get(HEADER_HUB_SIGNATURE_256),
          }),
          { ok: true },
        )
      } finally {
        mock.restoreAll()
      }
    })

    it('a per-request cbAuthToken keeps ownership of the authorization header', async () => {
      const requests = captureFetch()
      try {
        await deliverHttpCallback({
          resumeUrl: REGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_precedence',
          cbAuthToken: PER_REQUEST_TOKEN,
          signingSecret: WEBHOOK_SECRET,
          callbackAuth: { authMode: 'bearer', secret: BEARER_SECRET },
        })
        const headers = requests[0]!.headers
        assert.equal(headers.get('authorization'), `Bearer ${PER_REQUEST_TOKEN}`)
        for (const value of [...headers.entries()].map(([, v]) => v)) {
          assert.equal(value.includes(BEARER_SECRET), false, 'the registered secret must not ride along in another header')
        }
      } finally {
        mock.restoreAll()
      }
    })

    it('signature modes still send alongside a per-request cbAuthToken', async () => {
      const requests = captureFetch()
      try {
        await deliverHttpCallback({
          resumeUrl: REGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_both',
          cbAuthToken: PER_REQUEST_TOKEN,
          callbackAuth: { authMode: 'standard-webhooks', secret: SW_SECRET },
        })
        const headers = requests[0]!.headers
        assert.equal(headers.get('authorization'), `Bearer ${PER_REQUEST_TOKEN}`)
        assert.equal(headers.get(HEADER_WEBHOOK_ID), 'evt_both')
        assert.ok(headers.get(HEADER_WEBHOOK_SIGNATURE))
      } finally {
        mock.restoreAll()
      }
    })

    it('sends no auth beyond the HITLy headers when the URL is not registered', async () => {
      const requests = captureFetch()
      try {
        await deliverHttpCallback({
          resumeUrl: UNREGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_legacy',
          signingSecret: WEBHOOK_SECRET,
        })
        const headers = requests[0]!.headers
        assert.equal(headers.get('authorization'), null, 'unregistered URL without cbAuthToken gets no auth header')
        assert.equal(headers.get(HEADER_WEBHOOK_ID), null)
        assert.equal(headers.get(HEADER_WEBHOOK_SIGNATURE), null)
        assert.equal(headers.get(HEADER_WEBHOOK_TIMESTAMP), null)
        assert.equal(headers.get(HEADER_HUB_SIGNATURE_256), null)
        assert.ok(headers.get('x-hitly-signature'), 'existing x-hitly-* receivers are unaffected')
      } finally {
        mock.restoreAll()
      }
    })

    it('fails closed on an unusable stored secret: zero POSTs, no leak', async () => {
      const requests = captureFetch()
      try {
        const result = await deliverHttpCallback({
          resumeUrl: REGISTERED_URL,
          rawBody: RAW_BODY,
          eventId: 'evt_bad',
          callbackAuth: { authMode: 'standard-webhooks', secret: 'whsec_not-base64!!' },
        })
        assert.equal(requests.length, 0, 'must not downgrade to an unauthenticated POST')
        assert.equal(result.response.status, 0)
        assert.equal(result.response.body, null)
        assert.ok(result.response.error)
        assert.equal(result.response.error!.includes('whsec_not-base64'), false, 'the stored secret must not reach the error message')
        assert.equal(containsSecretValue(result.response.resumeData, 'whsec_not-base64!!'), false)
      } finally {
        mock.restoreAll()
      }
    })

    it('never leaks the registered secret into the response or the request body', async () => {
      const modes = [
        { authMode: 'bearer' as const, secret: BEARER_SECRET },
        { authMode: 'standard-webhooks' as const, secret: SW_SECRET },
        { authMode: 'hub-signature-256' as const, secret: HUB_SECRET },
      ]
      for (const { authMode, secret } of modes) {
        const requests = captureFetch()
        try {
          const result = await deliverHttpCallback({
            resumeUrl: REGISTERED_URL,
            rawBody: RAW_BODY,
            eventId: `evt_leak_${authMode}`,
            signingSecret: WEBHOOK_SECRET,
            callbackAuth: { authMode, secret },
          })
          assert.equal(requests.length, 1, authMode)
          assert.equal(containsSecretValue(requests[0]!.body, secret), false, `${authMode}: body`)
          assert.equal(containsSecretValue(result.response.resumeData, secret), false, `${authMode}: resumeData`)
          assert.equal(containsSecretValue(result.response.body, secret), false, `${authMode}: response body`)
          assert.equal(JSON.stringify(result.response).includes(secret), false, `${authMode}: whole result`)
        } finally {
          mock.restoreAll()
        }
      }
    })
  })

  describe('httpPlugin.resume resolves auth from the project registry', () => {
    it('authenticated POST for an exact registered-URL match, all modes', async () => {
      const cases = [
        { authMode: 'bearer', secret: BEARER_SECRET, check: (h: Headers) => assert.equal(h.get('authorization'), `Bearer ${BEARER_SECRET}`) },
        {
          authMode: 'standard-webhooks',
          secret: SW_SECRET,
          check: (h: Headers) => {
            assert.ok(h.get(HEADER_WEBHOOK_SIGNATURE))
            assert.equal(h.get('authorization'), null)
          },
        },
        {
          authMode: 'hub-signature-256',
          secret: HUB_SECRET,
          check: (h: Headers) => {
            assert.ok(h.get(HEADER_HUB_SIGNATURE_256))
            assert.equal(h.get('authorization'), null)
          },
        },
      ]
      for (const testCase of cases) {
        const requests = captureFetch()
        try {
          const response = await httpPlugin.resume(
            origin(REGISTERED_URL),
            { decision: 'accept' },
            registry({ url: REGISTERED_URL, authMode: testCase.authMode, secret: testCase.secret }),
          )
          assert.equal(response!.status, 200, testCase.authMode)
          assert.equal(requests.length, 1, testCase.authMode)
          testCase.check(requests[0]!.headers)
          assert.ok(requests[0]!.headers.get('x-hitly-event-id'), 'x-hitly headers stay on every delivery')
        } finally {
          mock.restoreAll()
        }
      }
    })

    it('matching is by exact URL: a different callback_url stays unauthenticated', async () => {
      const requests = captureFetch()
      try {
        const response = await httpPlugin.resume(
          origin(UNREGISTERED_URL),
          { decision: 'accept' },
          registry({ url: REGISTERED_URL, authMode: 'bearer', secret: BEARER_SECRET }),
        )
        assert.equal(response!.status, 200)
        const headers = requests[0]!.headers
        assert.equal(headers.get('authorization'), null, 'issue #222 acceptance: unregistered URL without cbAuthToken gets no auth header')
        assert.equal(headers.get(HEADER_HUB_SIGNATURE_256), null)
        assert.equal(containsSecretValue([...headers].map(([, value]) => value).join('|'), BEARER_SECRET), false)
      } finally {
        mock.restoreAll()
      }
    })

    it('a per-request cbAuthToken still works for an unregistered URL', async () => {
      const requests = captureFetch()
      try {
        const response = await httpPlugin.resume(
          origin(UNREGISTERED_URL, { cbAuthToken: PER_REQUEST_TOKEN }),
          { decision: 'accept' },
          registry({ url: REGISTERED_URL, authMode: 'bearer', secret: BEARER_SECRET }),
        )
        assert.equal(response!.status, 200)
        assert.equal(requests[0]!.headers.get('authorization'), `Bearer ${PER_REQUEST_TOKEN}`)
      } finally {
        mock.restoreAll()
      }
    })

    it('registered auth applies to the answered (ask_user) delivery too', async () => {
      const requests = captureFetch()
      try {
        const response = await httpPlugin.resume(
          origin(REGISTERED_URL),
          { decision: 'respond', response: 'Saturday', answer: 'Saturday' },
          registry({ url: REGISTERED_URL, authMode: 'hub-signature-256', secret: HUB_SECRET }),
        )
        assert.equal(response!.status, 200)
        assert.deepEqual(
          verifyHubSignature256({
            secret: HUB_SECRET,
            rawBody: requests[0]!.body,
            signatureHeader: requests[0]!.headers.get(HEADER_HUB_SIGNATURE_256),
          }),
          { ok: true },
        )
        assert.equal(JSON.parse(requests[0]!.body).answer, 'Saturday')
      } finally {
        mock.restoreAll()
      }
    })

    it('an unusable stored secret fails closed with zero outbound requests', async () => {
      const requests = captureFetch()
      try {
        const response = await httpPlugin.resume(
          origin(REGISTERED_URL),
          { decision: 'accept' },
          registry({ url: REGISTERED_URL, authMode: 'standard-webhooks', secret: 'whsec_' }),
        )
        assert.equal(requests.length, 0)
        assert.equal(response!.status, 0)
        assert.ok(response!.error)
        assert.equal(response!.error!.includes('whsec_'), false)
      } finally {
        mock.restoreAll()
      }
    })
  })

  describe('SSRF and redirect refusals (S2)', () => {
    /** Production policy: private, loopback and link-local destinations are refused. */
    const prod = (fn: () => Promise<void>) => {
      const prev = process.env.NODE_ENV
      const prevFlag = process.env.HITLY_ALLOW_PRIVATE_EVIDENCE_SINKS
      process.env.NODE_ENV = 'production'
      delete process.env.HITLY_ALLOW_PRIVATE_EVIDENCE_SINKS
      return fn().finally(() => {
        process.env.NODE_ENV = prev
        if (prevFlag === undefined) delete process.env.HITLY_ALLOW_PRIVATE_EVIDENCE_SINKS
        else process.env.HITLY_ALLOW_PRIVATE_EVIDENCE_SINKS = prevFlag
        setDestinationCheckTestHooks({
          resolve: async () => [{ address: '203.0.113.10' }],
          transport: globalFetchTransport,
        })
      })
    }

    const countingTransport = (): { transport: typeof globalFetchTransport; connects: number } => {
      const transport = (async () => {
        ;(transport as unknown as { connects: number }).connects++
        return { status: 200, statusText: 'OK', headers: new Headers(), body: new Uint8Array(0) }
      }) as typeof globalFetchTransport & { connects: number }
      transport.connects = 0
      return transport
    }

    it('refuses a registered bearer callback to the metadata address before any connect', () => {
      const transport = countingTransport()
      setDestinationCheckTestHooks({
        resolve: async () => [{ address: '169.254.169.254' }],
        transport,
      })
      return prod(async () => {
        await assert.rejects(
          () =>
            httpPlugin.resume(
              origin('https://instance-metadata.example/resume'),
              { decision: 'accept' },
              registry({ url: 'https://instance-metadata.example/resume', authMode: 'bearer', secret: BEARER_SECRET }),
            ),
          (error: unknown) => error instanceof DestinationCheckError && error.code === 'refused',
          'a registered URL that resolves to a link-local address must be refused',
        )
        assert.equal(transport.connects, 0, 'zero outbound requests: the secret never leaves the process')
      })
    })

    it('does not follow a 302 from a registered callback, so the secret never reaches the redirect target', () => {
      const seen: Array<{ url: string; authorization: string | undefined }> = []
      setDestinationCheckTestHooks({
        resolve: async () => [{ address: '203.0.113.10' }],
        transport: async (request) => {
          seen.push({ url: request.url.href, authorization: request.headers['authorization'] })
          return {
            status: 302,
            statusText: 'Found',
            headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data/' }),
            body: new Uint8Array(0),
          }
        },
      })
      return prod(async () => {
        await assert.rejects(
          () =>
            deliverHttpCallback({
              resumeUrl: REGISTERED_URL,
              rawBody: RAW_BODY,
              eventId: 'evt_redirect',
              callbackAuth: { authMode: 'bearer', secret: BEARER_SECRET },
              backoffMs: [0],
            }),
          (error: unknown) => error instanceof DestinationCheckError && error.code === 'redirect',
          'redirects are refused outright, never followed',
        )
        assert.equal(seen.length, 1, 'the redirect target is never contacted')
        assert.equal(seen[0]!.url, REGISTERED_URL)
        assert.equal(seen[0]!.authorization, `Bearer ${BEARER_SECRET}`, 'the registered credential did reach its own URL')
      })
    })

    // The no-callback_url fan-out shares this delivery primitive, so the same
    // refusals must hold when the decision goes to opted-in registrations.
    const fanoutRegistry = (...secrets: string[]): Record<string, unknown> => ({
      plugin: 'http',
      registeredCallbacks: secrets.map((secret, i) => ({
        id: `cbf_${i}`,
        url: i === 0 ? 'https://instance-metadata.example/hook' : `https://healthy-${i}.example/hook`,
        authMode: 'bearer',
        secret,
        createdAt: 1_735_000_000,
        receiveDecisionsWithoutCallbackUrl: true,
      })),
    })

    it('refuses a fan-out delivery to the metadata address before any connect, without skipping healthy receivers', () => {
      const transport = countingTransport()
      setDestinationCheckTestHooks({
        resolve: async (host: string) =>
          host === 'instance-metadata.example' ? [{ address: '169.254.169.254' }] : [{ address: '203.0.113.10' }],
        transport,
      })
      return prod(async () => {
        await assert.rejects(
          () =>
            httpPlugin.resume(
              origin(''),
              { decision: 'accept' },
              fanoutRegistry('fanout-metadata-secret-0123456789abcdef', 'fanout-healthy-secret-0123456789abcdef'),
            ),
          (error: unknown) => error instanceof DestinationCheckError && error.code === 'refused',
          'a fan-out entry that resolves to a link-local address must be refused',
        )
        assert.equal(transport.connects, 1, 'zero connects to the refused address; the healthy receiver was still delivered to')
      })
    })

    it('does not follow a 302 from a fan-out receiver, so the secret never reaches the redirect target', () => {
      const seen: Array<{ url: string; authorization: string | undefined }> = []
      setDestinationCheckTestHooks({
        resolve: async () => [{ address: '203.0.113.10' }],
        transport: async (request) => {
          seen.push({ url: request.url.href, authorization: request.headers['authorization'] })
          return {
            status: 302,
            statusText: 'Found',
            headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data/' }),
            body: new Uint8Array(0),
          }
        },
      })
      return prod(async () => {
        await assert.rejects(
          () =>
            httpPlugin.resume(
              origin(''),
              { decision: 'accept' },
              fanoutRegistry('fanout-secret-0123456789abcdef'),
            ),
          (error: unknown) => error instanceof DestinationCheckError && error.code === 'redirect',
          'redirects are refused outright, never followed',
        )
        assert.equal(seen.length, 1, 'the redirect target is never contacted')
        assert.equal(seen[0]!.url, 'https://instance-metadata.example/hook')
        assert.equal(seen[0]!.authorization, 'Bearer fanout-secret-0123456789abcdef', 'the registered credential did reach its own URL')
      })
    })

    it('keeps the registered secret out of every error string a refusal can produce', () => {
      setDestinationCheckTestHooks({
        resolve: async () => [{ address: '169.254.169.254' }],
        transport: async () => ({ status: 200, statusText: 'OK', headers: new Headers(), body: new Uint8Array(0) }),
      })
      return prod(async () => {
        const errors: string[] = []
        for (const authMode of ['bearer', 'standard-webhooks', 'hub-signature-256'] as const) {
          const secret = authMode === 'bearer' ? BEARER_SECRET : authMode === 'standard-webhooks' ? SW_SECRET : HUB_SECRET
          try {
            await deliverHttpCallback({
              resumeUrl: REGISTERED_URL,
              rawBody: RAW_BODY,
              eventId: `evt_refused_${authMode}`,
              cbAuthToken: PER_REQUEST_TOKEN,
              callbackAuth: { authMode, secret },
              backoffMs: [0],
            })
            assert.fail(`${authMode} must not deliver to a refused address`)
          } catch (error) {
            errors.push(`${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`)
          }
        }
        const joined = JSON.stringify(errors)
        for (const secret of [BEARER_SECRET, SW_SECRET, HUB_SECRET, PER_REQUEST_TOKEN]) {
          assert.equal(joined.includes(secret), false, `a refusal message leaked "${secret}"`)
        }
      })
    })
  })

  describe('lifecycle delivery', () => {
    it('uses the registered auth for opted-in lifecycle events', async () => {
      const requests = captureFetch()
      try {
        const out = await deliverHttpLifecycleEvent({
          origin: origin(REGISTERED_URL, { lifecycleEvents: ['presented'] }),
          type: 'presented',
          credentials: registry({ url: REGISTERED_URL, authMode: 'hub-signature-256', secret: HUB_SECRET }),
        })
        assert.equal(out!.status, 200)
        assert.deepEqual(
          verifyHubSignature256({
            secret: HUB_SECRET,
            rawBody: requests[0]!.body,
            signatureHeader: requests[0]!.headers.get(HEADER_HUB_SIGNATURE_256),
          }),
          { ok: true },
        )
        assert.equal(requests[0]!.headers.get('authorization'), null)
      } finally {
        mock.restoreAll()
      }
    })

    it('keeps the legacy headers-only delivery for unregistered lifecycle URLs', async () => {
      const requests = captureFetch()
      try {
        const out = await deliverHttpLifecycleEvent({
          origin: origin(UNREGISTERED_URL, { lifecycleEvents: ['presented'] }),
          type: 'presented',
          credentials: { plugin: 'http', webhookSigningSecrets: [{ keyId: 'whk_1', secret: WEBHOOK_SECRET, createdAt: 1_735_000_000 }] },
        })
        assert.equal(out!.status, 200)
        assert.equal(requests[0]!.headers.get('authorization'), null)
        assert.equal(requests[0]!.headers.get(HEADER_HUB_SIGNATURE_256), null)
        assert.ok(requests[0]!.headers.get('x-hitly-signature'))
        const timestamp = Number(requests[0]!.headers.get('x-hitly-timestamp'))
        assert.equal(
          requests[0]!.headers.get('x-hitly-signature'),
          buildSignatureHeaders({ secret: WEBHOOK_SECRET, eventId: requests[0]!.headers.get('x-hitly-event-id')!, rawBody: requests[0]!.body, timestampSeconds: timestamp, keyId: 'whk_1' })['x-hitly-signature'],
        )
      } finally {
        mock.restoreAll()
      }
    })
  })
})
