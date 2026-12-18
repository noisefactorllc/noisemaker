import http from 'http'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'

const host = process.env.HOST || '127.0.0.1'
const port = process.env.PORT ? Number(process.env.PORT) : 4173
const root = process.cwd()

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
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
  if (typeof base !== 'string' || typeof target !== 'string' || target.includes('\0')) {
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

export function createStaticServer(rootDir = root) {
  return http.createServer(async (req, res) => {
    try {
      if (!req.url) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Bad Request')
        return
      }

      let pathname
      try {
        const hostHeader = req.headers?.host || `${host}:${port}`
        const requestUrl = new URL(req.url, `http://${hostHeader}`)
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
      if (stat.isDirectory()) {
        finalPath = safeJoin(filePath, 'index.html')
        if (!finalPath) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Forbidden')
          return
        }
        try {
          await fs.access(finalPath)
        } catch {
          console.warn(`[serve] 404 ${pathname}`)
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Not Found')
          return
        }
      }

      const data = await fs.readFile(finalPath)
      res.writeHead(200, {
        'Content-Type': getContentType(finalPath),
        'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0',
        'ETag': `"${Date.now()}"`
      })
      res.end(data)
    } catch (err) {
      console.error('[serve] error', err)
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Internal Server Error')
    }
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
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
