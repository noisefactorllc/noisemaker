#!/usr/bin/env node
/**
 * Dual-backend GPU verification of W25 F1:
 *   1. Renders a Portable fixture effect including `shared/hash.glsl` and
 *      `shared/hash.wgsl` across every fixed input in `hash-bitexact.json`
 *      on BOTH WebGL2 and WebGPU, packing each 32-bit uint output across RGBA8
 *      bytes, and verifies 100% bit-for-bit equality between WebGL2, WebGPU,
 *      and the tracked reference fixture.
 *   2. Verifies an esbuild-bundled (expanded-source) version of the same
 *      include-bearing effect compiles and renders bit-identically on both
 *      WebGL2 and WebGPU with no runtime shared-file fetch.
 *
 *   node shaders/tests/test_w25_integer_hash_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { PNG } from 'pngjs'

import { withPageDeadline } from '../../scripts/lib/agreement-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'
import { loadPortablePackage } from '../src/portable/package.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const HASH_GLSL = fs.readFileSync(path.join(REPO_ROOT, 'shaders/shared/hash.glsl'), 'utf8')
const HASH_WGSL = fs.readFileSync(path.join(REPO_ROOT, 'shaders/shared/hash.wgsl'), 'utf8')
const FIXTURE = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/hash-bitexact.json'), 'utf8'))

const backendArg = process.argv.indexOf('--backend')
const backend = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'
const BACKENDS = backend === 'both' ? ['webgl2', 'webgpu'] : [backend]

// Build flat list of (label, expectedU32, glslExpr, wgslExpr) test cells.
const CELLS = []
for (const entry of FIXTURE.hash_u32) {
    CELLS.push({
        label: `hash_u32(${entry.input})`,
        expected: entry.output >>> 0,
        glsl: `nm_hash_u32(${entry.input}u)`,
        wgsl: `nm_hash_u32(${entry.input}u)`,
    })
}
for (const entry of FIXTURE.hash_uvec2) {
    const [a, b] = entry.input
    CELLS.push({
        label: `hash_uvec2(${a},${b})`,
        expected: entry.output >>> 0,
        glsl: `nm_hash_uvec2(uvec2(${a}u, ${b}u))`,
        wgsl: `nm_hash_uvec2(vec2<u32>(${a}u, ${b}u))`,
    })
}
for (const entry of FIXTURE.hash_uvec3) {
    const [a, b, c] = entry.input
    CELLS.push({
        label: `hash_uvec3(${a},${b},${c})`,
        expected: entry.output >>> 0,
        glsl: `nm_hash_uvec3(uvec3(${a}u, ${b}u, ${c}u))`,
        wgsl: `nm_hash_uvec3(vec3<u32>(${a}u, ${b}u, ${c}u))`,
    })
}
for (const entry of FIXTURE.hash_uvec4) {
    const [a, b, c, d] = entry.input
    CELLS.push({
        label: `hash_uvec4(${a},${b},${c},${d})`,
        expected: entry.output >>> 0,
        glsl: `nm_hash_uvec4(uvec4(${a}u, ${b}u, ${c}u, ${d}u))`,
        wgsl: `nm_hash_uvec4(vec4<u32>(${a}u, ${b}u, ${c}u, ${d}u))`,
    })
}
for (const entry of FIXTURE.pcg3d) {
    const [a, b, c] = entry.input
    const comps = ['x', 'y', 'z']
    for (let k = 0; k < 3; k++) {
        CELLS.push({
            label: `pcg3d(${a},${b},${c}).${comps[k]}`,
            expected: entry.output[k] >>> 0,
            glsl: `nm_pcg3d(uvec3(${a}u, ${b}u, ${c}u)).${comps[k]}`,
            wgsl: `nm_pcg3d(vec3<u32>(${a}u, ${b}u, ${c}u)).${comps[k]}`,
        })
    }
}
for (const entry of FIXTURE.cell_hash2) {
    const [cx, cy] = entry.cell
    CELLS.push({
        label: `cell_hash2(${cx},${cy},${entry.seed})`,
        expected: entry.output >>> 0,
        glsl: `nm_cell_hash2(ivec2(${cx}, ${cy}), ${entry.seed}u)`,
        wgsl: `nm_cell_hash2(vec2<i32>(${cx}, ${cy}), ${entry.seed}u)`,
    })
}
for (const entry of FIXTURE.cell_hash3) {
    const [cx, cy, cz] = entry.cell
    CELLS.push({
        label: `cell_hash3(${cx},${cy},${cz},${entry.seed})`,
        expected: entry.output >>> 0,
        glsl: `nm_cell_hash3(ivec3(${cx}, ${cy}, ${cz}), ${entry.seed}u)`,
        wgsl: `nm_cell_hash3(vec3<i32>(${cx}, ${cy}, ${cz}), ${entry.seed}u)`,
    })
}
for (const entry of FIXTURE.lattice_floor2) {
    const [fx, fy] = entry.coord
    CELLS.push({
        label: `lattice_floor2(${fx},${fy},${entry.seed})`,
        expected: entry.output >>> 0,
        glsl: `nm_cell_hash2(nm_lattice_ivec2(vec2(${fx.toFixed(2)}, ${fy.toFixed(2)})), ${entry.seed}u)`,
        wgsl: `nm_cell_hash2(nm_lattice_ivec2(vec2<f32>(${fx.toFixed(2)}, ${fy.toFixed(2)})), ${entry.seed}u)`,
    })
}

const WIDTH = CELLS.length
const HEIGHT = 1

const glslCases = CELLS.map((c, i) => `    else if (idx == ${i}) h = ${c.glsl};`).join('\n')
const wgslCases = CELLS.map((c, i) => `    else if (idx == ${i}u) { h = ${c.wgsl}; }`).join('\n')

const PROBE_GLSL = `#version 300 es
precision highp float;
precision highp int;
#include "shared/hash.glsl"
out vec4 fragColor;
void main() {
    int idx = int(floor(gl_FragCoord.x));
    uint h = 0u;
    if (idx < 0) h = 0u;
${glslCases}
    float r = float(h & 255u) / 255.0;
    float g = float((h >> 8u) & 255u) / 255.0;
    float b = float((h >> 16u) & 255u) / 255.0;
    float a = float((h >> 24u) & 255u) / 255.0;
    fragColor = vec4(r, g, b, a);
}
`

const PROBE_WGSL = `#include "shared/hash.wgsl"
@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let idx: u32 = u32(floor(pos.x));
    var h: u32 = 0u;
    if (idx >= ${WIDTH}u) { h = 0u; }
${wgslCases}
    let r = f32(h & 255u) / 255.0;
    let g = f32((h >> 8u) & 255u) / 255.0;
    let b = f32((h >> 16u) & 255u) / 255.0;
    let a = f32((h >> 24u) & 255u) / 255.0;
    return vec4<f32>(r, g, b, a);
}
`

const PACKAGE_DEF = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    name: 'BitExactHashProbe',
    namespace: 'user',
    func: 'bitExactHashProbe',
    includes: ['shared/hash.glsl', 'shared/hash.wgsl'],
    globals: {},
    passes: {
        main: { program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } },
    },
}

const packageEntries = [
    ['definition.json', JSON.stringify(PACKAGE_DEF, null, 2)],
    ['glsl/main.glsl', PROBE_GLSL],
    ['wgsl/main.wgsl', PROBE_WGSL],
    ['shared/hash.glsl', HASH_GLSL],
    ['shared/hash.wgsl', HASH_WGSL],
]

// Verify host-side package load expands cleanly for the bundled path too.
const hostLoaded = loadPortablePackage(new Map(packageEntries))
assert.deepEqual(hostLoaded.diagnostics, [])

process.env.SHADE_PROJECT_ROOT ??= REPO_ROOT
process.env.SHADE_EFFECTS_DIR ??= path.join(REPO_ROOT, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, REPO_ROOT, process.env.SHADE_EFFECTS_DIR)
let browser

async function runMode(page, { baseUrl: url, backend: name, mode, entries, expandedShaders }) {
    const { CanvasRenderer, loadPortablePackage: loadPkg } = await import(`${url}/shaders/src/index.js`)
    const errors = []
    const r = new CanvasRenderer({
        canvas: document.querySelector('canvas'),
        width: entries.width,
        height: entries.height,
        basePath: `${url}/shaders`,
        preferWebGPU: name === 'webgpu',
        onError: (e) => errors.push(e.message || String(e)),
    })
    await r.loadManifest()
    if (mode === 'portable') {
        const loaded = loadPkg(new Map(entries.files))
        if (loaded.diagnostics.length) throw new Error(JSON.stringify(loaded.diagnostics))
        await r.registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders }, { files: loaded.files })
    } else {
        // Bundled (pre-expanded, no includes / no runtime shared fetch).
        const def = JSON.parse(entries.files[0][1])
        delete def.includes
        await r.registerPortableEffect({ ...def, shaders: expandedShaders })
    }
    await r.compile('search user\nbitExactHashProbe().write(o0)\nrender(o0)')
    r.stop()
    if (errors.length) throw new Error(errors.join('; '))
    const actual = r.pipeline.backend.getName().toLowerCase()
    if (actual !== name) throw new Error(`${name} unavailable: got ${actual}`)
    await r.render(0)
    await r.pipeline.backend.waitForIdle?.()
    if (errors.length) throw new Error(errors.join('; '))

    // Read raw RGBA8 surface bytes directly to preserve exact alpha byte (no canvas premultiplication).
    const tex = r.pipeline.backend.textures.get(r.pipeline.surfaces.get('o0').read)
    if (r.pipeline.backend.gl) {
        const gl = r.pipeline.backend.gl
        const fbo = gl.createFramebuffer()
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
        const floats = new Float32Array(tex.width * tex.height * 4)
        gl.readPixels(0, 0, tex.width, tex.height, gl.RGBA, gl.FLOAT, floats)
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.deleteFramebuffer(fbo)
        return Array.from(floats, (v) => Math.round(v * 255))
    }
    const b = r.pipeline.backend
    const bytesPerPixel = String(tex.gpuFormat || '').includes('32') ? 16 : 8
    const rowBytes = tex.width * bytesPerPixel
    const stride = Math.ceil(rowBytes / 256) * 256
    const buf = b.device.createBuffer({ size: stride * tex.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const enc = b.device.createCommandEncoder()
    enc.copyTextureToBuffer({ texture: tex.handle }, { buffer: buf, bytesPerRow: stride }, { width: tex.width, height: tex.height })
    b.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const raw = new Uint8Array(buf.getMappedRange())
    const out = []
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    const decode16 = (bits) => {
        const s = (bits & 0x8000) ? -1 : 1
        const e = (bits >> 10) & 0x1f
        const f = bits & 0x03ff
        if (e === 0) return s * Math.pow(2, -14) * (f / 1024)
        return s * Math.pow(2, e - 15) * (1 + f / 1024)
    }
    for (let x = 0; x < tex.width; x++) {
        for (let c = 0; c < 4; c++) {
            const v = bytesPerPixel === 16
                ? dv.getFloat32(x * 16 + c * 4, true)
                : decode16(dv.getUint16(x * 8 + c * 2, true))
            out.push(Math.round(v * 255))
        }
    }
    buf.unmap()
    buf.destroy()
    return out
}

try {
    browser = await launchShaderTestBrowser()
    const observed = {}
    for (const name of BACKENDS) {
        for (const mode of ['portable', 'bundled']) {
            const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
            const errors = []
            page.on('pageerror', (err) => errors.push(err.message))
            page.on('console', (msg) => {
                if (isReadbackPerformanceWarning(msg.type(), msg.text())) return
                if (['warning', 'error'].includes(msg.type())) errors.push(msg.text())
            })
            try {
                await page.goto(`${baseUrl}/shaders/tests/blank.html`)
                await page.setContent(`<canvas width="${WIDTH}" height="${HEIGHT}"></canvas>`)
                const rgba = await withPageDeadline(
                    page,
                    () => page.evaluate(runMode, {
                        baseUrl,
                        backend: name,
                        mode,
                        entries: { width: WIDTH, height: HEIGHT, files: packageEntries },
                        expandedShaders: hostLoaded.shaders,
                    }),
                    60_000,
                )
                assert.deepEqual(errors, [], `${name}/${mode} page errors: ${errors.join('; ')}`)
                for (let i = 0; i < CELLS.length; i++) {
                    const got = ((rgba[i * 4 + 0]) | (rgba[i * 4 + 1] << 8) | (rgba[i * 4 + 2] << 16) | (rgba[i * 4 + 3] << 24)) >>> 0
                    assert.equal(
                        got,
                        CELLS[i].expected,
                        `${name}/${mode} mismatch on ${CELLS[i].label}: got 0x${got.toString(16)}, expected 0x${CELLS[i].expected.toString(16)}`,
                    )
                }
                observed[`${name}:${mode}`] = rgba
                console.log(`PASS ${name} (${mode}): ${CELLS.length}/${CELLS.length} bit-exact uint32 hash vectors match`)
            } finally {
                await page.close()
            }
        }
    }
    if (BACKENDS.includes('webgl2') && BACKENDS.includes('webgpu')) {
        assert.deepEqual(observed['webgl2:portable'], observed['webgpu:portable'])
        assert.deepEqual(observed['webgl2:bundled'], observed['webgpu:bundled'])
        assert.deepEqual(observed['webgl2:portable'], observed['webgl2:bundled'])
        console.log(`PASS WebGL2 == WebGPU == bundled == hash-bitexact.json (${CELLS.length} vectors)`)
    }
    void PNG
} finally {
    try {
        await browser?.close()
    } finally {
        await releaseServer()
    }
}
