import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'

const ORIGIN = 'https://benchpress.axerlabs.com'
let mod: typeof import('./auth.mjs')

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID = 'id'
  process.env.GOOGLE_CLIENT_SECRET = 'secret'
  process.env.SESSION_KEY = randomBytes(32).toString('base64')
  process.env.ALLOWED_ORIGINS = ORIGIN
  mod = await import('./auth.mjs')
})

const post = (body: unknown, origin = ORIGIN) =>
  mod.handler({ requestContext: { http: { method: 'POST' } }, headers: { origin }, body: JSON.stringify(body) })

describe('session sealing', () => {
  it('round-trips, and rejects tampering or a different key', () => {
    const s = mod.seal('1//refresh-token')
    expect(mod.open(s)).toBe('1//refresh-token')
    const flipped = s.slice(0, -2) + (s.at(-2) === 'A' ? 'B' : 'A') + s.at(-1)
    expect(() => mod.open(flipped)).toThrow('reauth')
    expect(() => mod.open(s, randomBytes(32))).toThrow('reauth')
    expect(() => mod.open('garbage')).toThrow('reauth')
  })
})

describe('handler', () => {
  it('rejects other origins, non-POST, junk and forged sessions before calling Google', async () => {
    expect((await post({ action: 'refresh' }, 'https://evil.example')).statusCode).toBe(403)
    expect((await mod.handler({ requestContext: { http: { method: 'GET' } }, headers: { origin: ORIGIN } })).statusCode).toBe(405)
    expect((await post({ action: 'nope' })).statusCode).toBe(400)
    expect((await post({ action: 'refresh', session: 'v1.AAAA' })).statusCode).toBe(401)
  })
})
