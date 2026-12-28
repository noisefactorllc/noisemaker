import http from 'http'
import { realpathSync, statSync } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'

const host = process.env.HOST || '127.0.0.1'
const root = process.cwd()

function isDirectory(targetPath) {
  try {
    return statSync(targetPath).isDirectory()
  } catch {
    return false
  }
}

function formatPortValue(value) {
  if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
  if (typeof value === 'bigint') return `${value}n`
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable value]'
    }
  }
}

function extractErrorMessage(error) {
  if (error && (typeof error === 'object' || typeof error === 'function')) {
    try {
      if (typeof error.message === 'string' && error.message) return error.message
    } catch {
      // Fall through to safe formatting.
    }
  }
  return formatPortValue(error)
}

export function parseServerPort(raw, fallback = 4173) {
  if (typeof fallback !== 'number' || !Number.isInteger(fallback) || fallback < 0 || fallback > 65535) {
    throw new RangeError(`Invalid fallback PORT (0-65535): ${formatPortValue(fallback)}`)
  }
  if (raw === undefined || raw === null || raw === '') return fallback
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new RangeError('Invalid PORT: expected string or number')
  }
  const text = String(raw).trim()
  if (!/^\d+$/.test(text)) {
    throw new RangeError(`Invalid PORT: ${formatPortValue(raw)}`)
  }
  const parsed = Number(text)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new RangeError(`PORT out of range (0-65535): ${formatPortValue(raw)}`)
  }
  return parsed
}

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.glsl': 'text/plain; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml; charset=utf-8'
}

export function getContentType(filePath) {
  if (typeof filePath !== 'string') return 'application/octet-stream'
  const ext = path.extname(filePath).toLowerCase()
  return Object.hasOwn(mimeTypes, ext) ? mimeTypes[ext] : 'application/octet-stream'
}

export function safeJoin(base, target) {
  if (
    typeof base !== 'string' ||
    !base.trim() ||
    base.includes('\0') ||
    typeof target !== 'string' ||
    target.includes('\0') ||
    target.includes('\\')
  ) {
    return null
  }
  const baseRoot = path.resolve(base)
  const stripped = target.replace(/^\/+/, '')
  const resolvedPath = path.resolve(baseRoot, stripped)
  const relative = path.relative(baseRoot, resolvedPath)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null
  }
  return resolvedPath
}

export function isPathInsideRoot(rootReal, candidateReal) {
  if (
    typeof rootReal !== 'string' ||
    typeof candidateReal !== 'string' ||
    !rootReal.trim() ||
    !candidateReal.trim() ||
    rootReal.includes('\0') ||
    candidateReal.includes('\0')
  ) {
    return false
  }
  const normalizedRoot = path.resolve(rootReal)
  const normalizedCandidate = path.resolve(candidateReal)
  const relative = path.relative(normalizedRoot, normalizedCandidate)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

export function createStaticServer(rootDir = root) {
  if (typeof rootDir !== 'string' || !rootDir.trim() || rootDir.includes('\0')) {
    throw new TypeError('createStaticServer requires a non-empty root directory path without NUL bytes')
  }
  if (!isDirectory(rootDir)) {
    throw new Error(`createStaticServer requires an existing root directory: ${rootDir}`)
  }
  return http.createServer(async (req, res) => {
    try {
      const method = req.method || 'GET'
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Allow': 'GET, HEAD' })
        res.end('Method Not Allowed')
        return
      }
      if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Bad Request')
        return
      }

      let pathname
      try {
        const requestUrl = new URL(req.url, 'http://127.0.0.1')
        pathname = decodeURIComponent(requestUrl.pathname)
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Bad Request')
        return
      }
      if (pathname.endsWith('/')) {
        pathname += 'index.html'
      }

      const filePath = safeJoin(rootDir, pathname)
      if (!filePath) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }

      let stat
      try {
        stat = await fs.stat(filePath)
      } catch {
        stat = null
      }

      if (!stat) {
        console.warn(`[serve] 404 ${pathname}`)
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }

      let finalPath = filePath
      let finalStat = stat
      if (stat.isDirectory()) {
        finalPath = safeJoin(filePath, 'index.html')
        if (!finalPath) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Forbidden')
          return
        }
        try {
          finalStat = await fs.stat(finalPath)
        } catch {
          finalStat = null
        }
        if (!finalStat || !finalStat.isFile()) {
          console.warn(`[serve] 404 ${pathname}`)
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Not Found')
          return
        }
      } else if (!finalStat.isFile()) {
        console.warn(`[serve] 404 ${pathname}`)
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }

      let rootReal
      let finalReal
      try {
        rootReal = await fs.realpath(rootDir)
        finalReal = await fs.realpath(finalPath)
      } catch {
        console.warn(`[serve] 404 ${pathname}`)
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }
      if (!isPathInsideRoot(rootReal, finalReal)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }

      const data = await fs.readFile(finalReal)
      res.writeHead(200, {
        'Content-Type': getContentType(finalReal),
        'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0',
        'ETag': `"${Date.now()}"`
      })
      res.end(method === 'HEAD' ? undefined : data)
    } catch (err) {
      console.error('[serve] error', err)
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Internal Server Error')
    }
  })
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || !argv1) return false
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isDirectEntry()) {
  let port
  try {
    port = parseServerPort(process.env.PORT, 4173)
  } catch (err) {
    console.error(extractErrorMessage(err))
    process.exit(2)
  }
  const server = createStaticServer(root)
  server.listen(port, host, () => {
    console.log(`[serve] listening on http://${host}:${port}`)
  })

  const shutdown = () => {
    server.close(() => process.exit(0))
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
