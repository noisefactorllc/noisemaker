/**
 * Renders scene programs in a page and returns their targets as linear numbers.
 *
 * Every target comes back with its bottom row first, four numbers for each
 * pixel, on both backends. 'digest:' before a target gives the SHA-256 of its
 * numbers alone, for one that is too large to send in each frame.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../../scripts/lib/shader-test-browser.mjs'
import { resolveStaticFilePath } from '../scene-composition-harness.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const MAX_IMAGE_BYTES = 4096 * 4096 * 4 * Float32Array.BYTES_PER_ELEMENT
export const IMAGE_CHUNK_BYTES = 2 * 1024 * 1024
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html' }

/** Runs in the page. */
function install(chunkBytes) {
    const renderers = new Map()
    async function upload(index, pixels) {
        const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)
        for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
            const body = bytes.subarray(offset, offset + chunkBytes)
            const headers = { 'Content-Range': `bytes ${offset}-${offset + body.length - 1}/${bytes.length}` }
            const response = await fetch(`/image?${index}`, { method: 'POST', headers, body })
            if (!response.ok) throw new Error(`Image ${index} upload failed: HTTP ${response.status}`)
        }
    }
    const half = h => {
        const [sign, exponent, fraction] = [h & 0x8000 ? -1 : 1, (h >> 10) & 31, h & 1023]
        if (exponent === 0) return sign * fraction * 2 ** -24
        if (exponent === 31) return fraction ? NaN : sign * Infinity
        return sign * (1 + fraction / 1024) * 2 ** (exponent - 15)
    }
    // digest: the SHA-256 of the numbers as the texture holds them, in place of the numbers.
    async function read(backend, id, digest = false) {
        const texture = backend.textures.get(id)
        if (!texture) return null
        const { width, height } = texture
        const sum = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), v => v.toString(16).padStart(2, '0')).join('')
        const pixels = digest ? null : new Float32Array(width * height * 4)
        if (backend.gl) {
            const { gl } = backend
            const channels = { [gl.RED]: 1, [gl.RG]: 2 }[texture.glFormat?.format]
            const frame = gl.createFramebuffer()
            gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture.handle, 0)
            if (digest) {
                const bytes = texture.format === 'rgba8' ? new Uint8Array(width * height * 4) : new Float32Array(width * height * (channels ?? 4))
                gl.readPixels(0, 0, width, height, channels ? texture.glFormat.format : gl.RGBA, texture.format === 'rgba8' ? gl.UNSIGNED_BYTE : gl.FLOAT, bytes)
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                gl.deleteFramebuffer(frame)
                return sum(bytes)
            }
            if (texture.format === 'rgba8') {
                const bytes = new Uint8Array(pixels.length)
                gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
                bytes.forEach((v, i) => { pixels[i] = v / 255 })
            } else if (channels) {
                const values = new Float32Array(width * height * channels)
                gl.readPixels(0, 0, width, height, texture.glFormat.format, gl.FLOAT, values)
                values.forEach((v, i) => { pixels[Math.floor(i / channels) * 4 + i % channels] = v })
            } else gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels)
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            gl.deleteFramebuffer(frame)
            return { width, height, pixels }
        }
        const { device } = backend
        const format = texture.gpuFormat ?? texture.handle.format
        const size = { rgba32float: 16, rgba16float: 8, rg32float: 8, r32float: 4, rgba8unorm: 4 }[format]
        if (!size) throw new Error(`Cannot read ${id} as ${format}`)
        const stride = Math.ceil(width * size / 256) * 256
        const buffer = device.createBuffer({ size: stride * height, usage: 9 })
        const encoder = device.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture: texture.handle }, { buffer, bytesPerRow: stride }, [width, height])
        device.queue.submit([encoder.finish()])
        await buffer.mapAsync(1)
        const data = buffer.getMappedRange()
        if (digest) {
            const result = await sum(data)
            buffer.destroy()
            return result
        }
        // A pass of the scene writes its top row first. A G-buffer, a copy of one, a shadow
        // map, an uploaded texture and a surface of the program hold their bottom row first.
        // So do the rays and the patches of world light, but not the light of those rays.
        const fullscreen = id.startsWith('scene_') && !/gbuf|normal|emitters|shadow_map|world_hit_(?!light)|world_patch/.test(id)
        for (let y = 0; y < height; y++) {
            const row = (fullscreen ? height - 1 - y : y) * stride
            if (format === 'rgba32float') pixels.set(new Float32Array(data, row, width * 4), y * width * 4)
            else if (format === 'rgba8unorm') new Uint8Array(data, row, width * 4).forEach((v, i) => { pixels[y * width * 4 + i] = v / 255 })
            else if (format === 'r32float') new Float32Array(data, row, width).forEach((v, x) => { pixels[(y * width + x) * 4] = v })
            else if (format === 'rg32float') new Float32Array(data, row, width * 2).forEach((v, i) => { pixels[(y * width + (i >> 1)) * 4 + i % 2] = v })
            else new Uint16Array(data, row, width * 4).forEach((v, i) => { pixels[y * width * 4 + i] = half(v) })
        }
        buffer.destroy()
        return { width, height, pixels }
    }
    window.sceneGi = {
        async open(backend, width, height) {
            const key = `${backend} ${width}x${height}`
            if (!renderers.has(key)) {
                const { CanvasRenderer } = await import('/shaders/src/renderer/canvas.js')
                const canvas = Object.assign(document.createElement('canvas'), { width, height })
                const renderer = new CanvasRenderer({ canvas, width, height, basePath: '/shaders', useBundles: false, preferWebGPU: backend === 'webgpu' })
                await renderer.loadManifest()
                renderers.set(key, renderer)
            }
            return renderers.get(key)
        },
        async render({ backend, width, height, effects = [], dsl, times = [0], targets, tile = null, shadows = null }) {
            const renderer = await this.open(backend, width, height)
            if (effects.length) await renderer.loadEffects(effects)
            if (dsl !== renderer.sceneGiProgram) {
                try {
                    await renderer.compile(dsl)
                } catch (error) {
                    throw new Error(error.message ?? JSON.stringify(error))
                }
                renderer.sceneGiProgram = dsl
            }
            renderer.stop()
            // As a host writes to the live tree: these lights ask for a shadow, and no other one.
            if (shadows) renderer.sceneTree.lights.forEach((light, k) => { light.shadow = shadows.includes(k) })
            renderer.setTileRegion(tile)
            for (const time of times) await renderer.render(time)
            const active = renderer.pipeline.backend
            await active.device?.queue.onSubmittedWorkDone()
            const name = active.getName().toLowerCase()
            if (name !== backend) throw new Error(`${backend} was asked for, ${name} ran`)
            const sizes = []
            for (const asked of targets) {
                const digest = asked.startsWith('digest:')
                const target = digest ? asked.slice(7) : asked
                const surface = target === 'screen' ? 'o0' : target.startsWith('surface:') ? target.slice(8) : null
                const id = surface ? renderer.pipeline.surfaces.get(surface).read : target
                const image = await read(active, id, digest)
                sizes.push(digest ? image : image && [image.width, image.height])
                if (image && !digest) await upload(sizes.length - 1, image.pixels)
            }
            return sizes
        },
        /** The targets of each face of a cubemap export, face after face. */
        async cubemap({ backend, size, dsl, targets, time = 0 }) {
            const renderer = await this.open(backend, size, size)
            if (dsl !== renderer.sceneGiProgram) await renderer.compile(dsl)
            renderer.sceneGiProgram = dsl
            renderer.stop()
            const active = renderer.pipeline.backend
            const name = active.getName().toLowerCase()
            if (name !== backend) throw new Error(`${backend} was asked for, ${name} ran`)
            const scene = renderer.sceneRenderer
            const hadOwnDraw = Object.hasOwn(scene, 'renderCubemapFace')
            const drawFace = scene.renderCubemapFace
            let count = 0
            let begun = 0
            scene.renderCubemapFace = async (...args) => {
                begun++
                await drawFace.apply(scene, args)
                await active.device?.queue.onSubmittedWorkDone()
                for (const target of targets) {
                    const image = await read(active, target)
                    if (!image) throw new Error(`Missing cubemap target ${target}`)
                    await upload(count++, image.pixels)
                }
            }
            try {
                await renderer.renderCubemap({ size, time })
            } catch (error) {
                throw new Error(`${error.message}, after ${begun} faces had begun`)
            } finally {
                if (hadOwnDraw) scene.renderCubemapFace = drawFace
                else delete scene.renderCubemapFace
            }
            return count
        },
        textures(backend, width, height) {
            const renderer = renderers.get(`${backend} ${width}x${height}`)
            return { textures: [...renderer.pipeline.backend.textures.keys()], programs: [...renderer.pipeline.backend.programs.keys()] }
        },
        async close() {
            const errors = []
            try {
                for (const renderer of renderers.values()) {
                    let lose
                    try {
                        lose = renderer.pipeline?.backend?.gl?.getExtension('WEBGL_lose_context')
                    } catch (error) { errors.push(error) }
                    try { await renderer.dispose?.() } catch (error) { errors.push(error) }
                    try { lose?.loseContext() } catch (error) { errors.push(error) }
                }
            } finally {
                renderers.clear()
            }
            if (errors.length) throw new AggregateError(errors, 'Failed to dispose scene renderers')
        }
    }
}

/** Reassemble sequential byte ranges directly in the target's backing store. */
export function createImageUploads(count) {
    const slots = new Array(count)
    function receive(request, response) {
        const fail = status => {
            if (!response.writableEnded) response.writeHead(status).end()
        }
        request.on('error', () => fail(400))
        const match = /^\/image\?(0|[1-9]\d*)$/.exec(request.url)
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.headers['content-range'])
        if (!match || !range) return fail(400)
        const index = Number(match[1])
        const [, start, end, total] = range.map(Number)
        const length = end - start + 1
        if (total > MAX_IMAGE_BYTES || length > IMAGE_CHUNK_BYTES) return fail(413)
        if (index >= count || end >= total || length <= 0 || length !== Number(request.headers['content-length']) ||
            total % Float32Array.BYTES_PER_ELEMENT || length % Float32Array.BYTES_PER_ELEMENT) return fail(400)
        const slot = slots[index]
        if (start !== (slot?.next ?? 0) || (slot && slot.bytes.length !== total)) return fail(400)

        const bytes = slot?.bytes ?? new Uint8Array(total)
        // Another range cannot start until this one has arrived in full.
        slots[index] = { bytes, next: -1 }
        let cursor = start
        request.on('data', chunk => {
            if (response.writableEnded) return
            if (cursor + chunk.length > end + 1) return fail(400)
            bytes.set(chunk, cursor)
            cursor += chunk.length
        })
        request.on('end', () => {
            if (response.writableEnded) return
            if (cursor !== end + 1) return fail(400)
            slots[index].next = cursor
            response.end()
        })
    }
    function pixels(index) {
        const slot = slots[index]
        if (!slot || slot.next !== slot.bytes.length) throw new Error(`Incomplete image ${index}`)
        return new Float32Array(slot.bytes.buffer)
    }
    return { receive, pixels }
}

/**
 * Opens the page and calls work with { render, cubemap, textures, page }.
 * @param {(tools: object) => Promise<void>} work
 */
export async function withScenePage(work) {
    let uploads
    const server = http.createServer((request, response) => {
        if (request.method === 'POST') {
            if (!uploads) return response.writeHead(400).end()
            return uploads.receive(request, response)
        }
        const file = resolveStaticFilePath(request.url, root)
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            response.writeHead(404).end()
            return
        }
        response.setHeader('content-type', TYPES[path.extname(file)] ?? 'text/plain')
        fs.createReadStream(file).pipe(response)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    let browser, page
    let installed = false
    const problems = []
    try {
        browser = await launchShaderTestBrowser()
        page = await browser.newPage()
        page.on('pageerror', error => problems.push(error.message))
        page.on('console', message => {
            const text = message.text()
            if (['error', 'warning'].includes(message.type()) && !text.includes('loseContext: context lost')) problems.push(text)
        })
        await page.goto(`http://127.0.0.1:${server.address().port}/shaders/tests/blank.html`)
        await page.evaluate(install, IMAGE_CHUNK_BYTES)
        installed = true
        await work({
            page,
            problems,
            async render(options) {
                uploads = createImageUploads(options.targets.length)
                try {
                    const sizes = await page.evaluate(options => window.sceneGi.render(options), options)
                    return sizes.map((size, i) => typeof size === 'string' ? size : size && { width: size[0], height: size[1], pixels: uploads.pixels(i) })
                } finally {
                    uploads = null
                }
            },
            async cubemap(options) {
                uploads = createImageUploads(6 * options.targets.length)
                try {
                    const count = await page.evaluate(options => window.sceneGi.cubemap(options), options)
                    return Array.from({ length: count / options.targets.length }, (_, face) => options.targets.map((_, i) => uploads.pixels(face * options.targets.length + i)))
                } finally {
                    uploads = null
                }
            },
            textures: (backend, width, height) => page.evaluate(args => window.sceneGi.textures(...args), [backend, width, height])
        })
    } finally {
        try {
            if (installed) await page.evaluate(() => window.sceneGi.close())
        } finally {
            try { await browser?.close() } finally { server.close() }
        }
    }
}
