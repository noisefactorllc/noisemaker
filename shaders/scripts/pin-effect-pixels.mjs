#!/usr/bin/env node
/**
 * Per-backend before/after pixel pin.
 *
 * The parity attestation (scripts/attest-shader-parity.mjs) asks "do the two
 * backends agree?". This asks a different question: "does each backend still
 * produce what it produced before?". It never compares WebGL2 against WebGPU.
 * Agreement between the backends is the attestation's job: see comparePixelFrames
 * in scripts/lib/shader-parity-attestation.mjs, and the epsilon-0
 * parity-attestation.json committed beside each volumetric marcher. Here each
 * backend is only ever compared against its own prior self, which is what
 * makes this the right gate for a refactor that must not move a single pixel.
 *
 *   node shaders/scripts/pin-effect-pixels.mjs --case <case.json> --out <pin.json>
 *   node shaders/scripts/pin-effect-pixels.mjs --case <case.json> --check <pin.json>
 *   node shaders/scripts/pin-effect-pixels.mjs --case <cases.json> --entry <id> (--out | --check) <pin.json>
 *
 * With --entry, the case is the entry <id> of the file's `cases` object, as
 * the Portable migration's render cases are stored, and the pin names it
 * <file>#<id>.
 *
 * The case file reuses the parity-case.json shape so one file can serve both
 * tools. Its effects, dsl, surface, resolution, settleMs, textureInputs,
 * meshInputs, timeline and midiMessages mean what they mean in a parity case
 * (see scripts/attest-shader-parity.mjs): the pin tool checks them with the
 * attestation's own validateParityCase, and renders them as the recorder
 * renders them, so a pin renders what that case's attestation renders. A timed
 * case renders its frames in order on the fixed-step clock, applies each
 * frame's inputs after it, and is read at its last frame. A case's tiles are
 * not honoured: a pin compares the untiled frame. A pin reads no control, so a
 * timed case needs none here. Fields of the pin tool's own: audio,
 * "ramps", fills the waveform and the spectrum with the cross-backend
 * agreement harness's ramps, for an effect that draws audio input; and
 * portablePackages, [{ id, path }], names Portable package directories in the
 * repository, which the page loads with loadPortablePackage() and registers
 * through registerPortableEffect() before it compiles. An effect a package
 * registers is not loaded from the catalog.
 *
 * --allow-blank accepts a frame with no lit pixel, as a render of a case with
 * its target or its inputs taken away may have, instead of failing it.
 *
 * A baseline file holds one entry for each GPU it was recorded on (see
 * pin-baselines.mjs). --out records this machine's entry and keeps the others;
 * --check compares against this machine's entry and fails when there is none.
 *
 * Each frame records the row order its backend read it in (readbackOrder, see
 * pin-baselines.mjs). A frame recorded before the backends declared one has
 * none, and holds its backend's legacy order. --check compares a frame in the
 * order of the frame it is checked against.
 *
 * --bundles <dir|url> renders from built bundles instead of the source: the
 * core and the effect bundles of a dist/ directory that
 * `npm run bundle:shaders` builds (dist/shaders/ and dist/effects/), or of a
 * published version at its base URL. --backend webgl2|webgpu renders one
 * backend and checks it alone. Both only check: a pin is recorded from the
 * source, on both backends.
 *
 *   node shaders/scripts/pin-effect-pixels.mjs --case <cases.json> --entries <id,...> --pins <dir> [--bundles <dir|url>] [--backend webgl2|webgpu]
 *
 * prints "ok <id>" for a matching pin, labels successful replacements as in
 * the migration audit, and prints "FAILED <id>: <reason>" for each failure.
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { childPath, isRelativeName } from './script-files.mjs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { feedMidiInputs, matchesTargetEffectPass, midiNoteOnMessages, timelineTimes, TIMELINE_DEFAULT_LOOP_SECONDS } from '../../scripts/lib/shader-parity-attestation.mjs'
import { readW25Waves, verifyAwaitingReplacement, verifyDependentAwaitingReplacement } from '../../scripts/lib/w25-waves.mjs'
import { MIGRATION_ENTRIES, migrate } from '../src/lang/migration.js'
import { baselineForGpu, compareFrame, pinCaseErrors, readbackOrder, withGpuBaseline } from './pin-baselines.mjs'
import { packageEntries } from '../../scripts/package-portable.mjs'
import { jsonForScript } from './corpus-page.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')

const CONTENT_TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.obj': 'text/plain', '.wasm': 'application/wasm' }

const BUNDLE_MOUNT = '/__bundles/'
const isRemoteBundle = value => /^https?:/i.test(value)

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function ownElements(list) {
    if (!Array.isArray(list)) return []
    const out = []
    for (let i = 0; i < list.length; i++) {
        if (Object.hasOwn(list, i)) out.push(list[i])
    }
    return out
}

function formatErr(error) {
    if (error && typeof error === 'object') {
        try {
            if (typeof error.message === 'string' && error.message) return error.message
        } catch {
            // Fall through on throwing message getter.
        }
    }
    if (typeof error === 'symbol') return error.toString()
    try {
        return String(error)
    } catch {
        try {
            return Object.prototype.toString.call(error)
        } catch {
            return '[object]'
        }
    }
}

export function resolveServedPath(root, relative) {
    return resolveChild(root, relative, false)
}

function resolveChild(root, relative, directory) {
    if (typeof root !== 'string' || !root || root.includes('\0') || typeof relative !== 'string' || relative.includes('\0')) {
        return null
    }
    let rootReal
    try {
        rootReal = fs.realpathSync(path.resolve(root))
    } catch {
        return null
    }
    const candidate = path.resolve(rootReal, relative)
    const rel = path.relative(rootReal, candidate)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        return null
    }
    let real
    try {
        real = fs.realpathSync(candidate)
    } catch {
        return null
    }
    const realRel = path.relative(rootReal, real)
    if (!realRel || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
        return null
    }
    try {
        const stat = fs.statSync(real)
        if (directory ? !stat.isDirectory() : !stat.isFile()) return null
    } catch {
        return null
    }
    return real
}

// Serve the checkout, and a bundle directory under /__bundles/, from one
// origin: the page imports the bundles from the origin it renders on, as a
// browser refuses an import from another loopback port.
export function serveCheckoutAndBundles(checkout, bundleRoot) {
    const server = http.createServer((request, response) => {
        // A page set with setContent() has no origin of its own, so its
        // imports are cross-origin.
        const cors = { 'Access-Control-Allow-Origin': '*' }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.writeHead(405, { ...cors, 'Content-Type': 'text/plain', Allow: 'GET, HEAD' })
            response.end('method not allowed')
            return
        }
        let pathname
        try {
            pathname = decodeURIComponent(new URL(request.url || '/', 'http://local').pathname)
        } catch {
            response.writeHead(400, { ...cors, 'Content-Type': 'text/plain' })
            response.end('bad request')
            return
        }
        const [root, relative] = pathname.startsWith(BUNDLE_MOUNT) ? [bundleRoot, pathname.slice(BUNDLE_MOUNT.length)] : [checkout, pathname.slice(1)]
        const file = resolveServedPath(root, relative)
        if (!file) {
            response.writeHead(404, { ...cors, 'Content-Type': 'text/plain' })
            response.end('not found')
            return
        }
        const ext = path.extname(file)
        response.writeHead(200, { ...cors, 'Content-Type': Object.hasOwn(CONTENT_TYPES, ext) ? CONTENT_TYPES[ext] : 'application/octet-stream' })
        if (request.method === 'HEAD') {
            response.end()
            return
        }
        const stream = fs.createReadStream(file)
        stream.on('error', () => {
            if (!response.headersSent) {
                response.writeHead(500, { ...cors, 'Content-Type': 'text/plain' })
            }
            response.end()
        })
        stream.pipe(response)
    })
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })))
}

/**
 * Where the page loads the engine and the effects from: the source, or the
 * core, manifest and effect bundles of a dist/ directory or published version.
 */
export function bundleSources(base, bundles) {
    base = base.replace(/\/+$/, '')
    const dist = !isRemoteBundle(bundles) && fs.existsSync(path.join(bundles, 'shaders', 'noisemaker-shaders-core.esm.js'))
    const engineBase = dist ? `${base}/shaders` : base
    return { core: `${engineBase}/noisemaker-shaders-core.esm.js`, basePath: base, bundlePath: `${base}/effects` }
}

// A package directory as [path, text] entries, for the page to load.

const EFFECT_RENAMES = new Map(
    MIGRATION_ENTRIES
        .filter((item) => (item.kind === 'renameEffect' || item.kind === 'mergeEffect') && item.from !== item.to)
        .map((item) => [item.from.replace('.', '/'), item.to.replace('.', '/')])
)
function currentEffectId(id) {
    let current = id
    const seen = new Set()
    while (EFFECT_RENAMES.has(current) && !seen.has(current)) {
        seen.add(current)
        current = EFFECT_RENAMES.get(current)
    }
    return current
}
function migrateHistoricalCase(rawCase) {
    if (!isPlainRecord(rawCase)) return rawCase
    const rawEffects = ownProp(rawCase, 'effects')
    const effects = Array.isArray(rawEffects)
        ? rawEffects.filter((_, i) => Object.hasOwn(rawEffects, i))
        : []
    if (!effects.some((id) => EFFECT_RENAMES.has(id))) return rawCase
    const rawDsl = ownProp(rawCase, 'dsl')
    const dsl = typeof rawDsl === 'string' ? migrate(rawDsl).source : rawDsl
    const nextEffects = new Set(effects.map(currentEffectId))
    if (typeof dsl === 'string') {
        if (/\brefract\s*\(/.test(dsl)) nextEffects.add('filter/refract')
        if (/\bkaleido\s*\(/.test(dsl)) nextEffects.add('filter/kaleido')
        if (/\bpalette\s*\(/.test(dsl)) nextEffects.add('filter/palette')
        if (/\binvert\s*\(/.test(dsl)) nextEffects.add('filter/invert')
    }
    return {
        ...rawCase,
        effects: [...nextEffects],
        dsl,
    }
}

/**
 * Decide whether a catalog entry pin check uses an awaiting-set replacement
 * check instead of a pixel-pin comparison. Standalone scene pins (`name === null`)
 * and cases with no awaiting effect in their dependency list always return null
 * so they remain checked against their pixel pins.
 */
export function classifyPinReplacement(name, rawCase, awaitingSet) {
    if (name === null || !(awaitingSet instanceof Set) || awaitingSet.size === 0) return null
    if (awaitingSet.has(name)) return { kind: 'awaiting', awaitingDeps: [] }
    const migrated = isPlainRecord(rawCase) ? migrateHistoricalCase(rawCase) : null
    const rawCaseEffects = ownProp(migrated, 'effects')
    const caseEffects = Array.isArray(rawCaseEffects)
        ? rawCaseEffects.filter((_, i) => Object.hasOwn(rawCaseEffects, i))
        : []
    const awaitingDeps = [...new Set(caseEffects.filter((dep) => dep !== name && awaitingSet.has(dep)))].sort()
    if (awaitingDeps.length > 0) return { kind: 'dependent', awaitingDeps, renderCase: migrated }
    return null
}

/**
 * Run the shared awaiting-set or dependent-awaiting replacement check when
 * `classifyPinReplacement` applies to a catalog entry, or report
 * `{ replaced: false }` when the entry must be checked against its pixel pin.
 */
export async function verifyPinReplacement(repo, name, rawCase, options = {}) {
    if (options !== undefined && options !== null && !isPlainRecord(options)) {
        throw new TypeError('verifyPinReplacement options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const rawWaveFile = ownProp(opts, 'waveFile')
    const waveFile = rawWaveFile === undefined ? readW25Waves(repo) : rawWaveFile
    const rawAwaitingSet = ownProp(opts, 'awaitingSet')
    const rawAwaiting = isPlainRecord(waveFile) ? ownProp(waveFile, 'awaiting') : undefined
    const awaitingSet = rawAwaitingSet === undefined
        ? new Set(ownElements(rawAwaiting))
        : rawAwaitingSet
    const cache = ownOr(opts, 'cache', null)
    const mode = classifyPinReplacement(name, rawCase, awaitingSet)
    if (!mode) {
        return { replaced: false, kind: null, ok: true, errors: [], awaitingDeps: [] }
    }
    const catalog = ownOr(opts, 'catalog', {})
    const replacement = mode.kind === 'awaiting'
        ? await verifyAwaitingReplacement(repo, name, { ...catalog, waveFile, cache })
        : await verifyDependentAwaitingReplacement(repo, name, mode.renderCase, { ...catalog, waveFile, cache })
    const repErrors = ownProp(replacement, 'errors')
    return {
        replaced: true,
        kind: mode.kind,
        ok: ownProp(replacement, 'ok') === true,
        errors: Array.isArray(repErrors) ? ownElements(repErrors) : [],
        awaitingDeps: mode.awaitingDeps,
    }
}

/** A case of the file, checked, with what the page renders it from. */
export function prepareCase(file, name, casePath) {
    const casesObj = ownProp(file, 'cases')
    const rawCase = name === null
        ? file
        : (typeof name === 'string' && isPlainRecord(casesObj) && Object.hasOwn(casesObj, name) ? casesObj[name] : undefined)
    if (!isPlainRecord(rawCase)) throw new Error(`${formatErr(casePath)} has no case ${formatErr(name)}`)
    const pinCase = migrateHistoricalCase(rawCase)
    // The file the case comes from defines its other fields.
    const rawEffects = ownProp(pinCase, 'effects')
    const fallbackEffect = Array.isArray(rawEffects) && rawEffects.length > 0 && Object.hasOwn(rawEffects, rawEffects.length - 1)
        ? rawEffects[rawEffects.length - 1]
        : undefined
    const caseErrors = pinCaseErrors(pinCase, name ?? fallbackEffect)
    if (caseErrors.length) throw new Error(`pin case is not valid: ${caseErrors.join('; ')}`)
    const timeline = ownProp(pinCase, 'timeline')
    const timelinePlan = isPlainRecord(timeline) ? {
        loopSeconds: ownProp(timeline, 'loopSeconds') ?? TIMELINE_DEFAULT_LOOP_SECONDS,
        frames: ownProp(timeline, 'frames'),
        times: timelineTimes(timeline),
    } : null
    const [width, height] = ownProp(pinCase, 'resolution')
    const rawPortablePackages = ownProp(pinCase, 'portablePackages')
    if (rawPortablePackages !== undefined && !Array.isArray(rawPortablePackages)) {
        throw new Error('pin case portablePackages must be an array of { id, path }')
    }
    const portablePackages = []
    if (Array.isArray(rawPortablePackages)) {
        for (let i = 0; i < rawPortablePackages.length; i++) {
            if (!Object.hasOwn(rawPortablePackages, i)) {
                throw new Error('pin case portablePackages entries are { id, path }')
            }
            const entry = rawPortablePackages[i]
            const id = ownProp(entry, 'id')
            const directory = ownProp(entry, 'path')
            if (typeof id !== 'string' || !id.trim() || typeof directory !== 'string' || !directory.trim() || directory.includes('\0')) {
                throw new Error('pin case portablePackages entries are { id, path }')
            }
            const resolvedDir = resolveChild(repoRoot, directory, true)
            if (!resolvedDir) throw new Error('pin case portablePackages path must stay within repository')
            const entries = packageEntries(resolvedDir).map(([name, filename]) => [
                name, name.endsWith('.bin') ? [...fs.readFileSync(filename)] : fs.readFileSync(filename, 'utf8'),
            ])
            portablePackages.push({ id, entries })
        }
    }
    return { name, pinCase, timelinePlan, width, height, portablePackages }
}

async function renderBackend(browser, baseUrl, preferWebGPU, sources, prepared, allowBlank) {
    const { pinCase, timelinePlan, width, height, portablePackages } = prepared
    const engine = sources ?? { core: `${baseUrl}/shaders/src/index.js`, basePath: `${baseUrl}/shaders`, bundlePath: null }
    const page = await browser.newPage({ viewport: { width, height } })
    const consoleMessages = []
    page.on('console', (message) => {
        if (message.type() === 'error' || message.type() === 'warning') consoleMessages.push(message.text())
    })
    page.on('pageerror', (error) => consoleMessages.push(error.message))

    try {
        if (preferWebGPU) {
            await page.goto(`${baseUrl}/shaders/effects/manifest.json`, { waitUntil: 'load' })
            consoleMessages.length = 0
        }
        await page.setContent(`<!doctype html>
<link rel="icon" href="data:,">
<canvas id="canvas" width="${width}" height="${height}"></canvas>
<script type="module">
import * as engine from ${jsonForScript(engine.core)};
const { CanvasRenderer, loadPortablePackage } = engine;
const renderer = new CanvasRenderer({
    canvas: document.getElementById('canvas'),
    width: ${width},
    height: ${height},
    basePath: ${jsonForScript(engine.basePath)},
    ...(${jsonForScript(engine.bundlePath)} ? { useBundles: true, bundlePath: ${jsonForScript(engine.bundlePath)} } : {}),
    preferWebGPU: ${preferWebGPU}
});
const timeline = ${jsonForScript(timelinePlan)};
const frames = timeline ? timeline.frames : [0];
const times = timeline ? timeline.times : [0];
const textureInputs = ${jsonForScript(pinCase.textureInputs || [])};
const midiMessages = ${jsonForScript(pinCase.midiMessages || [])};
await renderer.loadManifest();
const portablePackages = ${jsonForScript(portablePackages)};
const encoder = new TextEncoder();
for (const portable of portablePackages) {
    const loaded = loadPortablePackage(new Map(portable.entries.map(([name, value]) => [name, Array.isArray(value) ? Uint8Array.from(value) : encoder.encode(value)])));
    if (loaded.diagnostics.length) throw new Error('Portable package ' + portable.id + ' is refused: ' + JSON.stringify(loaded.diagnostics));
    await renderer.registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders }, { files: loaded.files });
}
const packaged = new Set(portablePackages.map((portable) => portable.id));
await renderer.loadEffects(${jsonForScript(pinCase.effects)}.filter((id) => !packaged.has(id)));
if (timeline) renderer.setLoopDuration(timeline.loopSeconds);
if (${jsonForScript(pinCase.audio || null)} === 'ramps') {
    const audio = renderer.setAudioState();
    audio.waveform.set(Float32Array.from({ length: 128 }, (_, i) => i / 127));
    audio.spectrum.set(Float32Array.from({ length: 128 }, (_, i) => (127 - i) / 127));
}
// Note activity goes through the engine's own MIDI state, as the recorder sends it.
const midi = midiMessages.length ? renderer.setMidiState() : null;
await renderer.compile(${jsonForScript(pinCase.dsl)});
renderer.stop();
const matchesTargetEffectPass = ${matchesTargetEffectPass.toString()};
function uploadTexture(texture) {
    const source = document.createElement('canvas');
    source.width = texture.width;
    source.height = texture.height;
    source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(texture.data), texture.width, texture.height), 0, 0);
    const passes = renderer.pipeline.graph.passes.filter((pass) => matchesTargetEffectPass(pass, texture.effect));
    if (!passes.length) throw new Error('Texture fixture has no executing effect: ' + texture.effect);
    // As the recorder does: only the effect's passes that bind the uniform take the fixture.
    const bound = passes.filter((pass) => typeof pass.inputs?.[texture.uniform] === 'string');
    if (!bound.length) throw new Error('Texture fixture uniform is not bound: ' + texture.uniform);
    for (const pass of bound) {
        const uploaded = renderer.updateTextureFromSource(pass.inputs[texture.uniform], source, { flipY: false });
        if (uploaded?.width !== texture.width || uploaded?.height !== texture.height) {
            throw new Error('Texture fixture upload dimensions differ');
        }
    }
}
function applyInputs(frame) {
    for (const texture of textureInputs) {
        if ((texture.afterFrame ?? frames[0]) === frame) uploadTexture(texture);
    }
    for (const message of midiMessages) {
        if (message.afterFrame === frame) midi.handleMessage(new Uint8Array(message.data));
    }
}
// Untimed note activity is fed before the first render, as the recorder
// feeds it.
// Each note goes in as a note-on message, as midiMessages do, so every
// reader of the MIDI state sees it, as the recorder feeds it: one MIDI state
// for every input, at the fixed time 0.
(${feedMidiInputs.toString()})(renderer, ${jsonForScript((pinCase.midiInputs || []).map((midiInput) => midiNoteOnMessages([midiInput])))});
// A scene program renders asynchronously, so every render is awaited.
await renderer.render(times[0]);
applyInputs(frames[0]);
for (const mesh of ${jsonForScript(pinCase.meshInputs || [])}) {
    const loaded = await renderer.loadOBJFromURL(${jsonForScript(baseUrl + '/')} + mesh.path, mesh.mesh);
    if (!loaded.success || !loaded.vertexCount) throw new Error('Mesh fixture did not load: ' + mesh.path + ' ' + (loaded.error || ''));
}
for (let index = 1; index < frames.length; index++) {
    await renderer.render(times[index]);
    applyInputs(frames[index]);
}
// The capture renders again at the last time, which on the fixed-step clock
// runs no simulation step.
const captureTime = times.at(-1);
const settleMs = ${jsonForScript(pinCase.settleMs || 0)};
const surface = renderer.pipeline.surfaces.get(${jsonForScript(pinCase.surface)});
const candidates = [surface?.read, surface?.write].filter(Boolean);
async function readBest() {
    await renderer.render(captureTime);
    await renderer.render(captureTime);
    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone?.();
    let capture = null;
    for (const id of candidates) {
        try {
            const pixels = await renderer.pipeline.backend.readPixels(id);
            if (!pixels?.data) continue;
            let nonzeroRgbPixels = 0;
            const colors = new Set();
            for (let i = 0; i < pixels.data.length; i += 4) {
                if (pixels.data[i] || pixels.data[i + 1] || pixels.data[i + 2]) nonzeroRgbPixels++;
                colors.add(pixels.data[i] + ',' + pixels.data[i + 1] + ',' + pixels.data[i + 2]);
            }
            if (!capture || nonzeroRgbPixels > capture.nonzeroRgbPixels) {
                capture = {
                    id,
                    width: pixels.width,
                    height: pixels.height,
                    nonzeroRgbPixels,
                    uniqueColors: colors.size,
                    data: Array.from(pixels.data)
                };
            }
        } catch {}
    }
    return capture;
}
function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
// A case with settleMs is captured once two consecutive readings agree.
let capture = await readBest();
const settleDeadline = Date.now() + settleMs;
let settled = settleMs === 0;
while (Date.now() < settleDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const next = await readBest();
    if (next && capture && sameBytes(next.data, capture.data)) {
        capture = next;
        settled = true;
        break;
    }
    if (next) capture = next;
}
const probe = document.createElement('canvas').getContext('webgl2');
const info = probe?.getExtension('WEBGL_debug_renderer_info');
const gpu = info ? probe.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
window.pinResult = { backend: renderer.pipeline.backend.getName(), readbackOrder: renderer.pipeline.backend.readbackOrder ?? null, settled, gpu, capture };
</script>`, { waitUntil: 'load' })
        try {
            await page.waitForFunction(() => window.pinResult, null, { timeout: 60000 })
        } catch (error) {
            // The page's own errors say why it did not render.
            throw new Error(`${preferWebGPU ? 'WebGPU' : 'WebGL2'} did not render: ${error.message}${consoleMessages.length ? `\n  ${consoleMessages.join('\n  ')}` : ''}`, { cause: error })
        }
        const result = await page.evaluate(() => window.pinResult)
        const expectedBackend = preferWebGPU ? 'WebGPU' : 'WebGL2'
        assert.equal(result.backend, expectedBackend, `expected ${expectedBackend}, got ${result.backend}`)
        assert.ok(result.capture, `${expectedBackend} produced no readable output`)
        if (!allowBlank) assert.ok(result.capture.nonzeroRgbPixels > 0, `${expectedBackend} frame is empty`)
        if ((pinCase.settleMs || 0) > 0) {
            assert.ok(result.settled, `${expectedBackend} capture did not settle within ${pinCase.settleMs} ms`)
        }
        if (consoleMessages.length > 0) {
            console.error(`${expectedBackend} console output:\n  ${consoleMessages.join('\n  ')}`)
        }
        // The order of the rows, as the backend declares it, or its legacy order.
        return { ...result.capture, gpu: result.gpu, readbackOrder: readbackOrder(preferWebGPU ? 'webgpu' : 'webgl2', result.readbackOrder) }
    } finally {
        await page.close()
    }
}

function pinFrame(capture) {
    let alphaMin = 255
    let alphaMax = 0
    for (let i = 3; i < capture.data.length; i += 4) {
        if (capture.data[i] < alphaMin) alphaMin = capture.data[i]
        if (capture.data[i] > alphaMax) alphaMax = capture.data[i]
    }
    return {
        surface: capture.id,
        width: capture.width,
        height: capture.height,
        nonzeroRgbPixels: capture.nonzeroRgbPixels,
        uniqueColors: capture.uniqueColors,
        alpha: [alphaMin, alphaMax],
        readbackOrder: capture.readbackOrder,
        sha256: crypto.createHash('sha256').update(Buffer.from(capture.data)).digest('hex'),
    }
}

// Use the same result lines whether the batch needs a browser or only replacements.
export async function checkPinBatch(entries, verify, compare, log = console.log) {
    if (!Array.isArray(entries)) {
        throw new TypeError('checkPinBatch requires an entries array')
    }
    if (typeof verify !== 'function') {
        throw new TypeError('checkPinBatch requires a verify function')
    }
    if (compare !== undefined && typeof compare !== 'function') {
        throw new TypeError('checkPinBatch compare must be a function')
    }
    if (typeof log !== 'function') {
        throw new TypeError('checkPinBatch requires a log function')
    }
    let rendered = 0
    let awaiting = 0
    let dependent = 0
    for (let i = 0; i < entries.length; i++) {
        const name = Object.hasOwn(entries, i) ? entries[i] : undefined
        try {
            if (!Object.hasOwn(entries, i) || typeof name !== 'string' || !name.trim()) {
                throw new TypeError('checkPinBatch entries must be non-empty strings')
            }
            const result = await verify(name)
            if (!isPlainRecord(result)) {
                throw new TypeError('replacement verification returned an invalid result')
            }
            const replaced = ownProp(result, 'replaced') === true
            if (!replaced) {
                if (typeof compare !== 'function') {
                    throw new TypeError('checkPinBatch requires a compare function for non-replaced entries')
                }
                await compare(name)
                rendered++
                log(`ok ${name}`)
                continue
            }
            const kind = ownProp(result, 'kind')
            const label = kind === 'dependent' ? 'dependent awaiting replacement' : 'awaiting replacement'
            if (ownProp(result, 'ok') !== true) {
                const rawErrors = ownProp(result, 'errors')
                const errParts = ownElements(rawErrors).map(formatErr).filter(Boolean)
                throw new Error(`${label} failed: ${errParts.length ? errParts.join('; ') : 'replacement check failed'}`)
            }
            if (kind === 'dependent') {
                const rawDeps = ownProp(result, 'awaitingDeps')
                const deps = ownElements(rawDeps).filter((dep) => typeof dep === 'string' && dep.trim())
                if (!Array.isArray(rawDeps) || deps.length === 0 || deps.length !== rawDeps.length) {
                    throw new Error(`${label} missing awaitingDeps`)
                }
                dependent++
                log(`ok ${name} (${label}: ${deps.join(', ')})`)
            } else {
                awaiting++
                log(`ok ${name} (${label})`)
            }
        } catch (error) {
            log(`FAILED ${formatErr(name)}: ${formatErr(error).split('\n').join(' | ')}`)
        }
    }
    const passed = rendered + awaiting + dependent
    log(`${passed} of ${entries.length} checks passed (matching pins=${rendered}, awaiting replacements=${awaiting}, dependent replacements=${dependent})`)
    return passed === entries.length
}

const PIN_USAGE = [
    'Usage: node shaders/scripts/pin-effect-pixels.mjs --case <case.json> [--entry <id>] (--out <pin.json> | --check <pin.json> [--bundles <dir|url>] [--backend webgl2|webgpu])',
    '       node shaders/scripts/pin-effect-pixels.mjs --case <cases.json> --entries <id,...> --pins <dir> [--bundles <dir|url>] [--backend webgl2|webgpu]',
].join('\n')

const PIN_VALUE_FLAGS = new Set(['--case', '--entry', '--out', '--check', '--bundles', '--backend', '--entries', '--pins'])

export function parsePinCliArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('argv must be an array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('parsePinCliArgs requires string arguments')
        }
    }
    if (argv.includes('--help') || argv.includes('-h')) {
        return { help: true }
    }
    const missingValues = []
    const unknownArgs = []
    const flags = Object.create(null)
    let allowBlank = false
    const pathFlags = new Set(['--case', '--out', '--check', '--pins', '--bundles'])
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--allow-blank') {
            if (allowBlank) {
                throw new Error(`Duplicate flag: --allow-blank\n${PIN_USAGE}`)
            }
            allowBlank = true
        } else if (PIN_VALUE_FLAGS.has(arg)) {
            if (Object.hasOwn(flags, arg)) {
                throw new Error(`Duplicate flag: ${arg}\n${PIN_USAGE}`)
            }
            const next = i + 1 < argv.length && Object.hasOwn(argv, i + 1) ? argv[i + 1] : undefined
            if (typeof next !== 'string' || !next.trim() || next.startsWith('-')) {
                missingValues.push(arg)
                continue
            }
            if ((pathFlags.has(arg) || arg === '--entry' || arg === '--entries') && next.includes('\0')) {
                throw new Error(`${arg} value must be without NUL bytes\n${PIN_USAGE}`)
            }
            flags[arg] = next
            i++
        } else {
            unknownArgs.push(arg)
        }
    }
    const casePath = flags['--case'] ?? null
    const entry = flags['--entry'] ?? null
    const outPath = flags['--out'] ?? null
    const checkPath = flags['--check'] ?? null
    const bundles = flags['--bundles'] ?? null
    const backendFlag = flags['--backend'] ?? null
    const listed = flags['--entries'] ?? null
    let entries = null
    if (listed !== null) {
        const rawEntries = listed.split(',').map(item => item.trim())
        if (rawEntries.length === 0 || rawEntries.some(item => item.length === 0)) {
            throw new Error(`--entries must be a non-empty comma-separated list without empty entries\n${PIN_USAGE}`)
        }
        if (rawEntries.some(item => item.startsWith('-'))) {
            throw new Error(`--entries items must not start with a flag prefix\n${PIN_USAGE}`)
        }
        if (!rawEntries.every(isRelativeName)) {
            throw new Error(`--entries must name relative pin identifiers\n${PIN_USAGE}`)
        }
        entries = [...new Set(rawEntries)]
    }
    const pinsDir = flags['--pins'] ?? null

    const single = entries === null && pinsDir === null && Boolean(outPath) !== Boolean(checkPath)
    const batch = entries !== null && pinsDir !== null && !outPath && !checkPath && entry === null

    const errorLines = []
    if (missingValues.length) errorLines.push(`${missingValues.join(', ')}: no value given`)
    if (unknownArgs.length) errorLines.push(`Unknown argument(s): ${unknownArgs.join(', ')}`)
    if (outPath && checkPath) errorLines.push('--out and --check cannot be used together')

    if (errorLines.length || (entries !== null && !entries.length) ||
        !casePath || !(single || batch) || (backendFlag !== null && !['webgl2', 'webgpu'].includes(backendFlag)) ||
        (outPath && (bundles !== null || backendFlag !== null))) {
        errorLines.push(PIN_USAGE)
        throw new Error(errorLines.join('\n'))
    }
    return {
        help: false,
        casePath,
        entry,
        outPath,
        checkPath,
        allowBlank,
        bundles,
        backendFlag,
        entries,
        pinsDir,
        single,
        batch,
    }
}

async function main() {
    let parsed
    try {
        parsed = parsePinCliArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        process.exit(2)
    }
    if (parsed.help) {
        console.log(PIN_USAGE)
        process.exit(0)
    }
    const {
        casePath,
        entry,
        outPath,
        checkPath,
        allowBlank,
        bundles,
        backendFlag,
        entries,
        pinsDir,
        batch,
    } = parsed
    const BACKENDS = backendFlag ? [backendFlag] : ['webgl2', 'webgpu']
    const caseFile = JSON.parse(fs.readFileSync(casePath, 'utf8'))

    const waveFile = readW25Waves(repoRoot)
    const awaitingSet = new Set(ownElements(ownProp(waveFile, 'awaiting')))
    const dependentCache = { awaitingResults: new Map(), nonAwaitingChecks: new Map() }
    const casesMap = ownProp(caseFile, 'cases')

    let catalog
    const verify = async name => {
        const raw = ownProp(casesMap, name)
        if (!catalog && classifyPinReplacement(name, raw, awaitingSet) && fs.existsSync(path.join(repoRoot, 'hub.json'))) {
            const { prepareHubEffects } = await import('../../scripts/prepare-hub-effects.mjs')
            catalog = await prepareHubEffects()
        }
        return verifyPinReplacement(repoRoot, name, raw, {
            waveFile, awaitingSet, cache: dependentCache, catalog,
        })
    }
    if (!batch && !outPath && entry !== null) {
        const replacement = await verify(entry)
        if (replacement.replaced) {
            if (!replacement.ok) {
                const heading = replacement.kind === 'dependent' ? 'DEPENDENT AWAITING REPLACEMENT FAILED' : 'AWAITING REPLACEMENT FAILED'
                throw new Error(`${heading} (${entry}):\n  ${replacement.errors.join('\n  ')}`)
            }
            console.log(replacement.kind === 'dependent'
                ? `Dependent awaiting replacement check passed for ${entry} (${replacement.awaitingDeps.join(', ')}).`
                : `Awaiting replacement check passed for ${entry}.`)
            process.exit(0)
        }
    }

    const batchOnlyReplaced = batch && entries.length > 0 && entries.every(
        (name) => classifyPinReplacement(name, ownProp(casesMap, name), awaitingSet) !== null
    )
    if (batchOnlyReplaced) {
        if (!await checkPinBatch(entries, verify)) process.exitCode = 1
        return
    }

    const effectsDir = path.join(repoRoot, 'shaders/effects')
    process.env.SHADE_EFFECTS_DIR = effectsDir
    process.env.SHADE_PROJECT_ROOT = repoRoot
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    // A bundle directory is served with the checkout from one origin.
    const bundleServer = bundles !== null && !isRemoteBundle(bundles) ? await serveCheckoutAndBundles(repoRoot, path.resolve(bundles)) : null
    const baseUrl = bundleServer ? bundleServer.url : await acquireServer(undefined, repoRoot, effectsDir)
    let browser

    try {
        browser = await chromium.launch({
            headless: true,
            args: [
                '--enable-unsafe-webgpu',
                '--enable-features=Vulkan',
                process.platform === 'darwin' ? '--use-angle=metal' : '--use-angle=vulkan',
            ],
        })
        let sources = null
        if (bundles !== null) {
            sources = bundleSources(bundleServer ? `${bundleServer.url}${BUNDLE_MOUNT}` : bundles, bundles)
            console.log(`Rendering from the bundles at ${bundles}`)
        }
        // The pin of a case: its frame on each backend this run renders.
        const renderPin = async prepared => {
            const captures = {}
            for (const backend of BACKENDS) captures[backend] = await renderBackend(browser, baseUrl, backend === 'webgpu', sources, prepared, allowBlank)
            const gpus = [...new Set(Object.values(captures).map(capture => capture.gpu))]
            assert.equal(gpus.length, 1, 'the two backends report different GPUs')
            const pin = {
                case: path.relative(repoRoot, path.resolve(casePath)).split(path.sep).join('/') + (prepared.name === null ? '' : `#${prepared.name}`),
                resolution: [prepared.width, prepared.height],
                gpu: gpus[0],
                ...Object.fromEntries(Object.entries(captures).map(([backend, capture]) => [backend, pinFrame(capture)])),
            }
            // Not part of a pin file: the frames read, which a check compares in
            // the row order of the pinned frames.
            Object.defineProperty(pin, 'captures', { value: captures })
            return pin
        }
        // The differences of a pin from the baseline of its file for its GPU.
        const pinChanges = (pin, file) => {
            const expected = baselineForGpu(JSON.parse(fs.readFileSync(file, 'utf8')), pin.gpu)
            const failures = []
            for (const backend of BACKENDS) {
                const before = expected[backend]
                // The frame read now, in the row order of the pinned frame. A
                // changed frame that is the pinned image upside down still fails.
                const { status, sha256, readOrder, pinnedOrder, rowsReversed } = compareFrame(backend, before, pin.captures[backend])
                console.log(`  ${backend.padEnd(6)} ${status}  before=${before?.sha256} after=${sha256}` +
                    (readOrder === pinnedOrder ? '' : `  (read ${readOrder}, compared ${pinnedOrder} as pinned)`) +
                    (rowsReversed ? '  ROWS-REVERSED: the pinned image with its rows in reverse order' : ''))
                if (status === 'CHANGED') failures.push(`${backend}: ${before?.sha256} -> ${sha256}`)
            }
            return failures
        }

        if (batch) {
            // Every case in this one browser, each on a page of its own.
            const ok = await checkPinBatch(entries, verify, async name => {
                const file = childPath(pinsDir, `${name}.pin.json`)
                if (!fs.existsSync(file)) throw new Error(`it has no pin (${path.relative(repoRoot, file)})`)
                const failures = pinChanges(await renderPin(prepareCase(caseFile, name, casePath)), file)
                if (failures.length) throw new Error(`PIXEL PIN FAILED: ${failures.join('; ')}`)
            })
            if (!ok) process.exitCode = 1
        } else {
            const pin = await renderPin(prepareCase(caseFile, entry, casePath))
            if (outPath) {
                const existing = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : null
                fs.writeFileSync(outPath, `${JSON.stringify(withGpuBaseline(existing, pin), null, 2)}\n`)
                console.log(`Wrote ${outPath} for ${pin.gpu}`)
                console.log(`  webgl2 ${pin.webgl2.sha256}  (${pin.webgl2.nonzeroRgbPixels} lit px, ${pin.webgl2.uniqueColors} colors)`)
                console.log(`  webgpu ${pin.webgpu.sha256}  (${pin.webgpu.nonzeroRgbPixels} lit px, ${pin.webgpu.uniqueColors} colors)`)
            } else {
                const failures = pinChanges(pin, checkPath)
                if (failures.length > 0) {
                    throw new Error(`PIXEL PIN FAILED:\n  ${failures.join('\n  ')}`)
                }
                console.log(BACKENDS.length === 2 ? 'Pixel pin holds on both backends.' : `Pixel pin holds on ${BACKENDS[0]}.`)
            }
        }
    } finally {
        if (browser) await browser.close()
        if (bundleServer) await new Promise(resolve => bundleServer.server.close(resolve))
        else releaseServer()
    }
}

function isDirectEntry() {
    if (!process.argv[1]) return false
    const selfPath = fileURLToPath(import.meta.url)
    const entryPath = path.resolve(process.argv[1])
    if (entryPath === selfPath) return true
    try {
        return fs.realpathSync(entryPath) === fs.realpathSync(selfPath)
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    await main()
}
