/**
 * Full Integration Module
 * Ties together compiler, expander, resources, and pipeline executor
 */

import { compile } from '../lang/index.js'
import { analyzeSceneDependencies } from '../lang/validator.js'
import { expand, expandScenePlans, resolveActivePlans } from './expander.js'
import { isLegacy1xEdition } from './shaders-pragma.js'
import { allocateResources } from './resources.js'
import { createPipeline, Pipeline, sceneHistoryWriters } from './pipeline.js'
import { compileScene, compileScenes, compileProgramCamera, SCENE_COLOR_TEXTURE } from '../rendering/scene-compiler.js'
import { includeGiLayout } from '../scene/gi.js'

const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_DELETE = Map.prototype.delete
const MAP_CLEAR = Map.prototype.clear
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_FOR_EACH = Set.prototype.forEach
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get

function isNativeMap(value) {
    if (value === null || typeof value !== 'object') return false
    try {
        MAP_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

function isNativeSet(value) {
    if (value === null || typeof value !== 'object') return false
    try {
        SET_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    let len
    try {
        len = value.length
    } catch {
        return -1
    }
    return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function defineOwnIndex(arr, index, value) {
    Object.defineProperty(arr, index, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function sortStrings(items) {
    const out = []
    for (let i = 0; i < items.length; i++) {
        const item = items[i]
        let pos = out.length
        appendOwnArrayItem(out, item)
        while (pos > 0 && out[pos - 1] > item) {
            defineOwnIndex(out, pos, out[pos - 1])
            pos -= 1
        }
        defineOwnIndex(out, pos, item)
    }
    return out
}

function arrayIncludes(array, target) {
    const len = safeArrayLength(array)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(array, i) && array[i] === target) return true
    }
    return false
}

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (proto === null || typeof proto !== 'object') return false
    let parent
    try {
        parent = Object.getPrototypeOf(proto)
    } catch {
        return false
    }
    if (parent !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    if (!ctorDesc || !Object.hasOwn(ctorDesc, 'value') || typeof ctorDesc.value !== 'function') return false
    return Object.hasOwn(proto, 'hasOwnProperty') && Object.hasOwn(proto, 'isPrototypeOf')
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function readObjectProperty(target, key) {
    if (!isRecord(target)) return undefined
    let current = target
    let depth = 0
    const seen = new Set()
    while (current !== null && !isObjectPrototype(current) && depth < MAX_PROTO_DEPTH && !SET_HAS.call(seen, current)) {
        SET_ADD.call(seen, current)
        if (Object.hasOwn(current, key)) return Reflect.get(current, key, target)
        try {
            current = Object.getPrototypeOf(current)
        } catch {
            return undefined
        }
        depth += 1
    }
    return undefined
}

function appendOwnArrayItem(arr, value) {
    Object.defineProperty(arr, arr.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function joinOwnStrings(items, sep) {
    let out = ''
    for (let i = 0, len = items.length; i < len; i++) {
        if (i > 0) out += sep
        out += safeString(items[i])
    }
    return out
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownRecord(obj, key) {
    const val = ownProp(obj, key)
    return isRecord(val) ? val : undefined
}

function normalizeOptions(options) {
    return isRecord(options) ? options : {}
}

/**
 * Compile DSL source into an executable graph
 * @param {string} source - DSL source code
 * @param {object} options - Compilation options
 * @param {object} [options.shaderOverrides] - Per-step shader overrides, keyed by step index
 * @returns {object} Compiled graph ready for execution
 */
export function compileGraph(source, options = {}) {
    if (typeof source !== 'string') {
        throw new TypeError('compileGraph: source must be a string')
    }
    const opts = normalizeOptions(options)
    // Stage 1: Parse and validate DSL
    const compilationResult = compile(source)

    const initialDiagCount = safeArrayLength(compilationResult.diagnostics)
    if (initialDiagCount > 0) {
        let hasErrors = false
        for (let i = 0; i < initialDiagCount; i++) {
            if (!Object.hasOwn(compilationResult.diagnostics, i)) continue
            const d = compilationResult.diagnostics[i]
            if (d?.severity === 'warning') {
                console.warn(`[noisemaker] ${d.code}: ${d.message}`)
            } else if (d?.severity === 'error') {
                hasErrors = true
            }
        }
        if (hasErrors) {
            throw {
                code: 'ERR_COMPILATION_FAILED',
                diagnostics: compilationResult.diagnostics
            }
        }
    }

    // Stage 1b: Compile any scene() program into scene IR. Null for ordinary
    // effect programs, which are unaffected.
    const known = initialDiagCount > 0 ? initialDiagCount : 0
    let scenes
    let order
    if (!isLegacy1xEdition(compilationResult)) {
        const plans = resolveActivePlans(compilationResult.plans)
        const dependencies = analyzeSceneDependencies(plans)
        if (dependencies.diagnostics.length) {
            throw { code: 'ERR_COMPILATION_FAILED', diagnostics: dependencies.diagnostics }
        }
        order = dependencies.order
        scenes = compileScenes(compilationResult, { plans, order })
        if (scenes.length > 1) {
            let layout = null
            for (let i = 0; i < scenes.length; i++) {
                const { ir } = scenes[i]
                let hasShadow = false
                const lights = ir.lights
                const lightLen = safeArrayLength(lights)
                for (let j = 0; j < lightLen; j++) {
                    if (Object.hasOwn(lights, j) && lights[j]?.shadow === true) {
                        hasShadow = true
                        break
                    }
                }
                layout = includeGiLayout(layout, ir.gi, hasShadow)
            }
        }
    }
    const multiple = scenes?.length > 1
    const sceneIR = scenes
        ? (scenes.length === 1 ? scenes[0].ir : null)
        : compileScene(compilationResult)
    const postDiagCount = safeArrayLength(compilationResult.diagnostics)
    for (let i = known; i < postDiagCount; i++) {
        if (!Object.hasOwn(compilationResult.diagnostics, i)) continue
        const w = compilationResult.diagnostics[i]
        console.warn(`[noisemaker] ${w.code}: ${w.message}`)
    }
    // Stage 1c: The program's one camera: its camera
    // statement, its scene's camera() node, or the default. Literal fields are
    // checked here; bound fields are evaluated each frame by the renderer.
    const camera = compileProgramCamera(compilationResult)

    // Stage 2: Expand logical graph into render passes
    const overrides = { shaderOverrides: ownProp(opts, 'shaderOverrides') }
    const expanded = multiple
        ? expandScenePlans(compilationResult, order, overrides)
        : expand(compilationResult, overrides)
    const { passes, errors: expandErrors, programs, textureSpecs, renderSurface, mediaSteps, elementKeys, stepStateKeys, sceneDraws } = expanded

    if (expandErrors?.length > 0) {
        throw {
            code: 'ERR_EXPANSION_FAILED',
            errors: expandErrors
        }
    }

    // Stage 2b: A scene volume() can only read a 64-cube atlas.
    const volumeProducers = findSceneVolumeProducers(sceneIR, passes)
    if (multiple) {
        if (sceneDraws.length !== scenes.length) throw new Error('Scene draw count does not match the compiled scenes')
        let lastPass = -1
        for (let index = 0; index < sceneDraws.length; index++) {
            const draw = sceneDraws[index]
            const { step, planIndex, ir } = scenes[index]
            if (draw.step !== step || draw.planIndex !== planIndex ||
                draw.passIndex <= lastPass || draw.passIndex >= passes.length) {
                throw new Error('Scene draw does not match its compiled step and pass boundary')
            }
            draw.ir = ir
            lastPass = draw.passIndex
            const drawProducers = findSceneVolumeProducers(ir, passes, draw.passIndex)
            for (let j = 0; j < drawProducers.length; j++) {
                appendOwnArrayItem(volumeProducers, drawProducers[j])
            }
        }
        sceneHistoryWriters(sceneDraws, passes)
    }
    const volumeSizeErrors = checkSceneVolumeAtlasSizes(volumeProducers)
    if (volumeSizeErrors.length > 0) {
        throw {
            code: 'ERR_VOLUME_ATLAS_SIZE',
            errors: volumeSizeErrors
        }
    }

    // Stage 3: Allocate resources (texture pooling)
    const allocations = allocateResources(passes)

    // Stage 4: Build execution graph
    const graph = {
        id: hashSource(source),
        source,
        passes,
        programs,
        allocations,
        textures: extractTextureSpecs(passes, opts, textureSpecs),
        renderSurface, // Which surface to present to screen (e.g., 'o0', 'o2')
        _isScene: multiple || sceneIR !== null,
        sceneIR,
        camera,
        // The same constraint the check above enforced, in the form the runtime
        // needs it: which volumeSize uniform scopes are pinned, and to what.
        sceneVolumeAtlasScopes: collectSceneVolumeAtlasScopes(volumeProducers),
        mediaSteps, // Per-step external texture bindings (e.g. imageTex_step_0)
        // 'p3' when the program's gamut directive lets its colors leave sRGB.
        gamut: compilationResult.gamut ?? null,
        // '1', '1.0', or '1.0.353' when the program declares a 1.x shaders pragma.
        shaders: compilationResult.shaders ?? null,
        compiledAt: Date.now()
    }
    // The state keys of the elements with an `_id:` (CanvasRenderer.keyOf());
    // a program without one carries none.
    if (Object.keys(elementKeys).length > 0) graph.elementKeys = elementKeys
    // Each element's own state by step index, keyed or by position, for a
    // host that names an element and moves its state (CanvasRenderer.stateKeysOf()).
    graph.stepStateKeys = stepStateKeys

    if (multiple) {
        // Use the same pass analysis as the renderer, without opening a GPU frame.
        const probe = new Pipeline(graph, null)
        probe.width = ownProp(opts, 'width') || 800
        probe.height = ownProp(opts, 'height') || 600
        if (probe.analyzeSimulation().stepPasses.size) {
            throw new Error('Multiple scenes cannot run with simulation state')
        }
        graph.sceneDraws = sceneDraws
    }

    return graph
}

/**
 * Create a complete runtime from DSL source
 * @param {string} source - DSL source code
 * @param {object} options - Runtime options { canvas, width, height, preferWebGPU }
 * @returns {Promise<Pipeline>} Initialized pipeline ready to render
 */
export async function createRuntime(source, options = {}) {
    const opts = normalizeOptions(options)
    // Callers that have already compiled the source — CanvasRenderer.compile()
    // builds a graph to detect scene programs — pass it in rather than paying
    // for a second parse, validate, expand and allocation pass on every edit.
    const graph = ownRecord(opts, 'graph') ?? compileGraph(source, opts)
    const pipeline = await createPipeline(graph, opts)
    return pipeline
}

/**
 * Slice size of the vol0..vol7 global atlases.
 *
 * Hardwired in three places that must agree: `volumeSliceSize` in pipeline.js
 * createSurfaces (which allocates them 64 x 4096), VOLUME_ATLAS_SIZE in
 * volume-renderer.js (which binds u_volumeSize), and the `y + z * u_volumeSize`
 * decode in volume-shaders.js.
 */
const VOLUME_ATLAS_SIZE = 64

/**
 * Correlate each surface a scene volume() marches with the pass that produces
 * its atlas.
 *
 * write3d into a volN global is a plain 2D blit (expander.js
 * `_write3d_vol_blit`), so the size the atlas was actually written at lives on
 * the pass feeding that blit, not on the blit itself. The producer is reached
 * by correlating the blit's source texture back to the pass that writes it; the
 * chain's resolved volumeSize rides on that pass's uniforms (the expander
 * propagates it through `pipelineUniforms`).
 *
 * Only the surfaces a volume() node actually marches are constrained; render3d
 * reads the same globals with its own u_volumeSize and is fine.
 *
 * Both the compile-time check and the runtime guard (pipeline.js
 * `sceneVolumeAtlasConstraint`) are built from this one correlation.
 * @param {object|null} sceneIR - Scene IR, or null for a non-scene program
 * @param {Array} passes - Expanded render passes
 * @param {number} [drawStart] - Pass boundary of this scene in an ordered sequence
 * @returns {Array<{surface: string, producer: object}>} One entry per marched surface with a producer
 */
function findSceneVolumeProducers(sceneIR, passes, drawStart) {
    const nodeCount = safeArrayLength(sceneIR?.nodes)
    const passCount = safeArrayLength(passes)
    if (nodeCount < 0 || passCount < 0) return []

    const marched = new Set()
    for (let i = 0; i < nodeCount; i++) {
        if (!Object.hasOwn(sceneIR.nodes, i)) continue
        const node = sceneIR.nodes[i]
        if (node && typeof node === 'object' && node.type === 'volume' && node.surface) SET_ADD.call(marched, node.surface)
    }
    if (marched.size === 0) return []

    let firstSceneIdx = drawStart
    if (firstSceneIdx === undefined || firstSceneIdx === null) {
        firstSceneIdx = -1
        for (let i = 0; i < passCount; i++) {
            if (!Object.hasOwn(passes, i)) continue
            const pass = passes[i]
            if (!pass || typeof pass !== 'object' || !isRecord(pass.inputs)) continue
            const inKeys = Object.keys(pass.inputs)
            for (let k = 0; k < inKeys.length; k++) {
                if (pass.inputs[inKeys[k]] === SCENE_COLOR_TEXTURE) {
                    firstSceneIdx = i
                    break
                }
            }
            if (firstSceneIdx >= 0) break
        }
    }
    const sceneStart = firstSceneIdx < 0 ? passCount : firstSceneIdx

    // Texture id -> the latest pass that produced it up to this point in pass
    // order, so each write3d blit resolves to its active producer pass carrying
    // the chain's resolved volumeSize.
    const producerOf = new Map()
    const beforeScene = new Map()
    const lastInFrame = new Map()
    for (let i = 0; i < passCount; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        if (!pass || typeof pass !== 'object') continue
        const writtenIds = []
        if (isRecord(pass.outputs)) {
            const keys = Object.keys(pass.outputs)
            for (let k = 0; k < keys.length; k++) appendOwnArrayItem(writtenIds, pass.outputs[keys[k]])
        }
        if (isRecord(pass.storageTextures)) {
            const keys = Object.keys(pass.storageTextures)
            for (let k = 0; k < keys.length; k++) appendOwnArrayItem(writtenIds, pass.storageTextures[keys[k]])
        }
        // A copy keeps the producer that owned its source at this point in the frame.
        const producer = pass.program === 'blit' && typeof pass.inputs?.src === 'string'
            ? MAP_GET.call(producerOf, pass.inputs.src)
            : pass
        for (let j = 0; j < writtenIds.length; j++) {
            const texId = writtenIds[j]
            if (typeof texId !== 'string') continue
            MAP_SET.call(producerOf, texId, producer)
            if (texId.startsWith('global_')) {
                const surface = texId.slice('global_'.length)
                if (SET_HAS.call(marched, surface) && producer) {
                    if (i < sceneStart) MAP_SET.call(beforeScene, surface, producer)
                    MAP_SET.call(lastInFrame, surface, producer)
                }
            }
        }
    }

    const marchedList = []
    SET_FOR_EACH.call(marched, (surface) => appendOwnArrayItem(marchedList, surface))
    const sortedSurfaces = sortStrings(marchedList)
    const found = []
    for (let i = 0; i < sortedSurfaces.length; i++) {
        const surface = sortedSurfaces[i]
        const producer = MAP_GET.call(beforeScene, surface) ?? MAP_GET.call(lastInFrame, surface)
        if (!producer) continue
        appendOwnArrayItem(found, { surface, producer })
    }
    return found
}

/**
 * Reject a scene volume() whose atlas is produced at a size it cannot decode.
 *
 * A producer chain at, say, volumeSize x32 emits a 32 x 1024 atlas that the
 * write3d blit STRETCHES into the 64 x 4096 global. The marcher then decodes it
 * at the 64-slice stride and reads slices straddling the stretched boundaries —
 * a sheared volume that still renders something plausible and signals nothing.
 * Measured: 75% duplicate rows, IoU 0.935.
 *
 * Both halves are known here, so it is a compile error rather than a surprise.
 * The runtime half of the same constraint is enforced from the pinned scopes
 * this compile records on the graph (`sceneVolumeAtlasScopes`), because the UI
 * paths patch pass uniforms in place and never re-enter this function.
 * @param {Array<{surface: string, producer: object}>} volumeProducers - From findSceneVolumeProducers
 * @returns {Array<{message: string, surface: string, volumeSize: number}>} One entry per offending surface
 */
function checkSceneVolumeAtlasSizes(volumeProducers) {
    const errors = []
    for (let i = 0; i < volumeProducers.length; i++) {
        const { surface, producer } = volumeProducers[i]
        const volumeSize = producer.uniforms?.volumeSize
        // A producer that declares no volumeSize is not making a claim about
        // the atlas layout, so there is nothing to contradict.
        if (typeof volumeSize !== 'number') continue
        if (volumeSize === VOLUME_ATLAS_SIZE) continue

        appendOwnArrayItem(errors, {
            surface,
            volumeSize,
            message:
                `volume(${surface}) marches a ${VOLUME_ATLAS_SIZE}-cube atlas, but ${surface} is ` +
                `written by a chain at volumeSize x${volumeSize}. The write3d blit would stretch ` +
                `${volumeSize}x${volumeSize * volumeSize} into ${VOLUME_ATLAS_SIZE}x` +
                `${VOLUME_ATLAS_SIZE * VOLUME_ATLAS_SIZE} and the marcher would decode the result ` +
                `at the wrong slice stride. Set volumeSize: x${VOLUME_ATLAS_SIZE} on the chain ` +
                `writing ${surface}.`
        })
    }
    return errors
}

/**
 * The volumeSize uniform scopes pinned by a scene volume(), for the runtime
 * guard. Keys are the uniform name a UI update writes for that chain — the
 * chain-scoped variant (`volumeSize_chain_0`) when the producer's atlas is
 * param-sized, which is every effect that builds one, and the bare
 * `volumeSize` otherwise. Each carries the surface it feeds and the only size
 * that surface can be marched at, so the runtime needs neither this module nor
 * a second copy of the atlas constant.
 *
 * Empty for a non-scene program, a scene with no volume() node, a scene whose
 * volume() reads a surface nothing writes, and a producer that declares no
 * volumeSize — the same "not making a claim about the atlas layout" rule the
 * compile-time check applies, and nothing there can be dragged anyway.
 * @param {Array<{surface: string, producer: object}>} volumeProducers - From findSceneVolumeProducers
 * @returns {Object<string, {surface: string, size: number}>} Scope name -> constraint
 */
function collectSceneVolumeAtlasScopes(volumeProducers) {
    const scopes = {}
    for (let i = 0; i < volumeProducers.length; i++) {
        const { surface, producer } = volumeProducers[i]
        if (typeof producer.uniforms?.volumeSize !== 'number') continue
        const scopeName = producer.scopedParams?.volumeSize || 'volumeSize'
        defineOwnIndex(scopes, scopeName, { surface, size: VOLUME_ATLAS_SIZE })
    }
    return scopes
}

/**
 * Extract texture specifications from passes
 * @param {Array} passes - Render passes
 * @param {object} options - Runtime options with width/height
 * @param {object} textureSpecs - Effect-defined texture specs from expander
 */
function extractTextureSpecs(passes, options, textureSpecs = {}) {
    const textures = new Map()

    // First, add all effect-defined texture specs (including global_ textures)
    // This ensures custom dimensions are available for pipeline surface creation
    if (isRecord(textureSpecs)) {
        const specKeys = Object.keys(textureSpecs)
        for (let i = 0; i < specKeys.length; i++) {
            const texId = specKeys[i]
            const effectSpec = textureSpecs[texId]
            const spec = {
                // Preserve original dimension specs - use 'screen' as default for dynamic resizing
                width: ownProp(effectSpec, 'width') || 'screen',
                height: ownProp(effectSpec, 'height') || 'screen',
                format: ownProp(effectSpec, 'format') || 'rgba16f',
                // copyDst is required so the chain-handoff path can target this texture
                // via copyTextureToTexture, and so updateTextureFromSource /
                // copyExternalImageToTexture can write into it without Dawn rejecting
                // with "Destination texture needs to have CopyDst usage".
                usage: ownProp(effectSpec, 'usage') || ['render', 'sample', 'copySrc', 'copyDst']
            }
            // Handle 3D textures
            if (ownProp(effectSpec, 'is3D')) {
                spec.depth = ownProp(effectSpec, 'depth') || ownProp(effectSpec, 'width') || 64
                spec.is3D = true
                spec.usage = ['storage', 'sample', 'copySrc', 'copyDst']
                // Definition-level filtering policy for 3D textures ('nearest' or
                // 'linear'). The backends read this when creating the 3D texture
                // and when selecting the sampling mode.
                const filter = ownProp(effectSpec, 'filter')
                if (filter) {
                    spec.filter = filter
                }
            } else {
                // 2D-only allocation policies. `mipmaps` allocates a full mip chain
                // that the pipeline regenerates after each frame that renders to the
                // texture. `persistent` preserves contents when the texture is
                // recreated at a new size (resize / parameter-driven recreation).
                const mipmaps = ownProp(effectSpec, 'mipmaps')
                if (mipmaps !== undefined) {
                    spec.mipmaps = mipmaps
                }
                const persistent = ownProp(effectSpec, 'persistent')
                if (persistent !== undefined) {
                    spec.persistent = persistent
                }
            }
            MAP_SET.call(textures, texId, spec)
        }
    }

    const passCount = safeArrayLength(passes)
    // Then collect output textures from passes that aren't already defined
    for (let i = 0; i < passCount; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        if (isRecord(pass?.outputs)) {
            const outKeys = Object.keys(pass.outputs)
            for (let k = 0; k < outKeys.length; k++) {
                const texId = pass.outputs[outKeys[k]]
                // Skip non-string ids, global_ textures (handled via surfaces), and already-defined textures
                if (typeof texId !== 'string' || texId.startsWith('global_')) continue
                if (MAP_HAS.call(textures, texId)) continue

                // Use 'screen' to enable dynamic resizing
                MAP_SET.call(textures, texId, {
                    width: 'screen',
                    height: 'screen',
                    format: 'rgba16f',
                    usage: ['render', 'sample', 'copySrc', 'copyDst']
                })
            }
        }
    }

    // A pass that writes only through storageTextures has no outputs, so
    // its targets that no effect declares (such as the node's own output
    // when the chain continues past it) are allocated here, with storage usage.
    for (let i = 0; i < passCount; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        if (!isRecord(pass?.storageTextures)) continue
        const stKeys = Object.keys(pass.storageTextures)
        for (let k = 0; k < stKeys.length; k++) {
            const texId = pass.storageTextures[stKeys[k]]
            if (typeof texId !== 'string' || texId.startsWith('global_')) continue
            const spec = MAP_GET.call(textures, texId)
            if (spec) {
                if (!arrayIncludes(spec.usage, 'storage')) {
                    const nextUsage = []
                    const uLen = safeArrayLength(spec.usage)
                    for (let u = 0; u < uLen; u++) {
                        if (Object.hasOwn(spec.usage, u)) appendOwnArrayItem(nextUsage, spec.usage[u])
                    }
                    appendOwnArrayItem(nextUsage, 'storage')
                    spec.usage = nextUsage
                }
                continue
            }
            MAP_SET.call(textures, texId, {
                width: 'screen',
                height: 'screen',
                format: 'rgba16f',
                usage: ['render', 'sample', 'storage', 'copySrc', 'copyDst']
            })
        }
    }

    return textures
}

/**
 * Simple hash function for source code
 */
function hashSource(source) {
    let hash = 0
    for (let i = 0; i < source.length; i++) {
        const char = source.charCodeAt(i)
        hash = ((hash << 5) - hash) + char
        hash = hash & hash // Convert to 32bit integer
    }
    return hash.toString(36)
}

/**
 * Safely convert an arbitrary value to a string without throwing on
 * null-prototype objects, Symbols, or throwing toString/valueOf hooks.
 */
function safeString(value, fallback = '[Unformattable error]') {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            const serialized = JSON.stringify(value)
            if (typeof serialized === 'string') return serialized
        } catch {
            // Fall through to fallback
        }
        return fallback
    }
}

function readErrorProp(obj, key) {
    if (!isRecord(obj)) {
        return undefined
    }
    try {
        return readObjectProperty(obj, key)
    } catch {
        return undefined
    }
}

// Snapshot own slots before formatting. A message getter can mutate the list,
// and an unreadable entry must not interrupt cleanup of a refused graph.
function readErrorItems(list) {
    const items = []
    const count = safeArrayLength(list)
    if (count < 0) return items
    for (let i = 0; i < count; i++) {
        try {
            if (Object.hasOwn(list, i)) appendOwnArrayItem(items, list[i])
        } catch {
            // Keep the remaining diagnostics available.
        }
    }
    return items
}

/**
 * Format a compilation error object as readable text.
 */
function formatError(err) {
    if (err === null || err === undefined || typeof err !== 'object') {
        return safeString(err)
    }
    const code = readErrorProp(err, 'code')
    const diagnostics = code === 'ERR_COMPILATION_FAILED' ? readErrorProp(err, 'diagnostics') : null
    if (code === 'ERR_COMPILATION_FAILED' && Array.isArray(diagnostics)) {
        const formatted = []
        const diagItems = readErrorItems(diagnostics)
        for (let i = 0; i < diagItems.length; i++) {
            const d = diagItems[i]
            if (!d || typeof d !== 'object' || readErrorProp(d, 'severity') !== 'error') continue
            const rawMsg = readErrorProp(d, 'message')
            let msg = rawMsg ? safeString(rawMsg) : 'Unknown error'
            const loc = readErrorProp(d, 'location')
            if (loc && typeof loc === 'object') {
                msg += ` (line ${safeString(readErrorProp(loc, 'line'))}, col ${safeString(readErrorProp(loc, 'column'))})`
            }
            appendOwnArrayItem(formatted, msg)
        }
        return joinOwnStrings(formatted, '; ') || 'Unknown compilation error'
    }
    const errors = (code === 'ERR_EXPANSION_FAILED' || code === 'ERR_VOLUME_ATLAS_SIZE')
        ? readErrorProp(err, 'errors')
        : null
    if ((code === 'ERR_EXPANSION_FAILED' || code === 'ERR_VOLUME_ATLAS_SIZE')
        && Array.isArray(errors)) {
        const formatted = []
        const errItems = readErrorItems(errors)
        for (let i = 0; i < errItems.length; i++) {
            const e = errItems[i]
            const rawMsg = e && typeof e === 'object' ? readErrorProp(e, 'message') : undefined
            appendOwnArrayItem(formatted, rawMsg ? safeString(rawMsg) : safeString(e))
        }
        return joinOwnStrings(formatted, '; ')
    }
    if (code === 'ERR_SHADER_COMPILE') {
        const detail = readErrorProp(err, 'detail')
        return detail ? safeString(detail) : 'Shader compile error'
    }
    const message = readErrorProp(err, 'message')
    if (message) return safeString(message)
    const detail = readErrorProp(err, 'detail')
    if (detail) return safeString(detail)
    try {
        const json = JSON.stringify(err)
        if (typeof json === 'string') return json
    } catch {
        // Fall through to safeString.
    }
    return safeString(err)
}

/**
 * Hot reload support - recompile and swap graph
 * @param {Pipeline} pipeline - Existing pipeline
 * @param {string} newSource - New DSL source
 * @param {object} [options] - Recompilation options
 * @param {object} [options.shaderOverrides] - Per-step shader overrides
 * @param {object} [options.graph] - Already-compiled graph for newSource
 * @returns {object} New graph (pipeline will update on next frame)
 */
export function recompile(pipeline, newSource, options = {}) {
    const opts = normalizeOptions(options)
    const newGraph = compileGraphFor(pipeline, newSource, opts)
    return newGraph && swapGraph(pipeline, newGraph) ? newGraph : null
}

/**
 * Compile `newSource` into a graph at the pipeline's size, without changing
 * the pipeline. A host can compile the graph's shaders with
 * `pipeline.compilePrograms(graph)` before `swapGraph()` makes it current.
 * @param {Pipeline} pipeline - Existing pipeline
 * @param {string} newSource - New DSL source
 * @param {object} [options] - Recompilation options
 * @param {object} [options.shaderOverrides] - Per-step shader overrides
 * @param {object} [options.graph] - Already-compiled graph for newSource
 * @returns {object|null} The graph, or null when the source does not compile
 */
export function compileGraphFor(pipeline, newSource, options = {}) {
    const opts = normalizeOptions(options)
    try {
        // Same handoff as createRuntime: CanvasRenderer.compile() has already
        // compiled this source to detect a scene program, and a live edit is
        // one keystroke, so re-parsing it here doubles the cost of every one.
        return ownRecord(opts, 'graph') ?? compileGraph(newSource, {
            width: ownProp(pipeline, 'width'),
            height: ownProp(pipeline, 'height'),
            shaderOverrides: ownProp(opts, 'shaderOverrides')
        })
    } catch (error) {
        console.error('Recompilation failed:', formatError(error))
        return null
    }
}

/**
 * Make `newGraph` the pipeline's graph, and rebuild the surfaces, textures and
 * effect state it needs.
 * @param {Pipeline} pipeline - Existing pipeline
 * @param {object} newGraph - A graph from compileGraphFor()
 * @returns {boolean} False when the pipeline could not take the graph
 */
export function swapGraph(pipeline, newGraph) {
    if (!isRecord(pipeline)) {
        return false
    }
    pipeline.swapRefusal = null
    if (!isRecord(newGraph)) {
        return false
    }
    const callOptional = (target, name, args) => {
        const fn = readObjectProperty(target, name)
        if (typeof fn === 'function') return Reflect.apply(fn, target, args)
        return undefined
    }
    try {
        // The candidate's effects run their onInit before anything changes, so
        // one that throws refuses the candidate and leaves the accepted graph
        // running as it was. The refusal is kept for the caller: the program
        // is refused, which no new pipeline would change.
        callOptional(pipeline, 'runPendingLifecycleInits', [newGraph])
    } catch (error) {
        console.error('Recompilation failed:', formatError(error))
        pipeline.swapRefusal = error
        // Programs may have been compiled before the candidate ran its hooks.
        try {
            callOptional(pipeline, 'pruneUnreferencedPrograms', [readObjectProperty(pipeline, 'graph')])
        } catch (cleanupError) {
            console.error('Recompilation cleanup failed:', formatError(cleanupError))
        }
        return false
    }

    // Snapshot what the current graph owns before anything is rebuilt. After
    // the swap succeeds, resources inside this set that the new graph does not
    // also own are destroyed; a refused swap gives them back untouched.
    const collectIds = readObjectProperty(pipeline, 'collectGraphTextureIds')
    const previousTextureIds = typeof collectIds === 'function'
        ? Reflect.apply(collectIds, pipeline, [])
        : null
    const previousGraph = readObjectProperty(pipeline, 'graph')
    const previousStepStateKeys = readObjectProperty(pipeline, 'previousStepStateKeys')
    const backend = readObjectProperty(pipeline, 'backend')
    const backendTextures = readObjectProperty(backend, 'textures')
    const hasBackendTexturesMap = isNativeMap(backendTextures)
    const textureIdsBefore = hasBackendTexturesMap ? new Set() : null
    if (textureIdsBefore) {
        MAP_FOR_EACH.call(backendTextures, (_record, id) => SET_ADD.call(textureIdsBefore, id))
    }

    // While the candidate rebuilds, the accepted graph's textures must not
    // die: a refusal has to hand back the accepted handles and their contents,
    // not freshly allocated empty stand-ins. Patch the backend's texture
    // destruction so a destroy of an accepted id parks the record and its
    // framebuffers aside instead. The parked keys never contain the original
    // id, so the destroy-time MRT scan cannot reach them.
    const origDestroyTextureFn = readObjectProperty(backend, 'destroyTexture')
    const parked = hasBackendTexturesMap && isNativeSet(previousTextureIds) && typeof origDestroyTextureFn === 'function'
        ? new Map()
        : null
    const rawFbos = parked ? readObjectProperty(backend, 'fbos') : null
    const fbos = isNativeMap(rawFbos) ? rawFbos : null
    const rawMrtAttachments = parked ? readObjectProperty(backend, 'mrtAttachments') : null
    const mrtAttachments = isNativeMap(rawMrtAttachments) ? rawMrtAttachments : null
    const hasOwnDestroyTexture = parked ? Object.hasOwn(backend, 'destroyTexture') : false
    const ownDestroyTextureDesc = hasOwnDestroyTexture
        ? Object.getOwnPropertyDescriptor(backend, 'destroyTexture')
        : null
    const origDestroyTexture = parked ? origDestroyTextureFn : null
    const realDestroyTexture = parked
        ? (texId) => Reflect.apply(origDestroyTexture, backend, [texId])
        : null
    let parkingDestroyTexture = null
    const restoreDestroyTexture = () => {
        if (!parked || !parkingDestroyTexture) return
        if (readObjectProperty(backend, 'destroyTexture') !== parkingDestroyTexture) return
        if (hasOwnDestroyTexture && ownDestroyTextureDesc) {
            Object.defineProperty(backend, 'destroyTexture', Object.assign(Object.create(null), ownDestroyTextureDesc))
        } else {
            delete backend.destroyTexture
        }
    }
    const matchesMrtFbo = (fboId, texId) => {
        const mrtCheck = readObjectProperty(backend, 'mrtAttachesTexture')
        if (typeof mrtCheck === 'function') {
            return Reflect.apply(mrtCheck, backend, [fboId, texId])
        }
        if (!texId || fboId === texId || !fboId.startsWith('mrt_')) return false
        const suffix = fboId.slice(4)
        let start = 0
        while (start <= suffix.length - texId.length) {
            const idx = suffix.indexOf(texId, start)
            if (idx === -1) return false
            const beforeOk = idx === 0 || suffix[idx - 1] === '_'
            const afterIdx = idx + texId.length
            const afterOk = afterIdx === suffix.length || suffix[afterIdx] === '_'
            if (beforeOk && afterOk) return true
            start = idx + 1
        }
        return false
    }
    let parkSeq = 0
    const nextParkKey = () => {
        // Textures and framebuffers share the backend's destroy-by-id path.
        let key
        const newGraphTextures = ownProp(newGraph, 'textures')
        const hasNewGraphTexturesMap = isNativeMap(newGraphTextures)
        do {
            key = `__swapped_out_${parkSeq++}`
        } while (MAP_HAS.call(backendTextures, key) || (fbos && MAP_HAS.call(fbos, key)) ||
            (hasNewGraphTexturesMap && MAP_HAS.call(newGraphTextures, key)))
        return key
    }
    const parkedMrtAttachments = parked ? new Map() : null
    if (parked) {
        parkingDestroyTexture = (texId) => {
            if (!SET_HAS.call(previousTextureIds, texId) || MAP_HAS.call(parked, texId)) {
                return realDestroyTexture(texId)
            }
            const record = MAP_GET.call(backendTextures, texId)
            if (!record) return realDestroyTexture(texId)
            const textureKey = nextParkKey()
            const fboKeys = new Map()
            if (fbos) {
                if (MAP_HAS.call(fbos, texId)) MAP_SET.call(fboKeys, texId, nextParkKey())
                const fboKeySnapshot = []
                MAP_FOR_EACH.call(fbos, (_val, fboId) => appendOwnArrayItem(fboKeySnapshot, fboId))
                for (let i = 0; i < fboKeySnapshot.length; i++) {
                    const fboId = fboKeySnapshot[i]
                    if (fboId !== texId && matchesMrtFbo(fboId, texId)) {
                        MAP_SET.call(fboKeys, fboId, nextParkKey())
                    }
                }
                const fboEntries = []
                MAP_FOR_EACH.call(fboKeys, (parkedKey, originalKey) => appendOwnArrayItem(fboEntries, [originalKey, parkedKey]))
                for (let i = 0; i < fboEntries.length; i++) {
                    const originalKey = fboEntries[i][0]
                    const parkedKey = fboEntries[i][1]
                    MAP_SET.call(fbos, parkedKey, MAP_GET.call(fbos, originalKey))
                    MAP_DELETE.call(fbos, originalKey)
                    if (mrtAttachments && MAP_HAS.call(mrtAttachments, originalKey)) {
                        MAP_SET.call(parkedMrtAttachments, originalKey, MAP_GET.call(mrtAttachments, originalKey))
                        MAP_DELETE.call(mrtAttachments, originalKey)
                    }
                }
            }
            MAP_SET.call(backendTextures, textureKey, record)
            MAP_DELETE.call(backendTextures, texId)
            MAP_SET.call(parked, texId, { record, textureKey, fboKeys })
        }
        backend.destroyTexture = parkingDestroyTexture
    }
    const restoreParked = () => {
        if (!parked) return
        const parkedSnapshot = []
        MAP_FOR_EACH.call(parked, (entry, texId) => appendOwnArrayItem(parkedSnapshot, [texId, entry]))
        for (let i = 0; i < parkedSnapshot.length; i++) {
            const texId = parkedSnapshot[i][0]
            const entry = parkedSnapshot[i][1]
            const current = MAP_GET.call(backendTextures, texId)
            if (current && current !== entry.record) {
                // The candidate replaced the accepted texture: destroy its
                // replacement (and its framebuffers) before handing back.
                realDestroyTexture(texId)
            }
            const fboEntries = []
            MAP_FOR_EACH.call(entry.fboKeys, (parkedKey, originalKey) => appendOwnArrayItem(fboEntries, [originalKey, parkedKey]))
            if (fbos) {
                for (let j = 0; j < fboEntries.length; j++) {
                    const originalKey = fboEntries[j][0]
                    const parkedKey = fboEntries[j][1]
                    const fbo = MAP_GET.call(fbos, parkedKey)
                    const currentFbo = MAP_GET.call(fbos, originalKey)
                    if (fbo !== undefined && currentFbo !== undefined && currentFbo !== fbo) {
                        realDestroyTexture(originalKey)
                    }
                }
            }
            MAP_SET.call(backendTextures, texId, entry.record)
            MAP_DELETE.call(backendTextures, entry.textureKey)
            for (let j = 0; j < fboEntries.length; j++) {
                const originalKey = fboEntries[j][0]
                const parkedKey = fboEntries[j][1]
                const fbo = MAP_GET.call(fbos, parkedKey)
                MAP_DELETE.call(fbos, parkedKey)
                if (fbo !== undefined) MAP_SET.call(fbos, originalKey, fbo)
                if (mrtAttachments && MAP_HAS.call(parkedMrtAttachments, originalKey)) {
                    MAP_SET.call(mrtAttachments, originalKey, MAP_GET.call(parkedMrtAttachments, originalKey))
                    MAP_DELETE.call(parkedMrtAttachments, originalKey)
                }
            }
            MAP_DELETE.call(parked, texId)
        }
        MAP_CLEAR.call(parkedMrtAttachments)
        MAP_CLEAR.call(parked)
    }
    const destroyParked = ({ tolerateErrors = false } = {}) => {
        if (!parked || parked.size === 0) return
        const destroyedRecords = new Set()
        const parkedKeys = new Set()
        const parkedEntries = []
        MAP_FOR_EACH.call(parked, entry => {
            SET_ADD.call(parkedKeys, entry.textureKey)
            appendOwnArrayItem(parkedEntries, entry)
        })
        for (let i = 0; i < parkedEntries.length; i++) {
            const entry = parkedEntries[i]
            // A pooled alias may keep the parked record alive under another
            // id; only retire storage nothing live references any more, and
            // destroy each shared physical record at most once. The scan skips
            // the parked keys themselves.
            let live = false
            MAP_FOR_EACH.call(backendTextures, (other, otherKey) => {
                if (!live && other === entry.record && !SET_HAS.call(parkedKeys, otherKey)) {
                    live = true
                }
            })
            if (live || SET_HAS.call(destroyedRecords, entry.record)) {
                MAP_DELETE.call(backendTextures, entry.textureKey)
            } else {
                SET_ADD.call(destroyedRecords, entry.record)
                try {
                    realDestroyTexture(entry.textureKey)
                } catch (destroyError) {
                    MAP_DELETE.call(backendTextures, entry.textureKey)
                    if (!tolerateErrors) throw destroyError
                }
            }
            const fboParkedKeys = []
            MAP_FOR_EACH.call(entry.fboKeys, parkedKey => appendOwnArrayItem(fboParkedKeys, parkedKey))
            for (let j = 0; j < fboParkedKeys.length; j++) {
                const parkedKey = fboParkedKeys[j]
                try {
                    realDestroyTexture(parkedKey)
                } catch (destroyError) {
                    if (fbos) MAP_DELETE.call(fbos, parkedKey)
                    if (!tolerateErrors) throw destroyError
                }
            }
        }
        MAP_CLEAR.call(parkedMrtAttachments)
        MAP_CLEAR.call(parked)
    }

    try {
        // Swap graph on pipeline. The scene volume() constraint the runtime
        // guard enforces is read off the graph, so the guard's warn-once memo
        // belongs to the graph being replaced: kept, it would silence every
        // later refusal of a value already refused under the old program.
        // The replaced graph's per-step state stays readable for one compile:
        // an element that gains an `_id:` takes its state from there.
        pipeline.previousStepStateKeys = ownProp(previousGraph, 'stepStateKeys') ?? null
        pipeline.graph = newGraph
        callOptional(pipeline, 'resetSceneVolumeAtlasWarnings', [])

        // Recreate global surfaces and textures to reflect new graph requirements
        pipeline.createSurfaces()

        // Recreate textures with default uniforms from passes
        // This ensures parameter-based texture sizing (e.g., stateSize) works correctly
        const defaultUniforms = pipeline.collectDefaultUniforms()
        pipeline.recreateTextures(defaultUniforms)

        // Re-render CPU-generated overlay textures (asyncInit effects such as
        // filter/fibers, filter/scratches, filter/strayHair). recreateTextures
        // just allocated their overlay textures empty, and initAsyncEffects
        // otherwise only runs from resize() — so a hot-recompiled program
        // containing an asyncInit effect rendered a blank overlay (the effect
        // silently passed its input through unchanged).
        // A stub pipeline in tests may implement initAsyncEffects without the
        // production lifecycle hooks; skip them instead of failing recompile.
        // onInit runs before a node's first asyncInit, as on a first init.
        callOptional(pipeline, 'initLifecycleEffects', [])
        pipeline.initAsyncEffects()

        // The candidate phase is over: accepted resources stop being parked,
        // then the swap's own reclamation runs.
        restoreDestroyTexture()

        // Release programs no pass of the new graph renders with.
        callOptional(pipeline, 'pruneUnreferencedPrograms', [newGraph])
        // The parked records are dead on a successful swap; retire them, then
        // reclaim anything else the swapped-out graph owned that the new graph
        // does not (stale dynamic surfaces above all).
        destroyParked()
        callOptional(pipeline, 'pruneReplacedResources', [previousTextureIds])

        return true
    } catch (error) {
        // A refused swap leaves the previously accepted graph installed: the
        // candidate must not become current on failure.
        pipeline.graph = previousGraph
        pipeline.previousStepStateKeys = previousStepStateKeys
        restoreDestroyTexture()
        // Phase 1 is deterministic resource work only: hand the accepted
        // records back, re-seat anything the candidate already reshaped, and
        // reclaim what the candidate allocated. No effect hook runs here, so
        // a repeatable late hook failure cannot abort the cleanup.
        try {
            restoreParked()
            pipeline.createSurfaces()
            pipeline.recreateTextures(pipeline.collectDefaultUniforms())
            let addedTextureIds = null
            if (hasBackendTexturesMap && textureIdsBefore) {
                addedTextureIds = new Set()
                MAP_FOR_EACH.call(backendTextures, (_rec, id) => {
                    if (!SET_HAS.call(textureIdsBefore, id)) SET_ADD.call(addedTextureIds, id)
                })
            }
            callOptional(pipeline, 'pruneReplacedResources', [
                addedTextureIds && addedTextureIds.size > 0 ? addedTextureIds : null,
            ])
            callOptional(pipeline, 'pruneUnreferencedPrograms', [previousGraph])
        } catch (rollbackError) {
            console.error('Recompilation rollback failed:', formatError(rollbackError))
        }
        // Phase 2 re-runs the effect hooks for the restored graph. They run
        // after the cleanup and in their own guard: a hook failure reports but
        // never undoes the restored resources.
        try {
            // Restore the accepted managed set before async init can fail again,
            // matching the lifecycle-before-async order of the forward swap.
            callOptional(pipeline, 'initLifecycleEffects', [])
            callOptional(pipeline, 'initAsyncEffects', [])
        } catch (hookError) {
            console.error('Recompilation rollback hooks failed:', formatError(hookError))
        }
        console.error('Recompilation failed:', formatError(error))
        return false
    } finally {
        restoreDestroyTexture()
        // A success-path return leaves nothing parked; a failure that died
        // before the restore leaves the parked keys unreachable by the graph,
        // so release any remaining parked GPU handles rather than leaking them.
        if (parked && parked.size > 0) {
            destroyParked({ tolerateErrors: true })
        }
    }
}
