import { createHash, randomUUID } from 'node:crypto'
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { createPresignedPost } from '@aws-sdk/s3-presigned-post'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import limits from '../src/ui/reportLimits.json' with { type: 'json' }

const REPO = 'aritroCoder/benchpress'
const MAX_BYTES = limits.totalMiB * 1024 ** 2
const UPLOAD_SECONDS = 15 * 60
const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/
const REPORT_ID = new RegExp(`^${UUID.source}$`)
const DOWNLOAD_PATH = new RegExp(`^/reports/(${UUID.source})/([0-9])$`)
const DOWNLOAD_TYPE = 'application/octet-stream'

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
})

function parseDraft(req) {
  const description = typeof req.description === 'string' ? req.description.trim() : ''
  if (!description || description.length > limits.descriptionLength) {
    throw new HttpError(400, `Enter a description up to ${limits.descriptionLength} characters.`)
  }
  if (!Array.isArray(req.files) || req.files.length > limits.fileCount) {
    throw new HttpError(400, `Attach up to ${limits.fileCount} files.`)
  }
  const files = req.files.map((file) => {
    if (typeof file?.name !== 'string' || !file.name.trim() || file.name.length > 255 ||
      !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_BYTES) {
      throw new HttpError(400, 'One of the attachments is invalid or too large.')
    }
    return { name: file.name.replace(/[\x00-\x1f\x7f/\\]/g, '_').toWellFormed(), size: file.size }
  })
  if (files.reduce((bytes, file) => bytes + file.size, 0) > MAX_BYTES) {
    throw new HttpError(400, `Attachments must total ${limits.totalMiB} MB or less.`)
  }
  return { description, files }
}

const downloadFilename = (name) => encodeURIComponent(name).replace(/['()*]/g, (char) =>
  `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
)
const linkText = (name) => name.replace(/[\\[\]`*_<>!&@]/g, '\\$&')

async function createIssue(token, draft, downloadUrl) {
  const title = Array.from(draft.description.split(/\r\n?|\n/, 1)[0]).slice(0, 120).join('')
  const links = draft.files.map((file, index) => `- [${linkText(file.name)}](${downloadUrl}/${index})`)
  const body = links.length ? `## Attachments\n\n${links.join('\n')}\n\n## Description\n\n${draft.description}` : draft.description
  return fetch(`https://api.github.com/repos/${REPO}/issues`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    },
    body: JSON.stringify({ title, body }),
    signal: AbortSignal.timeout(10_000),
  })
}

export function createReportHandler({ s3, bucket, origins, getToken }) {
  const send = (Command, input) => s3.send(new Command({ Bucket: bucket, ...input }))

  async function readJson(Key) {
    try {
      const res = await send(GetObjectCommand, { Key })
      return JSON.parse(await res.Body.transformToString())
    } catch (e) {
      if (e.$metadata?.httpStatusCode === 404) return null
      throw e
    }
  }

  async function reserve(Key, error) {
    try {
      await send(PutObjectCommand, { Key, Body: '', IfNoneMatch: '*' })
    } catch (e) {
      if ([409, 412].includes(e.$metadata?.httpStatusCode)) throw error
      throw e
    }
  }

  async function prepare(req, sourceIp) {
    const draft = parseDraft(req)
    const minute = Math.floor(Date.now() / 60_000)
    const source = createHash('sha256').update(`${minute}:${sourceIp}`).digest('hex')
    await reserve(`pending/rate/${source}`, new HttpError(429, 'Wait a minute before starting another report.'))
    const id = randomUUID()
    const expiresAt = Date.now() + UPLOAD_SECONDS * 1000
    const uploads = await Promise.all(draft.files.map((file, index) => createPresignedPost(s3, {
      Bucket: bucket,
      Key: `pending/${id}/${index}`,
      Fields: { 'Content-Type': DOWNLOAD_TYPE },
      Conditions: [['content-length-range', 1, file.size]],
      Expires: UPLOAD_SECONDS,
    })))
    await send(PutObjectCommand, {
      Key: `pending/${id}/draft.json`,
      Body: JSON.stringify({ ...draft, createdAt: Date.now() }),
    })
    return { id, uploads, expiresAt }
  }

  async function submit(id, token, domain) {
    if (typeof id !== 'string' || !REPORT_ID.test(id)) throw new HttpError(400, 'Invalid report.')
    const resultKey = `reports/${id}/issue.json`
    const previous = await readJson(resultKey)
    if (previous) return previous
    const draft = await readJson(`pending/${id}/draft.json`)
    if (!draft || Date.now() - draft.createdAt >= 24 * 60 * 60_000) {
      throw new HttpError(410, 'This upload expired. Submit again to start a fresh upload.')
    }
    const lockKey = `pending/${id}/submitting`
    await reserve(lockKey, new HttpError(409, 'This report is already being submitted. Check GitHub before starting another report.'))
    const attachmentKeys = []
    let mayHaveCreatedIssue = false
    try {
      for (const [index, file] of draft.files.entries()) {
        const sourceKey = `pending/${id}/${index}`
        const object = await send(HeadObjectCommand, { Key: sourceKey }).catch((e) => {
          if (e.$metadata?.httpStatusCode === 404) return null
          throw e
        })
        if (object?.ContentLength !== file.size) {
          throw new HttpError(422, 'An attachment is missing or incomplete. Submit again to re-upload your files.')
        }
        const Key = `reports/${id}/${index}`
        attachmentKeys.push(Key)
        await send(CopyObjectCommand, {
          Key,
          CopySource: `${bucket}/${sourceKey}`,
          CopySourceIfMatch: object.ETag,
          MetadataDirective: 'REPLACE',
          ContentType: DOWNLOAD_TYPE,
          ContentDisposition: `attachment; filename*=UTF-8''${downloadFilename(file.name)}`,
        })
      }

      // Once GitHub has received the request, keep the lock on an ambiguous failure.
      mayHaveCreatedIssue = true
      const res = await createIssue(token, draft, `https://${domain}/reports/${id}`)
      if (res.status !== 201) {
        mayHaveCreatedIssue = res.status >= 500
        if (mayHaveCreatedIssue) throw new Error(`GitHub returned ${res.status}`)
        throw new HttpError(502, 'GitHub declined the report. Try again later.')
      }
      const { number } = await res.json()
      if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Missing GitHub issue number')
      const result = { number }
      await send(PutObjectCommand, { Key: resultKey, Body: JSON.stringify(result) }).catch(() => {
        console.error('Could not store issue number')
      })
      return result
    } catch (e) {
      if (mayHaveCreatedIssue) {
        throw new HttpError(502, 'GitHub did not confirm the report. Check the issue list before starting another report.')
      }
      await Promise.allSettled(attachmentKeys.map((Key) => send(DeleteObjectCommand, { Key })))
      await send(DeleteObjectCommand, { Key: lockKey })
      throw e
    }
  }

  return async (event) => {
    const { http, domainName } = event.requestContext ?? {}
    try {
      if (http?.method === 'GET') {
        const path = DOWNLOAD_PATH.exec(event.rawPath)
        if (!bucket || !path || Number(path[2]) >= limits.fileCount) return json(404, { error: 'File not found.' })
        const command = new GetObjectCommand({ Bucket: bucket, Key: `reports/${path[1]}/${path[2]}` })
        const location = await getSignedUrl(s3, command, { expiresIn: 300 })
        return { statusCode: 302, headers: { location, 'cache-control': 'no-store' } }
      }
      if (http?.method !== 'POST') return json(405, { error: 'Method not allowed.' })
      if (!origins.has(event.headers?.origin)) return json(403, { error: 'Reporting is unavailable from this site.' })
      const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body ?? ''
      if (Buffer.byteLength(raw) > 40_000) return json(413, { error: 'The report is too large.' })
      let req
      try {
        req = JSON.parse(raw)
      } catch {
        throw new HttpError(400, 'Invalid report.')
      }
      if (req?.action !== 'prepare' && req?.action !== 'submit') throw new HttpError(400, 'Invalid report.')
      const token = bucket && await getToken()
      if (!token) return json(503, { error: 'Issue reporting is unavailable right now.' })
      if (req.action === 'prepare') return json(200, await prepare(req, http.sourceIp))
      return json(200, await submit(req.id, token, domainName))
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message })
      console.error('Issue report failed', e instanceof Error ? e.name : typeof e)
      return json(500, { error: 'Could not submit the report. Try again.' })
    }
  }
}

const { REPORT_BUCKET, GITHUB_TOKEN_PARAM, ALLOWED_ORIGINS = '' } = process.env
let githubToken
async function getGitHubToken() {
  if (githubToken || !GITHUB_TOKEN_PARAM) return githubToken
  try {
    const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm') // Lambda runtime
    const result = await new SSMClient({}).send(new GetParameterCommand({ Name: GITHUB_TOKEN_PARAM, WithDecryption: true }))
    githubToken = result.Parameter?.Value?.trim()
  } catch (e) {
    console.error('Issue token unavailable', e instanceof Error ? e.name : typeof e)
  }
  return githubToken
}

export const handler = createReportHandler({
  s3: new S3Client({}),
  bucket: REPORT_BUCKET,
  origins: new Set(ALLOWED_ORIGINS.split(',').filter(Boolean)),
  getToken: getGitHubToken,
})
