/**
 * Shared local HTTP server, CLI parsing, and browser lifecycle helper for the
 * W26 Section 4 GPU runners.
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
export const REPO_ROOT = resolve(__dirname, '../..')

const MIME = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.mjs': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.dsl': 'text/plain',
    '.glsl': 'text/plain',
    '.wgsl': 'text/plain',
}

export function parseRunnerArgs(argv) {
    const out = { backend: null, workers: 1, retries: 0, cycles: 100 }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--backend' && argv[i + 1]) {
            out.backend = argv[++i]
        } else if (arg.startsWith('--backend=')) {
            out.backend = arg.slice('--backend='.length)
        } else if (arg === '--workers' && argv[i + 1]) {
            out.workers = Number(argv[++i])
        } else if (arg.startsWith('--workers=')) {
            out.workers = Number(arg.slice('--workers='.length))
        } else if (arg === '--retries' && argv[i + 1]) {
            out.retries = Number(argv[++i])
        } else if (arg.startsWith('--retries=')) {
            out.retries = Number(arg.slice('--retries='.length))
        } else if (arg === '--cycles' && argv[i + 1]) {
            out.cycles = Number(argv[++i])
        } else if (arg.startsWith('--cycles=')) {
            out.cycles = Number(arg.slice('--cycles='.length))
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (out.backend !== 'webgl2' && out.backend !== 'webgpu') {
        throw new Error(`--backend must be webgl2 or webgpu (got ${String(out.backend)})`)
    }
    return out
}

export function startStaticServer() {
    return new Promise((resolvePromise) => {
        const server = createServer(async (req, res) => {
            const rel = (req.url || '/').split('?')[0]
            const filePath = resolve(REPO_ROOT, `.${rel}`)
            if (!filePath.startsWith(REPO_ROOT)) {
                res.writeHead(403)
                res.end('Forbidden')
                return
            }
            try {
                const data = await readFile(filePath)
                const ext = extname(filePath)
                res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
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
    const context = await browser.newContext({ viewport: { width: 320, height: 240 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', err => errors.push(`pageerror: ${err.message || String(err)}`))
    page.on('console', msg => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
    })
    await page.goto(`http://127.0.0.1:${port}/shaders/tests/blank.html`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000
    })
    return { context, page, errors }
}
