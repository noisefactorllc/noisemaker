/**
 * CanvasRenderer - Reusable shader rendering pipeline manager
 *
 * Handles the rendering loop, pipeline lifecycle, lazy effect loading,
 * and all rendering-related state. Designed to be vendored and embedded
 * independently of the demo UI.
 *
 * @example
 * const renderer = new CanvasRenderer({
 *     canvas: document.getElementById('canvas'),
 *     width: 1024,
 *     height: 1024,
 *     basePath: '../../shaders',
 *     preferWebGPU: false
 * });
 *
 * await renderer.loadManifest();
 * await renderer.compile('search synth\nnoise().write(o0)\nrender(o0)');
 * renderer.start();
 */

import { ops, registerOp, withOpsMap } from '../lang/ops.js'
import { lex } from '../lang/lexer.js'
import { parse } from '../lang/parser.js'
import { unparse } from '../lang/unparser.js'
import { setProgramSeed } from '../lang/seeding.js'
import { registerParamAliases } from '../lang/paramAliases.js'
import { registerEffectAlias } from '../lang/effectAliases.js'
import { getStarterOps, registerStarterOps, validate, withStarterOps } from '../lang/validator.js'
import { listSteps } from '../lang/transform.js'
import { createRuntime, compileGraph, compileGraphFor, swapGraph } from '../runtime/compiler.js'
import { assertCubemapSupported, graphPrograms, isRuntimeIntegerFunction } from '../runtime/pipeline.js'
import { createPointView } from './point-view.js'
import { packLoadedMesh } from '../geometry/geometry.js'
import { createGaussianEditor, createGaussianView, gaussianEdit } from './gaussian-editor.js'
import { WebGPUBackend } from '../runtime/backends/webgpu.js'
import { resolveSoftwareRendering } from './software-rendering.js'
import { getAllEffects, registerEffect, getEffect, unregisterEffect, withEffectsMap } from '../runtime/registry.js'
import { Effect } from '../runtime/effect.js'
import globalEnums, { createIsolatedEnumStore, mergeIntoEnums, mergeIntoIsolatedEnumStore, withEnumsStore } from '../lang/enums.js'
import { DISCRETE_INT_LIMIT, coerceDiscreteInt } from '../lang/discrete-int.js'
import { stdEnums } from '../lang/std_enums.js'
import { MidiState, AudioState, MidiInputManager, AudioInputManager, ExternalInputManager } from '../runtime/external-input.js'
import { expandPalette } from '../runtime/palette-expansion.js'
import { SCENE_COLOR_TEXTURE } from '../rendering/scene-compiler.js'
import { evaluateSignal, isSceneSignal } from '../scene/signals.js'
import { collectCameraBindings } from '../scene/bindings.js'
import { ProgramCamera, CAMERA_FIELDS, programCameraState, validateProgramCamera,
    commitProgramCamera, programCameraWrites, clearProgramCameraWrites } from '../scene/camera-contract.js'
import { ViewContext } from './view-context.js'
import { normalizePortableDefinition } from '../portable/definition.js'
import { defaultCapabilityRegistry } from '../portable/capabilities.js'
import { abortPortableEffect, instantiatePortableEffect } from '../portable/instantiate.js'
import { loadPortablePackage } from '../portable/package.js'
import { sameDescriptor } from '../portable/descriptor.js'
import { resolvePackageIncludes, scanIncludeDirectives } from '../portable/includes.js'
import { checkComposition, compareEngineVersion, compositionDigest, effectFileMap, isImageBytes } from '../portable/workspace.js'
import {
    createLegacyEdition,
    extractShadersPragma,
    registerLegacyEffectInEdition,
    registerLegacyManifestStarterOps,
    resolveShadersPragmaSource,
    withLegacyEdition,
} from '../runtime/shaders-pragma.js'
import '../portable/providers/index.js'

const PREVIEW_FRAME_MS = 1000 / 60
const PREVIEW_MAX_RETRY_WINDOWS = 240

let sceneModules = null
async function loadSceneModules() {
    if (!sceneModules) {
        const { 0: tree, 1: renderer, 2: clock, 3: bindings, 4: worldLight } = await Promise.all(ownItems([
            import('../scene/tree.js'),
            import('../rendering/scene-renderer.js'),
            import('../scene/clock.js'),
            import('../scene/bindings.js'),
            import('../rendering/world-light.js')
        ]))
        sceneModules = {
            SceneTree: tree.SceneTree,
            SceneRenderer: renderer.SceneRenderer,
            Clock: clock.Clock,
            collectBindings: bindings.collectBindings,
            evaluateBindings: bindings.evaluateBindings,
            keepBindingValues: bindings.keepBindingValues,
            measureLoop: worldLight.measureLoop
        }
    }
    return sceneModules
}

/**
 * What the meshes of a compiled scene fill during its loop, which decides where the probes of
 * world light stand. It is measured once, when a frame first asks, on a tree of its own. So what
 * a host writes into the live tree does not count, and midi() and audio() hold at their minimum.
 * @param {object} sceneIR
 * @param {Map<string, object>} meshes - Loaded ones
 * @returns {() => import('../rendering/world-grid.js').LoopBoxes}
 */
function loopBoxesOf(sceneIR, meshes) {
    let boxes = null
    return () => {
        if (boxes) return boxes
        const { SceneTree, collectBindings, evaluateBindings, measureLoop } = sceneModules
        const tree = SceneTree.fromIR(sceneIR, meshes)
        const bindings = collectBindings(tree)
        boxes = measureLoop(tree, time => {
            tree.signalPhase = time
            evaluateBindings(bindings, time)
            tree.updateWorldMatrices()
        })
        return boxes
    }
}
import { writeBoundVectorComponents, writeUniformAliases } from '../runtime/uniform-aliases.js'

const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_FOR_EACH = Set.prototype.forEach
const SET_HAS = Set.prototype.has
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const WEAK_MAP_DELETE = WeakMap.prototype.delete
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

// Re-export for convenience
export { MidiState, AudioState, MidiInputManager, AudioInputManager, ExternalInputManager }

/**
 * Check if a value represents an automation-controlled parameter
 * (oscillator, midi, audio) that should not be overwritten by UI values.
 */
function isAutomationControlled(value, seen = new Set()) {
    if (!value || typeof value !== 'object') return false
    // A vector with a bound component, such as vec3(0, osc(), 0).
    if (Array.isArray(value)) {
        if (seen.has(value)) return false
        seen.add(value)
        try {
            const count = value.length
            for (let i = 0; i < count; i++) {
                if (!Object.hasOwn(value, i)) continue
                if (isAutomationControlled(value[i], seen)) return true
            }
            return false
        } finally {
            seen.delete(value)
        }
    }
    if (Object.hasOwn(value, '_varRef') && value._varRef) return true
    const ownType = Object.hasOwn(value, 'type') ? value.type : undefined
    const ast = ownType ? undefined : ownProp(value, '_ast')
    const type = ownType || ownProp(ast, 'type')
    return type === 'Oscillator' || type === 'Midi' || type === 'Audio'
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(array) {
    if (!Array.isArray(array)) return -1
    const length = array.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, {
        __proto__: null,
        value,
        enumerable: true,
        writable: true,
        configurable: true
    })
}

function effectEntries(effects) {
    // The registry also accepts iterable Map-compatible stores.
    try {
        return Map.prototype.entries.call(effects)
    } catch {
        return effects
    }
}

function copyEffectsInto(target, effects) {
    try {
        MAP_FOR_EACH.call(effects, (value, key) => {
            MAP_SET.call(target, key, value)
        })
        return
    } catch {
        // The registry also accepts iterable Map-compatible stores.
    }
    for (const entry of effects) {
        if (!entry || typeof entry !== 'object') continue
        MAP_SET.call(target, entry[0], entry[1])
    }
}

function* ownItems(items) {
    if (!Array.isArray(items)) {
        yield* items
        return
    }
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) yield items[i]
    }
}

function removeOwnItem(items, index) {
    const length = safeArrayLength(items)
    for (let i = index + 1; i < length; i++) {
        if (Object.hasOwn(items, i)) {
            Object.defineProperty(items, i - 1, {
                __proto__: null,
                value: items[i], writable: true, enumerable: true, configurable: true
            })
        } else delete items[i - 1]
    }
    items.length = length - 1
}

function mapOwn(items, select) {
    const length = Math.max(0, safeArrayLength(items))
    const result = new Array(length)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) Object.defineProperty(result, i, {
            __proto__: null,
            value: select(items[i], i), enumerable: true, configurable: true, writable: true
        })
    }
    return result
}

function filterOwn(items, match) {
    const result = []
    for (const item of ownItems(items)) {
        if (match(item)) appendOwnArrayItem(result, item)
    }
    return result
}

function findOwn(items, match) {
    for (const item of ownItems(items)) {
        if (match(item)) return item
    }
    return undefined
}

function someOwn(items, match) {
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i) && match(items[i], i)) return true
    }
    return false
}

function arrayIncludes(items, target) {
    return someOwn(items, item => item === target)
}

function sortStrings(items) {
    for (let i = 1; i < items.length; i++) {
        const item = items[i]
        let pos = i
        while (pos > 0 && items[pos - 1] > item) {
            items[pos] = items[pos - 1]
            pos--
        }
        items[pos] = item
    }
    return items
}

function joinOwnStrings(items, separator) {
    let text = ''
    for (const item of ownItems(items)) {
        if (text) text += separator
        text += item
    }
    return text
}

function isLocaleCode(value) {
    return typeof value === 'string' && /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/.test(value)
}

function formatRecoveryError(err) {
    if (err && typeof err === 'object') {
        if (err.detail) return String(err.detail)
        if (err.message) return String(err.message)
        try {
            return JSON.stringify(err)
        } catch {
            return String(err)
        }
    }
    return String(err)
}

// Known 3D generator effects (self-initialize volumes)
const KNOWN_3D_GENERATORS = ['noise3d', 'cell3d', 'shape3d', 'fractal3d', 'flythrough3d', 'cellularAutomata3d', 'reactionDiffusion3d', 'heightmap3d']

// Known 3D processor effects (modify volumes, need inputTex3d)
const KNOWN_3D_PROCESSORS = ['flow3d', 'palette3d', 'blendMode3d', 'render3d', 'renderLit3d', 'renderCubemap3d', 'renderCubemapSurface', 'renderLandscape3d']

// How long a lost WebGL context waits for the browser's restore event before
// the renderer moves to a fresh canvas. A browser that restores does so well
// within this.
const CONTEXT_RESTORE_WAIT_MS = 3000
// After GPU process exits that it blames on a page, Chrome refuses the page new
// WebGL contexts for a while. Recovery asks again at this interval, up to the limit.
const CONTEXT_RETRY_MS = 1000
const CONTEXT_RECOVERY_LIMIT_MS = 120000

/**
 * Deep clone a parameter value
 * @param {*} value - Value to clone
 * @returns {*} Cloned value
 */
export function cloneParamValue(value) {
    if (!value || typeof value !== 'object') return value
    try {
        return structuredClone(value)
    } catch {
        // Host parameters may include handles or callbacks that cannot be copied.
        return value
    }
}

/**
 * Check if a name is a valid DSL identifier (can be used unquoted)
 * @param {string} name - Name to check
 * @returns {boolean}
 */
export function isValidIdentifier(name) {
    return typeof name === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)
}

/**
 * Check if a `search user` program can call `name()` as an effect. Keywords,
 * surface references (o1, s1, vol2, ...) and the calls that the parser turns
 * into other nodes (osc, midi, audio, read, read3d, from) cannot be called.
 * @param {string} name - Identifier to check
 * @returns {boolean}
 */
function parsesAsUserEffectCall(name) {
    let chain
    try {
        chain = parse(lex(`search user\n${name}()`)).plans?.[0]?.chain
    } catch {
        return false
    }
    return chain?.length === 1 && chain[0].type === 'Call' && chain[0].name === name
}

/**
 * Sanitize a name to be a valid identifier
 * @param {string} name - Name to sanitize
 * @returns {string|null} Sanitized name or null if not possible
 */
export function sanitizeEnumName(name) {
    if (typeof name !== 'string') {
        return null
    }
    // Convert spaces to camelCase: "Cell Scale" -> "CellScale"
    let result = name.replace(/\s+(.)/g, (_, c) => c.toUpperCase()).replace(/\s+/g, '')
    // Remove any invalid characters
    result = result.replace(/[^a-zA-Z0-9_]/g, '')
    // Check if result is a valid identifier
    if (!isValidIdentifier(result)) {
        return null
    }
    return result
}

function findPrimarySurfaceSpec(effect) {
    const instance = isRecord(effect) ? ownProp(effect, 'instance') : undefined
    const instanceGlobals = isRecord(instance) ? ownProp(instance, 'globals') : undefined
    const globals = instanceGlobals ?? (isRecord(effect) ? ownProp(effect, 'globals') : undefined)
    if (!isRecord(globals)) return null
    const tex = ownProp(globals, 'tex')
    if (isRecord(tex) && ownProp(tex, 'type') === 'surface') return { key: 'tex', spec: tex }
    for (const key of ownItems(Object.keys(globals))) {
        if (key === 'tex' || !Object.hasOwn(globals, key)) continue
        const spec = globals[key]
        if (isRecord(spec) && ownProp(spec, 'type') === 'surface') return { key, spec }
    }
    return null
}

/**
 * Return the name of an effect's primary surface input parameter, if any.
 * Prefers a legacy 'tex' surface parameter when present, otherwise the first
 * declared global with type 'surface'.
 * @param {object} effect - Effect wrapper or definition object
 * @returns {string|null}
 */
export function getPrimarySurfaceParam(effect) {
    return findPrimarySurfaceSpec(effect)?.key ?? null
}

/**
 * Check if effect has a surface input parameter (mixer-type or secondary-input effects)
 * @param {object} effect - Effect object
 * @returns {boolean}
 */
export function hasTexSurfaceParam(effect) {
    return getPrimarySurfaceParam(effect) !== null
}

function hasPassInput(passes, matches) {
    if (!Array.isArray(passes)) return false
    const count = passes.length
    for (let i = 0; i < count; i++) {
        const pass = ownProp(passes, i)
        const inputs = isRecord(pass) ? ownProp(pass, 'inputs') : undefined
        if (isRecord(inputs) && someOwn(Object.values(inputs), matches)) return true
    }
    return false
}

/**
 * Check if effect needs inputTex3d (3D consumer effects)
 * @param {object} effect - Effect object
 * @returns {boolean}
 */
export function needsInputTex3d(effect) {
    const instance = isRecord(effect) ? ownProp(effect, 'instance') : undefined
    return hasPassInput(isRecord(instance) ? ownProp(instance, 'passes') : undefined, value => value === 'inputTex3d')
}

/**
 * Check if effect is a 3D generator
 * @param {object} effect - Effect object
 * @returns {boolean}
 */
export function is3dGenerator(effect) {
    const instance = isRecord(effect) ? ownProp(effect, 'instance') : undefined
    if (!isRecord(instance)) return false
    const func = ownProp(instance, 'func')
    return Boolean(ownProp(instance, 'outputTex3d')) && arrayIncludes(KNOWN_3D_GENERATORS, func)
}

/**
 * Check if effect is a 3D processor
 * @param {object} effect - Effect object
 * @returns {boolean}
 */
export function is3dProcessor(effect) {
    const instance = isRecord(effect) ? ownProp(effect, 'instance') : undefined
    if (!isRecord(instance)) return false
    const func = ownProp(instance, 'func')
    return Boolean(ownProp(instance, 'outputTex3d')) && arrayIncludes(KNOWN_3D_PROCESSORS, func)
}

/**
 * Check if effect has a primary surface param that does NOT default to inputTex
 * (i.e., requires explicit surface binding, not pipeline chaining)
 * @param {object} effect - Effect object
 * @returns {boolean}
 */
export function hasExplicitTexParam(effect) {
    const match = findPrimarySurfaceSpec(effect)
    if (!match) return false
    return ownProp(match.spec, 'default') !== 'inputTex'
}

/**
 * Check if effect has volume and geometry type parameters
 * @param {object} effect - Effect object
 * @returns {{volParam: string|null, geoParam: string|null}} Parameter names or null
 */
export function getVolGeoParams(effect) {
    const instance = isRecord(effect) ? ownProp(effect, 'instance') : undefined
    const globals = isRecord(instance) ? ownProp(instance, 'globals') : undefined
    if (!isRecord(globals)) {
        return { volParam: null, geoParam: null }
    }
    let volParam = null
    let geoParam = null
    for (const { 0: key, 1: spec } of ownItems(Object.entries(globals))) {
        if (!isRecord(spec)) continue
        const specType = ownProp(spec, 'type')
        if (specType === 'volume' && !volParam) {
            volParam = key
        }
        if (specType === 'geometry' && !geoParam) {
            geoParam = key
        }
    }
    return { volParam, geoParam }
}

/**
 * Check if effect is a starter (doesn't need pipeline input)
 * @param {object} effect - Effect object
 * @returns {boolean}
 */
export function isStarterEffect(effect) {
    const instance = isRecord(effect) ? ownProp(effect, 'instance') : undefined
    if (!isRecord(instance)) return false
    const starter = ownProp(instance, 'starter')
    if (typeof starter === 'boolean') return starter

    const rawPasses = ownProp(instance, 'passes')
    const passes = Array.isArray(rawPasses) ? rawPasses : []
    if (passes.length === 0) return true

    const pipelineInputs = new Set(ownItems([
        'inputTex', 'inputColor', 'inputTex3d', 'inputGeo',
        'inputXyz', 'inputVel', 'inputRgba', 'src',
        'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7'
    ]))

    return !hasPassInput(passes, value => pipelineInputs.has(value))
}

/**
 * Text for any value, without throwing on a Symbol, a null-prototype object
 * or a throwing toString/valueOf.
 * @param {*} value
 * @returns {string}
 */
function formatValueSafely(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            const serialized = JSON.stringify(value)
            if (typeof serialized === 'string') return serialized
        } catch {
            // Fall through to the fixed text.
        }
        return '[unformattable value]'
    }
}

/**
 * The message of a caught value: its string `message` as is, even when empty,
 * otherwise the value itself as text. A thrown value need not be an Error.
 * @param {*} err
 * @returns {string}
 */
function formatThrownValue(err) {
    try {
        if (err !== null && (typeof err === 'object' || typeof err === 'function')) {
            const message = err.message
            if (typeof message === 'string') return message
        }
    } catch {
        // A throwing message getter: format the value itself.
    }
    return formatValueSafely(err)
}

/**
 * parseFloat for any value: NaN where parseFloat would throw (a Symbol, a
 * null-prototype object).
 * @param {*} value
 * @returns {number}
 */
function parseFloatSafely(value) {
    if (typeof value === 'number') return value
    if (typeof value === 'symbol') return NaN
    try {
        return parseFloat(value)
    } catch {
        return NaN
    }
}

function parseVectorComponents(value, length) {
    return Array.from({ __proto__: null, length }, (_, i) => Object.hasOwn(value, i) ? parseFloatSafely(value[i]) : 0)
}

/**
 * CanvasRenderer class - manages shader rendering pipeline
 */
export class CanvasRenderer {
    /**
     * Create a new CanvasRenderer
     * @param {object} options - Configuration options
     * @param {HTMLCanvasElement} options.canvas - Target canvas element
     * @param {HTMLElement} [options.canvasContainer] - Container element for canvas reset
     * @param {number} [options.width=1024] - Render resolution width; sizes an unsized canvas element
     * @param {number} [options.height=1024] - Render resolution height; sizes an unsized canvas element
     * @param {string} [options.basePath='../../shaders'] - Base path for shader assets
     * @param {boolean} [options.preferWebGPU=false] - Use WebGPU backend
     * @param {'srgb'|'display-p3'} [options.colorOutput='srgb'] - The canvas color space. 'display-p3'
     *   presents in Display P3 where the browser, the display and the backend support it, and falls
     *   back to 'srgb' otherwise. Read the space in use from colorOutput. On a Display P3 canvas,
     *   the present step preserves the sRGB appearance unless the program declares `gamut p3`.
     * @param {'standard'|'extended'} [options.toneMapping='standard'] - Request WebGPU HDR presentation
     *   on a Display P3 canvas for programs declaring `gamut p3`. Read the negotiated mode from toneMapping.
     * @param {string} [options.softwareRendering='off'] - Single-frame mode for a software rasterizer:
     *   'off' runs no detection; 'auto' turns the mode on when no GPU renders WebGL2; 'on' forces it.
     *   In the mode, WebGPU is unavailable, start() renders one frame without a loop, and
     *   stepFrame() advances one frame. See the softwareRendering getter.
     * @param {function(): boolean} [options.adaptivePreview] - Allow internal scaling during live playback.
     * @param {boolean} [options.useBundles=false] - Load effects from pre-built bundles
     * @param {string} [options.bundlePath='../../dist/effects'] - Base path for effect bundles
     * @param {function} [options.onFrame] - Callback after each frame (receives frameCount)
     * @param {function} [options.onFPS] - Callback when FPS updates (receives fps value)
     * @param {function} [options.onError] - Callback on render error
     * @param {function} [options.onLoadingStart] - Callback when loading starts
     * @param {function} [options.onLoadingProgress] - Callback for loading progress
     * @param {function} [options.onLoadingEnd] - Callback when loading ends
     * @param {function} [options.onContextLost] - Callback when WebGL context is lost
     * @param {function} [options.onContextRestored] - Callback when rendering is back after a lost WebGL context,
     *   restored by the browser or not: the renderer presents on a fresh canvas in the old canvas's place (read
     *   `canvas` afterwards). The pipeline is rebuilt unless the context was lost while the program drew its first
     *   frame.
     */
    constructor(options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        this._canvas = ownProp(opts, 'canvas')
        this._canvasContainer = ownProp(opts, 'canvasContainer') || null
        this._width = ownProp(opts, 'width') || 1024
        this._height = ownProp(opts, 'height') || 1024
        this._basePath = ownProp(opts, 'basePath') || '../../shaders'
        this._preferWebGPU = ownProp(opts, 'preferWebGPU') || false
        this._requestedColorOutput = ownProp(opts, 'colorOutput') ?? 'srgb'
        this._requestedToneMapping = ownProp(opts, 'toneMapping') === 'extended' ? 'extended' : 'standard'

        // Software rendering mode: single frames on a software rasterizer, WebGL2 only
        this._softwareRendering = resolveSoftwareRendering(ownProp(opts, 'softwareRendering'))
        if (this._softwareRendering.active && this._preferWebGPU) {
            console.warn('[CanvasRenderer] Software rendering is active, so WebGPU is unavailable; using WebGL2.')
            this._preferWebGPU = false
        }

        // Bundle loading mode
        this._useBundles = ownProp(opts, 'useBundles') || false
        this._bundlePath = ownProp(opts, 'bundlePath') || '../../dist/effects'

        // Isolated 1.x edition support for `shaders 1` / `1.0` / `1.0.353` pragmas.
        this._legacyShadersOrigin = ownProp(opts, 'legacyShadersOrigin') || null
        this._legacyShadersProvider = ownProp(opts, 'legacyShadersProvider') || null
        this._legacyEditions = new Map()

        // Isolated composition scope support (workspace v2 packages).
        this._compositionScopes = new WeakMap()
        this._currentScope = null

        // Callbacks
        const adaptivePreview = ownProp(opts, 'adaptivePreview')
        this._adaptivePreview = typeof adaptivePreview === 'function' ? adaptivePreview : null
        this._onFrame = ownProp(opts, 'onFrame') || null
        this._onFPS = ownProp(opts, 'onFPS') || null
        this._onError = ownProp(opts, 'onError') || null
        this._onLoadingStart = ownProp(opts, 'onLoadingStart') || null
        this._onLoadingProgress = ownProp(opts, 'onLoadingProgress') || null
        this._onLoadingEnd = ownProp(opts, 'onLoadingEnd') || null
        this._onContextLost = ownProp(opts, 'onContextLost') || null
        this._onContextRestored = ownProp(opts, 'onContextRestored') || null

        // Pipeline state
        this._pipeline = null
        this._currentDsl = ''
        this._acceptedDsl = null
        this._currentEffect = null
        this._uniformBindings = new Map()

        // Animation loop state
        this._animationFrameId = null
        this._loopDuration = 10
        this._lastFrameTime = performance.now()
        this._loopStartTime = performance.now()
        this._isRunning = false

        // Frame counting and FPS measurement
        this._frameCount = 0
        this._deferredFrameCount = 0
        this._fpsFrameCount = 0
        this._fpsLastUpdateTime = performance.now()
        this._currentFPS = 0

        // Frame time tracking for jitter measurement (circular buffer)
        this._frameTimeBufferSize = 120  // Track last ~2 seconds at 60fps
        this._frameTimeBuffer = new Float32Array(this._frameTimeBufferSize)
        this._frameTimeIndex = 0
        this._frameTimeCount = 0
        this._lastRenderTime = 0
        this._lastPassCount = 0

        // Lazy loading infrastructure
        this._manifest = {}
        this._loadedEffects = new Map()
        this._effectLoadingPromises = new Map()

        // Effect-string localization (opt-in; English unless a locale is set)
        this._locale = null
        this._localeSeq = 0
        this._strings = Object.create(null)

        // Enum registry (shared with lang system)
        this._enums = {}

        // External input state (MIDI and Audio)
        this._midiState = null
        this._audioState = null

        // Cached mesh data for re-upload after backend switch
        // Map<meshId, {positionData, normalData, uvData, width, height, vertexCount}>
        this._meshCache = new Map()

        // Scene rendering state (for scene() DSL programs)
        this._isScene = false
        this._sceneRenderPending = null
        // True from the moment a cubemap export is asked for until it settles,
        // including the wait for an in-flight loop render. See _renderSceneCubemap.
        this._cubemapExportActive = false
        this._sceneTree = null
        this._sceneSequence = null
        this._sceneRenderer = null
        this._clock = null
        // The program camera a host reads and writes (camera-contract.js), and
        // the view context over it. The pipeline hands effect passes the view
        // globals from this context, and a scene render copies its view from
        // it; a scene's tree holds this camera (see compile()). In a scene
        // program the renderer holds the context and sets each frame's view
        // (_beginSceneFrameView, _presentSceneView).
        this._camera = new ProgramCamera()
        this._view = new ViewContext(this._camera)
        // The compiled program's camera (compileGraph's graph.camera), its
        // literal fields until a valid camera commits them, and whether the
        // live loop is refusing.
        this._programCamera = null
        this._cameraBindings = null
        this._cameraLiteralPending = null
        this._cameraRefusing = false

        // Tile region for tiled hi-res export, or null. The pipeline keeps its
        // own copy for the 2D passes; the scene renderer is handed this one on
        // every render, because a scene tiles by sub-frustum rather than by
        // shifting a fragment coordinate.
        this._tileRegion = null

        // Bound render loop for proper `this` context
        this._boundRenderLoop = this._renderLoop.bind(this)

        // Context loss state
        this._isContextLost = false
        this._wasRunningBeforeContextLoss = false
        this._contextLostBeforeSecondFrame = false
        this._contextRecoveryTimer = null
        this._isDisposed = false
        this._lifecycleGeneration = 0
        this._lastBackendInvalidationGeneration = -1
        this._simRenderQueue = null
        this._renderLoopGeneration = 0
        this._loopSimPending = null
        this._loopGpuInFlight = []

        // Set up canvas dimension observation for auto-resize
        this._pendingCanvasResize = false
        this._setupCanvasObserver()

        // Set up WebGL context loss/restore listeners
        this._setupContextLossHandlers()

        // Size an unsized canvas element from the render options so the
        // drawing buffer (and pixel readback) matches the render resolution.
        this._applyInitialCanvasSize()
    }

    /**
     * Set up observation of canvas dimension changes.
     * Intercepts canvas.width and canvas.height setters to detect resizing.
     * @private
     */
    _setupCanvasObserver() {
        if (typeof HTMLCanvasElement !== 'function' || !(this._canvas instanceof HTMLCanvasElement)) return

        const self = this
        const canvas = this._canvas

        // Store original property descriptors from prototype
        const widthDesc = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')
        const heightDesc = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height')

        // Debounce resize to handle width+height being set together
        let resizeScheduled = false

        function scheduleResize() {
            if (self._canvas !== canvas) return
            // The host can size the replacement canvas between a backend
            // switch and the next compile. Keep the renderer dormant until then.
            if (self._isDisposed) {
                self._pendingCanvasResize = true
                return
            }
            if (resizeScheduled) return
            resizeScheduled = true
            // Use microtask to batch width+height changes set in same synchronous block
            queueMicrotask(() => {
                resizeScheduled = false
                if (self._canvas === canvas) self._onCanvasDimensionsChanged()
            })
        }

        // Define intercepting properties on this specific canvas instance
        function interceptDimension(prop, desc) {
            Object.defineProperty(canvas, prop, {
                get() { return desc.get.call(this) },
                set(value) {
                    const old = desc.get.call(this)
                    desc.set.call(this, value)
                    if (desc.get.call(this) !== old) {
                        scheduleResize()
                    }
                },
                configurable: true,
                enumerable: true
            })
        }

        interceptDimension('width', widthDesc)
        interceptDimension('height', heightDesc)
    }

    /**
     * Size the canvas element from the render options when the host has not
     * sized it. A canvas element's drawing buffer is its width/height, so an
     * element left at the browser default (300x150) exports 300x150 pixels
     * even though the pipeline renders internally at options.width x
     * options.height. When the element already carries a size (attribute or
     * property), the host's size wins and a disagreement is reported as a
     * diagnostic naming both sizes.
     * @private
     */
    _applyInitialCanvasSize() {
        const canvas = this._canvas
        if (!canvas || typeof canvas.getAttribute !== 'function') return

        const hostSized =
            canvas.getAttribute('width') !== null ||
            canvas.getAttribute('height') !== null

        if (!hostSized) {
            canvas.width = this._width
            canvas.height = this._height
            return
        }

        if (canvas.width !== this._width || canvas.height !== this._height) {
            console.warn(
                `[Canvas] Canvas element is ${canvas.width}x${canvas.height} ` +
                `but the renderer options specify ${this._width}x${this._height}; ` +
                `the element size governs the output buffer.`
            )
        }
    }

    /**
     * Called when canvas dimensions change.
     * Updates the pipeline to match new dimensions.
     * @private
     */
    _onCanvasDimensionsChanged() {
        if (this._isDisposed) return
        const newWidth = this._canvas.width
        const newHeight = this._canvas.height

        // A host can temporarily clear either canvas dimension between frames.
        if (newWidth === 0 || newHeight === 0) return
        if (newWidth !== this._width || newHeight !== this._height) {
            this.resize(newWidth, newHeight)
        }
    }

    /**
     * Set up WebGL context loss and restore event handlers.
     * On context loss: stops the render loop and notifies the host.
     * On context restore, or no restore within CONTEXT_RESTORE_WAIT_MS:
     * recompiles the current DSL on a fresh canvas and resumes rendering.
     * @private
     */
    _setupContextLossHandlers() {
        if (!this._canvas) return

        this._boundContextLost = (e) => {
            e.preventDefault() // Signal browser we will handle restore
            this._onBackendLost('[Canvas] WebGL context lost')
        }

        this._boundContextRestored = async () => {
            if (this._isDisposed) return
            this._clearContextRecovery()
            console.log('[Canvas] WebGL context restored, rebuilding pipeline...')

            const restorationGeneration = this._advanceLifecycle({ backendLost: true })

            // The restored context made resources owned by the old backend
            // invalid. Close its sinks and cancel CPU work without issuing GPU
            // cleanup calls against that dead backend.
            this._clearSceneState({ disposeRenderer: false })
            const deadPipeline = this._pipeline
            this._pipeline = null
            this._uniformBindings = new Map()
            try {
                deadPipeline?.dispose?.({ backendLost: true })
            } catch (err) {
                console.warn('Failed to dispose context-lost pipeline', err)
            }

            // After a GPU process exit the browser shows the restored canvas,
            // but reading it as an image (drawImage, texture uploads, toBlob)
            // returns nothing. Rebuild on a fresh canvas in its place.
            this._replaceCanvas(this._canvasContainer || this._canvas.parentNode)

            // Recompile current DSL if we had one
            if (this._rebuildsAfterContextLoss()) {
                try {
                    const restoredPipeline = await this._restoreProgram(false)
                    if (!this._isLifecycleCurrent(restorationGeneration) ||
                        !restoredPipeline || this._pipeline !== restoredPipeline) {
                        return
                    }
                    await this._reuploadCachedMeshes()
                    if (!this._isLifecycleCurrent(restorationGeneration) ||
                        this._pipeline !== restoredPipeline) {
                        return
                    }

                    if (this._wasRunningBeforeContextLoss) {
                        this.start()
                    }

                    console.log('[Canvas] Pipeline rebuilt successfully after context restore')
                } catch (err) {
                    if (!this._isLifecycleCurrent(restorationGeneration)) return
                    console.error(`[Canvas] Failed to rebuild pipeline after context restore: ${formatRecoveryError(err)}`)
                    if (this._onError) {
                        this._onError(err)
                    }
                }
            }

            if (!this._isLifecycleCurrent(restorationGeneration)) return
            if (this._onContextRestored) {
                this._onContextRestored()
            }
        }

        this._canvas.addEventListener('webglcontextlost', this._boundContextLost)
        this._canvas.addEventListener('webglcontextrestored', this._boundContextRestored)
    }

    /**
     * @private Stop on a lost WebGL context or WebGPU device, notify the host
     * and schedule the rebuild on a fresh canvas.
     * @param {string} message - Warning to log
     */
    _onBackendLost(message) {
        this._isContextLost = true
        if (this._isDisposed) return
        this._wasRunningBeforeContextLoss = this._isRunning
        // A program whose build stalls the GPU process past the browser's
        // watchdog loses the context while drawing its first frame.
        // Rebuilding it stalls the new GPU process too, and after a second
        // exit Chrome blocks the page from WebGL and never restores it.
        this._contextLostBeforeSecondFrame = (this._isRunning && this._frameCount < 2) ||
            (this._pipeline != null && this._warmingPipeline === this._pipeline)
        this._warmingPipeline = null

        if (this._pipeline?.backend) {
            this._pipeline.backend.isContextLost = true
        }

        this.stop()
        this._scheduleContextRecovery()

        console.warn(message)
        if (this._onContextLost) {
            this._onContextLost()
        }
    }

    /**
     * @private Watch the WebGPU device of a new pipeline. A lost device (a GPU
     * process exit, a driver reset, device.destroy()) is never restored, and
     * the canvas gets no event for it. The loop kept running on the dead
     * device, the canvas froze on its last frame and every read of it came
     * back empty until a reload.
     * @param {object} pipeline - The pipeline just made current
     */
    _watchDeviceLoss(pipeline) {
        pipeline?.backend?.device?.lost?.then((info) => {
            if (this._isDisposed || this._pipeline !== pipeline) return
            this._onBackendLost(`[Canvas] WebGPU device lost: ${info?.message || info?.reason || 'unknown reason'}`)
        })
    }

    /**
     * @private Whether to rebuild the current program after a context loss.
     * Not when the context was lost while the running program drew its first
     * frame: it may be what stalled the GPU. The next compile() builds again.
     */
    _rebuildsAfterContextLoss() {
        if (!this._currentDsl) return false
        if (this._contextLostBeforeSecondFrame) {
            console.warn('[Canvas] Not rebuilding the program: the WebGL context was lost while it drew its first frame, so it may have stalled the GPU')
            return false
        }
        return true
    }

    /**
     * @private When the browser does not restore the lost WebGL context in
     * time, or the WebGPU device is lost (no event restores one), rebuild the
     * current program on a fresh canvas (see _compileSource).
     */
    _scheduleContextRecovery() {
        this._clearContextRecovery()
        const canvas = this._canvas
        const generation = this._lifecycleGeneration ?? 0
        this._contextRecoveryTimer = setTimeout(() => {
            this._contextRecoveryTimer = null
            this._queueCompile(async () => {
                if (this._isDisposed || !this._isLifecycleCurrent(generation) ||
                    !this._isContextLost || canvas !== this._canvas || !this._rebuildsAfterContextLoss()) return null
                try {
                    return await this._restoreProgram(true)
                } catch (err) {
                    console.error(`[Canvas] Failed to rebuild pipeline after context loss: ${formatRecoveryError(err)}`)
                    if (this._onError) {
                        this._onError(err)
                    }
                    return null
                }
            })
        }, CONTEXT_RESTORE_WAIT_MS)
    }

    /** Rebuild the accepted source while retaining the host's original text. */
    async _restoreProgram(queued) {
        const text = this._currentDsl
        const source = this._acceptedDsl ?? text
        const options = this._currentScope ? { scope: this._currentScope } : {}
        try {
            return await (queued ? this._compile(source, options) : this.compile(source, options))
        } finally {
            if (this._currentDsl === source) this._currentDsl = text
        }
    }

    /** @private */
    _clearContextRecovery() {
        if (this._contextRecoveryTimer !== null) {
            clearTimeout(this._contextRecoveryTimer)
            this._contextRecoveryTimer = null
        }
    }

    /**
     * Remove WebGL context loss/restore event handlers.
     * @private
     */
    _removeContextLossHandlers() {
        if (!this._canvas) return
        if (this._boundContextLost) {
            this._canvas.removeEventListener('webglcontextlost', this._boundContextLost)
        }
        if (this._boundContextRestored) {
            this._canvas.removeEventListener('webglcontextrestored', this._boundContextRestored)
        }
    }

    // =========================================================================
    // Public Getters
    // =========================================================================

    /** @returns {boolean} Whether the WebGL context is currently lost */
    get isContextLost() {
        return this._isContextLost
    }

    /**
     * The backend the active pipeline runs ('glsl' for WebGL2, 'wgsl' for
     * WebGPU). A WebGPU request runs WebGL2 when WebGPU is unavailable. Before
     * the first compile, and after switchBackend() or a context restore
     * disposes the pipeline, it is preferredBackend.
     * @returns {string}
     */
    get backend() {
        const name = this._pipeline?.backend?.getName?.()
        if (name === 'WebGPU') return 'wgsl'
        if (name === 'WebGL2') return 'glsl'
        return this.preferredBackend
    }

    /**
     * The backend that preferWebGPU or the last switchBackend() asked for
     * ('glsl' or 'wgsl'). The pipeline runs WebGL2 when WebGPU is unavailable,
     * so this can differ from the backend that renders.
     * @returns {string}
     */
    get preferredBackend() {
        return this._preferWebGPU ? 'wgsl' : 'glsl'
    }

    /**
     * Software rendering mode, resolved once at construction.
     * `report` is the detection verdict (`software`, `webgl2`, `renderer`,
     * `caveatProbe`, `reasons`); it is null when the mode is 'off'.
     * @returns {{mode: string, active: boolean, report: object|null}}
     */
    get softwareRendering() {
        const { mode = 'off', active = false, report = null } = this._softwareRendering || {}
        return { mode, active, report }
    }

    /** @private True in software rendering mode; an instance built without the constructor is 'off'. */
    get _isSoftwareRendering() {
        return Boolean(this._softwareRendering?.active)
    }

    /**
     * The color space the canvas presents in: 'srgb', or 'display-p3' when the
     * colorOutput option asked for it and every support check passed. Before
     * the first compile it is 'srgb'.
     * @returns {'srgb'|'display-p3'}
     */
    get colorOutput() {
        return this._pipeline?.colorOutput ?? 'srgb'
    }

    /** Configured canvas mode. Available physical brightness depends on the display. */
    get toneMapping() {
        return this._pipeline?.backend?.canvasConfiguration?.toneMapping?.mode ?? 'standard'
    }

    /** @returns {object|null} Current pipeline object */
    get pipeline() {
        return this._pipeline
    }

    /**
     * Register an output sink on the active compiled pipeline.
     * The returned removal function is scoped to that concrete pipeline.
     * @param {{configure: Function, submit: Function, close: Function}} sink
     * @returns {() => void}
     */
    addSink(sink) {
        if (!this._pipeline) {
            throw new Error('CanvasRenderer has no active pipeline; compile before adding a sink')
        }
        if (typeof this._pipeline.addSink !== 'function') {
            throw new Error('Active Noisemaker pipeline does not support output sinks')
        }
        return this._pipeline.addSink(sink)
    }

    /**
     * Create an asynchronous frame-export queue for the active backend.
     * Returns null when the concrete backend does not support frame export.
     * @param {object} [options]
     * @returns {object|null}
     */
    createFrameExportQueue(options = {}) {
        if (!this._pipeline) {
            throw new Error('CanvasRenderer has no active pipeline; compile before creating a frame export queue')
        }
        const backend = this._pipeline.backend
        if (typeof backend?.createFrameExportQueue !== 'function') {
            return null
        }
        return backend.createFrameExportQueue(options)
    }

    /** @returns {number} Total frames rendered */
    get frameCount() {
        return this._frameCount
    }

    /** @returns {number} Loop frames skipped because an output sink deferred rendering */
    get deferredFrameCount() {
        return this._deferredFrameCount
    }

    /** @returns {number} Current measured FPS */
    get currentFPS() {
        return this._currentFPS
    }

    /** @returns {boolean} Whether render loop is running */
    get isRunning() {
        return this._isRunning
    }

    /** @returns {boolean} Whether current program is a scene() program */
    get isScene() {
        return this._isScene
    }

    /** @returns {SceneTree|null} Current scene tree (if scene program) */
    get sceneTree() {
        return this._sceneTree
    }

    /**
     * The program camera: pos, target, up, fov, height, near and far.
     *
     * Each field reads as a copy and is validated on write; a refused write
     * throws and changes nothing. Assigning an object writes its fields
     * together, as camera.set() does. A write does not change the program text.
     * @returns {ProgramCamera}
     */
    get camera() {
        return this._camera
    }

    /** @param {object} fields - Program camera fields to write together */
    set camera(fields) {
        this._camera.set(fields)
    }

    /** @returns {SceneRenderer|null} Current scene renderer (if scene program) */
    get sceneRenderer() {
        return this._sceneRenderer
    }

    /** @returns {Clock|null} Scene clock (if scene program) */
    get clock() {
        return this._clock
    }

    /** @returns {number} Loop duration in seconds */
    get loopDuration() {
        return this._loopDuration
    }

    /** @returns {number} Last frame render time in ms */
    get lastRenderTime() {
        return this._lastRenderTime
    }

    /** @returns {number} Number of render passes in last frame */
    get lastPassCount() {
        return this._lastPassCount
    }

    /**
     * Get frame time statistics for jitter measurement
     * @returns {{mean: number, std: number, min: number, max: number, count: number}}
     */
    getFrameTimeStats() {
        if (this._frameTimeCount === 0) {
            return { mean: 0, std: 0, min: 0, max: 0, count: 0 }
        }

        const count = this._frameTimeCount
        let sum = 0
        let min = Infinity
        let max = -Infinity

        for (let i = 0; i < count; i++) {
            const t = this._frameTimeBuffer[i]
            sum += t
            if (t < min) min = t
            if (t > max) max = t
        }

        const mean = sum / count

        // Calculate standard deviation (jitter)
        let sumSq = 0
        for (let i = 0; i < count; i++) {
            const diff = this._frameTimeBuffer[i] - mean
            sumSq += diff * diff
        }
        const std = Math.sqrt(sumSq / count)

        return { mean, std, min, max, count }
    }

    /**
     * Reset frame time tracking buffer
     */
    resetFrameTimeStats() {
        this._frameTimeIndex = 0
        this._frameTimeCount = 0
        this._lastRenderTime = 0
    }

    /** @returns {string} Current DSL source */
    get currentDsl() {
        return this._currentDsl
    }

    /** @returns {object|null} Current effect object */
    get currentEffect() {
        return this._currentEffect
    }

    /** @returns {object} Shader manifest */
    get manifest() {
        return this._manifest
    }

    /** @returns {Map} Loaded effects cache */
    get loadedEffects() {
        return this._loadedEffects
    }

    /** @returns {object} Enum registry */
    get enums() {
        return this._enums
    }

    /** @returns {HTMLCanvasElement} Canvas element */
    get canvas() {
        return this._canvas
    }

    /** @returns {boolean} Whether using bundle mode */
    get useBundles() {
        return this._useBundles
    }

    /** @returns {string} Bundle path */
    get bundlePath() {
        return this._bundlePath
    }

    /**
     * Get the last normalized time value rendered by the pipeline.
     * @returns {number} Normalized time (0-1)
     */
    get lastTime() {
        return this._pipeline?.lastTime || 0
    }

    /**
     * Get device capabilities from the current pipeline.
     * Returns default capabilities if no pipeline is active.
     * @returns {{isMobile: boolean, floatBlend: boolean, floatLinear: boolean, colorBufferFloat: boolean, maxDrawBuffers: number, maxTextureSize: number, maxColorBytesPerSample: number, maxStateSize: number}}
     */
    get capabilities() {
        return this._pipeline?.getCapabilities() || {
            isMobile: false,
            floatBlend: true,
            floatLinear: true,
            colorBufferFloat: true,
            maxDrawBuffers: 8,
            maxTextureSize: 4096,
            maxColorBytesPerSample: 64,
            maxStateSize: 2048
        }
    }

    // =========================================================================
    // Public Setters
    // =========================================================================

    /** @param {object|null} effect - Set current effect */
    set currentEffect(effect) {
        this._currentEffect = effect
    }

    /** @param {string} dsl - Set current DSL */
    set currentDsl(dsl) {
        this._currentDsl = dsl
    }

    /**
     * The program seed of the current DSL, or null without a seed directive.
     * @returns {number|null}
     */
    getSeed() {
        if (!this._currentDsl) return null
        return validate(parse(lex(this._currentDsl))).seed ?? null
    }

    /**
     * Set the program seed and compile the program again. For hosts without
     * ProgramState; ProgramState.setSeed also keeps parameter edits.
     * @param {number} seed - A whole number from 0 to 4294967295
     * @returns {Promise<object|null>} The compile result
     */
    async setSeed(seed) {
        const scope = this._currentScope
        const scopeRecord = scope ? WEAK_MAP_GET.call(this._compositionScopes, scope) : null
        const pragmaVersion = extractShadersPragma(this._currentDsl)
        const legacyEdition = pragmaVersion
            ? await this._ensureLegacyEditionForDsl(pragmaVersion, this._currentDsl)
            : null
        const buildSeededDsl = () => {
            const compiled = validate(parse(lex(this._currentDsl)))
            setProgramSeed(compiled, seed)
            return unparse(compiled, {}, {
                getEffectDef: (name, namespace) => getEffect(name) || getEffect(name.replace('.', '/')) ||
                    (namespace ? getEffect(`${namespace}/${name}`) || getEffect(`${namespace}.${name}`) : null)
            })
        }
        const buildWithScope = () => this._withCompositionScope(scopeRecord, buildSeededDsl)
        const dsl = legacyEdition
            ? withLegacyEdition(legacyEdition, buildWithScope, { userEffects: this._loadedEffects })
            : buildWithScope()
        return this.compile(dsl, scope ? { scope } : {})
    }

    // =========================================================================
    // Configuration
    // =========================================================================

    /**
     * Set loop duration
     * @param {number} duration - Duration in seconds
     */
    setLoopDuration(duration) {
        if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
            return
        }
        this._loopDuration = duration
        this._loopStartTime = performance.now() // Reset loop
        // The simulation clock's steps per loop; the state is kept.
        this._pipeline?.setLoopDuration?.(duration)
        this._sceneBindings?.signalClock?.setLoopDuration(duration)
        this._cameraBindings?.signalClock?.setLoopDuration(duration)
        for (const { bindings } of ownItems(this._sceneSequence?.draws ?? [])) {
            bindings.signalClock?.setLoopDuration(duration)
        }
    }

    /**
     * The key of an element's state, for a host that reads or moves it. An
     * element with an `_id:` keys its state textures and size parameters by
     * the id and its resolved op name; a host gets the keys here instead of
     * composing them.
     * @param {string} elementId - The element's `_id:`, or inside a part its
     *   instance identity: the `/`-joined key names of the enclosing `use`
     *   sites and its own id, such as `left/pond`
     * @param {string} name - A state texture or size parameter of its effect,
     *   such as `global_rd_state` or `zoom`, or its external texture, such as
     *   `imageTex`
     * @returns {string|null} The key, or null when the current program has no
     *   such element or the element no such state
     */
    keyOf(elementId, name) {
        if (typeof elementId !== 'string' || typeof name !== 'string') return null
        const keys = this._pipeline?.graph?.elementKeys
        if (!keys || typeof keys !== 'object' || !Object.hasOwn(keys, elementId)) return null
        const state = keys[elementId]?.state
        if (!state || typeof state !== 'object') return null
        return Object.hasOwn(state, name) ? state[name] : null
    }

    /**
     * The state keys of one step's element, for a host that gives the element
     * an `_id:` and moves its state: read them before the compile that names
     * it, then pass each to moveState() with the key keyOf() returns after
     * it. An element without an `_id:` has its position keys here.
     * @param {number} stepIndex - The step's index in the compiled program
     *   (`step.temp`, as getMediaSteps() reports it)
     * @returns {Object<string, string>|null} The element's own state textures,
     *   size parameters and external texture, by name, or null when the
     *   current program has no effect step at that index or the step there
     *   is skipped
     */
    stateKeysOf(stepIndex) {
        if (typeof stepIndex !== 'number' && typeof stepIndex !== 'string') return null
        const keys = this._pipeline?.graph?.stepStateKeys
        if (!keys || typeof keys !== 'object' || !Object.hasOwn(keys, stepIndex)) return null
        const state = keys[stepIndex]?.state
        return state && typeof state === 'object' ? { ...state } : null
    }

    /**
     * Move live state from one key to another in the running session, as the
     * rename of an element's `_id:` does: take both keys from keyOf(), the old
     * one before the program changes. The old key can also be the position
     * key that stateKeysOf() gave before the compile, for an element that
     * gains an `_id:`. A host's upload to a media step moves
     * too, with its source for a decode in a later gamut, from another key or
     * from the step-numbered id of a step that gains an `_id:`. Nothing is
     * stored outside the program text.
     * @param {string} fromKey - The key that holds the state
     * @param {string} toKey - The key that takes it
     * @returns {boolean} False when the keys are not one state of one effect
     *   under two ids (or that state's key in the program compiled just
     *   before, or an upload's step-numbered id and its key), a key
     *   holds no state or names a size parameter, a step still binds the
     *   upload, or a texture is 3D or of another format
     */
    moveState(fromKey, toKey) {
        const moved = this._pipeline?.moveState?.(fromKey, toKey) ?? false
        if (!moved || !this._mediaUploads) return moved
        // A moved upload keeps its source for a decode in a new gamut. The
        // record under the new key described the texture the move replaced.
        const upload = this._mediaUploads.get(fromKey)
        this._mediaUploads.delete(fromKey)
        this._mediaUploads.delete(toKey)
        if (upload) {
            this._mediaUploads.set(toKey, upload)
            this._uploadMediaAgainForGamut(this._pipeline)
        }
        return moved
    }

    /**
     * Attach a typed PointResource to an existing pointsEmit owner
     * in the active pipeline without altering legacy emitter state bytes.
     * @param {object} [options]
     * @returns {import('../runtime/point-resource.js').PointResource}
     */
    attachPointResource(options = {}) {
        if (!this._pipeline || typeof this._pipeline.attachPointResource !== 'function') {
            throw new Error('Cannot attachPointResource before compiling a pipeline')
        }
        return this._pipeline.attachPointResource(options)
    }

    /**
     * Create an independent camera view of a committed billboard emitter
     * or a standalone Gaussian resource loaded on this renderer's backend.
     * render(camera, { width, height }) returns borrowed color and order texture
     * IDs valid until the next render or disposal. It never presents the canvas.
     * Dispose the view before recompiling to release its textures if the
     * point resource survives the graph change.
     * @param {import('../runtime/point-resource.js').PointResource} resource
     * @param {{step?: number}} [options] Select the billboard step if ambiguous.
     */
    createPointView(resource, options = {}) {
        if (resource?.kind === 'gaussians' && resource.ownerStep === null) {
            return createGaussianView(this, resource)
        }
        return createPointView(this._pipeline, resource, options)
    }

    /**
     * Bind an attached Gaussian emitter's (objectId, birthId) to the local
     * pos of an empty top-level scene group. Start with that point's current
     * center as a literal vector. Reopen after replacing the scene.
     *
     * Await editor.moveCenter(xyz) from a host or pass 'controls' as its
     * second argument for a vector control. Use editor.applyNode(draft)
     * for a scene node with the group's id, or editor.history.commit(dsl,
     * 'dsl') for a source edit confined to the vector. Undo, redo and replay
     * through editor.history. Each awaited editor.createView() returns a
     * separate camera view. Dispose it when its camera is removed.
     */
    createGaussianEditor(resource, identity, nodeId) {
        return createGaussianEditor(this, resource, identity, nodeId)
    }

    /**
     * Retrieve a registered PointResource by resource id or emitter step index.
     * @param {string|number} [idOrStep]
     * @returns {import('../runtime/point-resource.js').PointResource|null}
     */
    getPointResource(idOrStep) {
        return this._pipeline?.getPointResource?.(idOrStep) ?? null
    }

    /**
     * Re-render downstream particle consumers (such as pointsBillboardRender)
     * against the current frozen emitter state with zero extra simulation steps.
     * @param {object} [options]
     * @returns {Promise<number>}
     */
    async renderFrozenPointConsumers(options = {}) {
        if (!this._pipeline || typeof this._pipeline.renderFrozenPointConsumers !== 'function') {
            return 0
        }
        const backend = this._pipeline.backend
        if (backend?._pendingFrameWork?.size > 0 && typeof backend.waitForPendingFrameWork === 'function') {
            await backend.waitForPendingFrameWork()
        }
        const passCount = this._pipeline.renderFrozenPointConsumers(options)
        if (backend?.device?.queue?.onSubmittedWorkDone) {
            await backend.device.queue.onSubmittedWorkDone()
        }
        return passCount
    }

    /**
     * Set a uniform value across all passes
     * @param {string} name - Uniform name
     * @param {*} value - Uniform value
     */
    setUniform(name, value) {
        if (this._pipeline && this._pipeline.setUniform) {
            this._pipeline.setUniform(name, value)
        }
    }

    /**
     * Set tile region for tiled large-resolution rendering.
     *
     * Reaches both renderers. The pipeline hands `tileOffset` /
     * `fullResolution` to 2D effects so they can shift their fragment
     * coordinate into full-image space; a scene program has no such coordinate,
     * so the scene renderer turns the same region into a camera sub-frustum.
     * @param {{offset: number[], fullResolution: number[]}} region
     */
    setTileRegion(region) {
        this._tileRegion = region || null
        if (this._pipeline) this._pipeline.setTileRegion(region)
    }

    /**
     * Clear tile region, returning to normal rendering.
     */
    clearTileRegion() {
        this._tileRegion = null
        if (this._pipeline) this._pipeline.clearTileRegion()
    }

    /**
     * Render the active program into 6 cubemap faces. See Pipeline.renderCubemap
     * for the contract: faces in GL order (+X,-X,+Y,-Y,+Z,-Z), read back from
     * the output surface, in the orientation the 2D cubemap renderers produce.
     * The returned array is reused on each call — copy the faces if retaining.
     * @param {object} [config] - See Pipeline.renderCubemap
     * @returns {Promise<Array<{width,height,data}>>} reused buffer — copy if retaining
     */
    async renderCubemap(config) {
        if (!this._pipeline) return []
        if (this._simRenderQueue || this._loopGpuInFlight?.length > 0) await this._waitForSimRenderQueue()
        if (!this._pipeline) return []
        // A scene export checks its camera once it holds the export guard
        // (_renderSceneCubemap), so a refused or reentrant call never touches
        // the camera of an export in flight.
        if (this._isScene) return this._renderSceneCubemap(config)
        // The camera at the export's time is checked before any face: a
        // refused export rejects, with no faces.
        const refusal = this._preflightCamera(config?.time ?? 0)
        if (refusal) throw refusal
        return this._pipeline.renderCubemap(config)
    }

    /**
     * Cubemap export of a scene program.
     *
     * A scene has no cubemap-renderer shader for `cubeBasis` to reach, so the
     * six faces come from six renders of the scene through cube-face cameras.
     * Everything downstream of the face is the 2D path's, unchanged: the
     * pipeline still blits the scene texture into its surface, runs whatever 2D
     * effects follow, and reads the surface back — so consumers see the same
     * six buffers, in the same order and orientation, whichever kind of program
     * produced them.
     *
     * The scene state is advanced ONCE for the whole capture rather than per
     * face: an export is a single instant, and six faces of six different
     * instants would not close into a cube.
     *
     * An export takes the same guard a loop frame takes, for its whole
     * duration. Two scene renders in flight at once share the backend's frame
     * brackets (one command encoder on WebGPU), the scene renderer's pass state
     * and the pipeline's size — which this path changes underneath anything
     * that captured it before an await. So the export first drains a render
     * already in flight, then holds _sceneRenderPending itself: loop frames
     * that land during a capture take the established skip-and-present route,
     * exactly as they do for a slow scene render.
     * @private
     * @param {object} [config] - See Pipeline.renderCubemap
     * @returns {Promise<Array<{width,height,data}>>} reused buffer — copy if retaining
     */
    async _renderSceneCubemap(config = {}) {
        assertCubemapSupported(this._pipeline?.graph)
        if (!this._sceneRenderer || !this._sceneTree) return []
        // Reentrancy is not a scheduling question. A second export would
        // overwrite the first's saved probe amortization with the first's own
        // forced state, and the live loop would never get its rotation back.
        if (this._cubemapExportActive) {
            throw new Error('renderCubemap: a cubemap export is already in flight — await it before starting another')
        }
        this._cubemapExportActive = true
        let guard = null
        try {
            // A loop render can span many frames (a light-count change
            // recompiles shaders), and the loop starts at most one at a time,
            // so this drains rather than spins.
            while (this._sceneRenderPending) await this._sceneRenderPending
            // A teardown or a recompile can land during the drain.
            assertCubemapSupported(this._pipeline?.graph)
            if (!this._sceneRenderer || !this._sceneTree || !this._pipeline) return []
            // A face draws more views than a frame does, so a scene that draws can be
            // too large for an export. The vertex budget and then the camera are
            // checked before any face: a refused export rejects, with no faces, and
            // leaves the scene, the camera and the clock as they were. The scene takes
            // the values of the export's time once, for the count and for all faces.
            const time = config?.time ?? 0
            const giveBack = this._keepScenePhase()
            try {
                this._setScenePhase(time)
                this._sceneRenderer.checkCubemapBudget(this._sceneTree)
                const refusal = this._preflightCamera(time)
                if (refusal) throw refusal
            } catch (error) {
                giveBack()
                throw error
            }
            const running = this._runSceneCubemapExport(config)
            // Frames reusing the guard await THIS promise, so it must never
            // reject: a failed export would otherwise become an unhandled
            // rejection on an innocent frame. The caller still gets `running`.
            guard = running.then(() => {}, () => {})
            this._sceneRenderPending = guard
            return await running
        } finally {
            if (this._sceneRenderPending === guard) this._sceneRenderPending = null
            this._cubemapExportActive = false
        }
    }

    /**
     * The capture itself, once the guard is held.
     *
     * The scene renderer and tree are captured up front and used throughout:
     * dispose() and compile() both null those fields, either can land between
     * two faces, and an export that reached back through `this` for its
     * teardown would throw a TypeError out of its own finally at that point —
     * losing the real outcome. It finishes on the renderer it started with.
     * @private
     * @param {object} config - See Pipeline.renderCubemap
     * @returns {Promise<Array<{width,height,data}>>} reused buffer — copy if retaining
     */
    async _runSceneCubemapExport(config) {
        const sceneRenderer = this._sceneRenderer
        const sceneTree = this._sceneTree
        const pipeline = this._pipeline
        const clock = this._clock
        // Draining an in-flight render spans awaits, and a teardown can land in
        // that window. Same answer as being asked to export nothing at all.
        if (!sceneRenderer || !sceneTree || !pipeline) return []
        const cfg = (config && typeof config === 'object') ? config : {}
        const size = cfg.size ?? 512
        const normalizedTime = cfg.time ?? 0
        // The caller has given the scene the values of this time.
        this._clock?.tick(normalizedTime * this._loopDuration * 1000)

        // The scene renderer's G-buffer has to be the face size while the faces
        // render; the pipeline resizes itself inside renderCubemap.
        const previousWidth = pipeline.width
        const previousHeight = pipeline.height
        const resized = previousWidth !== size || previousHeight !== size
        if (resized) sceneRenderer.resize(size, size)
        // A tile region belongs to the live 2D view. The scene renderer already
        // ignores it for a face — a face is sampled by direction, so a screen
        // tile would capture a fraction of it — but the pipeline does not, and
        // any 2D effect downstream of scene() would shade all six faces as one
        // tile of a larger image. Restored after, so a tiled hi-res render that
        // exports mid-run keeps its tile.
        const tileRegion = this._tileRegion
        if (tileRegion) pipeline.clearTileRegion()
        sceneRenderer.beginCubemapExport()
        try {
            return await pipeline.renderCubemap({
                ...cfg,
                onFace: (face) => sceneRenderer.renderCubemapFace(
                    sceneTree, clock, face, SCENE_COLOR_TEXTURE)
            })
        } finally {
            sceneRenderer.endCubemapExport()
            if (tileRegion) pipeline.setTileRegion(tileRegion)
            // Back to whatever the pipeline restored itself to.
            if (resized) sceneRenderer.resize(pipeline.width, pipeline.height)
        }
    }

    /**
     * Resize the renderer
     * @param {number} width - New width
     * @param {number} height - New height
     */
    resize(width, height) {
        if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
            throw new RangeError(
                `CanvasRenderer resize dimensions must be positive integers, got ${formatValueSafely(width)}x${formatValueSafely(height)}`
            )
        }
        const prevWidth = this._width
        const prevHeight = this._height
        let sceneResized = false
        try {
            if (this._sceneRenderer) {
                this._sceneRenderer.resize(width, height)
                sceneResized = true
            }
            if (this._pipeline && this._pipeline.resize) {
                this._pipeline.resize(width, height)
                this._previewTiming = null
            }
            this._width = width
            this._height = height
            this._pendingCanvasResize = false
        } catch (err) {
            if (sceneResized && this._sceneRenderer && Number.isSafeInteger(prevWidth) && prevWidth >= 1 && Number.isSafeInteger(prevHeight) && prevHeight >= 1) {
                try {
                    this._sceneRenderer.resize(prevWidth, prevHeight)
                } catch {
                    // Preserve original resize failure
                }
            }
            this._width = prevWidth
            this._height = prevHeight
            throw err
        }
    }

    /**
     * Set the MIDI state for midi() function resolution.
     * Creates a new MidiState if not provided.
     * @param {MidiState} [midiState] - MidiState instance (creates new if not provided)
     * @returns {MidiState} The MIDI state instance
     */
    setMidiState(midiState) {
        this._midiState = midiState || new MidiState()
        if (this._pipeline) {
            this._pipeline.setMidiState(this._midiState)
        }
        return this._midiState
    }

    /**
     * Get the current MIDI state
     * @returns {MidiState|null}
     */
    get midiState() {
        return this._midiState
    }

    /**
     * Set the audio state for audio() function resolution.
     * Creates a new AudioState if not provided.
     * @param {AudioState} [audioState] - AudioState instance (creates new if not provided)
     * @returns {AudioState} The audio state instance
     */
    setAudioState(audioState) {
        this._audioState = audioState || new AudioState()
        if (this._pipeline) {
            this._pipeline.setAudioState(this._audioState)
        }
        return this._audioState
    }

    /**
     * Get the current audio state
     * @returns {AudioState|null}
     */
    get audioState() {
        return this._audioState
    }

    // =========================================================================
    // Render Loop
    // =========================================================================

    /**
     * Start the animation loop. In software rendering mode, render the
     * current frame once instead; stepFrame() advances from there.
     */
    start() {
        if (this._isSoftwareRendering) {
            this._renderSingleFrame(this.lastTime)
            return
        }
        if (this._isRunning) return
        this._isRunning = true
        this._renderLoopGeneration++
        this._pipeline?.setLoopRunning?.(true)
        this._lastFrameTime = performance.now()
        this._animationFrameId = requestAnimationFrame(this._boundRenderLoop)
    }

    /**
     * Restore an unscaled frame before a host copies a live presentation.
     * Stateless previews submit synchronously, including the full-size blit.
     * @returns {boolean} Whether a scaled frame was repainted.
     */
    restorePreviewResolution() {
        this._previewTiming = null
        const pipeline = this._pipeline
        if (!pipeline?.previewSize || pipeline.isCompiling || this._isDisposed || this._isContextLost) return false
        const refusal = this._preflightCamera(pipeline.lastTime)
        if (refusal) throw refusal
        pipeline.setPreviewScale(1)
        pipeline.render(pipeline.lastTime)
        return true
    }

    /** @private Measure animation ticks, ignoring compilation and isolated stalls. */
    _fitPreview(pipeline, time) {
        if (!this._adaptivePreview) return
        const graph = pipeline.graph
        if (this._isScene || this._sceneSequence || this._tileRegion || this._isSoftwareRendering ||
            pipeline.sinkManager.stats.size !== 1 || !this._adaptivePreview()) {
            this._previewTiming = null
            if (pipeline.previewSize) pipeline.setPreviewScale(1)
            return
        }
        let sample = this._previewTiming
        if (!sample || sample.graph !== graph || sample.width !== this._width || sample.height !== this._height ||
            (sample.scale !== 1 && !pipeline.previewSize)) {
            sample = this._previewTiming = {
                graph, width: this._width, height: this._height,
                eligible: pipeline._canScalePreview(), scale: 1,
                last: time, frames: 0, ms: 0, longest: 0, over: 0, late: 0, stable: 0,
                firstWindow: true, warmup: 8, probeAfter: 30
            }
        }
        if (!sample.eligible) return
        const dt = time - sample.last
        sample.last = time
        if (sample.warmup > 0 || dt <= 0) {
            if (sample.warmup > 0) sample.warmup--
            return
        }
        const budget = PREVIEW_FRAME_MS
        // Leave room for fractional refresh rates and timestamp rounding.
        const target = budget * 1.005
        const interval = Math.min(dt, 8 * budget)
        if (interval > target) {
            if (sample.late) sample.repeated = true
            sample.over++
            sample.late = 60
        } else if (sample.late) {
            sample.late--
        }
        if (interval < budget * 0.95) sample.short = true
        sample.ms += interval
        sample.longest = Math.max(sample.longest, interval)
        sample.frames++
        // Shorten the first window when nearly every refresh is missed
        // and excluding the longest stall still leaves a heavy workload.
        const slowStart = sample.firstWindow && sample.frames <= 11 &&
            sample.over === 10 && sample.ms - sample.longest > budget * 2.75 * (sample.frames - 1)
        if (sample.frames < 20 && !slowStart) return
        sample.firstWindow = false
        // Ignore an isolated stall. Count another missed refresh within
        // the next second, even if a clean window separated the two.
        const mean = sample.ms / sample.frames
        const typical = (sample.ms - sample.longest) / (sample.frames - 1)
        const jitter = sample.short && sample.longest < budget * 1.75 && mean <= budget * 1.04
        const average = jitter ? budget : sample.repeated ? mean : typical
        // At the target refresh rate the GPU can fall behind while callbacks
        // are still on time. Allow a second step only if completion slips
        // further behind across sustained work at the new size.
        const fastDisplay = typical < budget * 0.995
        const polled = pipeline.backend.getName?.() === 'WebGL2'
        const growth = sample.previousMs - sample.gpuMs
        // Polling can collapse earlier samples onto the same refresh.
        const widening = polled && sample.slow >= 5 && sample.previousMs > budget * 1.75 &&
            sample.previousMs - sample.olderMs > budget * 0.5
        const slipping = growth > budget * 0.5 && (widening || sample.gpuMs > budget * 2 ||
            (sample.slow >= 6 && sample.rising && sample.previousMs > budget * 2.5))
        const predict = !sample.anticipated && (!sample.sparse || sample.sparse.busy)
        const overloadedProbe = sample.probe && sample.slow >= 3 && sample.previousMs > budget * 1.75
        // A failed increase may leave even the restored size overloaded later.
        // Allow one more response to a deep jump after a settled backoff.
        const renewed = sample.jumped && sample.anticipated === 2 && sample.probeAfter > 30 && sample.stable >= 30
        // At a settled native size a third WebGL fence can arrive a window
        // too late. Only use a rising pair observed within this window.
        const nativePressure = polled && sample.scale === 1 && sample.stable >= 9 &&
            sample.polls === 2 && sample.slow === 2 && sample.olderMs > budget * 2 &&
            sample.previousMs - sample.olderMs > budget * 0.5
        const backlog = sample.backlog || nativePressure
        sample.polls = null
        const queued = (backlog || overloadedProbe) && !sample.limit && !fastDisplay && typical <= target &&
            (predict || sample.probe || (slipping && (sample.anticipated < 2 || renewed)))
        sample.jumped = false
        const busy = sample.gpuMs > (polled ? budget * 1.1 : target)
        const spare = sample.gpuMs > 0 && sample.gpuMs < budget * 0.8
        // A periodic stall can land once or twice in adjacent windows.
        // Compare the underlying cadence while retaining both misses above.
        const over = sample.over
        sample.pressure = over >= 3 ? (sample.pressure || 0) + 1 : 0
        const cadence = (over <= 8 || jitter) ? budget : typical
        sample.ms = sample.longest = sample.frames = sample.over = 0
        sample.repeated = sample.short = false

        let scale = sample.scale
        const limit = sample.limit
        if (limit) {
            limit.clean = sample.late ? 0 : (limit.clean || 0) + 1
            // A failed trial may have started below full size. Keep native
            // detail only if it can match that earlier cadence.
            if (scale > limit.scale && cadence > limit.ms * 1.04) {
                scale = limit.scale
            } else if (Math.abs(cadence - limit.ms) <= limit.ms * 0.02 &&
                (limit.ms > target || (!busy && sample.pressure < 4 && limit.clean < 30))) {
                return
            } else {
                sample.limit = null
            }
        }
        if (scale === sample.scale) {
            if (average <= target && !queued) {
                // Leave changes on trial long enough to see periodic misses.
                // A single clean window between misses is not a recovery.
                sample.stable++
                if (sample.failedWidth && sample.previousMs < budget * 0.8) sample.fastWindows++
                const recent = Math.max(sample.previousMs, sample.olderMs)
                // Sustained spare capacity lets light scenes recover between
                // unrelated bursts without waiting through a long backoff.
                // Fast fence polls alone cannot cancel a failed WebGL trial.
                const recoverAfter = polled && sample.probeAfter > 30 ? sample.probeAfter : 6
                const light = sample.stable >= recoverAfter && sample.gpuMs > 0 && recent < budget * 0.8 &&
                    (polled || sample.gpuMs < budget * 0.6)
                if (sample.stable >= 6) {
                    sample.trial = null
                    // Work at the larger size may build up for several seconds.
                    // Keep the known good size until the next recovery interval.
                    if (sample.probe && (light || sample.stable >= 30)) {
                        sample.probeAfter = 30
                        sample.probe = null
                    }
                    // A settled queue can respond to new missed refreshes.
                    if (sample.sparse?.busy && sample.gpuMs > 0 && sample.gpuMs <= budget * 1.1) {
                        sample.sparse = null
                    }
                }
                // A WebGL fence can be observed on the next refresh even
                // for cheap work. Still require a recent fast completion.
                const headroom = budget * (polled ? 1.1 : 0.8)
                if (!fastDisplay && sample.olderMs < Infinity && sample.gpuMs > headroom) {
                    sample.lastPressure = sample.stable
                }
                if (scale === 1 || (!light && sample.stable - (sample.lastPressure || 0) < sample.probeAfter)) return
                if (sample.pending || (!fastDisplay && sample.gpuMs > 0 &&
                    (!spare || sample.previousMs > headroom))) return
                const next = Math.min(1, scale * 1.1)
                // Occasional fast WebGL polls can hide a saturated GPU.
                // Require sustained spare time to retry the same width, but
                // let a lighter workload recover even with coarse polling.
                if (sample.failedWidth && Math.round(next * this._width) >= sample.failedWidth) {
                    if (sample.stable < PREVIEW_MAX_RETRY_WINDOWS && sample.fastWindows * 2 < sample.stable) return
                    sample.failedWidth = 0
                }
                sample.probe = scale
                scale = next
            } else if (cadence <= target && sample.stable >= 6 && sample.gpuMs > 0 &&
                !backlog && (!busy || sample.slow < 3) && sample.pressure < 2) {
                // A brief stall with no GPU backlog does not disprove a working size.
                return
            } else if (sample.probe) {
                if (polled && (backlog || (overloadedProbe && sample.previousMs > sample.olderMs))) {
                    sample.failedWidth = Math.round(scale * this._width)
                }
                scale = sample.probe
                sample.probe = null
                sample.probeAfter = Math.min(PREVIEW_MAX_RETRY_WINDOWS, sample.probeAfter * 2)
            } else if (cadence <= target && spare && !sample.sparse) {
                // Refreshes lost outside the GPU cannot be regained by reducing detail.
                return
            } else if (cadence <= target && sample.sparse && !queued) {
                // Irregular stalls can recur long after a clean trial. Compare
                // with the last sustained size instead of shrinking again.
                if (!sample.sparse.busy && !busy) scale = sample.sparse.scale
                sample.limit = { scale, ms: budget }
                sample.sparse = null
                sample.trial = null
            } else if (sample.trial && cadence >= sample.trial.ms * 0.98 && cadence > target) {
                // Give work queued at the previous size one window to drain.
                if (!sample.trial.draining && sample.gpuMs > budget * 3) {
                    sample.trial.draining = true
                    return
                }
                // A refresh limit or CPU bottleneck does not improve with
                // fewer pixels. Restore detail until the cadence changes.
                sample.limit = sample.trial
                sample.trial = null
                scale = 1
            } else {
                // A pixel-bound pass costs approximately the square of its scale.
                // Reserve headroom for fixed work and thermal variation.
                sample.anticipated = average <= target ? (sample.anticipated || 0) + 1 : 0
                sample.sparse = cadence <= target ? { scale, busy: busy || sample.pressure >= 2 } : null
                const cost = sample.sparse ? Math.min(average, budget * 1.25) : typical
                scale = Math.max(0.25, scale * Math.sqrt(0.75 * budget / cost))
                if (scale === sample.scale) {
                    sample.stable = sample.lastPressure = 0
                    sample.trial = null
                    return
                }
                // A rollback can still leave the GPU overloaded. Remember
                // the smaller size it had to abandon, too, without treating
                // the initial full-resolution load as a failed trial.
                if (polled && sample.scale < 1 && (backlog || (busy && sample.pressure))) {
                    sample.failedWidth = Math.min(sample.failedWidth || Infinity, Math.round(sample.scale * this._width))
                }
                sample.trial = { scale: sample.scale, ms: cadence }
            }
        }
        pipeline.setPreviewScale(scale)
        if (scale === 1 && !sample.probe) sample.sparse = null
        sample.pending = null
        sample.gpuMs = 0
        sample.lastPressure = 0
        sample.fastWindows = 0
        sample.slow = 0
        sample.backlog = false
        sample.previousMs = sample.olderMs = Infinity
        sample.scale = scale
        sample.stable = 0
        sample.late = sample.limit && sample.limit.ms <= target ? 60 : 0
        sample.warmup = 6
    }

    /** @private Sample completion without waiting in the animation loop. */
    _measurePreviewWork(pipeline, start) {
        const sample = this._previewTiming
        if (!sample || sample.pending ||
            sample.graph !== pipeline.graph || !pipeline.backend.waitForIdle) return
        // Take follow-up samples only while confirming a possible backlog.
        if (sample.frames !== 10 && !(sample.frames > 10 && sample.frames < 19 &&
            sample.slow > 0 && sample.slow < 3)) return
        if (sample.frames === 10) sample.polls = 0
        const pending = sample.pending = pipeline.backend.waitForIdle()
        pending.then(() => {
            if (sample.pending !== pending || this._previewTiming !== sample) return
            if (sample.polls != null) sample.polls++
            // A single delayed completion can reflect unrelated GPU work.
            // Keep the quickest recent completion at this render size.
            const elapsed = performance.now() - start
            sample.gpuMs = Math.min(elapsed, sample.previousMs ?? Infinity, sample.olderMs ?? Infinity)
            sample.slow = elapsed > PREVIEW_FRAME_MS * 1.1 ? (sample.slow || 0) + 1 : 0
            // Distinguish a rising queue from jitter, and a deep backlog
            // from work that is already draining after a size change.
            const rising = elapsed > sample.olderMs + 2 && sample.olderMs < sample.previousMs &&
                sample.previousMs < elapsed
            const backedUp = sample.gpuMs > PREVIEW_FRAME_MS * 3 && elapsed >= sample.olderMs - 2
            // A fence polled on successive refreshes can report the same
            // delay twice before the next sample jumps by half a frame.
            const polled = pipeline.backend.getName?.() === 'WebGL2'
            const stalled = polled && elapsed > PREVIEW_FRAME_MS * 1.75 &&
                elapsed - sample.previousMs > PREVIEW_FRAME_MS * 0.5 && Math.abs(sample.olderMs - sample.previousMs) < 1
            // A brief dip between slow polls can hide a queue that then
            // slips another full refresh while already several frames deep.
            const deep = sample.gpuMs > PREVIEW_FRAME_MS * 2 && elapsed - sample.olderMs > PREVIEW_FRAME_MS
            sample.jumped = polled && sample.slow >= (deep ? 4 : 5) && elapsed > PREVIEW_FRAME_MS * 3 &&
                elapsed > sample.olderMs + 2 && elapsed - sample.previousMs > PREVIEW_FRAME_MS
            sample.rising = sample.backlog && rising
            sample.backlog = sample.slow >= 3 && (rising || backedUp || stalled || sample.jumped)
            sample.olderMs = sample.previousMs
            sample.previousMs = elapsed
            sample.pending = null
        }, () => {
            if (sample.pending === pending) sample.pending = sample.polls = null
        })
    }

    /**
     * Stop the animation loop
     */
    stop() {
        this._isRunning = false
        this._renderLoopGeneration++
        this._loopSimPending = null
        this._pipeline?.setLoopRunning?.(false)
        if (this._animationFrameId !== null) {
            cancelAnimationFrame(this._animationFrameId)
            this._animationFrameId = null
        }
        try {
            this.restorePreviewResolution()
        } catch (error) {
            if (this._onError) this._onError(error)
            else console.error('Preview restore error:', error)
        }
    }

    /**
     * Sync the pipeline's internal time reference.
     * Call this when pausing to ensure subsequent paused renders have deltaTime = 0.
     * @param {number} normalizedTime - The normalized time value (0-1) to sync to
     */
    syncTime(normalizedTime) {
        this._sceneBindings?.signalClock?.seek(normalizedTime)
        this._cameraBindings?.signalClock?.seek(normalizedTime)
        for (const { bindings } of ownItems(this._sceneSequence?.draws ?? [])) {
            bindings.signalClock?.seek(normalizedTime)
        }
        if (this._pipeline) {
            this._pipeline.syncTime(normalizedTime)
        }
    }

    /** @private Wait for any in-flight paced WebGPU simulation render to settle. */
    async _waitForSimRenderQueue() {
        while (this._simRenderQueue || this._loopGpuInFlight?.length > 0) {
            const pending = this._simRenderQueue
            if (pending) {
                try {
                    await pending
                } catch {
                    // Render errors are reported through _onError on the render path.
                }
                if (this._simRenderQueue === pending && !(this._loopGpuInFlight?.length > 0)) break
                continue
            }
            await Promise.allSettled(ownItems(this._loopGpuInFlight))
        }
    }

    /** @private Track a single-step live-loop WebGPU submission without blocking vsync. */
    _trackLoopGpuWork(promise, backend) {
        if (!promise || typeof promise.then !== 'function') return promise
        const inFlight = (this._loopGpuInFlight ??= [])
        const tracked = promise.catch(() => {})
        const cleanup = () => {
            const count = safeArrayLength(inFlight)
            for (let i = 0; i < count; i++) {
                if (Object.hasOwn(inFlight, i) && inFlight[i] === tracked) {
                    removeOwnItem(inFlight, i)
                    break
                }
            }
        }
        appendOwnArrayItem(inFlight, tracked)
        tracked.then(cleanup, cleanup)
        backend?.trackPendingFrameWork?.(tracked)
        return tracked
    }

    /** @private Register a paced WebGPU render promise on the renderer and backend. */
    _trackSimRender(promise, backend) {
        const tracked = promise.finally(() => {
            if (this._simRenderQueue === tracked) this._simRenderQueue = null
        })
        this._simRenderQueue = tracked
        backend?.trackPendingFrameWork?.(tracked)
        return tracked
    }

    /** @private Serialize a WebGPU simulation render behind any in-flight frame. */
    _enqueueSimRender(fn) {
        const prev = this._simRenderQueue
        const inFlight = this._loopGpuInFlight
        const prevLoopGpu = inFlight?.length > 0 ? Array.from(ownItems(inFlight)) : null
        const backend = this._pipeline?.backend
        const next = (async () => {
            if (prev) {
                try {
                    await prev
                } catch {
                    // Prior frame error already handled.
                }
            }
            if (prevLoopGpu) {
                await Promise.allSettled(ownItems(prevLoopGpu))
            }
            if (this._isDisposed || this._isContextLost) return
            return await fn()
        })()
        return this._trackSimRender(next, backend)
    }

    /** @private Core body of render(), synchronous for single-step and WebGL2 frames. */
    async _renderFrameBody(normalizedTime, { queued = false } = {}) {
        const pipeline = this._pipeline
        const sequence = this._sceneSequence
        // A tiled render draws a window of a provider overlay traced from the
        // full image. Wait for a pending trace so that the single render after
        // setTileRegion draws the tile's overlay, as the tiled-rendering
        // contract states. With no pending trace this awaits nothing.
        if (this._tileRegion && pipeline?.whenAsyncInitsSettled) await pipeline.whenAsyncInitsSettled()
        if (sequence !== this._sceneSequence) return
        if (sequence) {
            // Captures need their own complete sequence. The last scene image
            // alone cannot stand in for any earlier draw.
            while (this._sceneRenderPending) {
                await this._sceneRenderPending
                if (sequence !== this._sceneSequence) return
            }
            try {
                const timeMs = normalizedTime * this._loopDuration * 1000
                if (await this._renderPreparedScenes(sequence, timeMs, normalizedTime) &&
                    sequence === this._sceneSequence) {
                    this._lastPassCount = pipeline.lastPassCount
                    this._frameCount++
                }
            } catch (err) {
                console.error('Render error:', err)
                this._onError?.(err)
            }
            return
        }
        const simulationScene = this._isScene && pipeline?.hasSimulation && !this._isContextLost
        // The scene renders at its chain's place in the program: the chains
        // before it render first, so it reads this frame of what they write.
        // A render that starts while a scene render is in flight reuses that
        // render, as the live loop does, and renders its frame whole after it.
        const splitScene = this._isScene && pipeline && !pipeline.hasSimulation && !this._isContextLost && !this._sceneRenderPending
        if (this._isScene) this._beginSceneFrameView(!this._sceneRenderPending)
        let split = null
        let pacedSceneSteps = false
        if (simulationScene || splitScene) {
            try {
                if (simulationScene) {
                    const paced = pipeline.usesPacedWebGPUSteps?.()
                        ? pipeline.advancePaced?.(normalizedTime)
                        : null
                    if (paced) {
                        pacedSceneSteps = true
                        await (queued ? paced : this._trackSimRender(paced, pipeline.backend))
                        if (this._isDisposed || this._isContextLost || this._pipeline !== pipeline) return
                    } else if (!pipeline.usesPacedWebGPUSteps?.()) {
                        pipeline.advance(normalizedTime)
                    }
                    pipeline.endSceneSplit()
                } else {
                    split = pipeline.renderBeforeScene(normalizedTime)
                }
            } catch (err) {
                console.error('Render error:', err)
                if (this._onError) this._onError(err)
                return
            }
        }

        if (this._isScene) {
            await this._renderScene(normalizedTime * this._loopDuration * 1000, normalizedTime)
        }
        // A split that will not finish here gives its surfaces their
        // frame-start bindings back: the context was lost, or the pipeline was
        // replaced, during the scene render.
        if (split && (this._isContextLost || this._pipeline !== pipeline || this._sceneSequence)) pipeline.cancelSceneSplit(split)
        if (this._sceneSequence) return

        if (this._pipeline && !this._isContextLost && !this._isDisposed) {
            try {
                if (this._isScene) this._presentSceneView()
                // A split that ended before its scene image landed renders
                // whole instead, so the frame is still drawn and presented.
                if (simulationScene && this._pipeline === pipeline) {
                    this._pipeline.draw()
                    if (pacedSceneSteps && pipeline.backend?.waitForSubmittedWork) {
                        const drain = pipeline.backend.waitForSubmittedWork()
                        await (queued ? drain : this._trackSimRender(drain, pipeline.backend))
                    }
                } else if (!(split && this._pipeline === pipeline && pipeline.renderAfterScene(split))) {
                    const activePipeline = this._pipeline
                    if (activePipeline.usesPacedWebGPUSteps?.()) {
                        const paced = activePipeline.renderPaced(normalizedTime)
                        if (paced) {
                            const finish = (async () => {
                                await paced
                                if (this._pipeline === activePipeline && !this._isContextLost && !this._isDisposed) {
                                    this._lastPassCount = activePipeline.lastPassCount
                                    this._frameCount++
                                }
                            })()
                            await (queued ? finish : this._trackSimRender(finish, activePipeline.backend))
                            return
                        }
                    } else {
                        activePipeline.render(normalizedTime)
                    }
                }
                this._lastPassCount = this._pipeline.lastPassCount
                this._frameCount++
            } catch (err) {
                console.error('Render error:', err)
                if (this._onError) {
                    this._onError(err)
                }
            }
        }
    }

    /**
     * Render a single frame at a specific time.
     * For 2D programs without a scene, tiled WebGPU simulation, in-flight
     * paced work, or multi-step WebGPU simulation catch-up, the frame submits
     * before returning. For scene programs, tiled renders of WebGPU
     * simulations, or WebGPU simulations with multi-step catch-up or in-flight
     * paced work, steps and draw complete asynchronously; callers whose
     * readback follows render() must await the returned promise.
     * @param {number} normalizedTime - Time value 0-1
     * @returns {Promise<void>}
     */
    async render(normalizedTime) {
        if (this._pipeline?.isCompiling) return
        this._previewTiming = null
        if (this._pipeline?.previewSize) this._pipeline.setPreviewScale(1)
        if (this._gaussianEditPending) await this._gaussianEditPending
        // Scene programs draw into SCENE_COLOR_TEXTURE at the scene chain's
        // place in the program: after the chains before it, and before the
        // pipeline passes that blit it into its surface and run the rest.
        // Awaited, so a single-shot render + readback sees the scene it just
        // asked for rather than the previous frame's.
        //
        // Non-paced 2D renders avoid awaiting unconditionally so single-step
        // and non-simulation frames submit before render() returns. Paced
        // WebGPU simulations in multi-step catch-up, tiled simulation renders,
        // and renders queued behind in-flight paced work complete
        // asynchronously, so callers that read back must await render().
        // A scene program with simulation state advances the simulation
        // first, so the scene samples this render's state, then draws.
        //
        // The program camera is checked first. A refused request does no
        // work: no simulation step, scene state, pass or frame count, and it
        // reports every time, so a capture never takes an old frame for it.
        const refusal = this._sceneSequence ? null : this._preflightCamera(normalizedTime)
        if (refusal) {
            console.error('Render error:', refusal)
            if (this._onError) this._onError(refusal)
            return
        }
        if (
            this._simRenderQueue ||
            this._loopGpuInFlight?.length > 0 ||
            (this._tileRegion && this._pipeline?.usesPacedWebGPUSteps?.())
        ) {
            return this._enqueueSimRender(() => this._renderFrameBody(normalizedTime, { queued: true }))
        }
        return this._renderFrameBody(normalizedTime)
    }

    /**
     * Draw the scene tree into SCENE_COLOR_TEXTURE, if this is a scene
     * program. No-op otherwise. Runs between the passes before the scene's
     * chain and the rest, so the pipeline's blit carries the result into its
     * surface the same frame.
     * @private
     * @param {number} timeMs - Timestamp to advance the scene clock with
     * @param {number} normalizedTime - Shared animation loop position in [0, 1]
     */
    async _renderScene(timeMs, normalizedTime) {
        if (!this._isScene || !this._sceneRenderer || !this._sceneTree) return
        // A scene render spans await points — shader compilation when the light
        // count changes, and GPU backpressure. Reuse the in-flight one rather
        // than starting a second pass over the same textures and queueing
        // unbounded work behind it.
        if (this._sceneRenderPending) return this._sceneRenderPending

        // The promise stored in _sceneRenderPending is the *guarded* one. Every
        // frame that reuses an in-flight render awaits this exact object, so
        // handing back a raw one turns a scene failure into an unhandled
        // rejection on the reusing frame: it skips that frame's pipeline run
        // and never reaches _onError. _runSceneRender absorbs the failure, so
        // this promise resolves, always.
        //
        // .finally() callbacks never run synchronously, so `pending` is always
        // assigned by the time the field is cleared — even if the render body
        // fails before its first await.
        const pending = this._runSceneRender(timeMs, normalizedTime).finally(() => {
            if (this._sceneRenderPending === pending) this._sceneRenderPending = null
        })
        this._sceneRenderPending = pending
        return pending
    }

    /**
     * Draw an internally staged sequence without installing a scene as the
     * live tree. The pipeline owns the intervening passes and presentation.
     * @private
     */
    async _renderPreparedScenes(prepared, timeMs, normalizedTime, presentationTimestamp, loopGeneration) {
        const pipeline = this._pipeline
        const renderer = this._sceneRenderer
        const graph = pipeline?.graph
        const draws = graph?.sceneDraws
        if (!renderer || !draws || draws.length < 2 || !prepared || prepared.graph !== graph ||
            this._sceneRenderPending || pipeline.isCompiling || pipeline.hasSimulation) return false
        const { clock, draws: states, generation } = prepared
        const view = this._view
        const target = pipeline.backend?.textures?.get(SCENE_COLOR_TEXTURE)
        const current = () => this._isLifecycleCurrent(generation) && !this._isDisposed && !this._isContextLost &&
            this._view === view && pipeline.viewContext === view && renderer.viewContext === view &&
            this._pipeline === pipeline && pipeline.graph === graph && graph.sceneDraws === draws &&
            this._sceneRenderer === renderer && pipeline.backend?.textures?.get(SCENE_COLOR_TEXTURE) === target
        const matches = (state, draw) => draw && state?.draw === draw && state.ir === draw.ir
        const drawCount = safeArrayLength(draws)
        if (!target || !current() || drawCount <= 0 || safeArrayLength(states) !== drawCount) return false
        for (let i = 0; i < drawCount; i++) {
            if (!Object.hasOwn(draws, i) || !Object.hasOwn(states, i) || !matches(states[i], draws[i])) return false
        }

        const previousClock = { ...clock }
        const restore = []
        const ownsFrame = () => this._sceneRenderPending === pending && !pipeline.isCompiling && current() &&
            (loopGeneration === undefined || (this._isRunning && this._renderLoopGeneration === loopGeneration))
        const drawScene = async (draw, previousSurface) => {
            const state = Object.hasOwn(states, restore.length) ? states[restore.length] : undefined
            if (!ownsFrame() || !matches(state, draw)) return false
            const { tree, bindings } = state
            if (!restore.length) {
                // The first draw replaces scene_color, even if the final
                // output is never submitted. It is no longer a fallback.
                this._sceneImage = undefined
                clock.tick(timeMs)
            }
            appendOwnArrayItem(restore, this._keepScenePhase(tree, bindings))
            this._setScenePhase(normalizedTime, tree, bindings)
            await renderer.render(tree, clock, SCENE_COLOR_TEXTURE, this._tileRegion, null, previousSurface)
            return ownsFrame()
        }

        // Install the shared guard before the first draw. As in _renderScene,
        // observers of the pending frame must not inherit a rejected promise.
        let releaseView = false
        let restoreView
        const frame = Promise.resolve().then(() => {
            if (!ownsFrame()) return false
            // An uninstalled preview still needs to stage the program camera.
            if (this._programCamera !== graph.camera) this._stageProgramCamera(graph.camera)
            const keepView = this._keepPreparedView(prepared)
            if (!Object.hasOwn(states, 0)) return false
            const refusal = this._preflightCamera(normalizedTime, states[0].bindings)
            if (refusal) throw refusal
            restoreView = keepView
            if (!view.held) {
                view.hold()
                releaseView = true
            }
            this._beginSceneFrameView(true)
            return pipeline.renderSceneSequence(normalizedTime, draws, drawScene, presentationTimestamp)
        })
        const pending = frame.catch(() => false)
        this._sceneRenderPending = pending
        let presented = false
        try {
            presented = await frame
            return presented
        } finally {
            const owner = this._sceneRenderPending === pending
            if (owner) {
                if (releaseView) view.release()
                this._sceneRenderPending = null
            }
            if (!presented) {
                Object.assign(clock, previousClock)
                for (const undo of ownItems(restore)) undo()
                if (owner && current()) restoreView?.()
            }
        }
    }

    /** @private Keep the Canvas view of the committed output, independent of scene_color. */
    _keepPreparedView(prepared) {
        const camera = this._camera
        const fields = { ...programCameraState(camera) }
        const writes = []
        SET_FOR_EACH.call(programCameraWrites(camera), key => appendOwnArrayItem(writes, key))
        const literals = this._cameraLiteralPending
        const previous = (prepared.previousView ??= new ViewContext(camera))
        previous.copyFrom(this._view)
        return () => {
            this._view.copyFrom(previous)
            this._pipeline.writeViewGlobals()
            this._cameraLiteralPending = literals
            // Never undo a host edit made during the draw. Overrides consumed
            // by the failed sample still belong to the next successful one.
            const recent = programCameraWrites(camera)
            SET_FOR_EACH.call(recent, key => { delete fields[key] })
            try {
                commitProgramCamera(camera, fields)
            } catch (error) {
                // A new target can coincide with the old position. Keep the
                // host's valid camera in that case, without masking a draw error.
                if (!SET_SIZE.call(recent) || !(error instanceof RangeError)) throw error
            }
            for (const key of ownItems(writes)) SET_ADD.call(recent, key)
        }
    }

    /** @private Stage literal fields for the program's first valid camera sample. */
    _stageProgramCamera(programCamera) {
        this._programCamera = programCamera ?? null
        this._cameraBindings = null
        this._cameraRefusing = false
        this._cameraLiteralPending = null
        clearProgramCameraWrites(this._camera)
        if (!programCamera) return
        const literal = {}
        for (const { 0: name, 1: value } of ownItems(Object.entries(programCamera.fields))) {
            if (!arrayIncludes(programCamera.bound, name)) literal[name] = value
        }
        this._cameraLiteralPending = literal
    }

    /**
     * Take a compiled program's camera (compileGraph's graph.camera) as the
     * renderer's camera. Its literal fields commit with the first valid
     * camera; here, when the camera is valid at the last rendered time, so a
     * host reads the program's camera as soon as compile() resolves.
     * Otherwise the camera stays as it was until a frame's camera is valid.
     * The program's camera replaces what a host wrote before it.
     * @private
     * @param {{fields: object, bound: string[]}|null|undefined} programCamera
     */
    _commitProgramCamera(programCamera, bindings = this._sceneBindings) {
        this._stageProgramCamera(programCamera)
        if (!programCamera) return
        const cameraBindings = bindings ?? collectCameraBindings(programCamera, this._loopDuration)
        if (!bindings) this._cameraBindings = cameraBindings
        // The new scene is still staged. Preview its camera with its own
        // history, without consuming a step before the first rendered frame.
        const restore = cameraBindings?.signalClock?.keep()
        try {
            this._preflightCamera(this.lastTime ?? 0, cameraBindings)
        } finally {
            restore?.()
        }
    }

    /**
     * Evaluate and check the program camera for one requested time, before any
     * work of that frame.
     *
     * Each bound field selects within its CAMERA_FIELDS range by the effect
     * parameters' rule (Pipeline.resolveUniformValue), with the time and the
     * external input of this request. The whole candidate is checked against
     * the camera's rules first, and committed only if it holds, so the camera
     * never holds an invalid value. A refused request leaves the camera, its
     * matrices and every other state as they were.
     *
     * A field a host wrote since the last commit, whatever its value, keeps
     * the host's value for the next frame that commits: a bound field the host
     * wrote is not evaluated for that frame, and its binding resumes after it.
     * A literal field still to commit is the host's from the write on, and
     * literal fields are never written again after their commit, so a host
     * write to one stays.
     * @private
     * @param {number} normalizedTime - The requested loop position in [0, 1]
     * @returns {Error|null} The refusal, or null when the frame may proceed
     */
    _preflightCamera(normalizedTime, bindings = this._sceneBindings ?? this._cameraBindings) {
        const programCamera = this._programCamera
        const pending = this._cameraLiteralPending
        if (!programCamera || (programCamera.bound.length === 0 && !pending)) return null
        const state = programCameraState(this._camera)
        const hostWritten = programCameraWrites(this._camera)
        const candidate = {}
        for (const { 0: name, 1: value } of ownItems(Object.entries(pending ?? {}))) {
            if (!SET_HAS.call(hostWritten, name)) candidate[name] = value
        }
        const pipeline = this._pipeline
        const restore = bindings?.signalClock?.keep()
        const refuse = message => {
            restore?.()
            const refusal = new RangeError(`The program camera at time ${normalizedTime} is refused: ${message}`)
            refusal.code = 'ERR_CAMERA_REFUSED'
            refusal.time = normalizedTime
            return refusal
        }
        if (pipeline && programCamera.bound.length) {
            const cache = new Map()
            try {
                bindings?.sampleSignals?.(normalizedTime, cache, hostWritten)
            } catch (error) {
                return refuse(error.message)
            }
            const resolve = v => isSceneSignal(v) ? evaluateSignal(v, normalizedTime, cache) : v
            for (const name of ownItems(programCamera.bound)) {
                if (SET_HAS.call(hostWritten, name)) continue
                const { 0: min, 1: max } = CAMERA_FIELDS[name].range
                const field = programCamera.fields[name]
                let value
                try {
                    value = Array.isArray(field) ? mapOwn(field, resolve) : resolve(field)
                } catch (error) {
                    return refuse(`${name}: ${error.message}`)
                }
                candidate[name] = pipeline.resolveUniformValue(value, normalizedTime, { min, max })
            }
        }
        try {
            validateProgramCamera({ ...state, ...candidate })
        } catch (error) {
            return refuse(error.message)
        }
        commitProgramCamera(this._camera, candidate)
        this._cameraLiteralPending = null
        clearProgramCameraWrites(this._camera)
        return null
    }

    /**
     * Set the view of a scene program's frame, before any pass of the frame
     * runs.
     *
     * A frame that starts a scene render latches the view once, from the
     * program camera. The scene render copies it (SceneRenderer.render), and
     * the pipeline writes it for its passes before and after the scene
     * render, so a camera write while the render is in flight reaches the
     * next frame and not part of this one. A frame that only blits the last
     * completed scene image takes the view that image was drawn with.
     * @private
     * @param {boolean} startsScene - Whether this frame starts a scene render
     */
    _beginSceneFrameView(startsScene) {
        if (startsScene) this._view.latch(this._width, this._height, this._tileRegion, this._camera)
        else this._presentSceneView()
    }

    /**
     * Give the pipeline the view of the last completed scene image, which its
     * passes composite. Before the first image, the frame keeps its own view.
     * @private
     */
    _presentSceneView() {
        // Ordered draws share the Canvas latch. Only the single-scene path
        // composites a completed scene_color image as its fallback.
        if (this._pipeline?.graph?.sceneDraws?.length > 1) return
        const presented = this._sceneRenderer?.presentedView
        if (presented) this._view.copyFrom(presented)
    }

    /**
     * Move the scene to the instant of a frame: clock, bindings, world matrices.
     * @private
     * @param {number} timeMs - Timestamp to advance the scene clock with
     * @param {number} normalizedTime - Shared animation loop position in [0, 1]
     */
    _advanceSceneState(timeMs, normalizedTime) {
        if (this._clock) {
            this._clock.tick(timeMs)
        }
        this._setScenePhase(normalizedTime)
    }

    /**
     * Keep the loop position of the scene, the values that its bindings gave it and the
     * copies that it published last.
     * @private
     * @returns {() => void} Gives them back to the scene
     */
    _keepScenePhase(tree = this._sceneTree, bindings = this._sceneBindings) {
        const phase = tree.signalPhase
        const giveBack = bindings && sceneModules ? sceneModules.keepBindingValues(bindings) : null
        const publish = tree.hasReplicateNodes ? tree.keepReplicatedInstances() : null
        return () => {
            tree.signalPhase = phase
            giveBack?.()
            publish?.()
            tree.updateWorldMatrices()
        }
    }

    /**
     * Give the scene the values that its bindings have at a loop position.
     *
     * Shared by the per-frame render and by cubemap export, which runs it once
     * for the whole six-face capture rather than once per face.
     * @private
     * @param {number} normalizedTime - Shared animation loop position in [0, 1]
     */
    _setScenePhase(normalizedTime, tree = this._sceneTree, bindings = this._sceneBindings) {
        if (tree) {
            tree.signalPhase = normalizedTime
        }
        if (bindings && bindings.length > 0 && sceneModules) {
            // The third argument is the pipeline's own externalState record —
            // the same object setMidiState/setAudioState write into — so
            // midi()/audio() scene bindings read exactly what effect
            // uniforms read, not a copy that could go stale.
            sceneModules.evaluateBindings(bindings, normalizedTime, this._pipeline?.externalState)
        }
        tree.updateWorldMatrices()
    }

    /**
     * Draw one scene frame. Reports failures through _onError rather than
     * rejecting, so callers sharing this promise can still present.
     * @private
     * @param {number} timeMs - Timestamp to advance the scene clock with
     * @param {number} normalizedTime - Shared animation loop position in [0, 1]
     */
    async _runSceneRender(timeMs, normalizedTime) {
        const generation = this._lifecycleGeneration ?? 0
        const target = this._pipeline?.backend?.textures?.get?.(SCENE_COLOR_TEXTURE)
        try {
            this._advanceSceneState(timeMs, normalizedTime)
            await this._sceneRenderer.render(
                this._sceneTree, this._clock, SCENE_COLOR_TEXTURE, this._tileRegion)
            // A resize can replace the target while lighting programs build.
            if (this._isLifecycleCurrent(generation)) this._sceneImage = target
        } catch (err) {
            if (this._isDisposed || !this._isLifecycleCurrent(generation)) return
            console.error('Scene render error:', err)
            if (this._onError) {
                this._onError(err)
            }
        }
    }

    /**
     * Render the next frame while the animation loop is stopped: advance one
     * 60 fps frame of the loop (1 / (60 * loopDuration), wrapping at 1) and
     * render once, so simulations take exactly one step.
     * @param {number} [fromTime=this.lastTime] - Normalized time to step from
     * @returns {number|null} The rendered normalized time, or null when nothing rendered
     */
    stepFrame(fromTime) {
        if (this._isRunning) {
            console.warn('[CanvasRenderer] stepFrame() renders only while the animation loop is stopped.')
            return null
        }
        if (!this._pipeline || this._isContextLost) return null
        // Outside scenes, omission resumes from the last time and null starts
        // at zero. Scenes resume queued steps for either null or undefined.
        const base = this._isScene
            ? fromTime ?? this._sceneStepTime ?? this.lastTime
            : (fromTime === undefined ? this.lastTime : fromTime ?? 0)
        if (!Number.isFinite(base) || base < 0) return null
        // A program with simulation state steps exactly one grid step of the
        // fixed-step clock, from `base`, the last time stepped or queued. After
        // a change of loop duration the clock first seeks there, so the step runs.
        if (this._pipeline.hasSimulation && this._pipeline.clock?.seekPending) this._pipeline.syncTime(base)
        const time = this._pipeline.hasSimulation
            ? this._pipeline.nextStepTime(base)
            : (base + 1 / (60 * this._loopDuration)) % 1
        if (this._isScene) {
            const pipeline = this._pipeline
            this._sceneStepTime = time
            const pending = (this._sceneStepQueue ?? Promise.resolve()).then(() => {
                if (this._pipeline === pipeline && !this._isRunning) return this._renderSingleFrame(time)
            })
            this._sceneStepQueue = pending
            const clear = () => {
                if (this._sceneStepQueue === pending) {
                    this._sceneStepQueue = null
                    this._sceneStepTime = null
                }
            }
            pending.then(clear, clear)
        } else {
            this._renderSingleFrame(time)
        }
        return time
    }

    /** @private Render one frame outside the animation loop and report it like the loop does. */
    _renderSingleFrame(time) {
        const before = this._frameCount
        const isScene = this._isScene
        const rendered = this.render(time)
        const report = () => {
            if (this._frameCount !== before && this._onFrame) this._onFrame(this._frameCount)
        }
        if (isScene || this._simRenderQueue) return rendered.then(report)
        report()
    }

    /** @private Main render loop */
    async _renderLoop(time) {
        if (!this._isRunning) return

        const loopGeneration = this._renderLoopGeneration
        // Schedule the next animation frame upfront so WebGPU simulation loops
        // stay phase-locked to vsync instead of missing the compositor commit
        // cutoff while waiting for GPU queue completion.
        this._animationFrameId = requestAnimationFrame(this._boundRenderLoop)
        if (this._gaussianEditPending || this._pipeline?.isCompiling) return

        const pacedWebGPU = Boolean(this._pipeline?.usesPacedWebGPUSteps?.())
        if (pacedWebGPU && this._loopSimPending) return

        const pendingToken = {}
        const clearLoopPending = () => {
            if (this._loopSimPending === pendingToken) {
                this._loopSimPending = null
            }
        }

        const runLoopTick = async ({ queued = false } = {}) => {
            if (!this._isRunning || this._isDisposed || this._renderLoopGeneration !== loopGeneration) return
            const elapsedSeconds = Math.max(0, time - this._loopStartTime) / 1000
            const normalizedTime = (elapsedSeconds % this._loopDuration) / this._loopDuration

            // Scene programs draw into SCENE_COLOR_TEXTURE after the chains before
            // the scene, so the pipeline's blit picks the result up this frame.
            //
            // A render already in flight is deliberately NOT awaited here. One can
            // span many frames — SceneRenderer.render() recompiles shaders when the
            // light count changes — and blocking every rAF frame on it would stall
            // the whole canvas for that duration. Skipping to the pipeline blits
            // the last completed scene texture instead, and the in-flight render
            // lands on whichever frame it finishes in. Single-shot render() keeps
            // the strict await: a capture must see the frame it asked for.
            // Same _isScene gate as render(): a 2D frame has no scene to wait for,
            // and awaiting anyway moves every draw out of the rAF callback and into
            // a microtask after it.
            const deferRender = this._pipeline && this._pipeline.shouldDeferRender?.()
            const sequence = this._sceneSequence
            // A frame that draws from the camera checks it first: a program with
            // no scene, or a scene frame that starts a render. A refused frame
            // does no work and keeps the last image; the loop stays alive and
            // reports once for each run of refused frames.
            if (!sequence && !deferRender && this._pipeline && (!this._isScene || !this._sceneRenderPending)) {
                const refusal = this._preflightCamera(normalizedTime)
                if (refusal) {
                    if (!this._cameraRefusing) {
                        this._cameraRefusing = true
                        console.error('Render loop error:', refusal)
                        if (this._onError) this._onError(refusal)
                    }
                    return
                }
                this._cameraRefusing = false
            }
            // A scene program with simulation state advances the simulation before
            // the scene render, so the scene samples this render's state.
            const pipeline = this._pipeline
            const simulationScene = !deferRender && this._isScene && pipeline?.hasSimulation
            let advanced = false
            // A frame that starts a scene render renders the chains before the
            // scene first, as render() does. A frame that composites the last
            // completed scene image, while a render is in flight, renders whole.
            // A frame that renders whole while this one waits for its scene ends
            // this frame's split (Pipeline.render()); this frame then renders
            // whole too when its scene image lands.
            let split = null
            if (!sequence && !deferRender && this._isScene && !this._sceneRenderPending) {
                this._beginSceneFrameView(true)
                try {
                    if (simulationScene) {
                        if (pipeline.usesPacedWebGPUSteps?.()) {
                            const paced = pipeline.advancePaced(normalizedTime)
                            if (paced) {
                                this._loopSimPending = pendingToken
                                await (queued ? paced : this._trackSimRender(paced, pipeline.backend))
                                if (!this._isRunning || this._isDisposed || this._isContextLost || this._pipeline !== pipeline) return
                            }
                        } else {
                            pipeline.advance(normalizedTime)
                        }
                        pipeline.endSceneSplit()
                        advanced = true
                    } else if (pipeline) {
                        split = pipeline.renderBeforeScene(normalizedTime)
                    }
                } catch (err) {
                    console.error('Render loop error:', err)
                    if (this._onError) this._onError(err)
                    return
                }
                await this._renderScene(time, normalizedTime)
                // Teardown, a lost context or a replaced pipeline can land while
                // the scene render is in flight. A split frame that will not
                // finish gives its surfaces their frame-start bindings back.
                if (split && (!this._isRunning || this._isContextLost || this._pipeline !== pipeline || this._sceneSequence)) {
                    pipeline.cancelSceneSplit(split)
                }
                if (!this._isRunning || this._sceneSequence) return
            }

            if (deferRender) {
                // An output sink is behind (for example an encoder backlog). Skip
                // this draw so the sink's GPU work can complete; time still advances.
                this._deferredFrameCount++
            } else if (!sequence && this._isScene && this._pipeline?.backend?.textures?.get?.(SCENE_COLOR_TEXTURE) !== this._sceneImage) {
                // Subsequent ticks can reuse a finished scene, but a fresh
                // target has nothing to composite until its first draw.
                if (split) pipeline.cancelSceneSplit(split)
            } else if (this._pipeline) {
                try {
                    const renderStart = performance.now()
                    const activePipeline = this._pipeline
                    // The passes composite the last completed scene image: this
                    // frame's, or, while a render is in flight, the one before.
                    if (this._isScene && !sequence) this._presentSceneView()
                    if (sequence) {
                        if (this._sceneRenderPending ||
                            !await this._renderPreparedScenes(sequence, time, normalizedTime, undefined, loopGeneration) ||
                            this._sceneSequence !== sequence || !this._isRunning ||
                            this._renderLoopGeneration !== loopGeneration) return
                        this._cameraRefusing = false
                    } else if (simulationScene && activePipeline === pipeline) {
                        if (!advanced) {
                            if (pipeline.usesPacedWebGPUSteps?.()) {
                                const paced = pipeline.advancePaced(normalizedTime)
                                if (paced) {
                                    this._loopSimPending = pendingToken
                                    await (queued ? paced : this._trackSimRender(paced, pipeline.backend))
                                    if (!this._isRunning || this._isDisposed || this._isContextLost || this._pipeline !== pipeline) return
                                }
                            } else {
                                pipeline.advance(normalizedTime)
                            }
                        }
                        pipeline.draw()
                    } else if (!(split && activePipeline === pipeline && pipeline.renderAfterScene(split))) {
                        if (activePipeline.usesPacedWebGPUSteps?.()) {
                            // Live loop tracks post-draw GPU completion in _loopGpuInFlight
                            // instead of blocking the next vsync on a final queue drain,
                            // allowing short multi-step catch-ups to recover back to 60Hz.
                            const paced = activePipeline.renderPaced(normalizedTime, undefined, { drainAfterDraw: false })
                            if (paced) {
                                this._loopSimPending = pendingToken
                                await (queued ? paced : this._trackSimRender(paced, activePipeline.backend))
                                if (this._isDisposed || this._isContextLost || this._pipeline !== activePipeline) return
                            }
                        } else {
                            this._fitPreview(activePipeline, time)
                            activePipeline.render(normalizedTime)
                            if (this._previewTiming?.eligible) this._measurePreviewWork(activePipeline, renderStart)
                        }
                    }
                    const renderEnd = performance.now()

                    // Track frame time for jitter measurement
                    const frameTime = renderEnd - renderStart
                    this._frameTimeBuffer[this._frameTimeIndex] = frameTime
                    this._frameTimeIndex = (this._frameTimeIndex + 1) % this._frameTimeBufferSize
                    if (this._frameTimeCount < this._frameTimeBufferSize) {
                        this._frameTimeCount++
                    }
                    this._lastRenderTime = frameTime
                    this._lastPassCount = activePipeline.lastPassCount

                    this._frameCount++

                    // On WebGPU simulations, track up to two in-flight single-step
                    // submissions so 60Hz rendering stays pipelined without GPU
                    // bubbles while heavy workloads never pile up unboundedly.
                    // Register before _onFrame so a synchronous stop()+render()
                    // or readPixels() inside onFrame waits on this submission.
                    if (pacedWebGPU && activePipeline.backend?.waitForSubmittedWork) {
                        this._trackLoopGpuWork(activePipeline.backend.waitForSubmittedWork(), activePipeline.backend)
                    }

                    if (this._onFrame) {
                        this._onFrame(this._frameCount)
                    }
                } catch (err) {
                    if (sequence && err?.code === 'ERR_CAMERA_REFUSED') {
                        if (this._cameraRefusing) return
                        this._cameraRefusing = true
                    }
                    console.error('Render loop error:', err)
                    if (this._onError) {
                        this._onError(err)
                    }
                }
            }

            // FPS measurement
            this._fpsFrameCount++
            const fpsElapsed = time - this._fpsLastUpdateTime
            if (fpsElapsed >= 1000) {
                this._currentFPS = Math.round((this._fpsFrameCount * 1000) / fpsElapsed)
                this._fpsFrameCount = 0
                this._fpsLastUpdateTime = time

                if (this._onFPS) {
                    this._onFPS(this._currentFPS)
                }
            }

            this._lastFrameTime = time
        }

        if (!pacedWebGPU) {
            return runLoopTick({ queued: false })
        }

        if (this._simRenderQueue || this._isScene) {
            this._loopSimPending = pendingToken
            try {
                await this._enqueueSimRender(() => runLoopTick({ queued: true }))
            } finally {
                clearLoopPending()
            }
            return
        }

        const maxLoopInFlight = 2
        if ((this._loopGpuInFlight?.length ?? 0) >= maxLoopInFlight) {
            this._loopSimPending = pendingToken
            try {
                while ((this._loopGpuInFlight?.length ?? 0) >= maxLoopInFlight) {
                    const oldest = this._loopGpuInFlight[0]
                    await oldest
                    if (!this._isRunning || this._isDisposed || this._isContextLost || this._renderLoopGeneration !== loopGeneration) {
                        return
                    }
                }
                if (this._simRenderQueue) {
                    await this._enqueueSimRender(() => runLoopTick({ queued: true }))
                    return
                }
                await runLoopTick({ queued: false })
            } finally {
                clearLoopPending()
            }
            return
        }

        try {
            await runLoopTick({ queued: false })
        } finally {
            clearLoopPending()
        }
    }

    // =========================================================================
    // Pipeline Lifecycle
    // =========================================================================

    /** @private Invalidate pending lifecycle work and record unsafe backend generations. */
    _advanceLifecycle({ backendLost = false } = {}) {
        this._lifecycleGeneration = (this._lifecycleGeneration ?? 0) + 1
        if (backendLost) {
            this._lastBackendInvalidationGeneration = this._lifecycleGeneration
        }
        return this._lifecycleGeneration
    }

    /** @private */
    _isLifecycleCurrent(generation) {
        return (this._lifecycleGeneration ?? 0) === generation
    }

    /** @private Dispose a runtime result that completed after its lifecycle was invalidated. */
    _disposeStalePipeline(pipeline, generation) {
        if (!pipeline || pipeline === this._pipeline) return
        const backendLost = (this._lastBackendInvalidationGeneration ?? -1) > generation
        try {
            pipeline.dispose?.(backendLost ? { backendLost: true } : {})
        } catch (err) {
            console.warn('Failed to dispose stale pipeline', err)
        }
    }

    /**
     * Reset the canvas element (for backend switching)
     */
    resetCanvas() {
        this._replaceCanvas(this._canvasContainer || this._canvas?.parentNode || null)
    }

    /**
     * @private Put a fresh copy of the canvas in its place inside `parent`,
     * or, for a canvas outside the document (`parent` null), in its place as
     * the renderer's canvas. A canvas keeps the context type that it got
     * first, and a context the browser does not restore stays lost, so both
     * need a new canvas element.
     * @param {Node|null} parent - The canvas's parent node
     */
    _replaceCanvas(parent) {
        if (!this._canvas) {
            return
        }

        const newCanvas = this._canvas.cloneNode(false)
        newCanvas.id = this._canvas.id
        newCanvas.width = this._canvas.width
        newCanvas.height = this._canvas.height

        if (parent) {
            parent.replaceChild(newCanvas, this._canvas)
        }
        this._removeContextLossHandlers()
        this._canvas = newCanvas
        this._setupCanvasObserver()

        // A lost context belonged to the canvas we just discarded, and its
        // webglcontextrestored event can never fire now. Without this reset,
        // render() stays a silent no-op on every future backend — the render
        // loop keeps drawing but single-frame renders (exports) stay black.
        this._isContextLost = false

        // Re-attach context loss listeners to new canvas
        this._setupContextLossHandlers()
    }

    /** @private Clear scene state, optionally disposing the live SceneRenderer. */
    _clearSceneState({ disposeRenderer = false } = {}) {
        const sceneRenderer = this._sceneRenderer
        this._sceneImage = undefined
        this._isScene = false
        // With no scene, the pipeline latches its view again for each render.
        this._view.release()
        this._sceneTree = null
        this._sceneSequence = null
        this._sceneRenderer = null
        // A disposed or context-lost scene's in-flight render must not be handed
        // to the first frame of whatever is compiled next: that tree was never
        // ticked or bound for it, and its textures may be gone.
        this._sceneRenderPending = null
        this._sceneBindings = null
        if (this._clock) {
            this._clock.reset()
            this._clock = null
        }
        if (disposeRenderer && sceneRenderer) {
            try {
                sceneRenderer.dispose?.()
            } catch (err) {
                console.warn('Failed to dispose scene renderer', err)
            }
        }
    }

    /**
     * Dispose of the current pipeline
     * @param {object} [options] - Disposal options
     * @param {boolean} [options.loseContext=false] - Force context loss
     * @param {boolean} [options.resetCanvas=false] - Reset canvas element
     */
    async dispose(options = {}) {
        const opts = (options && typeof options === 'object') ? options : {}
        const rawLoseContext = ownProp(opts, 'loseContext')
        const loseContext = rawLoseContext === undefined ? false : rawLoseContext
        const rawResetCanvas = ownProp(opts, 'resetCanvas')
        const resetCanvas = rawResetCanvas === undefined ? false : rawResetCanvas
        this._isDisposed = true
        this._previewTiming = null
        this._warmingPipeline = null
        this._compileAbort?.abort()
        this._acceptedDsl = null
        this._renderLoopGeneration++
        this._loopSimPending = null
        this._loopGpuInFlight = []
        this._simRenderQueue = null
        this._pipeline?.backend?._pendingFrameWork?.clear?.()
        this._clearContextRecovery()
        this._advanceLifecycle({ backendLost: loseContext || resetCanvas })

        // Clean up scene rendering state (skip GPU texture destruction when
        // the backend is lost or being forced lost).
        const sceneBackendLost = Boolean(
            loseContext ||
            this._isContextLost ||
            this._pipeline?.backend?.isContextLost ||
            this._sceneRenderer?.backend?.isContextLost
        )
        this._clearSceneState({ disposeRenderer: !sceneBackendLost })

        // A disposed renderer has no program, so no program camera to
        // evaluate. Its camera keeps its last value for a host that reads it.
        this._programCamera = null
        this._cameraBindings = null
        this._cameraLiteralPending = null
        this._cameraRefusing = false

        if (!this._pipeline) {
            this._commitCurrentScope(null, null)
            if (resetCanvas) {
                this.resetCanvas()
            }
            return
        }

        const oldPipeline = this._pipeline
        this._pipeline = null
        this._uniformBindings = new Map()
        this._mediaUploads?.clear()

        try {
            oldPipeline.dispose({ loseContext })
        } catch (err) {
            console.warn('Failed to dispose pipeline', err)
        } finally {
            this._commitCurrentScope(null, null)
        }

        if (resetCanvas) {
            this.resetCanvas()
        }
    }

    /** @private Create a fresh runtime pipeline. */
    _createRuntime(dsl, options) {
        return createRuntime(dsl, { ...options, buildSignal: this._compileAbort?.signal })
    }

    /**
     * Compile DSL and create pipeline
     * @param {string} dsl - DSL source code
     * @param {object} [options] - Compilation options
     * @param {object} [options.shaderOverrides] - Per-step shader overrides
     * @returns {Promise<object>} The created pipeline
     */
    async compile(dsl, options = {}) {
        const opts = (options && typeof options === 'object') ? options : {}
        const scope = ownProp(opts, 'scope')
        const scopeRecord = scope ? this._resolveCompositionScope(scope) : null
        if (scopeRecord) {
            scopeRecord.refCount += 1
        }
        const generation = this._lifecycleGeneration ?? 0
        return this._queueCompile(async () => {
            try {
                if (!this._isLifecycleCurrent(generation)) return null
                const wasDisposed = this._isDisposed
                this._isDisposed = false
                try {
                    if (this._pendingCanvasResize) {
                        this._pendingCanvasResize = false
                        this._onCanvasDimensionsChanged()
                    }
                    return await this._compile(dsl, options)
                } catch (error) {
                    if (wasDisposed && this._isLifecycleCurrent(generation) && !this._pipeline) {
                        this._isDisposed = true
                        this._clearContextRecovery()
                    }
                    throw error
                }
            } finally {
                if (scopeRecord) {
                    scopeRecord.refCount = Math.max(0, scopeRecord.refCount - 1)
                }
            }
        })
    }

    /**
     * @private Run `run` once earlier compile requests for this canvas settle.
     * @param {function(): Promise<object|null>} run
     */
    _queueCompile(run) {
        // UI mode changes and initial loading can overlap. Serialize all callers
        // so they cannot configure or mutate the same canvas pipeline concurrently.
        const pending = this._compileQueue ? this._compileQueue.then(run, run) : run()
        this._compileQueue = pending
        const clear = () => {
            if (this._compileQueue === pending) this._compileQueue = null
        }
        pending.then(clear, clear)
        return pending
    }

    /**
     * @private Compile after earlier requests for this canvas have settled.
     * A rejected compile keeps the previous pipeline, so `currentDsl` returns
     * to the source of that pipeline. A context restore then rebuilds the
     * program that was rendering, not the rejected one.
     */
    async _compile(dsl, options = {}) {
        if (options?.[gaussianEdit]) {
            // Point readback itself drains pending GPU frames. Keep this
            // barrier out of that queue so it never waits for its own work.
            const pending = this._compileGaussianCenter(dsl, options[gaussianEdit])
            this._gaussianEditPending = pending.then(() => {}, () => {})
            try {
                return await pending
            } finally {
                this._gaussianEditPending = null
            }
        }
        // A host can write the proposed text before compile(), or restore
        // media URLs to the accepted text after compile() strips them.
        const previousDsl = this._currentDsl === dsl ? this._acceptedDsl ?? this._currentDsl : this._currentDsl
        const previousPipeline = this._pipeline
        const controller = new AbortController()
        this._compileAbort = controller
        const abandoned = new Promise(resolve => {
            controller.signal.addEventListener('abort', () => resolve(null), { once: true })
        })
        this._currentDsl = dsl
        try {
            const pipeline = await Promise.race([this._compileSource(dsl, options), abandoned])
            if (controller.signal.aborted) return null
            if (pipeline) this._acceptedDsl = dsl
            return pipeline
        } catch (err) {
            if (controller.signal.aborted) return null
            if (this._currentDsl === dsl) this._currentDsl = previousDsl
            throw err
        } finally {
            // Scene initialization also yields. No frame may use the new graph
            // until its meshes and scene renderer are ready.
            if (previousPipeline) previousPipeline.isCompiling = false
            if (this._compileAbort === controller) {
                this._compileAbort = null
                if (controller.pipeline) controller.pipeline.isCompiling = false
            }
        }
    }

    /** @private Compile a position-only edit without swapping the running graph. */
    async _compileGaussianCenter(dsl, apply) {
        await this._waitForSimRenderQueue()
        if (this._sceneRenderPending) await this._sceneRenderPending
        if (this._isContextLost || this._isDisposed) return null
        const pipeline = await apply(compileGraph(dsl))
        this._currentDsl = dsl
        this._acceptedDsl = dsl
        return pipeline
    }

    /** @private Stage the complete CPU scene state without touching the accepted frame. */
    async _prepareSceneState(graph) {
        const generation = this._lifecycleGeneration
        const { SceneTree, Clock, collectBindings } = await loadSceneModules()
        const camera = ownProp(graph, 'camera')
        const prepare = (ir, draw) => {
            if (!ir) throw new Error('Missing compiled scene for draw')
            const tree = SceneTree.fromIR(ir, this._meshCache)
            tree.loopBoxes = loopBoxesOf(ir, this._meshCache)
            const bindings = collectBindings(tree, this._loopDuration, camera)
            return { draw, ir, tree, bindings }
        }
        const entries = ownProp(graph, 'sceneDraws')
        const draws = []
        if (entries == null) {
            appendOwnArrayItem(draws, prepare(ownProp(graph, 'sceneIR'), null))
        } else {
            const count = safeArrayLength(entries)
            if (count < 0) throw new TypeError('Expected an array of scene draws')
            for (let i = 0; i < count; i++) {
                const draw = ownProp(entries, i)
                appendOwnArrayItem(draws, prepare(ownProp(draw, 'ir'), draw))
            }
        }
        return { graph, generation, clock: new Clock(), draws }
    }

    /** @private Reserve the layout once and stage all draws against one renderer revision. */
    _sceneResourcePlan(renderer, { graph, draws }) {
        for (const { tree } of ownItems(draws)) {
            tree.updateWorldMatrices()
            // Surface contents belong to the first draw.
            if (tree.hasReplicateNodes) tree.expandReplicatedInstances(undefined, undefined, true)
        }
        const extended = graph.gamut === 'p3'
        if (draws.length === 1 && Object.hasOwn(draws, 0)) {
            const { tree, bindings } = draws[0]
            return () => renderer.prepare(tree, bindings, extended)
        }
        return () => renderer.prepareSequence(draws, extended)
    }

    /** @private Build the pipeline for `dsl`, or recompile the active one. */
    async _compileSource(dsl, options = {}) {
        const opts = (options && typeof options === 'object') ? options : {}
        const shaderOverrides = ownProp(opts, 'shaderOverrides')
        const scope = ownProp(opts, 'scope') || null
        const scopeRecord = scope ? this._resolveCompositionScope(scope) : null
        const lifecycleGeneration = this._lifecycleGeneration ?? 0

        // A lost context that the browser has not restored cannot compile;
        // build on a fresh canvas instead.
        const recovering = this._isContextLost
        if (recovering && !await this._replaceLostContext(lifecycleGeneration)) {
            return null
        }

        this._currentDsl = dsl

        // When the program declares a 1.x `shaders` pragma (`shaders 1`, `1.0`,
        // or `1.0.353`), load its 1.x bundles into an isolated edition store and
        // compile inside that store so 2.x registries are never mutated.
        const pragmaVersion = extractShadersPragma(dsl)
        let legacyEdition = null
        if (pragmaVersion) {
            legacyEdition = await this._ensureLegacyEditionForDsl(pragmaVersion, dsl)
        }

        // Compile once, here: the graph tells us whether this is a scene
        // program, and is then handed to createRuntime so the pipeline is built
        // from it rather than from a second compile of the same source.
        if (!this._isLifecycleCurrent(lifecycleGeneration)) return null
        const compileInitialGraph = () => this._withCompositionScope(scopeRecord, () => compileGraph(dsl, { shaderOverrides }))
        const graph = legacyEdition
            ? withLegacyEdition(legacyEdition, compileInitialGraph, { userEffects: this._loadedEffects })
            : compileInitialGraph()
        if (legacyEdition) {
            // Snapshot the edition's effect lookup (plus any user.* portable effects)
            // onto the graph so runtime resize/regen/recovery never hits 2.x globals.
            const editionLookup = new Map(effectEntries(legacyEdition.effects))
            for (const { 0: id, 1: eff } of effectEntries(this._loadedEffects)) {
                if (!id.startsWith('user/') || !eff?.instance) continue
                const func = eff.instance.func || eff.name
                editionLookup.set(`user.${func}`, eff.instance)
                editionLookup.set(`user/${func}`, eff.instance)
            }
            if (scopeRecord) {
                for (const { 0: key, 1: value } of effectEntries(scopeRecord.effects)) editionLookup.set(key, value)
                graph.scopedInstances = new Set(Set.prototype.values.call(scopeRecord.instances))
            }
            graph.effectRegistry = editionLookup
        } else if (scopeRecord) {
            const scopedLookup = new Map()
            copyEffectsInto(scopedLookup, getAllEffects())
            copyEffectsInto(scopedLookup, scopeRecord.effects)
            graph.effectRegistry = scopedLookup
            const scopedInstances = new Set()
            SET_FOR_EACH.call(scopeRecord.instances, instance => {
                SET_ADD.call(scopedInstances, instance)
            })
            graph.scopedInstances = scopedInstances
        }

        return this._installGraph(dsl, graph, {
            scope, scopeRecord, shaderOverrides, legacyEdition, lifecycleGeneration, recovering
        })
    }

    /** @private Stage and accept a compiled graph through the same swap for every frame mode. */
    async _installGraph(dsl, graph, {
        scope = null, scopeRecord = null, shaderOverrides, legacyEdition, lifecycleGeneration = this._lifecycleGeneration,
        recovering = false
    } = {}) {
        // Prepare scene state without replacing the active scene. Compilation
        // can fail or be cancelled before the new pipeline is ready.
        let prepared = null
        let nextSceneTree = null
        let nextSceneBindings = null
        const ordered = graph.sceneDraws?.length > 1
        if (graph._isScene) {
            prepared = await this._prepareSceneState(graph)
            if (!ordered && prepared.draws.length !== 1) throw new Error('Canvas requires a single prepared scene')
            if (!ordered) nextSceneTree = prepared.draws[0].tree
            nextSceneBindings = prepared.draws[0].bindings
        }

        if (!this._isLifecycleCurrent(lifecycleGeneration)) return null
        const previousPipeline = this._pipeline
        const current = () => this._isLifecycleCurrent(lifecycleGeneration) && this._pipeline === previousPipeline
        const create = () => this._createRuntime(dsl, {
            canvas: this._canvas,
            width: this._width,
            height: this._height,
            preferWebGPU: this._preferWebGPU,
            colorOutput: this._requestedColorOutput,
            toneMapping: this._requestedToneMapping,
            shaderOverrides,
            graph,
            viewContext: this._view
        })

        // The graph and its scene become visible together. A failed build must
        // leave the accepted camera (including host edits), bindings and clock
        // untouched. The only awaits precede the swap.
        const takeOver = async (pipeline, swap = null) => {
            let stageScene
            let stagedScene = null
            let nextRenderer = null
            let accepted = false
            const width = this._width
            const height = this._height
            const oldRenderer = this._sceneRenderer
            try {
                if (!current()) return false
                if (ordered && (!prepared || !pipeline.backend)) return false
                if (prepared && pipeline.backend) {
                    if (oldRenderer?.backend === pipeline.backend) {
                        nextRenderer = oldRenderer
                    } else {
                        nextRenderer = new sceneModules.SceneRenderer(pipeline.backend, pipeline)
                        nextRenderer.viewContext = this._view
                        await nextRenderer.initialize(width, height, true)
                        if (!current()) return false
                    }
                    stageScene = this._sceneResourcePlan(nextRenderer, prepared)
                    stagedScene = await stageScene()
                    if (!current() || !stagedScene) return false
                }
                if (previousPipeline) {
                    if (previousPipeline.previewSize) this.restorePreviewResolution()
                    previousPipeline.isCompiling = true
                    await this._waitForSimRenderQueue()
                    if (!current()) return false
                    // An export can take the slot as the preceding render settles.
                    // A live edit can also change the programs our plan reuses.
                    for (;;) {
                        while (this._sceneRenderPending) {
                            await this._sceneRenderPending
                            if (!current()) return false
                        }
                        if (!stagedScene || stagedScene.current()) break
                        // Only the plan went stale. Reuse its successful links.
                        stagedScene.discard(true)
                        stagedScene = null
                        stagedScene = await stageScene()
                        if (!current() || !stagedScene) return false
                    }
                }
                pipeline.backend?.assertDeviceAlive?.()
                if (nextRenderer && nextRenderer !== oldRenderer &&
                    (width !== this._width || height !== this._height)) {
                    nextRenderer.resize(this._width, this._height)
                }
                if (swap && !swap()) return false
                // Release the old geometry before installing the new sequence's environment owners.
                const reuseRenderer = nextRenderer && nextRenderer === oldRenderer
                if (ordered && reuseRenderer) nextRenderer.releaseGeometry()
                stagedScene?.install()
                accepted = true
                pipeline.isCompiling = true
                this._pipeline = pipeline
                if (this._compileAbort) this._compileAbort.pipeline = pipeline
                this._warmingPipeline = null
                if (legacyEdition || !pipeline.backend?.warmupPasses) this._commitCurrentScope(scope, scopeRecord)
                if (pipeline !== previousPipeline) {
                    pipeline.setLoopDuration?.(this._loopDuration)
                    pipeline.setLoopRunning?.(this._isRunning)
                    if (this._tileRegion) pipeline.setTileRegion?.(this._tileRegion)
                    this._watchDeviceLoss(pipeline)
                    if (this._midiState) pipeline.setMidiState(this._midiState)
                    if (this._audioState) pipeline.setAudioState(this._audioState)
                }
                if (pipeline.width !== this._width || pipeline.height !== this._height) {
                    pipeline.resize?.(this._width, this._height)
                }
                this._frameCount = 0
                this._uniformBindings = new Map()
                this._reuploadCachedMeshes()
                this._commitProgramCamera(graph.camera, nextSceneBindings)
                if (prepared) {
                    if (nextSceneTree) nextSceneTree.camera = this._camera
                    this._view.hold()
                    this._isScene = true
                    this._sceneSequence = ordered ? prepared : null
                    this._sceneTree = nextSceneTree
                    this._sceneBindings = ordered ? null : nextSceneBindings
                    this._clock = prepared.clock
                    this._sceneImage = undefined
                    this._sceneRenderPending = null
                    this._sceneRenderer = nextRenderer
                    if (reuseRenderer) {
                        if (!ordered) nextRenderer.releaseGeometry(nextSceneTree)
                    } else if (oldRenderer) {
                        try { oldRenderer.dispose?.() } catch (err) {
                            console.warn('Failed to dispose previous scene renderer', err)
                        }
                    }
                } else {
                    this._clearSceneState({ disposeRenderer: true })
                }
                if (previousPipeline && previousPipeline !== pipeline) {
                    try { previousPipeline.dispose?.() } catch (err) {
                        console.warn('Failed to dispose previous pipeline', err)
                    }
                }
                return true
            } finally {
                if (!accepted) stagedScene?.discard()
                if (!accepted && nextRenderer && nextRenderer !== oldRenderer &&
                    (this._lastBackendInvalidationGeneration ?? -1) <= lifecycleGeneration) {
                    try { nextRenderer.dispose() } catch (err) {
                        console.warn('Failed to dispose failed scene renderer', err)
                    }
                }
            }
        }
        const replace = async () => {
            let pipeline
            try {
                pipeline = await create()
                if (await takeOver(pipeline)) return true
            } finally {
                if (pipeline && this._pipeline !== pipeline) this._disposeStalePipeline(pipeline, lifecycleGeneration)
            }
            return false
        }
        if (!previousPipeline) {
            try {
                if (!await replace()) return null
            } catch (error) {
                if (!this._isLifecycleCurrent(lifecycleGeneration)) return null
                throw error
            }
        } else {
            const compilationPipeline = previousPipeline
            try {
                // Compile the candidate's shaders before it replaces the
                // running graph. A rejected shader throws here and leaves the
                // accepted graph, its programs and its surfaces in place, so
                // the next frames render the accepted program.
                const compileCandidateGraph = () => this._withCompositionScope(scopeRecord, () => compileGraphFor(compilationPipeline, dsl, { shaderOverrides, graph }))
                const newGraph = legacyEdition
                    ? withLegacyEdition(legacyEdition, compileCandidateGraph, { userEffects: this._loadedEffects })
                    : compileCandidateGraph()
                if (newGraph && graph?.effectRegistry) {
                    newGraph.effectRegistry = graph.effectRegistry
                }
                if (newGraph && graph?.scopedInstances) {
                    newGraph.scopedInstances = graph.scopedInstances
                }
                // The accepted graph's programs, which a refused candidate gives back:
                // the candidate's programs can share their ids.
                const backend = compilationPipeline.backend
                const backendPrograms = backend?.programs
                const acceptedPrograms = backendPrograms instanceof Map ? graphPrograms(backendPrograms) : null
                const releaseReplacedAccepted = ({ recycle = false } = {}) => {
                    if (!acceptedPrograms || !backendPrograms) return
                    for (const { 0: id, 1: program } of acceptedPrograms) {
                        if (backendPrograms.get(id) !== program) {
                            if (recycle && typeof backend.recycleProgram === 'function') {
                                backend.recycleProgram(program)
                            } else {
                                backend.releaseProgram?.(program)
                            }
                        }
                    }
                }
                let swapped = false
                if (newGraph) {
                    await compilationPipeline.compilePrograms(newGraph, async install => {
                        swapped = await takeOver(compilationPipeline, () => {
                            install()
                            if (swapGraph(compilationPipeline, newGraph)) {
                                releaseReplacedAccepted({ recycle: true })
                                return true
                            }
                            if (acceptedPrograms) compilationPipeline.restorePrograms(acceptedPrograms)
                            if (compilationPipeline.swapRefusal) throw compilationPipeline.swapRefusal
                            return false
                        })
                    })
                    if (!current()) return null
                }
                if (!swapped) {
                    const acceptedBackend = previousPipeline?.backend
                    const restoreCanvasContext = acceptedBackend?.device && acceptedBackend?.context &&
                        typeof navigator !== 'undefined' && navigator.gpu
                        ? () => {
                            try {
                                // Keep the accepted format, gamut and copy usage;
                                // Display P3 does not use the preferred sRGB format.
                                acceptedBackend.context.configure(acceptedBackend.canvasConfiguration ?? {
                                    device: acceptedBackend.device,
                                    format: navigator.gpu.getPreferredCanvasFormat(),
                                    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
                                    alphaMode: 'premultiplied'
                                })
                            } catch (contextError) {
                                console.warn('Failed to restore WebGPU canvas context', contextError)
                            }
                        }
                        : null
                    // A replacement WebGPU device takes over the shared canvas
                    // immediately. Other contexts can draw during the rebuild.
                    previousPipeline.isCompiling = Boolean(restoreCanvasContext)
                    try {
                        if (!await replace()) return null
                    } catch (error) {
                        // The failed device releases the shared canvas on disposal.
                        // Only then can the accepted device reclaim it.
                        if (current()) restoreCanvasContext?.()
                        throw error
                    }
                }
            } catch (err) {
                if (!this._isLifecycleCurrent(lifecycleGeneration)) return null
                compilationPipeline.backend?.assertDeviceAlive?.()
                throw err
            }
        }
        const compiledPipeline = this._pipeline
        if (!this._isLifecycleCurrent(lifecycleGeneration) || !compiledPipeline) return null
        if (!legacyEdition && compiledPipeline.backend?.warmupPasses) {
            const backend = compiledPipeline.backend
            const lost = () => backend.gl?.isContextLost?.() || backend.isContextLost
            const stale = () => !this._isLifecycleCurrent(lifecycleGeneration) ||
                this._pipeline !== compiledPipeline || this._isContextLost || lost()
            this._warmingPipeline = compiledPipeline
            try {
                await backend.warmupPasses(compiledPipeline.graph.passes, compiledPipeline.getFrameState())
            } catch (error) {
                if (stale()) return null
                backend.assertDeviceAlive?.()
                // The graph is already accepted. A failed temporary allocation
                // must not discard a working program or prevent recovery.
                console.warn('WebGL warm-up failed', error)
            } finally {
                // The driver may signal loss before webglcontextlost arrives.
                // Keep the first-draw guard until that event consumes it.
                if (this._warmingPipeline === compiledPipeline &&
                    (this._pipeline !== compiledPipeline || !lost())) this._warmingPipeline = null
            }
            if (stale()) return null
            this._commitCurrentScope(scope, scopeRecord)
        }
        // A paused host may draw synchronously from its recovery callback.
        compiledPipeline.isCompiling = false

        // A context loss stops the render loop. When the loss was resolved by
        // replacing the canvas (backend switch) rather than a restore event,
        // this fresh pipeline is the recovery point — resume the loop here.
        if (this._wasRunningBeforeContextLoss && !this._isRunning && !this._isContextLost) {
            this._wasRunningBeforeContextLoss = false
            this.start()
        }

        if (recovering) {
            console.log('[Canvas] Pipeline rebuilt on a fresh canvas after an unrestored context loss')
            if (this._onContextRestored) {
                this._onContextRestored()
            }
        }

        this._uploadMediaAgainForGamut(compiledPipeline)

        return compiledPipeline
    }

    /**
     * @private Upload media again after a compile that changes the gamut
     * directive. A still image is uploaded once, and its texture holds the
     * decode of the program it was uploaded under: Display P3 only under
     * `gamut p3`. A texture on another backend is the host's to upload again.
     * @param {object} pipeline
     */
    _uploadMediaAgainForGamut(pipeline) {
        const backend = pipeline?.backend
        if (!this._mediaUploads || !backend) return
        const gamut = pipeline.graph?.gamut ?? null
        const mediaTextures = new Set()
        for (const step of ownItems(pipeline.graph?.mediaSteps ?? [])) mediaTextures.add(step.textureId)
        for (const { 0: texId, 1: upload } of this._mediaUploads) {
            // A texture on another backend, or one the backend no longer
            // holds, is not kept.
            if (upload.backend !== backend || !backend.textures?.has(texId)) {
                this._mediaUploads.delete(texId)
                continue
            }
            // An upload that no media step binds now is kept while its texture
            // lives, so moveState() can carry it to a step's new id; it is not
            // decoded again until a step binds it.
            if (!mediaTextures.has(texId)) continue
            if (upload.gamut === gamut) continue
            upload.gamut = gamut
            // The compile succeeded: a source that cannot be uploaded again keeps its old decode.
            try {
                backend.updateTextureFromSource(texId, upload.source, upload.options)
            } catch (error) {
                console.error(`[updateTextureFromSource] ${texId} could not be decoded again for the new gamut directive`, error)
            }
        }
    }

    /**
     * @private Move to a fresh canvas in place of one whose lost WebGL context
     * the browser has not restored, as switchBackend() does, and wait while the
     * browser refuses the page new WebGL contexts.
     * @param {number} generation - Lifecycle generation of the compile
     * @returns {Promise<boolean>} false when the lifecycle moved on meanwhile
     */
    async _replaceLostContext(generation) {
        this._clearContextRecovery()
        this._clearSceneState({ disposeRenderer: false })
        const deadPipeline = this._pipeline
        this._pipeline = null
        this._uniformBindings = new Map()
        try {
            deadPipeline?.dispose?.({ backendLost: true })
        } catch (err) {
            console.warn('Failed to dispose context-lost pipeline', err)
        }
        this._replaceCanvas(this._canvasContainer || this._canvas.parentNode)

        // createPipeline() takes WebGPU when it is preferred and available;
        // otherwise it needs a WebGL2 context on this canvas.
        if (this._preferWebGPU && await WebGPUBackend.isAvailable()) {
            return this._isLifecycleCurrent(generation)
        }
        const deadline = performance.now() + CONTEXT_RECOVERY_LIMIT_MS
        while (!this._canvas.getContext('webgl2', { preserveDrawingBuffer: true })) {
            if (performance.now() >= deadline) {
                // Still without a context: the next compile() waits again.
                this._isContextLost = true
                throw new Error('The browser did not allow a new WebGL2 context after the context was lost')
            }
            await new Promise((resolve) => setTimeout(resolve, CONTEXT_RETRY_MS))
            if (!this._isLifecycleCurrent(generation)) return false
        }
        return this._isLifecycleCurrent(generation)
    }

    /**
     * Re-upload cached mesh data to the current backend.
     * Called after backend switch or pipeline recreation.
     * @private
     */
    _reuploadCachedMeshes() {
        if (!this._pipeline?.backend || this._meshCache.size === 0) {
            return
        }

        for (const { 0: meshId, 1: cached } of this._meshCache) {
            try {
                this._pipeline.backend.uploadMeshData(
                    meshId,
                    cached.positionData,
                    cached.normalData,
                    cached.uvData,
                    cached.width,
                    cached.height,
                    cached.vertexCount
                )

            } catch (err) {
                console.warn(`[Canvas] Failed to re-upload mesh ${meshId}:`, err)
            }
        }
    }

    /**
     * Switch rendering backend. Call compile() again to render on the new
     * backend. The new backend presents on a fresh canvas element in the old
     * canvas's place, so read `renderer.canvas` after the switch.
     * @param {string} backend - 'glsl' or 'wgsl'
     */
    async switchBackend(backend) {
        const preferWebGPU = backend === 'wgsl'
        if (preferWebGPU && this._isSoftwareRendering) {
            console.warn('[CanvasRenderer] Software rendering is active, so WebGPU is unavailable; staying on WebGL2.')
            return
        }
        if (preferWebGPU === this._preferWebGPU) {
            return
        }

        const previousBackend = this._preferWebGPU ? 'wgsl' : 'glsl'
        this._preferWebGPU = preferWebGPU

        await this.dispose({
            loseContext: previousBackend === 'glsl',
            resetCanvas: true
        })
    }

    // =========================================================================
    // Lazy Effect Loading
    // =========================================================================

    /**
     * Load the shader manifest
     * @returns {Promise<object>} The loaded manifest. Rejects when the
     *   manifest cannot be fetched (the message names its URL and the HTTP
     *   status) or read as JSON.
     */
    async loadManifest() {
        const manifestUrl = `${this._basePath}/effects/manifest.json`
        let manifestRes
        try {
            manifestRes = await fetch(manifestUrl)
        } catch (err) {
            const detail = formatThrownValue(err)
            throw new Error(`Could not load shader manifest ${manifestUrl}: ${detail}`, { cause: err })
        }
        if (!manifestRes.ok) {
            throw new Error(`Could not load shader manifest ${manifestUrl}: HTTP ${manifestRes.status}`)
        }
        let parsed
        try {
            parsed = await manifestRes.json()
        } catch (err) {
            const detail = formatThrownValue(err)
            throw new Error(`Could not read shader manifest ${manifestUrl}: ${detail}`, { cause: err })
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error(`Could not read shader manifest ${manifestUrl}: expected JSON object`)
        }

        // Register starter ops from manifest
        const nextManifest = {}
        const starterNames = []
        for (const { 0: effectId, 1: entry } of ownItems(Object.entries(parsed))) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
            Object.defineProperty(nextManifest, effectId, {
                __proto__: null,
                value: entry,
                writable: true,
                enumerable: true,
                configurable: true,
            })
            if (entry.starter) {
                const parts = effectId.split('/')
                if (parts.length === 2) {
                    const func = typeof entry.func === 'string' && entry.func ? entry.func : parts[1]
                    appendOwnArrayItem(starterNames, func)
                    appendOwnArrayItem(starterNames, `${parts[0]}.${func}`)
                }
            }
        }
        this._manifest = nextManifest
        registerStarterOps(starterNames)

        // Initialize enums
        this._enums = await mergeIntoEnums(stdEnums)

        return this._manifest
    }

    /**
     * Initialize standard enums (call after loadManifest or standalone)
     */
    async initEnums() {
        this._enums = await mergeIntoEnums(stdEnums)
    }

    /**
     * Get effect names from manifest for a namespace
     * @param {string} namespace - Effect namespace
     * @returns {string[]} Effect names
     */
    getEffectsFromManifest(namespace, options) {
        const opts = (options && typeof options === 'object') ? options : {}
        const rawIncludeHidden = ownProp(opts, 'includeHidden')
        const includeHidden = rawIncludeHidden === undefined ? false : rawIncludeHidden
        if (typeof namespace !== 'string' || !this._manifest || typeof this._manifest !== 'object') return []
        const prefix = `${namespace}/`
        const names = []
        for (const key of ownItems(Object.keys(this._manifest))) {
            if (key.startsWith(prefix) && (includeHidden || !this._manifest[key]?.hidden)) {
                appendOwnArrayItem(names, key.slice(prefix.length))
            }
        }
        return sortStrings(names)
    }

    /**
     * Get effect description (localized when a locale is set, else from manifest).
     * @param {string} effectId - Effect ID (namespace/name)
     * @returns {string|null} Description or null if not found
     */
    getEffectDescription(effectId) {
        if (typeof effectId !== 'string') return null
        const entry = (this._manifest && typeof this._manifest === 'object' && Object.hasOwn(this._manifest, effectId))
            ? this._manifest[effectId]
            : undefined
        return this.localize(`${effectId}#desc`, entry?.description ?? null)
    }

    /**
     * Set the active locale for effect-facing strings (display names,
     * descriptions, parameter labels, enum option labels). Opt-in: until this is
     * called, all strings stay English and no catalog is fetched. Lazily fetches
     * `${basePath}/effects/strings.<locale>.json` (plus the English base) and
     * caches it. Pass a falsy value to return to the default (English) behavior.
     * @param {string|null} locale
     * @returns {Promise<string|null>} the active locale
     */
    async setLocale(locale) {
        const seq = ++this._localeSeq
        const target = isLocaleCode(locale) ? locale : null
        this._locale = target
        if (!target) return null
        if (!Object.hasOwn(this._strings, 'en')) {
            const enCatalog = await this._fetchStrings('en')
            if (this._localeSeq !== seq || this._locale !== target) return this._locale
            this._strings.en = enCatalog
        }
        if (target !== 'en' && !Object.hasOwn(this._strings, target)) {
            const localeCatalog = await this._fetchStrings(target)
            if (this._localeSeq !== seq || this._locale !== target) return this._locale
            this._strings[target] = localeCatalog
        }
        return this._locale
    }

    /** @returns {string|null} the active effect-string locale */
    getLocale() {
        return this._locale
    }

    /**
     * Resolve an effect-string id to the active locale, falling back to the
     * English base catalog, then to `fallback`. With no locale set (the default)
     * this returns `fallback` unchanged, so existing callers get today's English.
     * @param {string} id - e.g. "filter/adjust", "filter/adjust#desc", "filter/adjust.rotation"
     * @param {string|null} [fallback]
     * @returns {string|null}
     */
    localize(id, fallback = null) {
        if (typeof id === 'string' && this._locale && this._strings && typeof this._strings === 'object') {
            // Treat null/missing/empty as "no translation" so a blank locale
            // value falls back to English rather than rendering an empty label.
            const localeMap = Object.hasOwn(this._strings, this._locale) ? this._strings[this._locale] : null
            const hit = (localeMap && typeof localeMap === 'object' && Object.hasOwn(localeMap, id)) ? localeMap[id] : undefined
            if (hit) return hit
            const baseMap = Object.hasOwn(this._strings, 'en') ? this._strings.en : null
            const base = (baseMap && typeof baseMap === 'object' && Object.hasOwn(baseMap, id)) ? baseMap[id] : undefined
            if (base) return base
        }
        return fallback
    }

    /**
     * Fetch a string catalog for a locale; returns {} on any failure so a
     * missing locale file degrades gracefully to English fallbacks.
     * @param {string} locale
     * @returns {Promise<object>}
     */
    async _fetchStrings(locale) {
        if (!isLocaleCode(locale)) return Object.create(null)
        try {
            const res = await fetch(`${this._basePath}/effects/strings.${locale}.json`)
            if (res.ok) {
                const parsed = await res.json()
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return Object.assign(Object.create(null), parsed)
                }
            }
        } catch {
            // fall through to empty catalog
        }
        return Object.create(null)
    }

    /**
     * Load effect definition
     * @param {string} namespace - Effect namespace
     * @param {string} effectName - Effect name
     * @returns {Promise<object>} Effect object
     */
    async loadEffectDefinition(namespace, effectName) {
        const effectId = `${namespace}/${effectName}`
        const basePath = `${this._basePath}/effects/${namespace}/${effectName}`

        try {
            const module = await import(`${basePath}/definition.js`)
            const exported = module.default

            if (!exported) {
                throw new Error(`No default export in ${effectId}/definition.js`)
            }

            // Support both patterns:
            // 1. new Effect({...}) - exported is already an Effect instance (has state property)
            // 2. class Foo extends Effect - exported is a class to instantiate (is a function)
            const instance = (typeof exported === 'function') ? new exported() : exported
            return { namespace, name: effectName, instance }
        } catch (err) {
            console.error(`Failed to load definition for ${effectId}:`, err)
            throw err
        }
    }

    /**
     * Load effect shaders
     * @param {object} effect - Effect object
     * @returns {Promise<void>}
     */
    async loadEffectShaders(effect) {
        if (!effect || typeof effect !== 'object') return
        const { namespace, name: effectName, instance } = effect
        if (!instance || typeof instance !== 'object' || !Array.isArray(instance.passes)) return
        const effectId = `${namespace}/${effectName}`
        const basePath = `${this._basePath}/effects/${namespace}/${effectName}`
        const effectManifest = this._manifest && typeof this._manifest === 'object' && Object.hasOwn(this._manifest, effectId)
            ? this._manifest[effectId]
            : null

        if (!effectManifest || typeof effectManifest !== 'object') return

        if (!instance.shaders || typeof instance.shaders !== 'object') instance.shaders = {}

        const shaderPromises = []

        const declaredIncludes = Array.isArray(effectManifest.includes) ? effectManifest.includes : []
        const fatalDecoder = new TextDecoder('utf-8', { fatal: true })
        const fetchStageBytes = async (url, required = false) => {
            const res = await fetch(url)
            if (!res.ok) {
                if (required) throw new Error(`Failed to fetch shader file ${url} (HTTP ${res.status})`)
                return null
            }
            if (typeof res.arrayBuffer === 'function') {
                const bytes = new Uint8Array(await res.arrayBuffer())
                let text
                try {
                    text = fatalDecoder.decode(bytes)
                } catch {
                    throw new Error(`Invalid UTF-8 in shader file ${url}`)
                }
                return { bytes, text }
            }
            const text = await res.text()
            return { bytes: new TextEncoder().encode(text), text }
        }

        const loadedBuckets = Object.create(null)
        const stageEntries = []
        const seenStages = new Set()
        const glslMap = effectManifest.glsl && typeof effectManifest.glsl === 'object' ? effectManifest.glsl : null
        const wgslMap = effectManifest.wgsl && typeof effectManifest.wgsl === 'object' ? effectManifest.wgsl : null

        for (const pass of ownItems(instance.passes)) {
            if (!pass || typeof pass !== 'object' || typeof pass.program !== 'string' || !pass.program) continue

            const prog = pass.program
            const getBucket = () => (Object.hasOwn(loadedBuckets, prog) ? loadedBuckets[prog] : (loadedBuckets[prog] = {}))

            // GLSL loading
            const glslInfo = glslMap && Object.hasOwn(glslMap, prog) ? glslMap[prog] : null
            if (glslInfo === 'combined') {
                const shaderBucket = getBucket()
                const stagePath = `glsl/${prog}.glsl`
                if (!seenStages.has(stagePath)) {
                    seenStages.add(stagePath)
                    appendOwnArrayItem(shaderPromises,
                        fetchStageBytes(`${basePath}/${stagePath}`, declaredIncludes.length > 0)
                            .then((res) => {
                                if (!res) return
                                shaderBucket.glsl = res.text
                                appendOwnArrayItem(stageEntries, { stagePath, language: 'glsl', program: prog, key: 'glsl', source: res.text })
                            })
                    )
                }
            } else if (glslInfo && typeof glslInfo === 'object') {
                if (glslInfo.v) {
                    const shaderBucket = getBucket()
                    const stagePath = `glsl/${prog}.vert`
                    if (!seenStages.has(stagePath)) {
                        seenStages.add(stagePath)
                        appendOwnArrayItem(shaderPromises,
                            fetchStageBytes(`${basePath}/${stagePath}`, declaredIncludes.length > 0)
                                .then((res) => {
                                    if (!res) return
                                    shaderBucket.vertex = res.text
                                    appendOwnArrayItem(stageEntries, { stagePath, language: 'glsl', program: prog, key: 'vertex', source: res.text })
                                })
                        )
                    }
                }
                if (glslInfo.f) {
                    const shaderBucket = getBucket()
                    const stagePath = `glsl/${prog}.frag`
                    if (!seenStages.has(stagePath)) {
                        seenStages.add(stagePath)
                        appendOwnArrayItem(shaderPromises,
                            fetchStageBytes(`${basePath}/${stagePath}`, declaredIncludes.length > 0)
                                .then((res) => {
                                    if (!res) return
                                    shaderBucket.fragment = res.text
                                    appendOwnArrayItem(stageEntries, { stagePath, language: 'glsl', program: prog, key: 'fragment', source: res.text })
                                })
                        )
                    }
                }
            }

            // WGSL loading
            if (wgslMap && Object.hasOwn(wgslMap, prog) && wgslMap[prog]) {
                const shaderBucket = getBucket()
                const stagePath = `wgsl/${prog}.wgsl`
                if (!seenStages.has(stagePath)) {
                    seenStages.add(stagePath)
                    appendOwnArrayItem(shaderPromises,
                        fetchStageBytes(`${basePath}/${stagePath}`, declaredIncludes.length > 0)
                            .then((res) => {
                                if (!res) return
                                shaderBucket.wgsl = res.text
                                appendOwnArrayItem(stageEntries, { stagePath, language: 'wgsl', program: prog, key: 'wgsl', source: res.text })
                            })
                    )
                }
            }
        }

        const sharedFileMap = new Map()
        for (const incPath of ownItems(declaredIncludes)) {
            appendOwnArrayItem(shaderPromises,
                fetchStageBytes(`${this._basePath}/${incPath}`, true)
                    .then((res) => { sharedFileMap.set(incPath, res.bytes) })
            )
        }

        await Promise.all(ownItems(shaderPromises))

        if (declaredIncludes.length > 0) {
            const resolved = resolvePackageIncludes({
                stageEntries,
                declaredIncludes,
                fileMap: sharedFileMap,
            })
            if (resolved.diagnostics.length > 0) {
                const detail = joinOwnStrings(mapOwn(resolved.diagnostics, (d) => `${d.message} (${d.path})`), '; ')
                throw new Error(`${effectId}: shader include resolution failed: ${detail}`)
            }
            for (const entry of ownItems(stageEntries)) {
                loadedBuckets[entry.program][entry.key] = resolved.expandedByStagePath.get(entry.stagePath)
            }
        }

        for (const { 0: prog, 1: bucket } of ownItems(Object.entries(loadedBuckets))) {
            const existing = Object.hasOwn(instance.shaders, prog) && instance.shaders[prog] && typeof instance.shaders[prog] === 'object'
                ? instance.shaders[prog]
                : {}
            Object.defineProperty(instance.shaders, prog, {
                __proto__: null,
                value: { ...existing, ...bucket },
                writable: true,
                enumerable: true,
                configurable: true,
            })
        }
    }

    /**
     * Register a Portable definition whose shader sources have already been loaded.
     * Registries are shared within a JavaScript realm. Use a fresh realm when
     * verifying a replacement; duplicate names must not change accepted effects.
     * This checks registration inputs and the language of the backend that will
     * run the effect, not shader compilation.
     * A version 2 package that declares capabilities is composed from their
     * providers; a missing or incompatible provider, or a declaration that
     * does not fit its provider's descriptor, refuses it before any registry
     * changes.
     * @param {object} definition - Raw Portable JSON plus shaders[program]: glsl, or
     *   vertex and fragment, and wgsl
     * @param {object} [options]
     * @param {object} [options.capabilities] - The provider registry; the engine's by default
     * @param {object} [options.host] - Host services that providers may use
     * @returns {Promise<object>} Cached user effect with an Effect instance
     */
    _createCompositionStore() {
        return {
            effects: new Map(),
            ops: Object.create(null),
            starterOps: new Set(),
            enumStore: createIsolatedEnumStore({}),
            _cachedEnumBase: null,
            _cachedEnumStore: null,
            instances: new Set(),
            functions: [],
            byFunc: new Map(),
            refCount: 0,
            disposed: false,
        }
    }

    /** @private Resolve and verify a composition scope handle belongs to this renderer and is live. */
    _resolveCompositionScope(handle) {
        const store = WEAK_MAP_GET.call(this._compositionScopes, handle)
        if (!store || store.disposed) {
            const error = new Error(store?.disposed
                ? `Composition scope "${handle?.id ?? ''}" has been disposed`
                : 'Unknown composition scope handle for this renderer')
            error.code = store?.disposed ? 'scope-disposed' : 'unknown-scope'
            throw error
        }
        return store
    }

    /** @private Swap the renderer's accepted composition scope refcount. */
    _commitCurrentScope(nextHandle, nextStore) {
        const prevHandle = this._currentScope
        const prevStore = prevHandle ? WEAK_MAP_GET.call(this._compositionScopes, prevHandle) : null
        if (prevStore === nextStore) {
            this._currentScope = nextStore ? nextHandle : null
            return
        }
        if (nextStore) {
            nextStore.refCount += 1
        }
        this._currentScope = nextStore ? nextHandle : null
        if (prevStore) {
            prevStore.refCount = Math.max(0, prevStore.refCount - 1)
        }
    }

    /** @private Layer composition choices over the same base for compilation and uniform lookup. */
    _compositionEnumStore(store, base) {
        if (Object.keys(store.enumStore.mutable).length === 0) return null
        if (store._cachedEnumBase !== base || !store._cachedEnumStore) {
            const merged = createIsolatedEnumStore(base)
            mergeIntoIsolatedEnumStore(merged, store.enumStore.mutable)
            store._cachedEnumBase = base
            store._cachedEnumStore = merged
        }
        return store._cachedEnumStore
    }

    /** @private Run `fn` synchronously with an isolated composition scope layered over active registries. */
    _withCompositionScope(store, fn) {
        if (!store) return fn()
        if (store.disposed) {
            const error = new Error('Composition scope has been disposed')
            error.code = 'scope-disposed'
            throw error
        }
        const mergedEffects = new Map()
        copyEffectsInto(mergedEffects, getAllEffects())
        copyEffectsInto(mergedEffects, store.effects)
        const mergedOps = Object.create(null)
        for (const key of ownItems(Reflect.ownKeys(ops))) mergedOps[key] = ops[key]
        for (const key of ownItems(Object.keys(store.ops))) mergedOps[key] = store.ops[key]
        const mergedStarterOps = getStarterOps()
        SET_FOR_EACH.call(store.starterOps, op => {
            SET_ADD.call(mergedStarterOps, op)
        })
        const activeEnumStore = this._compositionEnumStore(store, globalEnums)
        const run = () => withEffectsMap(mergedEffects, () =>
            withOpsMap(mergedOps, () =>
                withStarterOps(mergedStarterOps, fn)
            )
        )
        return activeEnumStore ? withEnumsStore(activeEnumStore, run) : run()
    }

    /** @private Normalize an explicit backend selector to `'glsl'` or `'wgsl'`. */
    _normalizeBackendLanguage(backend) {
        if (backend === 'glsl' || backend === 'webgl2') return 'glsl'
        if (backend === 'wgsl' || backend === 'webgpu') return 'wgsl'
        return null
    }

    /** @private Portable package checks take the backend name, not its shader language. */
    _compositionBackend(backend) {
        const language = this._normalizeBackendLanguage(backend)
        if (language === 'glsl') return 'webgl2'
        if (language === 'wgsl') return 'webgpu'
        return backend
    }

    /** @private Map an Error from effect validation/registration to diagnostic entries under a prefix. */
    _diagnosticsWithPrefix(error, prefix) {
        if (Array.isArray(error?.diagnostics) && error.diagnostics.length > 0) {
            return mapOwn(error.diagnostics, entry => ({
                code: entry.code || 'invalid-effect',
                path: entry.path ? `${prefix}/${entry.path}` : prefix,
                message: entry.message || String(error),
            }))
        }
        return [{
            code: error?.code || 'invalid-effect',
            path: prefix,
            message: error?.message || String(error),
        }]
    }

    /** @private Build manifest lookup map `ns/func -> ns/id`. */
    _manifestFuncMap(manifest) {
        const byNsFunc = new Map()
        for (const { 0: id, 1: entry } of ownItems(Object.entries(manifest || {}))) {
            const slash = id.indexOf('/')
            if (slash < 0) continue
            const ns = id.slice(0, slash)
            const funcName = typeof entry?.func === 'string' && entry.func ? entry.func : id.slice(slash + 1)
            MAP_SET.call(byNsFunc, `${ns}/${funcName}`, id)
        }
        return byNsFunc
    }

    async registerPortableEffect(definition, options) {
        return this._validateAndRegisterEffect(definition, options, null, { instantiate: true })
    }

    /**
     * Validate and register a portable effect either globally (`targetStore === null`)
     * or into an isolated composition store.
     * @private
     */
    async _validateAndRegisterEffect(definition, options, targetStore, { instantiate = true } = {}) {
        const opts = (options && typeof options === 'object') ? options : {}
        const capabilities = ownProp(opts, 'capabilities')
        const host = ownProp(opts, 'host')
        const files = ownProp(opts, 'files')
        const explicitBackend = ownProp(opts, 'backend')
        const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
        const fail = message => { throw new Error(`Portable effect: ${message}`) }
        if (!isRecord(definition)) fail('expected a definition object')
        const supplied = definition
        // A version 2 package (with the format marker) is read into the runtime
        // form here, before any registry changes. A package without the marker
        // is returned as it is, and the checks below apply as before.
        const normalized = normalizePortableDefinition(definition, { loadedShaders: true })
        if (normalized.diagnostics.length > 0) {
            const error = new Error(`Portable effect: ${joinOwnStrings(mapOwn(normalized.diagnostics, entry => entry.code === 'invalid-declaration' || !entry.path
                ? entry.message : `${entry.message} (${entry.path})`), '; ')}`)
            error.diagnostics = normalized.diagnostics
            throw error
        }
        definition = normalized.definition
        // A declared capability is behavior the effect needs from the host's
        // providers. A legacy package has no capabilities, and registers as before.
        const declaresCapabilities = instantiate && normalized.profile === 'v2' &&
            Array.isArray(definition.capabilities) && definition.capabilities.length > 0
        const { namespace, passes, shaders, globals, starter } = definition
        const func = definition.func ?? definition.name
        if (typeof func !== 'string' || !isValidIdentifier(func)) fail('func must be a DSL identifier')
        if (!parsesAsUserEffectCall(func)) fail(`reserved func ${func}`)
        // The shared operator/enum registries use object trees. JSON keys that
        // control their prototypes must never reach those registration paths.
        const reserved = Object.getOwnPropertyNames(Object.prototype)
        appendOwnArrayItem(reserved, 'prototype')
        if (arrayIncludes(reserved, func)) fail(`reserved func ${func}`)
        const pending = [definition]
        const visited = new Set()
        while (pending.length) {
            const value = pending[pending.length - 1]
            pending.length--
            if (!value || typeof value !== 'object' || visited.has(value)) continue
            visited.add(value)
            for (const { 0: key, 1: child } of ownItems(Object.entries(value))) {
                if (arrayIncludes(reserved, key)) fail(`reserved metadata key ${key}`)
                if (child && typeof child === 'object') appendOwnArrayItem(pending, child)
            }
        }
        if (namespace !== undefined && namespace !== 'user') fail('namespace must be user')
        if (starter !== undefined && typeof starter !== 'boolean') fail('starter must be boolean')
        for (const field of ownItems(['onInit', 'onUpdate', 'onDestroy', 'asyncInit'])) {
            if (definition[field] !== undefined && typeof definition[field] !== 'function') fail(`${field} must be a function`)
        }
        if (!Array.isArray(passes) || passes.length === 0) fail('passes must be a nonempty array')
        if (!isRecord(shaders)) fail('loaded shaders are required')
        const hasSource = source => typeof source === 'string' && source.trim().length > 0
        // A refusal with a diagnostic code and path, as the Portable loader
        // (../portable/package.js) reports the same problem.
        const refuse = (code, path, message) => {
            const error = new Error(`Portable effect: ${message} (${path})`)
            error.diagnostics = [{ code, path, message }]
            throw error
        }
        // Version 2 shared-include verification:
        // - Include-bearing packages require the authoritative complete package
        //   file map (`{ files }`), verified for exact stage-set and expanded-text
        //   equality across all languages before backend-coverage checks.
        // - Include-free packages refuse any active raw `#include` line in supplied
        //   shader strings, even without `{ files }`.
        if (normalized.profile === 'v2') {
            const declaredIncludes = Array.isArray(supplied.includes) ? supplied.includes : []
            if (declaredIncludes.length > 0 && !files) {
                refuse('missing-dependency-files', 'includes',
                    'include-bearing version 2 packages require { files: loaded.files }')
            }
            const fromFiles = files ? loadPortablePackage(files) : null
            if (fromFiles) {
                if (fromFiles.diagnostics.length > 0) {
                    const error = new Error(`Portable effect: ${joinOwnStrings(mapOwn(fromFiles.diagnostics, entry => `${entry.message} (${entry.path})`), '; ')}`)
                    error.diagnostics = fromFiles.diagnostics
                    throw error
                }
                const declared = { ...supplied }
                delete declared.shaders
                if (!sameDescriptor(declared, fromFiles.definition)) {
                    refuse('definition-mismatch', 'definition.json', 'supplied definition does not match the package files')
                }
            }
            if (declaredIncludes.length > 0) {
                const expectedShaders = fromFiles.shaders || {}
                const expectedPrograms = sortStrings(Object.keys(expectedShaders))
                const actualPrograms = sortStrings(Object.keys(shaders))
                if (expectedPrograms.length !== actualPrograms.length || someOwn(expectedPrograms, (p, i) => p !== actualPrograms[i])) {
                    refuse('shader-mismatch', 'shaders',
                        `supplied shader programs [${joinOwnStrings(actualPrograms, ', ')}] do not match files [${joinOwnStrings(expectedPrograms, ', ')}]`)
                }
                for (const prog of ownItems(expectedPrograms)) {
                    const expStages = expectedShaders[prog]
                    const actStages = shaders[prog]
                    if (!isRecord(actStages)) {
                        refuse('shader-mismatch', `shaders/${prog}`, `supplied stages for ${prog} must be an object`)
                    }
                    const expKeys = sortStrings(Object.keys(expStages))
                    const actKeys = sortStrings(Object.keys(actStages))
                    if (expKeys.length !== actKeys.length || someOwn(expKeys, (k, i) => k !== actKeys[i])) {
                        refuse('shader-mismatch', `shaders/${prog}`,
                            `supplied stages for ${prog} [${joinOwnStrings(actKeys, ', ')}] do not match files [${joinOwnStrings(expKeys, ', ')}]`)
                    }
                    for (const stageKey of ownItems(expKeys)) {
                        if (actStages[stageKey] !== expStages[stageKey]) {
                            refuse('shader-mismatch', `shaders/${prog}.${stageKey}`,
                                `supplied expanded source for ${prog}.${stageKey} does not match authoritative files`)
                        }
                    }
                }
            } else {
                const rawDiags = []
                for (const { 0: prog, 1: stageMap } of ownItems(Object.entries(shaders))) {
                    if (!isRecord(stageMap)) continue
                    for (const { 0: stageKey, 1: src } of ownItems(Object.entries(stageMap))) {
                        if (typeof src !== 'string') continue
                        const lang = stageKey === 'wgsl' ? 'wgsl' : 'glsl'
                        const ext = stageKey === 'vertex' ? '.vert' : stageKey === 'fragment' ? '.frag' : `.${lang}`
                        const stagePath = `${lang}/${prog}${ext}`
                        const scanned = scanIncludeDirectives(src, lang, stagePath)
                        const diagnostics = scanned.diagnostics
                        for (let i = 0, count = safeArrayLength(diagnostics); i < count; i++) {
                            if (Object.hasOwn(diagnostics, i)) appendOwnArrayItem(rawDiags, diagnostics[i])
                        }
                        for (const d of ownItems(scanned.directives)) {
                            appendOwnArrayItem(rawDiags, {
                                code: 'undeclared-include',
                                path: stagePath,
                                message: `${stagePath}:${d.lineNumber}: ${d.target} is not declared in definition.json includes`,
                            })
                        }
                    }
                }
                if (rawDiags.length > 0) {
                    const error = new Error(`Portable effect: ${joinOwnStrings(mapOwn(rawDiags, entry => `${entry.message} (${entry.path})`), '; ')}`)
                    error.diagnostics = rawDiags
                    throw error
                }
            }
        }
        // A GLSL program is one fragment stage (glsl) or split stages (vertex
        // with fragment), as the built-in loader reads them. WGSL is one file.
        const covers = {
            glsl: source => Boolean(source) && (hasSource(source.glsl) || hasSource(source.fragment)),
            wgsl: source => Boolean(source) && hasSource(source.wgsl),
        }
        // A program's stages, read only from the map's own entries.
        const stagesOf = program => (Object.hasOwn(shaders, program) ? shaders[program] : undefined)
        for (const pass of ownItems(passes)) {
            if (!isRecord(pass) || typeof pass.program !== 'string' || !pass.program) fail('each pass must name a program')
            for (const field of ownItems(['inputs', 'outputs'])) {
                if (pass[field] !== undefined && (!isRecord(pass[field]) || someOwn(Object.values(pass[field]), value => !hasSource(value)))) {
                    fail(`pass ${field} must map names to nonempty texture references`)
                }
            }
            if (arrayIncludes(reserved, pass.program)) fail(`reserved program name ${pass.program}`)
            const source = stagesOf(pass.program)
            if (!isRecord(source) || !(covers.glsl(source) || covers.wgsl(source))) {
                fail(`missing shader source for ${pass.program}`)
            }
            if (hasSource(source.glsl) && (source.vertex !== undefined || source.fragment !== undefined)) {
                refuse('duplicate-stage', `shaders/${pass.program}`,
                    `program ${pass.program} gives glsl, one fragment stage, beside split vertex and fragment stages`)
            }
            if (hasSource(source.vertex) && !hasSource(source.fragment)) {
                refuse('missing-stage', `shaders/${pass.program}`, `program ${pass.program} gives a vertex stage without its fragment stage`)
            }
        }
        for (const language of ownItems(['glsl', 'wgsl'])) {
            if (someOwn(passes, pass => covers[language](stagesOf(pass.program)))) {
                for (const pass of ownItems(passes)) {
                    if (!covers[language](stagesOf(pass.program))) fail(`missing ${language} shader source for ${pass.program}`)
                }
            }
        }
        // The backend that will run the effect needs its language for every
        // program. Say so now, before any registry changes, rather than at
        // compile time.
        // The backend is certain once a pipeline runs, and before that when
        // WebGL2 is preferred, which has no fallback. A preferred WebGPU may
        // still fall back to WebGL2, so it is judged at compile time.
        const explicitLang = this._normalizeBackendLanguage(explicitBackend)
        const pipelineBackend = this._pipeline?.backend?.getName?.()
        const running = explicitLang ?? (pipelineBackend ? this.backend : (this.preferredBackend === 'glsl' ? 'glsl' : null))
        const uncovered = running ? findOwn(passes, pass => !covers[running](stagesOf(pass.program))) : undefined
        if (uncovered) {
            refuse('missing-backend', `shaders/${uncovered.program}`,
                `${running === 'wgsl' ? 'WebGPU' : 'WebGL2'} runs ${running}, and program ${uncovered.program} has no ${running} source`)
        }
        if (globals !== undefined && (!isRecord(globals) || someOwn(Object.values(globals), spec => !isRecord(spec)))) {
            fail('globals must contain parameter objects')
        }
        for (const { 0: key, 1: spec } of ownItems(Object.entries(globals || {}))) {
            if (spec.choices !== undefined && (!isRecord(spec.choices) || someOwn(Object.values(spec.choices), value =>
                value !== null && (spec.type === 'string' ? typeof value !== 'string' : !Number.isFinite(value))))) {
                fail(`choices for ${key} must map names to ${spec.type === 'string' ? 'strings' : 'numbers'} or null`)
            }
        }
        if (definition.paramAliases !== undefined) fail('paramAliases is no longer supported')
        // The 2D and agent textures an effect hands on are texture names: the
        // expander reads them as strings.
        for (const field of ownItems(['outputTex', 'outputXyz', 'outputVel', 'outputRgba'])) {
            if (definition[field] !== undefined && !hasSource(definition[field])) fail(`${field} must be a nonempty texture name`)
        }
        if (targetStore) {
            if (targetStore.effects.has(`user.${func}`) || targetStore.effects.has(`user/${func}`)) {
                fail(`user.${func} is already registered`)
            }
        } else if (getEffect(`user.${func}`) || getEffect(`user/${func}`)) {
            fail(`user.${func} is already registered`)
        }

        // A package that declares capabilities is composed from its providers,
        // which are all resolved, and its declarations checked against their
        // descriptors, before any registry changes (../portable/instantiate.js).
        const runtimeDefinition = { ...definition }
        delete runtimeDefinition.includes
        const instance = declaresCapabilities
            ? instantiatePortableEffect({ definition: { ...runtimeDefinition, func, namespace: 'user' }, shaders },
                { capabilities: capabilities ?? defaultCapabilityRegistry, host })
            : new Effect({ ...runtimeDefinition, func, namespace: 'user' })
        instance.shaders = shaders
        const pipelineInputs = ['inputTex', 'inputColor', 'inputTex3d', 'inputGeo', 'inputXyz', 'inputVel', 'inputRgba', 'src', 'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7']
        instance.starter = starter ?? !someOwn(passes, pass =>
            someOwn(Object.values(pass.inputs || {}), input => arrayIncludes(pipelineInputs, input)))
        const effect = { namespace: 'user', name: func, instance }
        if (targetStore) {
            let choices
            try {
                withEffectsMap(targetStore.effects, () => {
                    withOpsMap(targetStore.ops, () => {
                        const previousBare = getEffect(func)
                        try {
                            choices = this.registerEffectWithRuntime(effect)
                        } finally {
                            if (previousBare === undefined) unregisterEffect(func)
                            else registerEffect(func, previousBare)
                        }
                    })
                })
                if (choices && Object.keys(choices).length > 0) {
                    mergeIntoIsolatedEnumStore(targetStore.enumStore, choices)
                    targetStore._cachedEnumBase = null
                    targetStore._cachedEnumStore = null
                }
            } catch (error) {
                if (declaresCapabilities) abortPortableEffect(instance)
                throw error
            }
            if (instance.starter) targetStore.starterOps.add(`user.${func}`)
            targetStore.instances.add(instance)
            appendOwnArrayItem(targetStore.functions, func)
            return effect
        }
        // Portable effects belong to user.*; preserve a built-in's bare lookup.
        const previousBare = getEffect(func)
        let choices
        try {
            try {
                choices = this.registerEffectWithRuntime(effect)
            } finally {
                if (previousBare === undefined) unregisterEffect(func)
                else registerEffect(func, previousBare)
            }
            this._enums = await mergeIntoEnums(choices)
        } catch (error) {
            // The providers created for this effect are told that it did not register.
            if (declaresCapabilities) abortPortableEffect(instance)
            throw error
        }
        if (instance.starter) registerStarterOps([`user.${func}`])
        this._loadedEffects.set(`user/${func}`, effect)
        return effect
    }

    /**
     * Validate a composition workspace (v1 or v2) without mutating global registries
     * or instantiating capability providers.
     *
     * @param {object} workspace - Parsed workspace object
     * @param {object} [options]
     * @param {string} [options.engineVersion] - Host release version (required for v2)
     * @param {string} [options.backend] - Target backend language ('glsl'|'webgl2'|'wgsl'|'webgpu')
     * @returns {Promise<Array<{code: string, path: string, message: string}>>}
     */
    async validateComposition(workspace, options = {}) {
        const opts = (options && typeof options === 'object') ? options : {}
        const engineVersion = ownProp(opts, 'engineVersion')
        const backend = this._compositionBackend(ownProp(opts, 'backend'))
        const skipEngineCheck = Boolean(ownProp(opts, 'skipEngineCheck'))

        if (!skipEngineCheck && workspace?.version === 2) {
            if (typeof engineVersion !== 'string' || !engineVersion) {
                return [{
                    code: 'engine-mismatch',
                    path: 'engine.noisemaker',
                    message: 'host engineVersion is required to validate a version 2 workspace',
                }]
            }
            const comparison = compareEngineVersion(engineVersion, workspace.engine?.noisemaker)
            if (!comparison.ok) {
                return [{
                    code: 'engine-mismatch',
                    path: 'engine.noisemaker',
                    message: comparison.reason,
                }]
            }
        }

        const offlineDiagnostics = checkComposition(workspace, backend !== undefined ? { backend } : {})
        if (offlineDiagnostics.length > 0) return offlineDiagnostics

        const dsl = workspace.composition.dsl
        let ast
        try {
            ast = parse(lex(dsl))
        } catch (error) {
            return [{
                code: 'compile-error',
                path: 'composition.dsl',
                message: error?.message || String(error),
            }]
        }

        const manifest = this._manifest || {}
        const byNsFunc = this._manifestFuncMap(manifest)
        const resolveEffectId = candidate => Object.hasOwn(manifest, candidate)
            ? candidate
            : MAP_GET.call(byNsFunc, candidate)
        const searchNamespaces = ast.namespace?.searchOrder || []
        const refNames = new Set()
        const visitRefs = (node) => {
            if (!node || typeof node !== 'object') return
            if (node.type === 'Call' && typeof node.name === 'string') {
                if (node.namespace?.name && !node.name.includes('.')) {
                    refNames.add(`${node.namespace.name}.${node.name}`)
                } else {
                    refNames.add(node.name)
                }
            } else if (node.type === 'Ident' && typeof node.name === 'string') {
                refNames.add(node.name)
            }
            for (const val of ownItems(Object.values(node))) {
                if (Array.isArray(val)) {
                    for (const entry of ownItems(val)) visitRefs(entry)
                } else if (val && typeof val === 'object') visitRefs(val)
            }
        }
        visitRefs(ast)

        const toLoad = new Set()
        for (const refName of refNames) {
            if (refName.startsWith('user.')) continue
            if (refName.includes('.')) {
                const { 0: ns, 1: name } = refName.split('.')
                const id = resolveEffectId(`${ns}/${name}`)
                if (id !== undefined) toLoad.add(id)
                continue
            }
            for (const ns of ownItems(searchNamespaces)) {
                const id = resolveEffectId(`${ns}/${refName}`)
                if (id !== undefined) {
                    toLoad.add(id)
                    break
                }
            }
        }
        if (toLoad.size > 0) {
            await this.loadEffects(Array.from(toLoad))
        }

        const tempStore = this._createCompositionStore()
        const funcToEffectId = new Map()
        for (const member of ownItems(workspace.effects)) {
            const files = effectFileMap(member)
            const loaded = loadPortablePackage(files, backend !== undefined ? { backend } : {})
            if (loaded.diagnostics.length > 0) {
                return mapOwn(loaded.diagnostics, entry => ({
                    code: entry.code,
                    path: entry.path ? `effects/${member.id}/${entry.path}` : `effects/${member.id}`,
                    message: entry.message,
                }))
            }
            let registered
            try {
                registered = await this._validateAndRegisterEffect(
                    { ...loaded.definition, shaders: loaded.shaders },
                    { files, backend },
                    tempStore,
                    { instantiate: false }
                )
            } catch (error) {
                return this._diagnosticsWithPrefix(error, `effects/${member.id}`)
            }
            funcToEffectId.set(registered.instance.func, member.id)
        }

        let compiled
        try {
            compiled = this._withCompositionScope(tempStore, () => validate(parse(lex(dsl))))
        } catch (error) {
            return [{
                code: 'compile-error',
                path: 'composition.dsl',
                message: error?.message || String(error),
            }]
        }
        const compileErrors = Array.isArray(compiled?.diagnostics)
            ? filterOwn(compiled.diagnostics, d => !d.severity || d.severity === 'error')
            : []
        if (compileErrors.length > 0) {
            return mapOwn(compileErrors, entry => ({
                code: 'compile-error',
                path: 'composition.dsl',
                message: entry.message || String(entry),
            }))
        }

        const diagnostics = []
        const declaredIds = new Set(ownItems(workspace.composition.effectIds))
        const usedIds = new Set()
        const steps = listSteps(compiled)
        for (const step of ownItems(steps)) {
            if (step.kind === 'builtin') continue
            const opName = step.effectName
            if (typeof opName !== 'string' || !opName) continue
            if (opName.startsWith('user.') || opName.startsWith('user/')) {
                const func = opName.slice(5)
                const memberId = funcToEffectId.get(func)
                if (!memberId || !declaredIds.has(memberId)) {
                    appendOwnArrayItem(diagnostics, {
                        code: 'undeclared-dependency',
                        path: 'composition.effectIds',
                        message: `composition step uses ${opName} without declaring it in composition.effectIds`,
                    })
                } else {
                    usedIds.add(memberId)
                }
                continue
            }
            const slashOp = opName.replace('.', '/')
            const knownInManifest = Object.hasOwn(manifest, slashOp) || byNsFunc.has(slashOp)
            const knownRegistered = Boolean(getEffect(opName) || getEffect(slashOp))
            if (!knownInManifest && !knownRegistered) {
                appendOwnArrayItem(diagnostics, {
                    code: 'unknown-effect',
                    path: 'composition.dsl',
                    message: `composition step references unknown effect ${opName}`,
                })
            }
        }
        for (const effectId of declaredIds) {
            if (!usedIds.has(effectId)) {
                appendOwnArrayItem(diagnostics, {
                    code: 'unused-dependency',
                    path: 'composition.effectIds',
                    message: `declared effect ${effectId} is not used by composition.dsl`,
                })
            }
        }

        if (workspace.version === 2 && Object.hasOwn(workspace.composition, 'media')) {
            for (const entry of ownItems(workspace.composition.media)) {
                const matchingStep = findOwn(steps, step =>
                    step.kind !== 'builtin' && typeof step.args?._id === 'string' && step.args._id === entry.id
                )
                const effectDef = matchingStep
                    ? this._withCompositionScope(tempStore, () =>
                        getEffect(matchingStep.effectName) || getEffect(matchingStep.effectName.replace('.', '/'))
                    )
                    : null
                if (!matchingStep || !effectDef || typeof effectDef.externalTexture !== 'string' || !effectDef.externalTexture) {
                    appendOwnArrayItem(diagnostics, {
                        code: 'unbound-media',
                        path: `composition.media/${entry.id}`,
                        message: `media binding "${entry.id}" does not match a step with an externalTexture effect`,
                    })
                }
            }
        }

        return diagnostics
    }

    /**
     * Register all member effects of a workspace into an isolated composition scope.
     * Global registries are not mutated. Returns a handle with `{ id, digest, functions, dispose() }`.
     *
     * @param {object} workspace - Parsed workspace object
     * @param {object} [options]
     * @param {object} [options.capabilities] - Capability provider registry
     * @param {object} [options.host] - Host services passed to providers
     * @param {string} [options.engineVersion] - Host release version (required for v2)
     * @param {string} [options.backend] - Target backend language override
     */
    async registerComposition(workspace, options = {}) {
        const opts = (options && typeof options === 'object') ? options : {}
        const capabilities = ownProp(opts, 'capabilities')
        const host = ownProp(opts, 'host')
        const engineVersion = ownProp(opts, 'engineVersion')
        const backend = this._compositionBackend(ownProp(opts, 'backend'))

        if (workspace?.version === 2) {
            if (typeof engineVersion !== 'string' || !engineVersion) {
                const error = new Error('Composition: host engineVersion is required for version 2 workspace')
                error.code = 'engine-mismatch'
                error.diagnostics = [{
                    code: 'engine-mismatch',
                    path: 'engine.noisemaker',
                    message: 'host engineVersion is required to register a version 2 workspace',
                }]
                throw error
            }
            const comparison = compareEngineVersion(engineVersion, workspace.engine?.noisemaker)
            if (!comparison.ok) {
                const error = new Error(`Composition: ${comparison.reason}`)
                error.code = 'engine-mismatch'
                error.diagnostics = [{
                    code: 'engine-mismatch',
                    path: 'engine.noisemaker',
                    message: comparison.reason,
                }]
                throw error
            }
        }

        const offlineDiagnostics = checkComposition(workspace, backend !== undefined ? { backend } : {})
        if (offlineDiagnostics.length > 0) {
            const error = new Error(`Composition: ${joinOwnStrings(mapOwn(offlineDiagnostics, d => `${d.message} (${d.path})`), '; ')}`)
            error.diagnostics = offlineDiagnostics
            throw error
        }

        const store = this._createCompositionStore()
        const disposeStore = () => {
            store.disposed = true
            for (const instance of ownItems(store.instances)) {
                try {
                    abortPortableEffect(instance)
                } catch (abortError) {
                    console.warn('Failed to abort portable effect during composition cleanup', abortError)
                }
            }
            store.effects.clear()
            store.instances.clear()
        }
        try {
            for (const member of ownItems(workspace.effects)) {
                const files = effectFileMap(member)
                const loaded = loadPortablePackage(files, backend !== undefined ? { backend } : {})
                if (loaded.diagnostics.length > 0) {
                    const error = new Error(`Composition: ${joinOwnStrings(mapOwn(loaded.diagnostics, d => `${d.message} (${d.path})`), '; ')}`)
                    error.diagnostics = mapOwn(loaded.diagnostics, d => ({
                        code: d.code,
                        path: d.path ? `effects/${member.id}/${d.path}` : `effects/${member.id}`,
                        message: d.message,
                    }))
                    throw error
                }
                await this._validateAndRegisterEffect(
                    { ...loaded.definition, shaders: loaded.shaders },
                    { capabilities, host, files, backend },
                    store,
                    { instantiate: true }
                )
            }
        } catch (error) {
            disposeStore()
            throw error
        }

        const digest = compositionDigest(workspace)
        const functions = Object.freeze(Array.from(ownItems(store.functions)))
        const handle = {
            id: workspace.id,
            digest,
            functions,
            dispose: () => {
                if (store.disposed) return
                if (store.refCount > 0) {
                    const error = new Error(`Composition scope "${workspace.id}" is in use and cannot be disposed`)
                    error.code = 'scope-in-use'
                    throw error
                }
                disposeStore()
                WEAK_MAP_DELETE.call(this._compositionScopes, handle)
            },
        }
        WEAK_MAP_SET.call(this._compositionScopes, handle, store)
        return handle
    }

    /**
     * Upload all `composition.media` binary image assets into the active pipeline.
     * Pre-validates every binding and image magic header before decoding or uploading any asset.
     *
     * @param {object} workspace - Parsed version 2 workspace object
     */
    async applyCompositionMedia(workspace) {
        if (!workspace || workspace.version !== 2 || !Object.hasOwn(workspace.composition || {}, 'media')) {
            return
        }
        const mediaEntries = workspace.composition.media
        const entryCount = safeArrayLength(mediaEntries)
        if (entryCount <= 0) return

        const mediaSteps = this.getMediaSteps()
        const resolved = []
        for (let i = 0; i < entryCount; i++) {
            const entry = ownProp(mediaEntries, i)
            if (!isRecord(entry)) {
                const error = new Error(`Invalid composition media binding at index ${i}`)
                error.code = 'invalid-media-asset'
                throw error
            }
            const asset = Object.hasOwn(workspace.assets || {}, entry.asset) ? workspace.assets[entry.asset] : null
            if (!asset || asset.encoding !== 'binary' || !isImageBytes(asset.data)) {
                const error = new Error(`Composition media asset "${entry.asset}" for "${entry.id}" must be PNG, JPEG, GIF, or WebP binary bytes`)
                error.code = 'invalid-media-asset'
                throw error
            }
            const step = findOwn(mediaSteps, candidate => this.keyOf(entry.id, candidate.uniform) === candidate.textureId)
            if (!step) {
                const error = new Error(`Composition media binding "${entry.id}" does not match any media step in the current program`)
                error.code = 'unbound-media'
                throw error
            }
            appendOwnArrayItem(resolved, { entry, asset, step })
        }

        const decoded = []
        for (const item of ownItems(resolved)) {
            const bitmap = await createImageBitmap(new Blob([item.asset.data]))
            appendOwnArrayItem(decoded, { ...item, bitmap })
        }

        const stepParameterValues = {}
        for (const { bitmap, step } of ownItems(decoded)) {
            // Do not flip Y: synth/media flips st.y internally on both backends (demo-ui.js:620-621),
            // and WebGL2 ignores UNPACK_FLIP_Y_WEBGL for ImageBitmap while WebGPU honors flipY.
            this.updateTextureFromSource(step.textureId, bitmap, { flipY: false })
            stepParameterValues[`step_${step.stepIndex}`] = { imageSize: [bitmap.width, bitmap.height] }
        }
        if (Object.keys(stepParameterValues).length > 0) {
            this.applyStepParameterValues(stepParameterValues)
        }
    }

    /**
     * Register effect with the runtime
     * @param {object} effect - Effect object
     * @returns {object|null} Choices to register as enums
     */
    registerEffectWithRuntime(effect) {
        if (!effect || typeof effect !== 'object' || !effect.instance || typeof effect.instance !== 'object') {
            return null
        }
        const { namespace, name: effectName, instance } = effect

        // Register effect with multiple names for lookup flexibility
        registerEffect(instance.func, instance)
        registerEffect(`${namespace}.${instance.func}`, instance)
        registerEffect(`${namespace}/${effectName}`, instance)
        registerEffect(`${namespace}.${effectName}`, instance)

        // Register as operator
        if (instance.func) {
            const choicesToRegister = Object.create(null)

            const args = mapOwn(Object.entries(instance.globals || {}), ({ 0: key, 1: spec }) => {
                if (!spec || typeof spec !== 'object') {
                    return { name: key }
                }
                let enumPath = spec.enum || spec.enumPath
                if (spec.choices && typeof spec.choices === 'object' && !enumPath) {
                    enumPath = `${namespace}.${instance.func}.${key}`

                    if (!Object.hasOwn(choicesToRegister, namespace)) {
                        choicesToRegister[namespace] = Object.create(null)
                    }
                    if (!Object.hasOwn(choicesToRegister[namespace], instance.func)) {
                        choicesToRegister[namespace][instance.func] = Object.create(null)
                    }
                    choicesToRegister[namespace][instance.func][key] = Object.create(null)

                    for (const { 0: name, 1: val } of ownItems(Object.entries(spec.choices))) {
                        if (val === null || name.endsWith(':')) continue
                        const type = typeof val === 'string' ? 'String' : 'Number'
                        choicesToRegister[namespace][instance.func][key][name] = { type, value: val }
                        const sanitized = sanitizeEnumName(name)
                        if (sanitized && sanitized !== name) {
                            choicesToRegister[namespace][instance.func][key][sanitized] = { type, value: val }
                        }
                    }
                }
                return {
                    name: key,
                    type: spec.type === 'vec4' ? 'color' : spec.type,
                    default: spec.default,
                    enum: enumPath,
                    enumPath: enumPath,
                    min: spec.min,
                    max: spec.max,
                    uniform: spec.uniform,
                    choices: spec.choices,
                    ...(spec.inheritsSeed && { inheritsSeed: true })
                }
            })

            const opSpec = {
                name: instance.func,
                args: args
            }
            registerOp(`${namespace}.${instance.func}`, opSpec)

            if (instance.paramAliases) {
                registerParamAliases(`${namespace}.${instance.func}`, instance.paramAliases)
            }

            if (instance.hidden && instance.deprecatedBy) {
                registerEffectAlias(`${namespace}.${instance.func}`, instance.deprecatedBy)
            }

            return choicesToRegister
        }
        return null
    }

    /**
     * Register a starter op for an effect
     * @param {object} effect - Effect object
     */
    registerStarterOpForEffect(effect) {
        if (!effect || typeof effect !== 'object' || !effect.instance || !isStarterEffect(effect)) return

        const func = effect.instance.func || effect.name
        const namespace = effect.namespace
        const starterNames = []

        if (func) {
            appendOwnArrayItem(starterNames, func)
            if (namespace) {
                appendOwnArrayItem(starterNames, `${namespace}.${func}`)
            }
        }

        if (starterNames.length > 0) {
            registerStarterOps(starterNames)
        }
    }

    /**
     * Load effect from a pre-built bundle (definition + shaders inlined)
     * @param {string} namespace - Effect namespace
     * @param {string} effectName - Effect name
     * @returns {Promise<object>} Effect object with shaders already attached
     */
    async loadEffectFromBundle(namespace, effectName) {
        const effectId = `${namespace}/${effectName}`
        const bundleUrl = `${this._bundlePath}/${namespace}/${effectName}.js`

        try {
            const module = await import(bundleUrl)
            const exported = module.default

            if (!exported) {
                throw new Error(`No default export in bundle ${effectId}`)
            }

            // The bundle exports an Effect instance with shaders already attached
            // For class-based definitions, shaders are added as a static property
            // on the class, so we need to copy them to the instance
            let instance
            if (typeof exported === 'function') {
                instance = new exported()
                // Copy shaders from class static property to instance
                if (exported.shaders && !instance.shaders) {
                    instance.shaders = exported.shaders
                }
                // Copy help from class static property to instance
                if (exported.help && !instance.help) {
                    instance.help = exported.help
                }
            } else {
                instance = exported
            }

            // Also check named export for help (bundles export help separately)
            if (module.help && !instance.help) {
                instance.help = module.help
            }

            return { namespace, name: effectName, instance }
        } catch (err) {
            console.error(`Failed to load bundle for ${effectId}:`, err)
            throw err
        }
    }

    /**
     * Load or reuse an isolated 1.x shader edition for a `shaders <version>` pragma
     * and populate every effect referenced by `dsl` inside that edition only.
     * @private
     */
    async _ensureLegacyEditionForDsl(version, dsl) {
        let edition = this._legacyEditions.get(version)
        if (!edition) {
            const source = resolveShadersPragmaSource(version, {
                legacyShadersOrigin: this._legacyShadersOrigin,
                legacyShadersProvider: this._legacyShadersProvider,
            })
            edition = createLegacyEdition(version, source, stdEnums)
            this._legacyEditions.set(version, edition)
        }
        if (!edition.manifest) {
            if (!edition.manifestPromise) {
                edition.manifestPromise = (async () => {
                    if (edition.source.manifest) {
                        edition.manifest = edition.source.manifest
                        return edition.manifest
                    }
                    const url = edition.source.manifestUrl
                    if (!url) throw new Error(`No manifest available for shaders ${version}`)
                    const res = await fetch(url)
                    if (!res.ok) throw new Error(`Failed to fetch 1.x manifest ${url}: HTTP ${res.status}`)
                    edition.manifest = await res.json()
                    return edition.manifest
                })()
            }
            try {
                await edition.manifestPromise
            } catch (err) {
                edition.manifestPromise = null
                throw err
            }
        }
        registerLegacyManifestStarterOps(edition)

        // Resolve referenced effect IDs from the program's search namespaces and call/identifier tokens.
        const ast = parse(lex(dsl))
        const searchNamespaces = ast.namespace?.searchOrder || []
        const refNames = new Set()
        const visitRefs = (node) => {
            if (!node || typeof node !== 'object') return
            if (node.type === 'Call' && typeof node.name === 'string') {
                if (node.namespace?.name && !node.name.includes('.')) {
                    refNames.add(`${node.namespace.name}.${node.name}`)
                } else {
                    refNames.add(node.name)
                }
            } else if (node.type === 'Ident' && typeof node.name === 'string') {
                refNames.add(node.name)
            }
            for (const val of ownItems(Object.values(node))) {
                if (Array.isArray(val)) {
                    for (const entry of ownItems(val)) visitRefs(entry)
                } else if (val && typeof val === 'object') visitRefs(val)
            }
        }
        visitRefs(ast)

        const toLoad = new Set()
        const manifest = edition.manifest || {}
        const byNsFunc = new Map()
        for (const { 0: id, 1: entry } of ownItems(Object.entries(manifest))) {
            const slash = id.indexOf('/')
            if (slash < 0) continue
            const ns = id.slice(0, slash)
            const funcName = typeof entry?.func === 'string' && entry.func ? entry.func : id.slice(slash + 1)
            byNsFunc.set(`${ns}/${funcName}`, id)
        }
        for (const refName of refNames) {
            if (refName.startsWith('user.')) continue
            if (refName.includes('.')) {
                const { 0: ns, 1: name } = refName.split('.')
                const candidate = `${ns}/${name}`
                if (Object.hasOwn(manifest, candidate)) toLoad.add(candidate)
                else if (byNsFunc.has(candidate)) toLoad.add(byNsFunc.get(candidate))
                continue
            }
            for (const ns of ownItems(searchNamespaces)) {
                const candidate = `${ns}/${refName}`
                if (Object.hasOwn(manifest, candidate)) {
                    toLoad.add(candidate)
                    break
                }
                if (byNsFunc.has(candidate)) {
                    toLoad.add(byNsFunc.get(candidate))
                    break
                }
            }
        }

        await Promise.all(ownItems(Array.from(toLoad, id => this._loadLegacyEffect(edition, id))))
        return edition
    }

    /** @private Load one 1.x effect bundle into an isolated edition without touching 2.x globals. */
    async _loadLegacyEffect(edition, effectId) {
        if (edition.loadedEffects.has(effectId)) return edition.loadedEffects.get(effectId)
        if (edition.loadingPromises.has(effectId)) return edition.loadingPromises.get(effectId)

        const { 0: namespace, 1: effectName } = effectId.split('/')
        const promise = (async () => {
            try {
                let effect
                if (edition.source.loadEffect) {
                    const provided = await edition.source.loadEffect(effectId, { namespace, name: effectName, version: edition.version })
                    if (!provided) throw new Error(`Host 1.x provider returned no effect for ${effectId}`)
                    const instance = typeof provided === 'function'
                        ? new provided()
                        : (provided.instance ? provided.instance : provided)
                    if (typeof provided === 'function' && provided.shaders && !instance.shaders) instance.shaders = provided.shaders
                    effect = { namespace, name: effectName, instance }
                } else {
                    const url = edition.source.effectBundleUrl(namespace, effectName)
                    const mod = await import(url)
                    const exported = mod.default
                    if (!exported) throw new Error(`No default export in 1.x bundle ${url}`)
                    let instance
                    if (typeof exported === 'function') {
                        instance = new exported()
                        if (exported.shaders && !instance.shaders) instance.shaders = exported.shaders
                        if (exported.help && !instance.help) instance.help = exported.help
                    } else {
                        instance = exported
                    }
                    if (mod.help && !instance.help) instance.help = mod.help
                    effect = { namespace, name: effectName, instance }
                }
                if (edition.manifest?.[effectId]?.starter === true && effect.instance.starter === undefined) {
                    effect.instance.starter = true
                }
                registerLegacyEffectInEdition(edition, effect)
                edition.loadedEffects.set(effectId, effect)
                return effect
            } finally {
                edition.loadingPromises.delete(effectId)
            }
        })()

        edition.loadingPromises.set(effectId, promise)
        return promise
    }

    /**
     * Load a single effect on demand (with caching)
     * @param {string} effectId - Effect ID (namespace/name)
     * @param {object} [options] - Loading options
     * @param {function} [options.onProgress] - Progress callback
     * @returns {Promise<object>} Loaded effect
     */
    async loadEffect(effectId, options = {}) {
        if (typeof effectId !== 'string') {
            throw new Error(`Invalid effect ID: ${formatValueSafely(effectId)}`)
        }

        // Check cache first
        if (this._loadedEffects.has(effectId)) {
            return this._loadedEffects.get(effectId)
        }

        // Check if already loading (deduplication)
        if (this._effectLoadingPromises.has(effectId)) {
            return this._effectLoadingPromises.get(effectId)
        }

        const { 0: namespace, 1: effectName } = effectId.split('/')
        if (!namespace || !effectName) {
            throw new Error(`Invalid effect ID: ${effectId}`)
        }

        const rawProgress = options && typeof options === 'object' && Object.hasOwn(options, 'onProgress') ? options.onProgress : null
        const onProgress = typeof rawProgress === 'function' ? rawProgress : null

        const loadPromise = (async () => {
            try {
                let effect

                if (this._useBundles) {
                    // Bundle mode: single import with shaders inlined
                    if (onProgress) onProgress({ effectId, stage: 'bundle', status: 'loading' })
                    effect = await this.loadEffectFromBundle(namespace, effectName)
                    if (onProgress) onProgress({ effectId, stage: 'bundle', status: 'done' })
                } else {
                    // Hot-load mode: separate definition and shader fetches
                    if (onProgress) onProgress({ effectId, stage: 'definition', status: 'loading' })
                    effect = await this.loadEffectDefinition(namespace, effectName)
                    if (onProgress) onProgress({ effectId, stage: 'definition', status: 'done' })

                    if (onProgress) onProgress({ effectId, stage: 'shaders', status: 'loading' })
                    await this.loadEffectShaders(effect)
                    if (onProgress) onProgress({ effectId, stage: 'shaders', status: 'done' })
                }

                // Register with runtime
                const choicesToRegister = this.registerEffectWithRuntime(effect)
                if (choicesToRegister && Object.keys(choicesToRegister).length > 0) {
                    this._enums = await mergeIntoEnums(choicesToRegister)
                }

                // Register as starter op
                this.registerStarterOpForEffect(effect)

                // Cache the loaded effect
                this._loadedEffects.set(effectId, effect)

                return effect
            } catch (err) {
                if (onProgress) onProgress({ effectId, stage: 'error', status: 'error', error: err })
                throw err
            } finally {
                this._effectLoadingPromises.delete(effectId)
            }
        })()

        this._effectLoadingPromises.set(effectId, loadPromise)
        return loadPromise
    }

    /**
     * Load multiple effects in parallel
     * @param {string[]} effectIds - Array of effect IDs
     * @param {object} [options] - Loading options
     * @param {function} [options.onProgress] - Progress callback
     * @returns {Promise<object[]>} Loaded effects. A failed effect does not
     *   reject the promise: the array's `failed` property lists
     *   `{ effectId, error }` for each effect that could not load.
     */
    async loadEffects(effectIds, options = {}) {
        if (!Array.isArray(effectIds) || effectIds.length === 0) return Object.assign([], { failed: [] })
        const loadOptions = (options && typeof options === 'object') ? options : {}

        // Filter out already loaded effects
        const needsLoading = filterOwn(effectIds, id => !this._loadedEffects.has(id))

        if (needsLoading.length === 0) {
            return Object.assign(mapOwn(effectIds, id => this._loadedEffects.get(id)), { failed: [] })
        }

        if (this._onLoadingStart) {
            this._onLoadingStart(needsLoading)
        }

        try {
            // Each definition can fan out into several shader requests.
            // Keep the browser request queue bounded during catalog loads.
            const queue = Array.from(new Set(ownItems(needsLoading)))
            const errors = new Map()
            let next = 0
            const loadWorker = async () => {
                while (next < queue.length) {
                    const effectId = queue[next++]
                    try {
                        await this.loadEffect(effectId, loadOptions)
                    } catch (error) {
                        console.error(`Failed to load ${effectId}:`, error)
                        errors.set(effectId, error)
                    }
                }
            }
            await Promise.all(ownItems(Array.from({ __proto__: null, length: Math.min(32, queue.length) }, loadWorker)))

            // Match request order, including duplicates, regardless of completion order.
            const failed = mapOwn(filterOwn(needsLoading, id => errors.has(id)),
                effectId => ({ effectId, error: errors.get(effectId) }))

            if (this._onLoadingEnd) {
                this._onLoadingEnd()
            }

            return Object.assign(filterOwn(mapOwn(effectIds, id => this._loadedEffects.get(id)), Boolean), { failed })
        } catch (err) {
            if (this._onLoadingEnd) {
                this._onLoadingEnd()
            }
            throw err
        }
    }

    // =========================================================================
    // Bundle Loading
    // =========================================================================

    /**
     * Register effects from a pre-bundled namespace module.
     *
     * Use this as an alternative to lazy-loading when you've imported
     * a namespace bundle (e.g., noisemaker-shaders-filter.esm.js).
     *
     * @example
     * import filterBundle from './noisemaker-shaders-filter.esm.js';
     * await renderer.registerEffectsFromBundle(filterBundle);
     *
     * @param {object} bundle - Bundle module with { namespace, effects, registerAll }
     * @returns {number} Number of effects registered
     */
    registerEffectsFromBundle(bundle) {
        if (!bundle || typeof bundle !== 'object' ||
            !bundle.effects || typeof bundle.effects !== 'object' || Array.isArray(bundle.effects) ||
            typeof bundle.namespace !== 'string' || !bundle.namespace) {
            console.warn('[registerEffectsFromBundle] Invalid bundle format')
            return 0
        }

        const namespace = bundle.namespace
        let count = 0

        for (const { 0: effectName, 1: effectDef } of ownItems(Object.entries(bundle.effects))) {
            if (!effectDef || typeof effectDef !== 'object' || Array.isArray(effectDef)) continue
            const effectId = `${namespace}/${effectName}`

            // Skip if already loaded
            if (this._loadedEffects.has(effectId)) {
                continue
            }

            // Create effect wrapper matching lazy-load structure
            const effect = {
                namespace,
                name: effectName,
                instance: effectDef
            }

            // Register with runtime
            const choicesToRegister = this.registerEffectWithRuntime(effect)
            if (choicesToRegister && Object.keys(choicesToRegister).length > 0) {
                // Synchronously update enums (async merge deferred)
                this._pendingEnumMerges = this._pendingEnumMerges || []
                appendOwnArrayItem(this._pendingEnumMerges, choicesToRegister)
            }

            // Register as starter op if applicable
            this.registerStarterOpForEffect(effect)

            // Cache the loaded effect
            this._loadedEffects.set(effectId, effect)
            count++
        }

        // Process any pending enum merges
        if (this._pendingEnumMerges && this._pendingEnumMerges.length > 0) {
            const merges = this._pendingEnumMerges
            this._pendingEnumMerges = []
            Promise.all(ownItems(mapOwn(merges, m => mergeIntoEnums(m))))
                .then(results => {
                    for (const result of ownItems(results)) {
                        if (result) this._enums = result
                    }
                })
                .catch(err => {
                    console.warn('[registerEffectsFromBundle] Failed to merge enums:', err?.message || err)
                })
        }

        return count
    }

    /**
     * Register effects from multiple bundles.
     *
     * @example
     * import filterBundle from './noisemaker-shaders-filter.esm.js';
     * import synthBundle from './noisemaker-shaders-synth.esm.js';
     * renderer.registerEffectsFromBundles([filterBundle, synthBundle]);
     *
     * @param {object[]} bundles - Array of bundle modules
     * @returns {number} Total number of effects registered
     */
    registerEffectsFromBundles(bundles) {
        if (!bundles || typeof bundles[Symbol.iterator] !== 'function' || typeof bundles === 'string') return 0
        let total = 0
        for (const bundle of ownItems(bundles)) {
            total += this.registerEffectsFromBundle(bundle)
        }
        return total
    }

    /**
     * Check if an effect is available (loaded from bundle or lazy-loaded).
     * @param {string} effectId - Effect ID (namespace/name)
     * @returns {boolean}
     */
    hasEffect(effectId) {
        return this._loadedEffects.has(effectId)
    }

    /**
     * Get all loaded effect IDs.
     * @returns {string[]}
     */
    getLoadedEffectIds() {
        return Array.from(this._loadedEffects.keys())
    }

    /**
     * Get loaded effect IDs for a specific namespace.
     * @param {string} namespace - Namespace to filter by
     * @returns {string[]}
     */
    getLoadedEffectIdsByNamespace(namespace) {
        if (typeof namespace !== 'string') return []
        const prefix = `${namespace}/`
        return filterOwn(this._loadedEffects.keys(), id => id.startsWith(prefix))
    }

    // =========================================================================
    // External Texture Handling (for media input effects)
    // =========================================================================

    /**
     * Update a texture from an external source (video, image, canvas).
     * This is used for media input effects that need to display camera/video content.
     * @param {string} texId - Texture ID from effect's externalTexture property
     *   (per step: 'imageTex_step_N', or the element key of a step with an
     *   `_id:`; list them with getMediaSteps())
     * @param {HTMLVideoElement|HTMLImageElement|HTMLCanvasElement|ImageBitmap} source - Media source
     * @param {object} [options] - Update options
     * @param {boolean} [options.flipY=true] - Whether to flip the Y axis
     * @param {CanvasRenderingContext2D} [options.context2d] - The source
     *   canvas's 2D context. A willReadFrequently context uploads its
     *   getImageData() bytes on WebGPU, as WebGL2 uploads them. Uploading
     *   never asks the source for a context: that would give a canvas with
     *   none yet a 2D context for good.
     *
     * In a program that declares `gamut p3`, the source decodes in Display P3
     * into a 16-bit float texture of extended sRGB. The renderer keeps the last
     * source of each media texture, and uploads it again after a compile that
     * changes the gamut directive; a source that can no longer be read keeps
     * its old decode.
     * @returns {{ width: number, height: number }} Source dimensions
     */
    updateTextureFromSource(texId, source, options = {}) {
        if (!this._pipeline || !this._pipeline.backend) {
            console.warn('[updateTextureFromSource] Pipeline not ready')
            return { width: 0, height: 0 }
        }

        // The last upload of each texture, kept so that a compile that changes the
        // gamut directive can decode it again (_uploadMediaAgainForGamut). The
        // record is reused, so a video frame allocates nothing. Camera frames
        // never decode in Display P3, and are not kept.
        const backend = this._pipeline.backend
        if (typeof VideoFrame === 'function' && source instanceof VideoFrame) {
            this._mediaUploads?.delete(texId)
            return backend.updateTextureFromSource(texId, source, options)
        }
        this._mediaUploads ??= new Map()
        const upload = this._mediaUploads.get(texId)
        const gamut = this._pipeline.graph?.gamut ?? null
        if (upload) {
            upload.source = source
            upload.options = options
            upload.backend = backend
            upload.gamut = gamut
        } else {
            this._mediaUploads.set(texId, { source, options, backend, gamut })
        }
        return backend.updateTextureFromSource(texId, source, options)
    }

    /**
     * List the current program's media texture bindings.
     *
     * Each step that uses an external-texture effect (e.g. synth/media) binds
     * its own texture. A step without an `_id:` binds
     * '<externalTexture>_step_N', where N is the step's node index in the
     * compiled program; a step with one binds its element key,
     * '<key>_<externalTexture>', which keeps its id across edits. Returns one
     * entry per distinct texture id, in program order. Read it again after
     * each compile().
     *
     * @returns {Array<{textureId: string, uniform: string, stepIndex: number, effect: string}>}
     */
    getMediaSteps() {
        return this._pipeline?.graph?.mediaSteps || []
    }

    // =========================================================================
    // Mesh Loading (for meshLoader effect OBJ / glTF import)
    // =========================================================================

    /** @private Pack geometry, cache it, and upload to backend */
    _packCacheAndUploadMesh(meshId, geometry) {
        const texWidth = 256
        const texHeight = 256
        const count = geometry.indices.length
        if (typeof meshId !== 'string' || !/^mesh[0-7]$/.test(meshId)) throw new RangeError('Expected a mesh slot (mesh0..mesh7)')
        const packed = packLoadedMesh(geometry, count, texWidth, texHeight)
        const result = this._pipeline.backend.uploadMeshData(
            meshId, packed.positionData, packed.normalData, packed.uvData,
            texWidth, texHeight, packed.vertexCount
        )
        if (!result?.success || result.vertexCount !== count) {
            throw new Error(result?.error || 'Incomplete mesh upload')
        }
        // Only publish a complete generation. Existing scenes keep their own
        // reference, including between faces or tiles of an in-flight export.
        const generation = (this._meshCache.get(meshId)?.snapshot?.generation ?? 0) + 1
        const snapshot = Object.freeze({
            meshId, generation, vertexCount: count,
            toPackedTextures: geometry.toPackedTextures.bind(geometry)
        })
        this._meshCache.set(meshId, { ...packed, width: texWidth, height: texHeight, snapshot })
        return result
    }

    /**
     * Load an OBJ mesh file from URL and upload to a mesh surface.
     * @param {string} url - URL to OBJ file
     * @param {string} [meshId='mesh0'] - Target mesh surface (mesh0-mesh7)
     * @returns {Promise<{success: boolean, vertexCount: number, error?: string}>}
     */
    async loadOBJFromURL(url, meshId = 'mesh0') {
        if (!this._pipeline || !this._pipeline.backend) {
            console.warn('[loadOBJFromURL] Pipeline not ready')
            return { success: false, vertexCount: 0, error: 'Pipeline not ready' }
        }

        try {
            // Dynamic import to avoid loading parser until needed
            const { loadOBJ } = await import('../runtime/obj-parser.js')

            const geometry = await loadOBJ(url)

            const result = this._packCacheAndUploadMesh(meshId, geometry)
            return { success: true, vertexCount: result.vertexCount }
        } catch (err) {
            console.error('[Canvas] Failed to load OBJ:', err)
            return { success: false, vertexCount: 0, error: formatThrownValue(err) }
        }
    }

    /**
     * Load OBJ mesh directly from string content.
     * @param {string} objText - Raw OBJ file content
     * @param {string} [meshId='mesh0'] - Target mesh surface (mesh0-mesh7)
     * @returns {Promise<{success: boolean, vertexCount: number, error?: string}>}
     */
    async loadOBJFromString(objText, meshId = 'mesh0') {
        if (!this._pipeline || !this._pipeline.backend) {
            console.warn('[loadOBJFromString] Pipeline not ready')
            return { success: false, vertexCount: 0, error: 'Pipeline not ready' }
        }

        try {
            const { parseOBJ } = await import('../runtime/obj-parser.js')

            const geometry = parseOBJ(objText)
            const result = this._packCacheAndUploadMesh(meshId, geometry)
            return { success: true, vertexCount: result.vertexCount }
        } catch (err) {
            console.error('[Canvas] Failed to parse OBJ:', err)
            return { success: false, vertexCount: 0, error: formatThrownValue(err) }
        }
    }

    /**
     * @private Concatenate a glTF's primitives into the single Geometry a mesh
     * surface holds.
     *
     * A glTF mesh is a list of primitives (one per material), and a scene is a
     * list of meshes — but a mesh surface is one packed vertex buffer. Taking
     * only the first primitive would silently drop most of a multi-material
     * model, so every primitive is appended and its indices rebased.
     *
     * Node transforms are not applied (the loader does not read them), so a
     * file that positions its parts by node matrix merges with them all at the
     * origin. That limitation is the loader's, documented in its header.
     * @param {import('../geometry/geometry.js').Geometry[]} geometries
     * @param {Function} Geometry - The Geometry class, handed in because the
     *   mesh modules load on demand rather than at canvas import time.
     * @returns {import('../geometry/geometry.js').Geometry}
     */
    _mergeGeometries(geometries, Geometry) {
        if (geometries.length === 1) return geometries[0]

        let totalVerts = 0
        let totalIndices = 0
        for (const geo of ownItems(geometries)) {
            totalVerts += geo.vertexCount
            totalIndices += geo.indices.length
        }

        const positions = new Float32Array(totalVerts * 3)
        const normals = new Float32Array(totalVerts * 3)
        const uvs = new Float32Array(totalVerts * 2)
        const indices = new Uint32Array(totalIndices)

        // A Geometry pads short attributes but keeps long ones (a VEC3
        // TEXCOORD_0, for one), so copy only each primitive's own vertices.
        let vertexBase = 0
        let indexBase = 0
        for (const geo of ownItems(geometries)) {
            const count = geo.vertexCount
            positions.set(geo.positions.subarray(0, count * 3), vertexBase * 3)
            normals.set(geo.normals.subarray(0, count * 3), vertexBase * 3)
            uvs.set(geo.uvs.subarray(0, count * 2), vertexBase * 2)
            for (let i = 0; i < geo.indices.length; i++) {
                const index = geo.indices[i]
                indices[indexBase + i] = index < count ? index + vertexBase : 0xffffffff
            }
            vertexBase += geo.vertexCount
            indexBase += geo.indices.length
        }

        return new Geometry({ positions, normals, uvs, indices })
    }

    /**
     * @private Resolve a JSON glTF's `buffers[]` into ArrayBuffers.
     *
     * The parser takes bytes, not URIs — see the loader's module header — so
     * fetching is the call site's job. Base64 `data:` URIs decode in place;
     * relative URIs resolve against `baseUrl` and are fetched.
     * @param {object} json - Parsed glTF JSON
     * @param {?string} baseUrl - URL the glTF came from, or null
     * @returns {Promise<ArrayBuffer[]>}
     */
    async _resolveGLTFBuffers(json, baseUrl) {
        if (json === null || typeof json !== 'object' || Array.isArray(json)) {
            throw new TypeError('glTF JSON must be an object')
        }
        const declared = ownProp(json, 'buffers')
        const buffers = declared === undefined ? [] : declared
        const count = safeArrayLength(buffers)
        if (count < 0) {
            throw new TypeError('glTF buffers must be an array')
        }
        const resolved = []

        for (let index = 0; index < count; index++) {
            const buffer = ownProp(buffers, index)
            if (buffer === null || typeof buffer !== 'object' || Array.isArray(buffer)) {
                throw new TypeError(`glTF buffer ${index} must be an object`)
            }
            const uri = ownProp(buffer, 'uri')
            if (uri !== undefined && typeof uri !== 'string') {
                throw new TypeError(`glTF buffer ${index} uri must be a string`)
            }
            if (!uri) {
                // A uri-less buffer is the GLB BIN chunk, which a JSON glTF
                // does not have. Zero-fill so accessors read as zeros rather
                // than throwing on a null chunk.
                const size = ownProp(buffer, 'byteLength')
                const byteLength = size === undefined ? 0 : size
                if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
                    throw new RangeError(`glTF buffer ${index} byteLength must be a non-negative safe integer`)
                }
                appendOwnArrayItem(resolved, new ArrayBuffer(byteLength))
                continue
            }

            if (uri.startsWith('data:')) {
                const comma = uri.indexOf(',')
                if (comma < 0 || !uri.slice(0, comma).endsWith(';base64')) {
                    throw new Error('glTF buffer data: URI must be base64-encoded')
                }
                const binary = atob(uri.slice(comma + 1))
                const bytes = new Uint8Array(binary.length)
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
                appendOwnArrayItem(resolved, bytes.buffer)
                continue
            }

            if (!baseUrl) {
                throw new Error(
                    `glTF buffer "${uri}" is external; load it by URL so the reference can resolve`)
            }
            const response = await fetch(new URL(uri, baseUrl).href)
            if (!response.ok) {
                throw new Error(`Failed to fetch glTF buffer "${uri}": ${response.status}`)
            }
            appendOwnArrayItem(resolved, await response.arrayBuffer())
        }

        return resolved
    }

    /**
     * @private Turn glTF bytes or JSON into one Geometry.
     * @param {ArrayBuffer|Uint8Array|string|object} source
     * @param {?string} baseUrl - Base for resolving external buffer URIs
     * @returns {Promise<import('../geometry/geometry.js').Geometry>}
     */
    async _geometryFromGLTF(source, baseUrl) {
        const { parseGLB, parseGLTF } = await import('../geometry/gltf-loader.js')
        const { Geometry } = await import('../geometry/geometry.js')

        let parsed
        if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
            const bytes = source instanceof ArrayBuffer
                ? new Uint8Array(source)
                : new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
            // GLB magic is 'glTF'; anything else is a JSON glTF handed over as
            // bytes (a fetched .gltf, most often).
            const isGLB = bytes.byteLength >= 4 &&
                bytes[0] === 0x67 && bytes[1] === 0x6C && bytes[2] === 0x54 && bytes[3] === 0x46
            if (isGLB) {
                parsed = parseGLB(bytes)
            } else {
                const json = JSON.parse(new TextDecoder().decode(bytes))
                parsed = parseGLTF(json, await this._resolveGLTFBuffers(json, baseUrl))
            }
        } else {
            const json = typeof source === 'string' ? JSON.parse(source) : source
            parsed = parseGLTF(json, await this._resolveGLTFBuffers(json, baseUrl))
        }

        const geometries = parsed.toGeometries()
        if (geometries.length === 0) {
            throw new Error('glTF file contains no mesh primitives')
        }
        return this._mergeGeometries(geometries, Geometry)
    }

    /**
     * Load a glTF or GLB mesh file from URL and upload to a mesh surface.
     * @param {string} url - URL to a .glb or .gltf file
     * @param {string} [meshId='mesh0'] - Target mesh surface (mesh0-mesh7)
     * @returns {Promise<{success: boolean, vertexCount: number, error?: string}>}
     */
    async loadGLTFFromURL(url, meshId = 'mesh0') {
        if (!this._pipeline || !this._pipeline.backend) {
            console.warn('[loadGLTFFromURL] Pipeline not ready')
            return { success: false, vertexCount: 0, error: 'Pipeline not ready' }
        }

        try {
            const response = await fetch(url)
            if (!response.ok) {
                throw new Error(`Failed to fetch glTF: ${response.status}`)
            }
            const geometry = await this._geometryFromGLTF(await response.arrayBuffer(), response.url || url)

            const result = this._packCacheAndUploadMesh(meshId, geometry)
            return { success: true, vertexCount: result.vertexCount }
        } catch (err) {
            console.error('[Canvas] Failed to load glTF:', err)
            return { success: false, vertexCount: 0, error: formatThrownValue(err) }
        }
    }

    /**
     * Load a glTF mesh directly from in-memory content.
     * @param {ArrayBuffer|Uint8Array|string|object} source - GLB bytes, or a
     *   glTF JSON string or object. JSON glTF may only reference base64
     *   `data:` buffers here; external buffers need loadGLTFFromURL.
     * @param {string} [meshId='mesh0'] - Target mesh surface (mesh0-mesh7)
     * @returns {Promise<{success: boolean, vertexCount: number, error?: string}>}
     */
    async loadGLTFFromString(source, meshId = 'mesh0') {
        if (!this._pipeline || !this._pipeline.backend) {
            console.warn('[loadGLTFFromString] Pipeline not ready')
            return { success: false, vertexCount: 0, error: 'Pipeline not ready' }
        }

        try {
            const geometry = await this._geometryFromGLTF(source, null)
            const result = this._packCacheAndUploadMesh(meshId, geometry)
            return { success: true, vertexCount: result.vertexCount }
        } catch (err) {
            console.error('[Canvas] Failed to parse glTF:', err)
            return { success: false, vertexCount: 0, error: formatThrownValue(err) }
        }
    }

    // =========================================================================
    // Uniform/Parameter Handling
    // =========================================================================

    /**
     * Resolve the active enum table for uniform conversion, preferring the
     * active shaders 1 legacy edition's isolated enumStore over 2.x `_enums`.
     * @returns {object|null}
     * @private
     */
    _resolveActiveEnums() {
        const editions = this._legacyEditions
        if (editions) {
            const graph = this._pipeline?.graph
            let version = null
            if (graph && Object.hasOwn(graph, 'shaders')) {
                version = typeof graph.shaders === 'string' && graph.shaders ? graph.shaders : null
            } else if (typeof this._currentDsl === 'string' && this._currentDsl) {
                try {
                    version = extractShadersPragma(this._currentDsl)
                } catch {
                    version = null
                }
            }
            if (version) {
                const edition = editions instanceof Map
                    ? (editions.get(version) || null)
                    : (Object.hasOwn(editions, version) ? editions[version] : null)
                const legacyEnums = edition?.enumStore?.frozen
                if (legacyEnums && typeof legacyEnums === 'object' && !Array.isArray(legacyEnums)) {
                    const userEnums = this._enums && typeof this._enums === 'object' && Object.hasOwn(this._enums, 'user')
                        ? this._enums.user
                        : null
                    if (userEnums && typeof userEnums === 'object' && !Array.isArray(userEnums) && !Object.hasOwn(legacyEnums, 'user')) {
                        return Object.assign(Object.create(null), legacyEnums, { user: userEnums })
                    }
                    return legacyEnums
                }
            }
        }
        if (this._currentScope) {
            const store = this._resolveCompositionScope(this._currentScope)
            const merged = this._compositionEnumStore(store, this._enums)
            if (merged) return merged.frozen
        }
        return this._enums || null
    }

    /**
     * Resolve an enum value from a path
     * @param {string} path - Enum path (e.g., "color.mono")
     * @returns {*} Resolved value or null
     */
    resolveEnumValue(path) {
        if (path === undefined || path === null) return null
        if (typeof path === 'number' || typeof path === 'boolean') return path
        if (typeof path !== 'string') return null

        const segments = filterOwn(path.split('.'), Boolean)
        if (segments.length === 0) return null
        let node = this._resolveActiveEnums()

        for (const segment of ownItems(segments)) {
            if (!node || typeof node !== 'object' || !Object.hasOwn(node, segment)) {
                return null
            }
            node = node[segment]
        }

        if (typeof node === 'number' || typeof node === 'boolean') {
            return node
        }
        if (node && typeof node === 'object' && Object.hasOwn(node, 'value') && node.value !== undefined) {
            return node.value
        }

        return null
    }

    /**
     * Convert a parameter value for use as a uniform
     * @param {*} value - Parameter value
     * @param {object} spec - Parameter spec
     * @returns {*} Converted value
     */
    convertParameterForUniform(value, spec) {
        if (!spec) {
            return value
        }

        if ((spec.enum || spec.enumPath || spec.type === 'member') && typeof value === 'string') {
            let enumValue = this.resolveEnumValue(value)
            const base = typeof spec.enum === 'string' && spec.enum
                ? spec.enum
                : (typeof spec.enumPath === 'string' && spec.enumPath ? spec.enumPath : null)
            if ((enumValue === null || enumValue === undefined) && base) {
                enumValue = this.resolveEnumValue(`${base}.${value}`)
            }
            if (enumValue !== null && enumValue !== undefined) {
                return enumValue
            }
        }

        switch (spec.type) {
            case 'boolean':
            case 'button':
                return !!value
            case 'int': {
                // Handle boolean values (from checkbox controls) by converting to 0/1
                let raw
                if (typeof value === 'boolean') {
                    raw = value ? 1 : 0
                } else if (typeof value === 'number') {
                    raw = value
                } else if (typeof value === 'string' && value.trim() !== '') {
                    raw = Number(value)
                } else {
                    raw = NaN
                }
                const coerced = coerceDiscreteInt(raw, { min: spec.min, max: spec.max })
                if (!coerced.ok) {
                    throw new RangeError(
                        `Integer parameter must be a finite number with |round(value)| < ${DISCRETE_INT_LIMIT} (got ${formatValueSafely(value)})`
                    )
                }
                return coerced.value
            }
            case 'float':
                return parseFloatSafely(value)
            case 'color': {
                // Color type: convert hex strings to vec3 array, pass arrays through
                if (Array.isArray(value)) {
                    return parseVectorComponents(value, 3)
                }
                if (typeof value === 'string') {
                    const parseHexRgb = (str) => {
                        if (typeof str !== 'string' || !str.startsWith('#')) return null
                        const hex = str.slice(1)
                        if (/^[0-9a-fA-F]{3,4}$/.test(hex)) {
                            return [
                                parseInt(hex[0] + hex[0], 16) / 255,
                                parseInt(hex[1] + hex[1], 16) / 255,
                                parseInt(hex[2] + hex[2], 16) / 255
                            ]
                        }
                        if (/^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
                            return [
                                parseInt(hex.slice(0, 2), 16) / 255,
                                parseInt(hex.slice(2, 4), 16) / 255,
                                parseInt(hex.slice(4, 6), 16) / 255
                            ]
                        }
                        return null
                    }
                    const parsed = parseHexRgb(value)
                    if (parsed) return parsed
                    const defaultColor = ownProp(spec, 'default')
                    if (safeArrayLength(defaultColor) >= 3) {
                        const fallback = []
                        let validFallback = true
                        for (let i = 0; i < 3; i++) {
                            const component = ownProp(defaultColor, i)
                            if (!Number.isFinite(component)) {
                                validFallback = false
                                break
                            }
                            appendOwnArrayItem(fallback, component)
                        }
                        if (validFallback) {
                            return fallback
                        }
                    }
                    const defaultParsed = parseHexRgb(defaultColor)
                    if (defaultParsed) return defaultParsed
                    return [0, 0, 0]
                }
                break
            }
            case 'vec2':
            case 'vec3':
            case 'vec4':
                if (Array.isArray(value)) {
                    return parseVectorComponents(value, value.length)
                }
                break
            default:
                break
        }

        return value
    }

    /**
     * Whether a graph pass belongs to `effect` (same func, and same namespace
     * when both are known).
     * @private
     */
    _isEffectPass(pass, effect) {
        if (!pass) return false
        const passFunc = pass.effectFunc || pass.effectKey || null
        if (!passFunc || passFunc !== effect.instance.func) return false
        const targetNamespace = effect.instance.namespace || effect.namespace || null
        const passNamespace = pass.effectNamespace || null
        return !(targetNamespace && passNamespace && passNamespace !== targetNamespace)
    }

    /**
     * Build uniform bindings for the current effect
     * @param {object} effect - Effect object
     */
    buildUniformBindings(effect) {
        this._uniformBindings = new Map()
        this._uniformBindingFunc = effect?.instance?.func
        this._uniformBindingNamespace = effect?.instance?.namespace || effect?.namespace

        const passes = this._pipeline?.graph?.passes
        const count = safeArrayLength(passes)
        if (count < 0) {
            return
        }

        const globals = effect?.instance?.globals
        if (!globals) {
            return
        }

        // Build reverse map from passes[].uniforms bridges: paramName → Set<shaderVarName>
        // Pass definitions map { shaderVarName: paramName } when the shader variable
        // differs from the DSL param name (e.g. GLSL builtins like mix, smooth, layout)
        const bridges = new Map()
        const definitions = effect.instance.passes
        const definitionCount = safeArrayLength(definitions)
        for (let i = 0; i < definitionCount; i++) {
            const uniforms = ownProp(ownProp(definitions, i), 'uniforms')
            if (!isRecord(uniforms)) continue
            for (const { 0: shaderName, 1: paramRef } of ownItems(Object.entries(uniforms))) {
                if (shaderName === paramRef) continue
                if (!bridges.has(paramRef)) bridges.set(paramRef, new Set())
                bridges.get(paramRef).add(shaderName)
            }
        }

        for (let index = 0; index < count; index++) {
            const pass = ownProp(passes, index)
            if (!this._isEffectPass(pass, effect)) continue
            const uniforms = ownProp(pass, 'uniforms')
            if (!isRecord(uniforms)) continue

            for (const { 0: paramName, 1: spec } of ownItems(Object.entries(globals))) {
                if (!spec || typeof spec !== 'object' || spec.type === 'surface') continue
                const alias = spec.uniform
                const uniformName = typeof alias === 'string' && alias ? alias : paramName

                // Direct match: uniform name exists as key in pass.uniforms
                if (Object.hasOwn(uniforms, uniformName)) {
                    if (!this._uniformBindings.has(paramName)) {
                        this._uniformBindings.set(paramName, [])
                    }
                    appendOwnArrayItem(this._uniformBindings.get(paramName), {
                        passIndex: index,
                        uniformName
                    })
                    continue
                }

                // Bridge match: shader uses a different variable name for this param
                const paramBridges = bridges.get(paramName)
                if (paramBridges) {
                    for (const shaderName of ownItems(paramBridges)) {
                        if (Object.hasOwn(uniforms, shaderName)) {
                            if (!this._uniformBindings.has(paramName)) {
                                this._uniformBindings.set(paramName, [])
                            }
                            appendOwnArrayItem(this._uniformBindings.get(paramName), {
                                passIndex: index,
                                uniformName: shaderName
                            })
                        }
                    }
                }
            }
        }
    }

    /**
     * Whether a runtime volumeSize update must be refused because a scene
     * volume() marches the atlas this pass's chain writes.
     *
     * compileGraph rejects a program whose volume() reads a chain written at
     * anything but the marcher's atlas size — but a slider drag patches pass
     * uniforms in place and never returns to the compiler, so the same program
     * can be dragged into the sheared state it was not allowed to compile in.
     * Refusing the write leaves the uniform at the size the program compiled
     * with, which is the only one the marcher can decode.
     * @private
     * @param {object} pass - The pass being written
     * @param {string} uniformName - Shader uniform name being written
     * @param {any} value - The value about to be written
     * @returns {boolean} True when the write must be skipped
     */
    _sceneVolumeSizeRefused(pass, uniformName, value) {
        if (uniformName !== 'volumeSize') return false
        if (!this._pipeline?.applySceneVolumeAtlasConstraint) return false
        const scopeName = pass.scopedParams?.volumeSize || 'volumeSize'
        return this._pipeline.applySceneVolumeAtlasConstraint(scopeName, value) !== value
    }

    _sizeWriteRefused(pass, name, value) {
        if (name === 'stateSize') return pass.inheritsStateSize
        return name === 'volumeSize' && (pass.inheritsVolumeSize || this._sceneVolumeSizeRefused(pass, name, value))
    }

    /**
     * Apply parameter values to the pipeline
     * @param {object} effect - Current effect
     * @param {object} parameterValues - Parameter values to apply
     */
    applyParameterValues(effect, parameterValues) {
        if (!this._pipeline || !this._pipeline.graph || !Array.isArray(this._pipeline.graph.passes) ||
            !effect || !effect.instance || !parameterValues || typeof parameterValues !== 'object') {
            return
        }
        // An edit: a paused render after it steps a simulation once.
        this._pipeline.markEdit?.()

        if (!this._uniformBindings.size || this._uniformBindingFunc !== effect.instance.func ||
            this._uniformBindingNamespace !== (effect.instance.namespace || effect.namespace)) {
            this.buildUniformBindings(effect)
        }

        const globals = effect.instance.globals && typeof effect.instance.globals === 'object' ? effect.instance.globals : {}

        // Track whether any chain-scoped param changed so dependent texture
        // dimensions (e.g. screenDivide:'zoom_chain_N') get re-resolved.
        // The three runtime UI paths (this method, applyStepParameterValues,
        // program-state._applyToPipeline) share the same (gate, propagate,
        // broadcast) pattern for chain-scoped params — if you change one,
        // change all three. The gate currently fires only for volumeSize
        // (via pass.inheritsVolumeSize) because that's the only param with
        // upstream-inherit semantics today.
        let scopedParamChanged = false

        for (const { 0: paramName, 1: spec } of ownItems(Object.entries(globals))) {
            if (!spec || typeof spec !== 'object' || spec.type === 'surface') {
                continue
            }
            const bindings = this._uniformBindings.get(paramName)
            if (!bindings || bindings.length === 0) {
                continue
            }

            if (!Object.hasOwn(parameterValues, paramName)) {
                continue
            }
            const currentValue = parameterValues[paramName]
            if (currentValue === undefined) {
                continue
            }

            if (isAutomationControlled(currentValue)) {
                for (const binding of ownItems(bindings)) {
                    const pass = Object.hasOwn(this._pipeline.graph.passes, binding.passIndex)
                        ? this._pipeline.graph.passes[binding.passIndex] : undefined
                    writeBoundVectorComponents(pass, paramName, binding.uniformName, currentValue)
                }
                continue
            }
            if (isRuntimeIntegerFunction(currentValue, spec, this._pipeline.graph)) continue

            const converted = this.convertParameterForUniform(currentValue, spec)
            const uniformAliasTarget = typeof spec.uniform === 'string' && spec.uniform ? spec.uniform : paramName

            // A pass that carries the param under its own name gets a direct
            // binding and no bridge, so its renamed shader uniform is written
            // here, on this effect's passes only.
            for (const pass of ownItems(this._pipeline.graph.passes)) {
                if (!this._isEffectPass(pass, effect) || this._sizeWriteRefused(pass, uniformAliasTarget, converted)) continue
                writeUniformAliases(pass, paramName, uniformAliasTarget, converted)
            }

            for (const binding of ownItems(bindings)) {
                const pass = Object.hasOwn(this._pipeline.graph.passes, binding.passIndex)
                    ? this._pipeline.graph.passes[binding.passIndex] : undefined
                if (!pass || !pass.uniforms) {
                    continue
                }
                // Consumer passes inherit volumeSize/stateSize from upstream — skip the
                // write so a stale local value doesn't clobber the chain's
                // source via the scopedParams propagation below.
                if (this._sizeWriteRefused(pass, uniformAliasTarget, converted)) continue
                if (binding.uniformName !== uniformAliasTarget && this._sizeWriteRefused(pass, binding.uniformName, converted)) continue
                pass.uniforms[binding.uniformName] = Array.isArray(converted) ? mapOwn(converted, item => item) : converted

                // Propagate to chain-scoped variant so resolveDimension() sees the update,
                // and broadcast to other chain members for consistent atlas sizing.
                if (pass.scopedParams && Object.hasOwn(pass.scopedParams, binding.uniformName) && pass.scopedParams[binding.uniformName]) {
                    const scopedName = pass.scopedParams[binding.uniformName]
                    pass.uniforms[scopedName] = pass.uniforms[binding.uniformName]
                    scopedParamChanged = true
                    this._pipeline.broadcastChainScopedParam(pass, binding.uniformName, scopedName)
                }
            }
        }

        if (scopedParamChanged && this._pipeline.recreateTextures) {
            this._pipeline.recreateTextures(this._pipeline.collectDefaultUniforms())
        }
    }

    /**
     * Apply per-step parameter values to the pipeline.
     * This allows different instances of the same effect to have different uniform values.
     * Recreates simulation textures if a chain-scoped param (e.g. zoom) changed.
     * @param {object} stepParameterValues - Map of step_N -> {paramName: value}
     */
    applyStepParameterValues(stepParameterValues) {
        if (!this._pipeline || !this._pipeline.graph || !Array.isArray(this._pipeline.graph.passes) ||
            !stepParameterValues || typeof stepParameterValues !== 'object') {
            return
        }
        // An edit: a paused render after it steps a simulation once.
        this._pipeline.markEdit?.()

        // Track whether any pass updated a chain-scoped param so we know to
        // re-resolve dependent texture dimensions (e.g. screenDivide:'zoom').
        // Shares the (gate, propagate, broadcast) pattern with
        // applyParameterValues and program-state._applyToPipeline; keep them
        // in sync. The pass.inheritsVolumeSize gate covers consumer passes
        // whose volumeSize comes from the upstream emitter.
        let scopedParamChanged = false

        for (const pass of ownItems(this._pipeline.graph.passes)) {
            if (!pass || pass.stepIndex === undefined) continue

            const stepKey = `step_${pass.stepIndex}`
            const stepParams = Object.hasOwn(stepParameterValues, stepKey) ? stepParameterValues[stepKey] : null
            if (!stepParams || typeof stepParams !== 'object') continue

            const effectKey = pass.effectKey
            const effectDef = effectKey
                ? (this._pipeline.graph.effectRegistry instanceof Map
                    ? this._pipeline.graph.effectRegistry.get(effectKey)
                    : getEffect(effectKey))
                : null
            if (!effectDef || !effectDef.globals) continue

            // Build set of uniforms controlled by colorModeUniform
            // These should not be overwritten by UI parameter values
            const colorModeControlledUniforms = new Set()
            for (const globalSpec of ownItems(Object.values(effectDef.globals))) {
                if (globalSpec && typeof globalSpec === 'object' && globalSpec.colorModeUniform) {
                    colorModeControlledUniforms.add(globalSpec.colorModeUniform)
                }
            }

            // Track palette expansion so it can be applied AFTER per-param writes —
            // otherwise paletteOffset/Amp/Freq/Phase/Mode in stepParams (which carry
            // the spec defaults from ProgramState) would clobber the expanded values.
            let paletteExpansion = null

            for (const { 0: paramName, 1: value } of ownItems(Object.entries(stepParams))) {
                // A control without a default can leave an inherited size unset.
                if (paramName === '_skip' || value === undefined) continue

                const spec = Object.hasOwn(effectDef.globals, paramName) ? effectDef.globals[paramName] : null
                if (!spec || typeof spec !== 'object' || spec.type === 'surface') continue
                if (isRuntimeIntegerFunction(value, spec, this._pipeline.graph)) continue

                const uniformName = typeof spec.uniform === 'string' && spec.uniform ? spec.uniform : paramName

                // Skip uniforms controlled by colorModeUniform (they're set by expander based on surface)
                if (colorModeControlledUniforms.has(uniformName)) continue

                if (!pass.uniforms) continue
                if (isAutomationControlled(value)) {
                    writeBoundVectorComponents(pass, paramName, uniformName, value)
                    continue
                }
                const converted = this.convertParameterForUniform(value, spec)
                // Inherited sizes and scene atlas constraints apply even when
                // the pass only has the renamed shader uniform.
                if (this._sizeWriteRefused(pass, uniformName, converted)) continue
                if (!Object.hasOwn(pass.uniforms, uniformName)) {
                    writeUniformAliases(pass, paramName, uniformName, converted)
                    continue
                }

                pass.uniforms[uniformName] = Array.isArray(converted) ? mapOwn(converted, item => item) : converted
                writeUniformAliases(pass, paramName, uniformName, converted)

                // Propagate to chain-scoped variant so resolveDimension() sees the update,
                // and broadcast to other chain members so collectDefaultUniforms() merges
                // consistently and consumer shaders pick up the new size.
                if (pass.scopedParams && Object.hasOwn(pass.scopedParams, uniformName) && pass.scopedParams[uniformName]) {
                    const scopedName = pass.scopedParams[uniformName]
                    pass.uniforms[scopedName] = pass.uniforms[uniformName]
                    scopedParamChanged = true
                    this._pipeline.broadcastChainScopedParam(pass, uniformName, scopedName)
                }

                if (spec.type === 'palette') {
                    paletteExpansion = expandPalette(converted)
                }
            }

            if (paletteExpansion) {
                for (const { 0: uName, 1: uValue } of ownItems(Object.entries(paletteExpansion))) {
                    if (Object.hasOwn(pass.uniforms, uName)) {
                        pass.uniforms[uName] = Array.isArray(uValue) ? mapOwn(uValue, item => item) : uValue
                    }
                }
            }

            // Mirror the demo program-state path: a changed non-alpha param on
            // an asyncInit effect (fibers/scratches/strayHair CPU overlays)
            // must re-render its overlay texture. checkAsyncRegen caches
            // per-node param values and debounces, so unchanged params no-op.
            if (pass.nodeId) {
                this._pipeline.checkAsyncRegen?.(pass.nodeId, effectKey, stepParams)
            }
        }

        // A chain-scoped param (e.g. zoom_chain_N) drives screenDivide-sized
        // simulation buffers. When one changes, recompute affected texture
        // dimensions; recreateTextures is a no-op for unchanged sizes.
        if (scopedParamChanged && this._pipeline.recreateTextures) {
            this._pipeline.recreateTextures(this._pipeline.collectDefaultUniforms())
        }
    }
}

// Re-export getEffect for convenience
export { getEffect }
