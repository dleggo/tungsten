// Small HTTP helpers shared by the server's modules.
import type http from 'node:http'
import zlib from 'node:zlib'

export class HttpError extends Error {
  status: number
  body?: unknown
  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

const compressible = (type: string) => /^(text\/|application\/json)/.test(type)

export function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: string | Buffer, type: string, headers: Record<string, string> = {}) {
  let buf = typeof body === 'string' ? Buffer.from(body) : body
  if (buf.length > 1024 && compressible(type) && /\bgzip\b/.test(String(req.headers['accept-encoding']))) {
    buf = zlib.gzipSync(buf)
    headers['Content-Encoding'] = 'gzip'
  }
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, ...headers })
  res.end(req.method === 'HEAD' ? undefined : buf)
}

export const json = (req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  send(req, res, status, JSON.stringify(body), 'application/json', { 'Cache-Control': 'no-store', ...headers })

export function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new HttpError(413, 'too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export async function readJson(req: http.IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  try {
    const v = JSON.parse((await readBody(req, limit)).toString('utf8'))
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch (e) {
    if (e instanceof HttpError) throw e
  }
  throw new HttpError(400, 'invalid JSON')
}
