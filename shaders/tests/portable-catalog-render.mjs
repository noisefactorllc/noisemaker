import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { assertPresentedSource } from './portable-presented-catalog.mjs'
import { PNG } from 'pngjs'
import { readDefinitionJson } from '../../scripts/lib/portable-catalog.mjs'
import { isReadbackPerformanceWarning, matchesTargetEffectPass, midiNoteOnMessages } from '../../scripts/lib/shader-parity-attestation.mjs'
import { presentedFramePlan, validatePresentedFrame, validateExecutionRefusal } from './portable-presented-frames.mjs'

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

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

const MAX_TIMEOUT_MS = 2147483647

const BUNDLE_CONTENT_TYPES = Object.freeze(Object.assign(Object.create(null), {
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.wgsl': 'text/plain',
    '.glsl': 'text/plain',
}))

/**
 * Resolve the basePath passed to CanvasRenderer for an effects bundle root.
 * Accepts exactly one manifest layout: split (`effects/manifest.json`) or legacy
 * (`shaders/effects/manifest.json`), failing closed on missing or duplicated catalogs.
 */
export function resolveEffectsBundleBasePath(effectsRoot, effectsMountUrl) {
    const hasSplit = fs.existsSync(path.join(effectsRoot, 'effects', 'manifest.json'))
    const hasLegacy = fs.existsSync(path.join(effectsRoot, 'shaders', 'effects', 'manifest.json'))
    if (hasSplit === hasLegacy) {
        throw new Error(`Effects bundle at ${effectsRoot} must contain exactly one manifest layout (effects/manifest.json or shaders/effects/manifest.json)`)
    }
    return hasSplit ? effectsMountUrl : `${effectsMountUrl}/shaders`
}

/**
 * Return true iff `responseUrl` is an exact catalog metadata JSON response
 * (`manifest.json` or `strings.<locale>.json`) directly under `bundlePath`
 * with no query string or fragment. All other responses, including
 * query-bearing module URLs like `.js?v=2`, stay subject to the strict
 * unexpected/duplicate effect bundle checks.
 */
export function isCatalogMetadataResponse(bundlePath, responseUrl) {
    if (!responseUrl.startsWith(`${bundlePath}/`)) return false
    const parsed = new URL(responseUrl)
    const baseParsed = new URL(bundlePath)
    if (parsed.origin !== baseParsed.origin || parsed.search || parsed.hash) return false
    const prefix = `${baseParsed.pathname}/`
    if (!parsed.pathname.startsWith(prefix)) return false
    const relative = parsed.pathname.slice(prefix.length)
    return relative === 'manifest.json' || /^strings\.[\w-]+\.json$/.test(relative)
}

export function matchedCatalogBundles(repoRoot) {
    const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()
    assertPresentedSource(source)
    const bundles = fs.realpathSync(process.env.NOISEMAKER_BUNDLES || path.join(repoRoot, 'dist'))
    const core = fs.readFileSync(path.join(bundles, 'shaders/noisemaker-shaders-core.esm.js'), 'utf8')
    assert.equal(core.match(/^ \* Build: (.+)$/m)?.[1], source.slice(0, 8), 'Comparison requires a clean bundle from the named checkout')
    const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
    const manifest = read(path.join(repoRoot, 'shaders/effects/manifest.json'))
    // Bundling inlines shared includes and removes their source paths.
    const delivered = structuredClone(manifest)
    for (const entry of Object.values(delivered)) delete entry.includes
    assert.deepEqual(read(path.join(bundles, 'effects/manifest.json')), delivered, 'Bundle manifest differs from source')
    assert.ok(!fs.existsSync(path.join(bundles, 'shaders/effects/manifest.json')), 'Duplicate effect manifest')
    return { source, bundles, manifest }
}

export async function mountCatalogBundles(page, baseUrl, coreBundles, bundles) {
    const roots = {}
    if (coreBundles) {
        roots.core = fs.realpathSync(coreBundles)
        assert.ok(fs.existsSync(path.join(roots.core, 'shaders/noisemaker-shaders-core.esm.js')), 'The bundle core is missing')
    }
    if (bundles) roots.effects = fs.realpathSync(bundles)
    const prefix = '/__catalog_bundles__/'
    await page.route(`${baseUrl}${prefix}**`, async route => {
        let relative
        try {
            relative = decodeURIComponent(new URL(route.request().url()).pathname.slice(prefix.length))
        } catch {
            await route.fulfill({ status: 404, body: 'Bundle resource is missing' })
            return
        }
        if (relative.includes('\0') || relative.includes('\\')) {
            await route.fulfill({ status: 404, body: 'Bundle resource is missing' })
            return
        }
        const [kind, ...parts] = relative.split('/')
        const bundleRoot = Object.hasOwn(roots, kind) ? roots[kind] : undefined
        const file = bundleRoot && path.resolve(bundleRoot, ...parts)
        if (!bundleRoot || !file.startsWith(`${bundleRoot}${path.sep}`) || !fs.existsSync(file) ||
            !fs.realpathSync(file).startsWith(`${bundleRoot}${path.sep}`) || !fs.statSync(file).isFile()) {
            await route.fulfill({ status: 404, body: 'Bundle resource is missing' })
            return
        }
        const ext = path.extname(file)
        const contentType = Object.hasOwn(BUNDLE_CONTENT_TYPES, ext) ? BUNDLE_CONTENT_TYPES[ext] : 'application/octet-stream'
        await route.fulfill({ path: file, contentType })
    })
    const engine = {}
    if (roots.core) engine.core = `${baseUrl}${prefix}core/shaders/noisemaker-shaders-core.esm.js`
    if (roots.effects) {
        engine.basePath = resolveEffectsBundleBasePath(roots.effects, `${baseUrl}${prefix}effects`)
        engine.bundlePath = `${baseUrl}${prefix}effects/effects`
    }
    return engine
}

export function nativeCatalogPackage(repoRoot, id) {
    const loaded = readDefinitionJson(path.join(repoRoot, 'shaders/effects', id), { catalog: true })
    assert.deepEqual(loaded.diagnostics, [], `${id}: native package was refused`)
    return { id, definition: loaded.definition, shaders: loaded.shaders }
}

/** Render one frozen catalog case, observing the actual presentation calls. */
export async function renderCatalogCase(options) {
    if (!isPlainRecord(options)) {
        throw new TypeError('renderCatalogCase requires a plain options object')
    }
    const browser = ownProp(options, 'browser')
    const baseUrl = ownProp(options, 'baseUrl')
    const repoRoot = ownProp(options, 'repoRoot')
    const mode = ownProp(options, 'mode')
    const coreMode = ownProp(options, 'coreMode')
    const paired = coreMode !== undefined
    if (paired) {
        assert.ok(['native', 'bundles'].includes(coreMode) && ['native', 'bundles'].includes(mode), 'Invalid delivery pairing')
        assert.ok(repoRoot, 'Delivery pairing requires the named checkout')
    }
    const bundledCore = paired ? coreMode === 'bundles' : mode === 'bundles'
    const backend = ownProp(options, 'backend')
    const effectId = ownProp(options, 'effectId')
    const renderCase = ownProp(options, 'renderCase')
    const bundles = ownProp(options, 'bundles')
    const rawCoreBundles = ownProp(options, 'coreBundles')
    const coreBundles = rawCoreBundles === undefined ? bundles : rawCoreBundles
    const artifactDir = ownProp(options, 'artifactDir')
    const timeoutMs = ownOr(options, 'timeoutMs', 60000)
    const expectedRefusal = ownProp(options, 'expectedRefusal')
    const extensionNamespace = ownProp(options, 'extensionNamespace')
    const allowEmpty = ownOr(options, 'allowEmpty', false)
    const returnPixels = ownOr(options, 'returnPixels', false)
    assert.ok(['native', 'modules', 'bundles'].includes(mode), `unsupported loading mode ${formatVal(mode)}`)
    assert.ok(['webgl2', 'webgpu'].includes(backend), `unsupported backend ${formatVal(backend)}`)
    if (repoRoot !== undefined && (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0'))) {
        throw new TypeError('renderCatalogCase repoRoot must be a non-empty path without NUL bytes')
    }
    if (mode === 'native' && !repoRoot) {
        throw new TypeError('renderCatalogCase native mode requires repoRoot')
    }
    const caseEffects = ownProp(renderCase, 'effects')
    if (!isPlainRecord(renderCase) || !Array.isArray(caseEffects)) {
        throw new TypeError('renderCatalogCase requires a renderCase object with an effects array')
    }
    for (let i = 0; i < caseEffects.length; i++) {
        if (!Object.hasOwn(caseEffects, i) || typeof caseEffects[i] !== 'string' || !caseEffects[i].trim() || caseEffects[i].includes('\0')) {
            throw new TypeError('renderCatalogCase renderCase.effects entries must be non-empty strings without NUL bytes')
        }
    }
    assert.ok(caseEffects.includes(effectId), `${formatVal(effectId)}: absent from the case`)
    const rawMidiInputs = ownProp(renderCase, 'midiInputs')
    if (rawMidiInputs !== undefined && !Array.isArray(rawMidiInputs)) {
        throw new TypeError('renderCatalogCase renderCase.midiInputs must be an array')
    }
    if (rawMidiInputs) {
        for (let i = 0; i < rawMidiInputs.length; i++) {
            if (!Object.hasOwn(rawMidiInputs, i)) {
                throw new TypeError('renderCatalogCase renderCase.midiInputs must not be sparse')
            }
        }
    }
    const caseResolution = ownProp(renderCase, 'resolution')
    if (
        !Array.isArray(caseResolution) || caseResolution.length !== 2 ||
        !Object.hasOwn(caseResolution, 0) || !Object.hasOwn(caseResolution, 1) ||
        !Number.isSafeInteger(caseResolution[0]) || caseResolution[0] <= 0 ||
        !Number.isSafeInteger(caseResolution[1]) || caseResolution[1] <= 0 ||
        !Number.isSafeInteger(caseResolution[0] * caseResolution[1] * 4)
    ) {
        throw new RangeError('renderCatalogCase requires a positive safe integer [width, height] resolution')
    }
    const plan = presentedFramePlan(renderCase)
    const packages = mode === 'native' ? caseEffects.map(id => nativeCatalogPackage(repoRoot, id)) : []
    const [width, height] = caseResolution
    assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT_MS, 'A bounded render timeout is required')
    if (artifactDir !== undefined && artifactDir !== null && (typeof artifactDir !== 'string' || !artifactDir.trim() || artifactDir.includes('\0'))) {
        throw new TypeError('renderCatalogCase artifactDir must be a non-empty path without NUL bytes')
    }
    if (mode === 'bundles') {
        if (typeof bundles !== 'string' || !bundles.trim() || bundles.includes('\0')) {
            throw new TypeError('renderCatalogCase bundles mode requires a non-empty bundles path without NUL bytes')
        }
    }
    if (bundledCore) {
        if (typeof coreBundles !== 'string' || !coreBundles.trim() || coreBundles.includes('\0')) {
            throw new TypeError('renderCatalogCase bundles mode requires a non-empty coreBundles path without NUL bytes')
        }
    }
    if (!browser || typeof browser !== 'object' || Array.isArray(browser) || typeof browser.newPage !== 'function') {
        throw new TypeError('renderCatalogCase requires a browser with newPage()')
    }
    if (typeof baseUrl !== 'string' || !baseUrl.trim() || baseUrl.includes('\0')) {
        throw new TypeError('renderCatalogCase requires a non-empty baseUrl string without NUL bytes')
    }
    const page = await browser.newPage({ viewport: { width, height } })
    let timedOut = false
    const deadline = setTimeout(() => {
        timedOut = true
        void page.close().catch(() => {})
    }, timeoutMs)
    const errors = []
    const moduleRequests = []
    const sourceRequests = []
    const bundleRequests = []
    const coreReads = []
    const effectReads = []
    const engine = { core: `${baseUrl}/shaders/src/index.js`, basePath: `${baseUrl}/shaders` }
    page.on('pageerror', error => errors.push(error?.message || formatVal(error)))
    page.on('console', message => {
        if (['error', 'warning'].includes(message.type()) && !isReadbackPerformanceWarning(message.type(), message.text())) errors.push(message.text())
    })
    page.on('request', request => {
        if (/\/effects\/[^/]+\/[^/]+\/definition\.js(?:\?|$)/.test(request.url())) moduleRequests.push(request.url())
        if (request.url().startsWith(`${baseUrl}/shaders/src/`)) sourceRequests.push(request.url())
        if (request.url().startsWith(`${baseUrl}/__catalog_bundles__/`)) bundleRequests.push(request.url())
    })
    page.on('response', response => {
        if ((bundledCore || paired) && response.url() === engine.core) {
            coreReads.push(response.body().then(bytes => ({ sha256: crypto.createHash('sha256').update(bytes).digest('hex') }),
                error => ({ error: error?.message || formatVal(error) })))
        }
        if (mode === 'bundles' && response.url().startsWith(`${engine.bundlePath}/`) && !isCatalogMetadataResponse(engine.bundlePath, response.url())) {
            const id = response.url().slice(engine.bundlePath.length + 1).replace(/\.js$/, '')
            effectReads.push(response.body().then(bytes => ({ id, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }),
                error => ({ id, error: error?.message || formatVal(error) })))
        }
    })
    try {
        if (mode === 'bundles' || bundledCore) {
            Object.assign(engine, await mountCatalogBundles(page, baseUrl, bundledCore ? coreBundles : null, mode === 'bundles' ? bundles : null))
        }
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        // The recorder's identity predicate is shared, not reimplemented here.
        await page.addScriptTag({ content: `window.matchesCatalogTarget = ${matchesTargetEffectPass.toString()}` })
        const result = await page.evaluate(async ({ baseUrl, backend, effectId, renderCase, packages, mode, paired, plan, notes, engine, expectedRefusal, extensionNamespace }) => {
            const { CanvasRenderer, registerNamespace, defaultCapabilityRegistry } = await import(engine.core)
            const nativeDigests = {}
            const registration = extensionNamespace
                ? registerNamespace(extensionNamespace, { description: extensionNamespace }) : null
            const { readPresentedCanvas } = await import(`${baseUrl}/shaders/tests/portable-presented-canvas.js`)
            const { checkPresentedTextureFinite } = await import(`${baseUrl}/shaders/tests/portable-presented-finite.js`)
            const canvas = document.createElement('canvas')
            const [width, height] = renderCase.resolution
            canvas.width = width; canvas.height = height
            document.body.append(canvas)
            const renderer = new CanvasRenderer({ canvas, width, height, basePath: engine.basePath,
                ...(engine.bundlePath ? { useBundles: true, bundlePath: engine.bundlePath } : {}), preferWebGPU: backend === 'webgpu' })
            const decodedImages = []
            let deviceBackend, executePass, present
            try {
                await renderer.loadManifest()
                if (mode === 'native') {
                    const { instantiatePortableEffect, CATALOG_CONTEXT } = await import(`${baseUrl}/shaders/src/portable/instantiate.js`)
                    for (const data of packages) {
                        const [namespace, name] = data.id.split('/')
                        if (paired) {
                            const bytes = new TextEncoder().encode(JSON.stringify(data))
                            const digest = await crypto.subtle.digest('SHA-256', bytes)
                            nativeDigests[data.id] = [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('')
                        }
                        const instance = instantiatePortableEffect(data, {
                            registrationContext: CATALOG_CONTEXT, capabilities: defaultCapabilityRegistry,
                        })
                        if (renderer.registerEffectsFromBundle({ namespace, effects: { [name]: instance } }) !== 1) {
                            throw new Error(`${data.id}: native registration did not occur`)
                        }
                    }
                } else {
                    const loaded = await renderer.loadEffects(renderCase.effects)
                    if (loaded.failed?.length) throw new Error(`Loading failed: ${loaded.failed.map(item => item.effectId).join(', ')}`)
                }
                // Enum data merges synchronously; flush the registry's completion callbacks.
                await Promise.resolve()
                await Promise.resolve()
                for (const id of renderCase.effects) if (!renderer.hasEffect(id)) throw new Error(`${id}: not registered`)
                renderer.setLoopDuration(plan.loopSeconds)
                if (renderCase.audio === 'ramps') {
                    const audio = renderer.setAudioState()
                    audio.waveform.set(Float32Array.from({ length: 128 }, (_, i) => i / 127))
                    audio.spectrum.set(Float32Array.from({ length: 128 }, (_, i) => (127 - i) / 127))
                }
                const midi = notes.length || renderCase.midiMessages?.length ? renderer.setMidiState() : null
                for (const note of notes) midi.handleMessage(new Uint8Array(note))
                await renderer.compile(renderCase.dsl)
                renderer.stop()
                await renderer.pipeline.whenAsyncInitsSettled?.()
                deviceBackend = renderer.pipeline.backend
                if (deviceBackend.getName().toLowerCase() !== backend) throw new Error('The requested backend was not created')
                let gpu
                if (backend === 'webgl2') {
                    const gl = deviceBackend.gl
                    const info = gl.getExtension('WEBGL_debug_renderer_info')
                    gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ''
                } else {
                    const info = deviceBackend.device.adapterInfo
                    gpu = info ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') : ''
                }
                if (!gpu || /swiftshader|llvmpipe|lavapipe|software|basic render|\bwarp\b/i.test(gpu)) throw new Error(`Unqualified GPU: ${gpu}`)
                let targetPasses = 0, executedPasses = 0, presentations = 0, capture
                let pendingReadbacks = []
                executePass = deviceBackend.executePass
                present = deviceBackend.present
                deviceBackend.executePass = function (pass, ...args) {
                    executedPasses++
                    const result = executePass.call(this, pass, ...args)
                    // The frozen core executes automated uniforms through a
                    // proxy which drops identity. Trace that exact execution
                    // back to its graph pass before checking the target.
                    let source = pass
                    if (extensionNamespace && pass === renderer.pipeline._oscillatorPassProxy) {
                        const origins = renderer.pipeline.graph.passes.filter(p =>
                            p.id === pass.id && p.program === pass.program &&
                            p.inputs === pass.inputs && p.outputs === pass.outputs)
                        if (origins.length !== 1) throw new Error('Ambiguous automated pass identity')
                        source = origins[0]
                    }
                    if (window.matchesCatalogTarget(source, effectId)) targetPasses++
                    return result
                }
                deviceBackend.present = function (...args) {
                    const result = present.apply(this, args)
                    // WebGPU's canvas buffer can be discarded after this task.
                    // Read exactly this submitted canvas before yielding.
                    capture = readPresentedCanvas(canvas)
                    pendingReadbacks.push(checkPresentedTextureFinite(this, args[0]).then(
                        value => ({ value }), error => ({ error: error.message })))
                    presentations++
                    return result
                }
                if (expectedRefusal) {
                    let refusal = null
                    try {
                        // Exercise the actual delivered pipeline. Its lifecycle
                        // must reject the bundle before executing any pass.
                        // Calling the pipeline directly preserves the structured
                        // error which CanvasRenderer reports to an onError host.
                        await renderer.pipeline.render(plan.times[0])
                    } catch (error) {
                        refusal = { code: error.code, capability: error.capability,
                            version: error.version, uniform: error.uniform, message: error.message }
                    }
                    return { captures: [], gpu, targetPasses, executedPasses, presentations, renderAttempts: 1, refusal, registeredNamespace: registration?.id }
                }
                function uploadInput(texture, source) {
                    const passes = renderer.pipeline.graph.passes.filter(pass => window.matchesCatalogTarget(pass, texture.effect) && typeof pass.inputs?.[texture.uniform] === 'string')
                    if (!passes.length) throw new Error(`${texture.effect}: texture input has no binding`)
                    for (const pass of passes) {
                        const uploaded = renderer.updateTextureFromSource(pass.inputs[texture.uniform], source, { flipY: false })
                        if (uploaded?.width !== source.width || uploaded?.height !== source.height) throw new Error('Texture upload dimensions differ')
                    }
                }
                async function applyInputs(frame) {
                    let changed = false
                    for (const texture of renderCase.textureInputs || []) {
                        if ((texture.afterFrame ?? plan.frames[0]) !== frame) continue
                        const source = document.createElement('canvas')
                        source.width = texture.width; source.height = texture.height
                        source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(texture.data), texture.width, texture.height), 0, 0)
                        uploadInput(texture, source)
                        changed = true
                    }
                    for (const image of renderCase.imageInputs || []) {
                        if ((image.afterFrame ?? plan.frames[0]) !== frame) continue
                        const response = await fetch(`${baseUrl}/${image.path}`)
                        if (!response.ok) throw new Error(`Image fixture did not load: ${image.path}`)
                        const source = await createImageBitmap(await response.blob())
                        decodedImages.push(source)
                        uploadInput(image, source)
                        changed = true
                    }
                    for (const mesh of renderCase.meshInputs || []) {
                        if ((mesh.afterFrame ?? plan.frames[0]) !== frame) continue
                        const loaded = await renderer.loadOBJFromURL(`${baseUrl}/${mesh.path}`, mesh.mesh)
                        if (!loaded.success || !loaded.vertexCount) throw new Error(`Mesh fixture did not load: ${mesh.path}`)
                        changed = true
                    }
                    for (const message of renderCase.midiMessages || []) {
                        if (message.afterFrame === frame) {
                            midi.handleMessage(new Uint8Array(message.data))
                            changed = true
                        }
                    }
                    return changed
                }
                const captures = []
                for (let index = 0; index < plan.frames.length; index++) {
                    const beforePasses = targetPasses, beforePresentations = presentations
                    pendingReadbacks = []
                    capture = null
                    await renderer.render(plan.times[index])
                    const changed = await applyInputs(plan.frames[index])
                    if (changed) await renderer.render(plan.times[index])
                    if (renderCase.settleMs && (index === 0 || changed)) {
                        await renderer.pipeline.whenAsyncInitsSettled?.()
                        let settled = false
                        const deadline = performance.now() + renderCase.settleMs
                        while (performance.now() < deadline) {
                            const previous = capture
                            await deviceBackend.device?.queue?.onSubmittedWorkDone?.()
                            await new Promise(resolve => setTimeout(resolve, 250))
                            await renderer.render(plan.times[index])
                            await deviceBackend.device?.queue?.onSubmittedWorkDone?.()
                            if (previous && capture && previous.data.length === capture.data.length && previous.data.every((value, i) => value === capture.data[i])) {
                                settled = true
                                break
                            }
                        }
                        if (!settled) throw new Error(`${effectId}: presented frame did not settle`)
                    }
                    if (!capture) throw new Error(`${effectId}: no canvas presentation occurred`)
                    const readbacks = await Promise.all(pendingReadbacks)
                    const failedReadback = readbacks.find(result => result.error)
                    if (failedReadback) throw new Error(failedReadback.error)
                    if (readbacks.length !== presentations - beforePresentations) throw new Error('A presented texture was not checked')
                    captures.push({ ...capture, frame: plan.frames[index], time: plan.times[index],
                        finiteSamples: readbacks.reduce((total, result) => total + result.value.samples, 0),
                        presentCount: presentations - beforePresentations, targetPassCount: targetPasses - beforePasses })
                }
                await deviceBackend.device?.queue?.onSubmittedWorkDone?.()
                return { captures, gpu, targetPasses, nativeDigests, registeredNamespace: registration?.id }
            } finally {
                if (deviceBackend && executePass) deviceBackend.executePass = executePass
                if (deviceBackend && present) deviceBackend.present = present
                try { await renderer.dispose() }
                finally {
                    for (const image of decodedImages) image.close()
                    canvas.remove()
                }
            }
        }, { baseUrl, backend, effectId, renderCase, packages, mode, paired, plan, engine, expectedRefusal, extensionNamespace,
            notes: (rawMidiInputs || []).flatMap(input => midiNoteOnMessages([input])) })
        assert.deepEqual(errors, [], `${mode}/${backend}/${effectId}: browser errors`)
        if (mode === 'native') assert.deepEqual(moduleRequests, [], 'native loading fetched a generated effect module')
        let coreSha256
        const effectSha256 = {}
        if (paired || bundledCore) {
            const observedCores = await Promise.all(coreReads)
            assert.equal(observedCores.length, 1, 'Exactly one delivered core must be observed')
            assert.ok(!observedCores[0].error, observedCores[0].error)
            coreSha256 = observedCores[0].sha256
            const expectedCore = bundledCore ? path.join(coreBundles, 'shaders/noisemaker-shaders-core.esm.js')
                : path.join(repoRoot, 'shaders/src/index.js')
            assert.equal(coreSha256, crypto.createHash('sha256').update(fs.readFileSync(expectedCore)).digest('hex'),
                'The observed core differs from the requested artifact')
            assert.deepEqual(moduleRequests, [], 'catalog loading fetched a generated effect module')
            if (bundledCore) {
                assert.ok(!sourceRequests.includes(baseUrl + '/shaders/src/index.js'), 'bundle core fetched checkout entry')
                if (mode === 'bundles') assert.deepEqual(sourceRequests, [], 'bundle loading fetched checkout runtime source')
            }
            if (mode === 'native') {
                assert.ok(!bundleRequests.some(url => url.includes('/__catalog_bundles__/effects/')), 'native effect fetched a bundle')
                for (const data of packages) {
                    effectSha256[data.id] = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex')
                    assert.equal(result.nativeDigests[data.id], effectSha256[data.id], data.id + ': native payload changed in transit')
                }
            }
        }
        if (mode === 'bundles') {
            for (const loaded of await Promise.all(effectReads)) {
                assert.ok(!loaded.error, loaded.error)
                assert.ok(renderCase.effects.includes(loaded.id), `${loaded.id}: unexpected effect bundle`)
                assert.ok(!Object.hasOwn(effectSha256, loaded.id), `${loaded.id}: duplicate effect bundle response`)
                assert.equal(loaded.sha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(bundles, 'effects', `${loaded.id}.js`))).digest('hex'),
                    `${loaded.id}: observed effect bytes differ from the requested artifact`)
                effectSha256[loaded.id] = loaded.sha256
            }
            for (const id of renderCase.effects) {
                assert.ok(bundleRequests.some(url => url === `${engine.bundlePath}/${id}.js`), `${id}: its delivered effect bundle was not requested`)
                assert.ok(effectSha256[id], `${id}: its delivered effect bytes were not observed`)
            }
        }
        if (expectedRefusal) {
            const observation = { mode, backend, effectId, scenario: 'catalog', status: 'refused',
                ...result, frames: [], presentedFrames: 0, coreSha256, effectSha256 }
            validateExecutionRefusal(observation, expectedRefusal)
            return observation
        }
        const captures = result.captures.map(capture => ({ frame: capture.frame, time: capture.time, finiteSamples: capture.finiteSamples,
            ...validatePresentedFrame(capture, renderCase.resolution, { allowEmpty }) }))
        if (artifactDir) {
            const directory = path.join(artifactDir, mode, backend, effectId)
            fs.mkdirSync(directory, { recursive: true })
            for (const capture of result.captures) {
                fs.writeFileSync(path.join(directory, `${capture.frame}.png`), PNG.sync.write({
                    width: capture.width, height: capture.height, data: Buffer.from(capture.data),
                }))
            }
        }
        return { mode, backend, effectId, scenario: 'catalog', status: 'passed', frames: plan.frames,
            presentedFrames: captures.length, captures, gpu: result.gpu, targetPasses: result.targetPasses,
            ...(result.registeredNamespace ? { registeredNamespace: result.registeredNamespace } : {}),
            ...(coreSha256 ? { coreSha256, effectSha256 } : {}),
            ...(returnPixels ? { rawCaptures: result.captures.map(capture => Buffer.from(capture.data)) } : {}) }
    } catch (error) {
        if (timedOut) throw new Error(`${mode}/${backend}/${effectId}: render timed out after ${timeoutMs}ms`, { cause: error })
        throw error
    } finally {
        clearTimeout(deadline)
        await page.close()
    }
}
