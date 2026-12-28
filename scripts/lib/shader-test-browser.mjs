import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withPageDeadline } from './agreement-browser.mjs'

/** A real WebGL2/WebGPU test browser, with a reproducible Linux Vulkan driver. */
export function shaderTestBrowserOptions() {
    if (gpuMode()) throw new Error('NVIDIA mode requires the checked launcher launchShaderTestBrowser')
    return browserOptions(false)
}

function gpuMode() {
    const mode = process.env.NOISEMAKER_TEST_GPU || ''
    if (mode && mode !== 'nvidia') throw new Error('NOISEMAKER_TEST_GPU must be nvidia or unset')
    return mode
}

function browserOptions(hardware) {
    if (hardware && process.platform !== 'linux') throw new Error('NVIDIA test mode requires Linux')
    const options = {
        headless: true,
        args: [
            '--enable-unsafe-webgpu',
            '--enable-features=Vulkan',
            process.platform === 'darwin' ? '--use-angle=metal' : '--use-angle=vulkan',
        ],
    }
    if (hardware) options.args.push('--disable-vulkan-surface')
    if (process.platform === 'linux' && !hardware) {
        // Playwright installs the driver with Chromium. Ambient system ICD
        // discovery can select an incompatible driver in otherwise supported
        // CI images. The bundled driver executes both shader languages.
        const icd = path.join(path.dirname(chromium.executablePath()), 'vk_swiftshader_icd.json')
        if (!fs.existsSync(icd)) throw new Error('Chromium Vulkan driver is missing; run playwright install chromium')
        options.env = { ...process.env, VK_ICD_FILENAMES: icd }
    }
    return options
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function assertNvidiaGpu(identity) {
    const software = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|\bwarp\b/i
    const rawWebgl2 = ownProp(identity, 'webgl2')
    const webgl2 = typeof rawWebgl2 === 'string' ? rawWebgl2 : ''
    const rawGpu = ownProp(identity, 'webgpu')
    const gpu = isPlainRecord(rawGpu) ? rawGpu : null
    const rawVendor = ownProp(gpu, 'vendor')
    const vendor = typeof rawVendor === 'string' ? rawVendor : ''
    const fallback = ownProp(gpu, 'fallback')
    const strField = (key) => {
        const value = ownProp(gpu, key)
        return typeof value === 'string' ? value : ''
    }
    const webgpu = gpu
        ? [vendor, strField('architecture'), strField('device'), strField('description')].join(' ')
        : ''
    if (!/nvidia/i.test(webgl2) || software.test(webgl2) ||
        !/nvidia/i.test(vendor) || software.test(webgpu) || fallback !== false) {
        const details = { webgl2, webgpu, fallback: typeof fallback === 'boolean' ? fallback : null }
        throw new Error(`NVIDIA hardware required for both backends: ${JSON.stringify(details)}`)
    }
}

async function verifyHardware(browser) {
    const { acquireServer, releaseServer, getRefCount, getServerUrl } = await import('../../vendor/shade-mcp/harness/index.js')
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    const ownsServer = getRefCount() === 0
    const baseUrl = ownsServer ? await acquireServer(0, root, path.join(root, 'shaders/effects')) : getServerUrl()
    let page
    try {
        page = await browser.newPage()
        await page.goto(`${baseUrl}/shaders/tests/blank.html`, { timeout: 30000 })
        const identity = await withPageDeadline(page, () => page.evaluate(async () => {
            const canvas = document.createElement('canvas')
            const gl = canvas.getContext('webgl2')
            const debug = gl?.getExtension('WEBGL_debug_renderer_info')
            const webgl2 = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : ''
            gl?.getExtension('WEBGL_lose_context')?.loseContext()
            const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
            const info = adapter?.info
            return { webgl2, webgpu: info ? {
                vendor: info.vendor, architecture: info.architecture, device: info.device,
                description: info.description, fallback: info.isFallbackAdapter === true || adapter.isFallbackAdapter === true,
            } : null }
        }), 30000)
        assertNvidiaGpu(identity)
        console.log(`GPU identity: ${JSON.stringify(identity)}`)
    } finally {
        try { if (page) await page.close() }
        finally { if (ownsServer) releaseServer() }
    }
}

export async function launchShaderTestBrowser(launchOptions = undefined) {
    const timeout = ownProp(launchOptions, 'timeout')
    const hardware = gpuMode() === 'nvidia'
    const options = browserOptions(hardware)
    if (timeout !== undefined) options.timeout = timeout
    const browser = await chromium.launch(options)
    try {
        if (hardware) await verifyHardware(browser)
        return browser
    } catch (error) {
        await browser.close()
        throw error
    }
}
