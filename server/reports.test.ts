import { S3Client } from '@aws-sdk/client-s3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReportHandler } from './reports.mjs'

const origin = 'https://benchpress.axerlabs.com'
const domain = 'benchpress.lambda-url.us-east-1.on.aws'
const bucket = 'benchpress-reports-test'
const s3 = new S3Client({ region: 'us-east-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } })
const objects = new Map<string, string>()
const github = vi.fn()
const handler = createReportHandler({ s3, bucket, origins: new Set([origin]), getToken: async () => 'test-token' })

const post = (body: object, requestOrigin = origin) => handler({
  rawPath: '/reports',
  requestContext: { domainName: domain, http: { method: 'POST', sourceIp: '192.0.2.1' } },
  headers: { origin: requestOrigin },
  body: JSON.stringify(body),
})

async function prepare(files: { name: string; size: number }[] = []) {
  const response = await post({ action: 'prepare', description: 'Timer freezes\nHappened after I switched tabs.', files })
  expect(response.statusCode).toBe(200)
  return JSON.parse(response.body!)
}

beforeEach(() => {
  objects.clear()
  github.mockReset().mockImplementation(async () => Response.json({ number: 42 }, { status: 201 }))
  vi.stubGlobal('fetch', github)
  vi.spyOn(s3, 'send').mockImplementation(async (command: any) => {
    const { Key, Body, IfNoneMatch, CopySource } = command.input
    const value = objects.get(Key)
    const noSuchKey = { $metadata: { httpStatusCode: 404 } }
    switch (command.constructor.name) {
      case 'PutObjectCommand':
        if (IfNoneMatch === '*' && value !== undefined) throw { $metadata: { httpStatusCode: 412 } }
        objects.set(Key, Body)
        return {}
      case 'GetObjectCommand':
        if (value === undefined) throw noSuchKey
        return { Body: { transformToString: async () => value } }
      case 'HeadObjectCommand':
        if (value === undefined) throw noSuchKey
        return { ContentLength: Buffer.byteLength(value), ETag: 'test-etag' }
      case 'CopyObjectCommand':
        objects.set(Key, objects.get(CopySource.slice(bucket.length + 1))!)
        return {}
      case 'DeleteObjectCommand':
        objects.delete(Key)
        return {}
      default:
        throw new Error(`Unexpected S3 command ${command.constructor.name}`)
    }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('posts the description and download links for uploaded media and reuses the issue on retry', async () => {
  const { id, uploads } = await prepare([{ name: 'screen[1].png', size: 3 }, { name: 'trace.mp4', size: 5 }])
  expect(uploads[1].fields.key).toBe(`pending/${id}/1`)
  const policy = JSON.parse(Buffer.from(uploads[1].fields.Policy, 'base64').toString())
  expect(policy.conditions).toContainEqual(['content-length-range', 1, 5])
  objects.set(uploads[0].fields.key, 'png')
  objects.set(uploads[1].fields.key, 'video')

  const request = { action: 'submit', id }
  expect(JSON.parse((await post(request)).body!)).toEqual({ number: 42 })
  expect(JSON.parse((await post(request)).body!)).toEqual({ number: 42 })
  expect(github).toHaveBeenCalledTimes(1)
  expect(github.mock.calls[0][0]).toBe('https://api.github.com/repos/aritroCoder/benchpress/issues')
  const { title, body } = JSON.parse(github.mock.calls[0][1].body)
  expect(title).toBe('Timer freezes')
  expect(body).toContain('Happened after I switched tabs.')
  expect(body).toContain(`[screen\\[1\\].png](https://${domain}/reports/${id}/0)`)
  expect(body).toContain(`[trace.mp4](https://${domain}/reports/${id}/1)`)
  expect(objects.get(`reports/${id}/1`)).toBe('video')

  // Download redirects to the permanent copy, independently of the staging lifetime.
  objects.delete(uploads[1].fields.key)
  const result = await handler({ rawPath: `/reports/${id}/1`, requestContext: { http: { method: 'GET' } } })
  expect(result.statusCode).toBe(302)
  expect(new URL(result.headers.location!).pathname).toBe(`/reports/${id}/1`)
})

it('allows retry after an incomplete upload and prevents duplicates on an ambiguous GitHub failure', async () => {
  const { id, uploads } = await prepare([{ name: 'recording.wav', size: 5 }])
  const request = { action: 'submit', id }
  expect((await post(request)).statusCode).toBe(422)
  expect(github).not.toHaveBeenCalled()

  objects.set(uploads[0].fields.key, 'audio')
  github.mockRejectedValueOnce(new TypeError('Connection closed'))
  expect((await post(request)).statusCode).toBe(502)
  expect((await post(request)).statusCode).toBe(409)
  expect(github).toHaveBeenCalledTimes(1)
  expect(objects.get(`reports/${id}/0`)).toBe('audio')
})

it('rejects empty descriptions, oversized attachments, and requests from other origins', async () => {
  expect((await post({ action: 'prepare', description: '  ', files: [] })).statusCode).toBe(400)
  const oversized = [{ name: 'video.mov', size: 100 * 1024 ** 2 + 1 }]
  expect((await post({ action: 'prepare', description: 'Bug', files: oversized })).statusCode).toBe(400)
  expect((await post({ action: 'prepare', description: 'Bug', files: [] }, 'https://example.com')).statusCode).toBe(403)
  expect(objects.size).toBe(0)
  expect(github).not.toHaveBeenCalled()
})
