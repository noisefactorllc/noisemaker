/**
 * A static server over this checkout for the Portable viewer's tests.
 *
 * The tests came from Portable's repository, where the starter effect was at
 * /effect/ and the 3D examples at /examples/<name>/. This server keeps those
 * URLs for the packages' new homes, so the tests' routes and the ids the
 * viewer derives from them are as they were, and serves the rest of the
 * checkout as it is. The viewer is VIEWER_PATH.
 */

import { createServer } from 'node:http'
import fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ROOT_REAL = fs.realpathSync(ROOT)

export const VIEWER_PATH = '/demo/shaders/package.html'

// What a capture of the canvas hides: the viewer's status line, and the
// notices the demo shows after a compile, both drawn over the canvas. A capture
// compares the canvas, not what the page draws over it, and a notice can still
// be showing or already gone when a capture is taken.
export const CANVAS_SCREENSHOT_STYLE = '#status, .hf-toast-container { visibility: hidden !important; }'

/** A PNG of the realm's canvas, as the page shows it, without its overlays. */
export function captureCanvas(frame) {
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) || typeof frame.locator !== 'function') {
        throw new TypeError('captureCanvas requires a Playwright frame with a locator() method')
    }
    const locator = frame.locator('#canvas')
    if (!locator || typeof locator !== 'object' || Array.isArray(locator) || typeof locator.screenshot !== 'function') {
        throw new TypeError('captureCanvas requires frame.locator("#canvas") to provide a screenshot() method')
    }
    return locator.screenshot({ style: CANVAS_SCREENSHOT_STYLE, scale: 'css' })
}

/** Portable's URL prefixes, and the directories of this checkout they name. */
export const PORTABLE_ALIASES = Object.freeze({
    '/effect/': 'shaders/portable/examples/gradient-sweep/',
    '/examples/portableBlock3d/': 'shaders/portable/examples/portable-block-3d/',
    '/examples/volumeColor3d/': 'shaders/portable/examples/volume-color-3d/',
})

const MIME = Object.freeze(Object.assign(Object.create(null), {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.mjs': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.wgsl': 'text/plain',
    '.glsl': 'text/plain',
    '.vert': 'text/plain',
    '.frag': 'text/plain',
    '.md': 'text/plain',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.obj': 'text/plain',
    '.zip': 'application/zip',
}))

/** The checkout file a request path names, or null. */
export function fileFor(pathname) {
    return checkoutFile(requestPath(pathname))
}

function requestPath(pathname) {
    if (typeof pathname !== 'string' || pathname.length === 0 || pathname.includes('\0') || pathname.includes('\\')) return null
    let decoded
    try {
        decoded = decodeURIComponent(pathname)
    } catch {
        return null
    }
    if (decoded.includes('\0') || decoded.includes('\\')) return null
    if (decoded.split('/').includes('..')) return null
    return path.posix.normalize(`/${decoded}`)
}

function checkoutFile(relative) {
    if (!relative) return null
    for (const [prefix, directory] of Object.entries(PORTABLE_ALIASES)) {
        if (relative.startsWith(prefix)) {
            relative = `/${directory}${relative.slice(prefix.length)}`
            break
        }
    }
    const file = path.resolve(ROOT, `.${relative}`)
    return file === ROOT || file.startsWith(ROOT + path.sep) ? file : null
}

/**
 * Resolve a request pathname to an existing regular file confined within the
 * checkout's canonical realpath (resolving directories to index.html), or null.
 */
function resolveConfinedFile(root, relPath) {
    try {
        const rootReal = root === ROOT_REAL ? ROOT_REAL : fs.realpathSync(root)
        let target = path.resolve(rootReal, `.${relPath}`)
        if (fs.statSync(target).isDirectory()) {
            target = path.join(target, 'index.html')
        }
        const real = fs.realpathSync(target)
        const rel = path.relative(rootReal, real)
        if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
            return null
        }
        if (!fs.statSync(real).isFile()) return null
        return real
    } catch {
        return null
    }
}

export function resolveServedFile(pathname, effectsReal = null) {
    const normalized = requestPath(pathname)
    if (!normalized) return null
    if (effectsReal !== null && normalized.startsWith('/dist/effects/')) {
        if (typeof effectsReal !== 'string' || !effectsReal.trim()) return null
        return resolveConfinedFile(effectsReal, normalized.slice('/dist/effects'.length))
    }
    const candidate = checkoutFile(normalized)
    if (!candidate) return null
    const relFromRoot = `/${path.relative(ROOT, candidate)}`
    return resolveConfinedFile(ROOT_REAL, relFromRoot)
}

/**
 * Start the server on a free local port. A request for a directory serves
 * its index.html; HEAD answers with the headers alone.
 * @returns {Promise<{ server, port, origin }>}
 */
export function startPortableViewerServer(options = {}) {
    let effectsReal = null
    if (options && Object.hasOwn(options, 'effectsDir')) {
        if (typeof options.effectsDir !== 'string' || !options.effectsDir.trim()) {
            throw new Error('effectsDir must be a non-empty directory path')
        }
        effectsReal = fs.realpathSync(options.effectsDir)
        if (!fs.statSync(effectsReal).isDirectory()) {
            throw new Error(`effectsDir is not a directory: ${options.effectsDir}`)
        }
    }
    const server = createServer(async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET, HEAD' })
            res.end('Method not allowed')
            return
        }
        const rawUrl = req.url === undefined || req.url === null || req.url === '' ? '/' : req.url
        if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
            res.writeHead(400, { 'Content-Type': 'text/plain' })
            res.end('Bad request')
            return
        }
        try {
            const file = resolveServedFile(rawUrl.split(/[?#]/, 1)[0], effectsReal)
            if (!file) throw new Error('outside the checkout')
            const body = await readFile(file)
            const ext = path.extname(file).toLowerCase()
            const contentType = Object.hasOwn(MIME, ext) ? MIME[ext] : 'application/octet-stream'
            res.writeHead(200, { 'Content-Type': contentType })
            res.end(req.method === 'HEAD' ? undefined : body)
        } catch {
            res.writeHead(404, { 'Content-Type': 'text/plain' })
            res.end('Not found')
        }
    })
    return new Promise((resolve, reject) => {
        const onError = (error) => reject(error)
        server.once('error', onError)
        server.listen(0, '127.0.0.1', () => {
            server.off('error', onError)
            const address = server.address()
            if (!address || typeof address !== 'object' || typeof address.port !== 'number') {
                reject(new Error('Failed to determine portable viewer server address'))
                return
            }
            const { port } = address
            resolve({ server, port, origin: `http://127.0.0.1:${port}` })
        })
    })
}
