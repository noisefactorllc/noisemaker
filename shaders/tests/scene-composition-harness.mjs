/**
 * Shared local HTTP server, CLI parsing, and browser lifecycle helper for the
 * W26 Section 4 GPU runners.
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
export const REPO_ROOT = resolve(__dirname, '../..')

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

// Rejections are exercised by the language tests and surface check.
export function isRenderableFixture(name) {
    return typeof name === 'string' &&
        name.length > 4 &&
        name.endsWith('.dsl') &&
        !name.includes('\0') &&
        !name.includes('/') &&
        !name.includes('\\') &&
        !name.includes('-invalid') &&
        !name.includes('-errors') &&
        name !== 'replicate-volume-error.dsl'
}

// The two polished faces catch a directional highlight at equal angles.
// The hidden green core and clipped blue box must stay out of both views.
export const ORTHO_MIRROR = `search synth
scene(
  ambient: 0.08, ssao: 0.6, ssaoRadius: 0.25, reflections: 0.5,
  camera(projection: "orthographic", height: 4, pos: [0, 3, 4], near: 0.5, far: 20),
  light(type: "directional", dir: [0, 0.6, -0.8], intensity: 0.3),
  light(type: "directional", dir: [0, -0.6, -0.8], intensity: 0.3),
  mesh("plane", width: 12, height: 12).reflector()
    .material(solid(color: [0.5, 0.5, 0.5]).pbr(metallic: 1, roughness: 0.05)),
  mesh("box", size: [0.75, 0.75, 0.5], pos: [-1, 0.9, 0])
    .material(solid(color: [1, 0, 0]).pbr(metallic: 1, roughness: 0.45)),
  mesh("box", size: [0.75, 0.75, 0.5], pos: [1, 0.9, 0])
    .material(solid(color: [1, 0, 0]).pbr(metallic: 1, roughness: 0.45)),
  mesh("box", size: [0.1, 0.1, 0.1], pos: [1, 0.9, 0])
    .material(solid(color: [0, 1, 0]).emit(strength: 1)),
  mesh("box", size: [0.1, 0.1, 0.1], pos: [0, 2.88, 3.84])
    .material(solid(color: [0, 0, 1]).emit(strength: 1))
).write(o0)
render(o0)`

const MIME = Object.freeze(Object.assign(Object.create(null), {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.mjs': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.dsl': 'text/plain',
    '.glsl': 'text/plain',
    '.wgsl': 'text/plain',
}))

function parseIntOption(raw, flag, minValue) {
    if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) {
        throw new RangeError(`${flag} must be a ${minValue > 0 ? 'positive' : 'non-negative'} integer (got ${formatVal(raw)})`)
    }
    const parsed = Number(raw.trim())
    if (!Number.isSafeInteger(parsed) || parsed < minValue) {
        throw new RangeError(`${flag} must be a ${minValue > 0 ? 'positive' : 'non-negative'} integer (got ${formatVal(raw)})`)
    }
    return parsed
}

export function parseRunnerArgs(argv) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseRunnerArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('parseRunnerArgs entries must be strings')
        }
    }
    const out = { backend: null, workers: 1, retries: 0, cycles: 100 }
    const seen = new Set()
    const claim = (flag) => {
        if (seen.has(flag)) {
            throw new Error(`${flag} may only be specified once`)
        }
        seen.add(flag)
    }
    const requireValue = (flag, raw) => {
        if (raw === undefined || raw.trim() === '' || /^-[A-Za-z-]/.test(raw)) {
            throw new Error(`${flag} requires a value`)
        }
        if (raw.includes('\0')) {
            throw new Error(`${flag} value must be without NUL bytes`)
        }
        return raw
    }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--backend') {
            claim('--backend')
            out.backend = requireValue('--backend', argv[++i])
        } else if (arg.startsWith('--backend=')) {
            claim('--backend')
            out.backend = requireValue('--backend', arg.slice('--backend='.length))
        } else if (arg === '--workers') {
            claim('--workers')
            out.workers = parseIntOption(requireValue('--workers', argv[++i]), '--workers', 1)
        } else if (arg.startsWith('--workers=')) {
            claim('--workers')
            out.workers = parseIntOption(requireValue('--workers', arg.slice('--workers='.length)), '--workers', 1)
        } else if (arg === '--retries') {
            claim('--retries')
            out.retries = parseIntOption(requireValue('--retries', argv[++i]), '--retries', 0)
        } else if (arg.startsWith('--retries=')) {
            claim('--retries')
            out.retries = parseIntOption(requireValue('--retries', arg.slice('--retries='.length)), '--retries', 0)
        } else if (arg === '--cycles') {
            claim('--cycles')
            out.cycles = parseIntOption(requireValue('--cycles', argv[++i]), '--cycles', 1)
        } else if (arg.startsWith('--cycles=')) {
            claim('--cycles')
            out.cycles = parseIntOption(requireValue('--cycles', arg.slice('--cycles='.length)), '--cycles', 1)
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (out.backend !== 'webgl2' && out.backend !== 'webgpu') {
        throw new Error(`--backend must be webgl2 or webgpu (got ${formatVal(out.backend)})`)
    }
    return out
}

export function resolveStaticFilePath(rawUrl, root = REPO_ROOT) {
    if (typeof rawUrl !== 'string' || rawUrl.includes('\0')) return null
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) return null
    const pathname = rawUrl.split(/[?#]/)[0]
    let decoded
    try {
        decoded = decodeURIComponent(pathname)
    } catch {
        return null
    }
    if (decoded.includes('\0') || decoded.includes('\\')) return null
    const rel = decoded.startsWith('/') ? decoded : `/${decoded}`
    const rootResolved = resolve(root)
    const filePath = resolve(rootResolved, `.${rel}`)
    const rootPrefix = rootResolved.endsWith(sep) ? rootResolved : `${rootResolved}${sep}`
    if (filePath !== rootResolved && !filePath.startsWith(rootPrefix)) {
        return null
    }
    return filePath
}

export function startStaticServer() {
    return new Promise((resolvePromise) => {
        const server = createServer(async (req, res) => {
            const filePath = resolveStaticFilePath(req.url || '/', REPO_ROOT)
            if (!filePath) {
                res.writeHead(403)
                res.end('Forbidden')
                return
            }
            try {
                const data = await readFile(filePath)
                const ext = extname(filePath)
                const contentType = Object.hasOwn(MIME, ext) ? MIME[ext] : 'application/octet-stream'
                res.writeHead(200, { 'Content-Type': contentType })
                res.end(data)
            } catch {
                res.writeHead(404)
                res.end('Not found')
            }
        })
        server.listen(0, '127.0.0.1', () => {
            resolvePromise({ server, port: server.address().port })
        })
    })
}

export async function withSceneBrowser(fn) {
    if (typeof fn !== 'function') {
        throw new TypeError('withSceneBrowser requires a callback function')
    }
    const { server, port } = await startStaticServer()
    const browser = await launchShaderTestBrowser({ timeout: 30000 })
    const cleanup = async () => {
        try { await browser.close() } catch { /* ignore */ }
        try { server.close() } catch { /* ignore */ }
    }
    const onSig = () => { cleanup().finally(() => process.exit(143)) }
    process.once('SIGINT', onSig)
    process.once('SIGTERM', onSig)
    try {
        return await fn({ browser, port })
    } finally {
        process.off('SIGINT', onSig)
        process.off('SIGTERM', onSig)
        await cleanup()
    }
}

export async function openCleanPage(browser, port) {
    if (!browser || typeof browser !== 'object' || Array.isArray(browser) || typeof browser.newContext !== 'function') {
        throw new TypeError('openCleanPage requires a Playwright browser instance')
    }
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        throw new RangeError(`openCleanPage requires a valid TCP port (got ${formatVal(port)})`)
    }
    const context = await browser.newContext({ viewport: { width: 320, height: 240 } })
    if (!context || typeof context !== 'object' || Array.isArray(context) || typeof context.newPage !== 'function') {
        throw new TypeError('openCleanPage expected browser.newContext() to return a Playwright context with newPage()')
    }
    try {
        const page = await context.newPage()
        if (!page || typeof page !== 'object' || Array.isArray(page) || typeof page.on !== 'function' || typeof page.goto !== 'function') {
            throw new TypeError('openCleanPage expected context.newPage() to return a Playwright page')
        }
        const errors = []
        page.on('pageerror', err => {
            const detail = err?.message !== undefined && err?.message !== '' ? err.message : err
            errors.push(`pageerror: ${formatVal(detail)}`)
        })
        page.on('console', msg => {
            if (msg?.type?.() === 'error') errors.push(`console.error: ${formatVal(msg.text?.())}`)
        })
        await page.goto(`http://127.0.0.1:${port}/shaders/tests/blank.html`, {
            waitUntil: 'domcontentloaded',
            timeout: 30000
        })
        return { context, page, errors }
    } catch (err) {
        try { await context.close() } catch { /* ignore */ }
        throw err
    }
}
