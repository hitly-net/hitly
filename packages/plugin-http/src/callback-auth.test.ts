import { describe, it } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  CALLBACK_AUTH_MODES,
  HEADER_HUB_SIGNATURE_256,
  HEADER_WEBHOOK_ID,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_TIMESTAMP,
  STANDARD_WEBHOOKS_MIN_KEY_BYTES,
  STANDARD_WEBHOOKS_SIGNATURE_VERSION,
  buildHubSignatureHeaders,
  buildRegisteredCallbackHeaders,
  buildStandardWebhookHeaders,
  hubSignature256,
  isCallbackAuthMode,
  matchRegisteredCallback,
  normalizeCallbackUrl,
  parseRegisteredCallbacks,
  standardWebhookKeyBytes,
  standardWebhookSignature,
  verifyHubSignature256,
  verifyStandardWebhookSignature,
  type RegisteredCallback,
} from './callback-auth.ts'

/**
 * Signature vectors are cross-checked byte-for-byte against the official
 * `standardwebhooks` reference implementation (`Webhook.sign` / `Webhook.verify`)
 * and against GitHub's published webhook-signing example, so a drift in the
 * canonical string or the key derivation fails here rather than at a receiver.
 */
const SW_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILBoZOmcl7kmhqg0bz+XVZY8='
/** The secret published in the Standard Webhooks specification itself. */
const SW_SPEC_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
const SW_VECTORS = [
  {
    name: 'official spec vector',
    secret: SW_SPEC_SECRET,
    webhookId: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
    timestampSeconds: 1614265330,
    rawBody: '{"test": 2432232314}',
    signature: 'g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
  },
  {
    name: 'spec-shaped approval payload',
    secret: SW_SECRET,
    webhookId: 'msg_p5jXN8AQM9LWM0D4jKW6VREo',
    timestampSeconds: 1615448874,
    rawBody: '{"event":"approval.decided","approved":true}',
    signature: 'l1URJBBPJWPYtf5gJAdruNJn06T22VVYQV4HYtx7ABY=',
  },
  {
    name: 'HITLy decided body',
    secret: SW_SECRET,
    webhookId: 'evt_01HTLYDECIDED000000000',
    timestampSeconds: 1700000000,
    rawBody: '{"decision":"accept","id":"apr_1","metadata":{"runId":"run-1"}}',
    signature: 'ifNgUXb4RfrV+uU1nJSHtRdjxbj/jF4RgJ0J21Nm/HM=',
  },
  {
    name: 'empty object body',
    secret: SW_SECRET,
    webhookId: 'evt_empty',
    timestampSeconds: 1700000001,
    rawBody: '{}',
    signature: '1FBuyXol1mcKSFLISJgBUnHjxDtP7fU5ICVqRP9gDYs=',
  },
]

/** One of our own vectors, for tests that must control the secret. */
const SW_OWN_VECTOR = SW_VECTORS.find((vector) => vector.secret === SW_SECRET)!

/** GitHub's published X-Hub-Signature-256 example. */
const HUB_SECRET = "It's a Secret to Everybody"
const HUB_BODY = 'Hello, World!'
const HUB_SIGNATURE = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17'

function callback(overrides: Partial<RegisteredCallback> = {}): RegisteredCallback {
  return {
    id: 'cbx_0123456789ab',
    url: 'https://hooks.example.com/hitly',
    authMode: 'bearer',
    secret: 'sk_live_registered_secret',
    createdAt: 1_735_000_000,
    ...overrides,
  }
}

function registry(...callbacks: RegisteredCallback[]): Record<string, unknown> {
  return { registeredCallbacks: callbacks }
}

describe('registered callback auth (issue #222)', () => {
  describe('Standard Webhooks mode', () => {
    for (const vector of SW_VECTORS) {
      it(`signs the pinned reference vector: ${vector.name}`, () => {
        assert.equal(
          standardWebhookSignature(vector.secret, vector.webhookId, vector.timestampSeconds, vector.rawBody),
          vector.signature,
        )
      })
    }

    it('builds the three spec headers and verifies them', () => {
      for (const vector of SW_VECTORS) {
        const headers = buildStandardWebhookHeaders({
          secret: vector.secret,
          webhookId: vector.webhookId,
          rawBody: vector.rawBody,
          timestampSeconds: vector.timestampSeconds,
        })
        assert.deepEqual(Object.keys(headers).sort(), [HEADER_WEBHOOK_ID, HEADER_WEBHOOK_SIGNATURE, HEADER_WEBHOOK_TIMESTAMP].sort())
        assert.equal(headers[HEADER_WEBHOOK_ID], vector.webhookId)
        assert.equal(headers[HEADER_WEBHOOK_TIMESTAMP], String(vector.timestampSeconds))
        assert.equal(headers[HEADER_WEBHOOK_SIGNATURE], `${STANDARD_WEBHOOKS_SIGNATURE_VERSION},${vector.signature}`)
        assert.deepEqual(
          verifyStandardWebhookSignature({
            secret: vector.secret,
            rawBody: vector.rawBody,
            webhookIdHeader: headers[HEADER_WEBHOOK_ID],
            timestampHeader: headers[HEADER_WEBHOOK_TIMESTAMP],
            signatureHeader: headers[HEADER_WEBHOOK_SIGNATURE],
            nowSeconds: vector.timestampSeconds,
          }),
          { ok: true, timestampSeconds: vector.timestampSeconds },
        )
      }
    })

    it('accepts the spec space-delimited signature list (key rotation)', () => {
      const vector = SW_OWN_VECTOR
      assert.deepEqual(
        verifyStandardWebhookSignature({
          secret: SW_SECRET,
          rawBody: vector.rawBody,
          webhookIdHeader: vector.webhookId,
          timestampHeader: String(vector.timestampSeconds),
          signatureHeader: `v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= v1,${vector.signature}`,
          nowSeconds: vector.timestampSeconds,
        }),
        { ok: true, timestampSeconds: vector.timestampSeconds },
      )
      // A v2 (asymmetric) entry is not ours to verify: it must not match.
      assert.deepEqual(
        verifyStandardWebhookSignature({
          secret: SW_SECRET,
          rawBody: vector.rawBody,
          webhookIdHeader: vector.webhookId,
          timestampHeader: String(vector.timestampSeconds),
          signatureHeader: `v2,${vector.signature}`,
          nowSeconds: vector.timestampSeconds,
        }),
        { ok: false, reason: 'bad_signature' },
      )
    })

    it('rejects a tampered body, id, secret, and out-of-window timestamps', () => {
      const vector = SW_OWN_VECTOR
      const base = {
        secret: SW_SECRET,
        webhookIdHeader: vector.webhookId,
        timestampHeader: String(vector.timestampSeconds),
        signatureHeader: `v1,${vector.signature}`,
        nowSeconds: vector.timestampSeconds,
      }
      for (const [label, override] of [
        ['tampered body', { rawBody: '{"event":"approval.decided","approved":false}' }],
        ['wrong webhook-id', { webhookIdHeader: 'msg_other' }],
        ['wrong secret', { secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILBoZOmcl7knhqg0bz+XVZY8=' }],
      ] as const) {
        assert.deepEqual(
          verifyStandardWebhookSignature({ ...base, rawBody: vector.rawBody, ...override }),
          { ok: false, reason: 'bad_signature' },
          label,
        )
      }
      for (const [label, nowSeconds] of [
        ['too old', vector.timestampSeconds + STANDARD_WEBHOOKS_MIN_KEY_BYTES * 20],
        ['too new', vector.timestampSeconds - 301],
      ] as const) {
        assert.deepEqual(verifyStandardWebhookSignature({ ...base, nowSeconds }), { ok: false, reason: 'skew' }, label)
      }
      assert.deepEqual(verifyStandardWebhookSignature({ ...base, webhookIdHeader: '' }), { ok: false, reason: 'missing' })
      assert.deepEqual(verifyStandardWebhookSignature({ ...base, timestampHeader: '   ' }), { ok: false, reason: 'missing' })
      assert.deepEqual(verifyStandardWebhookSignature({ ...base, signatureHeader: undefined }), { ok: false, reason: 'missing' })
      assert.deepEqual(verifyStandardWebhookSignature({ ...base, timestampHeader: 'nope' }), { ok: false, reason: 'bad_timestamp' })
      // An unusable stored secret verifies as bad_signature rather than throwing.
      assert.deepEqual(verifyStandardWebhookSignature({ ...base, secret: 'whsec_' }), { ok: false, reason: 'bad_signature' })
    })

    it('keys the HMAC with the decoded secret, with or without the whsec_ prefix', () => {
      const bare = SW_SECRET.slice('whsec_'.length)
      assert.equal(standardWebhookKeyBytes(SW_SECRET).toString('base64'), bare)
      assert.equal(standardWebhookKeyBytes(`  ${bare}  `).toString('base64'), bare)
      assert.equal(standardWebhookKeyBytes(SW_SECRET).length, 32)
      assert.equal(
        standardWebhookSignature(bare, SW_OWN_VECTOR.webhookId, SW_OWN_VECTOR.timestampSeconds, SW_OWN_VECTOR.rawBody),
        SW_OWN_VECTOR.signature,
        'the prefixed and unprefixed forms must produce identical signatures',
      )
    })

    it('rejects unusable Standard Webhooks secrets instead of signing with a wrong key', () => {
      assert.throws(() => standardWebhookKeyBytes(''), /empty/)
      assert.throws(() => standardWebhookKeyBytes('whsec_'), /empty/)
      assert.throws(() => standardWebhookKeyBytes('whsec_not base64!'), /not base64/)
      assert.throws(() => standardWebhookKeyBytes('whsec_aGk='), /shorter than 16 bytes/)
      assert.throws(() => standardWebhookSignature('whsec_aGk=', 'evt_1', 1, '{}'), /shorter than 16 bytes/)
    })

    it('stamps a fresh in-window timestamp when none is supplied', () => {
      const headers = buildStandardWebhookHeaders({ secret: SW_SECRET, webhookId: 'evt_1', rawBody: '{}' })
      const stamped = Number(headers[HEADER_WEBHOOK_TIMESTAMP])
      assert.ok(Math.abs(Math.floor(Date.now() / 1000) - stamped) <= 1, `stamped ${stamped} should be ~now`)
      assert.deepEqual(
        verifyStandardWebhookSignature({
          secret: SW_SECRET,
          rawBody: '{}',
          webhookIdHeader: headers[HEADER_WEBHOOK_ID],
          timestampHeader: headers[HEADER_WEBHOOK_TIMESTAMP],
          signatureHeader: headers[HEADER_WEBHOOK_SIGNATURE],
        }),
        { ok: true, timestampSeconds: stamped },
      )
    })
  })

  describe('X-Hub-Signature-256 mode', () => {
    it('matches GitHub’s published example', () => {
      assert.equal(hubSignature256(HUB_SECRET, HUB_BODY), HUB_SIGNATURE)
      assert.deepEqual(buildHubSignatureHeaders({ secret: HUB_SECRET, rawBody: HUB_BODY }), {
        [HEADER_HUB_SIGNATURE_256]: HUB_SIGNATURE,
      })
    })

    it('verifies in constant time and rejects tampering', () => {
      const base = { secret: HUB_SECRET, rawBody: HUB_BODY }
      assert.deepEqual(verifyHubSignature256({ ...base, signatureHeader: HUB_SIGNATURE }), { ok: true })
      assert.deepEqual(verifyHubSignature256({ ...base, signatureHeader: 'sha256=deadbeef' }), { ok: false, reason: 'bad_signature' })
      assert.deepEqual(verifyHubSignature256({ ...base, signatureHeader: 'deadbeef' }), { ok: false, reason: 'bad_signature' })
      assert.deepEqual(verifyHubSignature256({ ...base, signatureHeader: '' }), { ok: false, reason: 'missing' })
      assert.deepEqual(verifyHubSignature256({ ...base, signatureHeader: undefined }), { ok: false, reason: 'missing' })
      // A shorter candidate must not throw out of the constant-time compare.
      assert.deepEqual(verifyHubSignature256({ ...base, signatureHeader: 'sha256=00' }), { ok: false, reason: 'bad_signature' })
    })

    it('signs the exact bytes of the raw body, not a re-serialization', () => {
      assert.notEqual(hubSignature256(HUB_SECRET, '{"a": 1}'), hubSignature256(HUB_SECRET, '{"a":1}'))
    })
  })

  describe('registry parsing', () => {
    it('parses well-formed entries and trims url, secret and id', () => {
      const parsed = parseRegisteredCallbacks(
        registry(
          callback({ id: ' cbx_padded ', url: '  https://hooks.example.com/a  ', secret: '  s3cr3t  ' }),
          callback({ id: 'cbx_sw', url: 'https://hooks.example.com/b', authMode: 'standard-webhooks', secret: SW_SECRET }),
        ),
      )
      assert.equal(parsed.length, 2)
      assert.deepEqual(parsed[0], {
        id: 'cbx_padded',
        url: 'https://hooks.example.com/a',
        authMode: 'bearer',
        secret: 's3cr3t',
        createdAt: 1_735_000_000,
      })
      assert.equal(parsed[1].authMode, 'standard-webhooks')
    })

    it('drops malformed rows instead of throwing inside the delivery path', () => {
      const parsed = parseRegisteredCallbacks({
        registeredCallbacks: [
          callback(),
          null,
          'nope',
          42,
          [],
          { ...callback({ id: 'cbx_nourl' }), url: '   ' },
          { ...callback({ id: 'cbx_nosecret' }), secret: '' },
          { ...callback({ id: 'cbx_badmode' }), authMode: 'oauth2-client-credentials' },
          { ...callback({ id: 'cbx_nomode' }), authMode: undefined },
        ],
      })
      assert.deepEqual(
        parsed.map((entry) => entry.id),
        ['cbx_0123456789ab'],
      )
    })

    it('keeps a deliverable row whose metadata is unusable', () => {
      const parsed = parseRegisteredCallbacks({
        registeredCallbacks: [{ ...callback({ id: 'cbx_metadata' }), createdAt: 'yesterday' }],
      })
      assert.deepEqual(parsed, [{ id: 'cbx_metadata', url: 'https://hooks.example.com/hitly', authMode: 'bearer', secret: 'sk_live_registered_secret' }])
    })

    it('tolerates a missing, non-array, or non-object credential bag', () => {
      const bags: unknown[] = [undefined, null, 'string', {}, { registeredCallbacks: 'nope' }, { registeredCallbacks: {} }]
      for (const bag of bags) {
        assert.deepEqual(parseRegisteredCallbacks(bag as Record<string, unknown> | undefined), [])
      }
    })

    it('exposes exactly the three auth modes', () => {
      assert.deepEqual(CALLBACK_AUTH_MODES, ['bearer', 'standard-webhooks', 'hub-signature-256'])
      assert.equal(isCallbackAuthMode('hub-signature-256'), true)
      assert.equal(isCallbackAuthMode('hmac-sha512'), false)
      assert.equal(isCallbackAuthMode(undefined), false)
    })
  })

  describe('exact-URL matching', () => {
    it('normalizes by trimming only', () => {
      assert.equal(normalizeCallbackUrl('  https://hooks.example.com/hitly/  '), 'https://hooks.example.com/hitly/')
      assert.equal(normalizeCallbackUrl('https://hooks.example.com/hitly#frag'), 'https://hooks.example.com/hitly#frag')
      assert.equal(normalizeCallbackUrl('HTTPS://Example.COM/Hitly'), 'HTTPS://Example.COM/Hitly')
    })

    it('matches the registered URL exactly and nothing else', () => {
      const creds = registry(callback())
      assert.equal(matchRegisteredCallback(creds, '  https://hooks.example.com/hitly  ')?.id, 'cbx_0123456789ab')
      for (const url of [
        'https://hooks.example.com/hitly/',
        'https://hooks.example.com/hitly?x=1',
        'https://hooks.example.com/hitly#frag',
        'http://hooks.example.com/hitly',
        'https://HOOKS.example.com/hitly',
        'https://other.example.com/hitly',
        'hooks.example.com/hitly',
        '',
        '   ',
        undefined,
      ]) {
        assert.equal(matchRegisteredCallback(creds, url), undefined, `must not authorize ${String(url)}`)
      }
      assert.equal(matchRegisteredCallback(undefined, 'https://hooks.example.com/hitly'), undefined)
      assert.equal(matchRegisteredCallback({}, 'https://hooks.example.com/hitly'), undefined)
    })

    it('matches per mode, first row wins on duplicates, and never matches a blank secret', () => {
      const creds = registry(
        callback({ id: 'cbx_sw', authMode: 'standard-webhooks', secret: SW_SECRET }),
        callback({ id: 'cbx_bearer', authMode: 'bearer' }),
      )
      assert.equal(matchRegisteredCallback(creds, 'https://hooks.example.com/hitly')?.id, 'cbx_sw')
      const hubOnly = registry(callback({ id: 'cbx_hub', authMode: 'hub-signature-256', secret: HUB_SECRET }))
      assert.equal(matchRegisteredCallback(hubOnly, 'https://hooks.example.com/hitly')?.authMode, 'hub-signature-256')
      assert.equal(
        matchRegisteredCallback({ registeredCallbacks: [{ ...callback(), secret: '  ' }] }, 'https://hooks.example.com/hitly'),
        undefined,
      )
    })
  })

  describe('buildRegisteredCallbackHeaders', () => {
    it('bearer mode owns the authorization header and adds nothing else', () => {
      const result = buildRegisteredCallbackHeaders({
        callback: { authMode: 'bearer', secret: 'sk_live_registered_secret' },
        eventId: 'evt_1',
        rawBody: '{}',
      })
      assert.equal(result.usesAuthorization, true)
      assert.deepEqual(result.headers, { authorization: 'Bearer sk_live_registered_secret' })
    })

    it('signature modes add their own headers and never touch authorization', () => {
      const sw = buildRegisteredCallbackHeaders({
        callback: { authMode: 'standard-webhooks', secret: SW_SECRET },
        eventId: 'evt_1',
        rawBody: '{}',
        timestampSeconds: 1_700_000_000,
      })
      assert.equal(sw.usesAuthorization, false)
      assert.equal('authorization' in sw.headers, false)
      assert.equal(sw.headers[HEADER_WEBHOOK_ID], 'evt_1')
      assert.equal(sw.headers[HEADER_WEBHOOK_TIMESTAMP], '1700000000')
      assert.match(sw.headers[HEADER_WEBHOOK_SIGNATURE], /^v1,[A-Za-z0-9+/]+={0,2}$/)

      const hub = buildRegisteredCallbackHeaders({
        callback: { authMode: 'hub-signature-256', secret: HUB_SECRET },
        eventId: 'evt_1',
        rawBody: HUB_BODY,
      })
      assert.equal(hub.usesAuthorization, false)
      assert.deepEqual(hub.headers, { [HEADER_HUB_SIGNATURE_256]: HUB_SIGNATURE })
    })

    it('throws for an unusable secret so the caller fails closed', () => {
      assert.throws(
        () =>
          buildRegisteredCallbackHeaders({
            callback: { authMode: 'standard-webhooks', secret: 'whsec_' },
            eventId: 'e',
            rawBody: '{}',
          }),
        /empty/,
      )
    })
  })
})
