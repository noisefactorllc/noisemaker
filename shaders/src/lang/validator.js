import diagnostics, { copySourceLocation, diagnosticLocation } from './diagnostics.js'
import enums from './enums.js'
import { stdEnums } from './std_enums.js'
import { ops } from './ops.js'
import { descriptorEnumFields, enumAlternatives } from './descriptorEnums.js'
import { normalizeMemberPath, pathStartsWith, applyEnumPrefix, choiceValue, parameterChoices, enumArguments, bareMemberName } from './enumPaths.js'
import { resolveParamAliases } from './paramAliases.js'
import { checkEffectAlias } from './effectAliases.js'
import { decodeJsonStringLiteralContent } from './stringLiterals.js'
import { SURFACE } from '../stability.js'
import { sceneCameras } from '../scene/hierarchy.js'
import { isStatefulSignalCall, MATH_ARITY, SIGNAL_PARAMETERS } from '../scene/signal-specs.js'
import { chanceFrom, drawU32, joinKey, randIntFrom } from './draws.js'
import { RandomCallError, containsRandom, resolveRandom, sourceCallsRandom } from './randomize.js'
import { argValueKey, isInlineAutomationMath, isInlineReturnPropertyCall, isMixedReturnHslCall, isNestedReturnSignal, isNumericReturnSignal, isReturnAutomationMath, isReturnColorCall, isReturnMapInput, isReturnVectorCall } from './argValues.js'
import { MIGRATION_ENTRIES, drawKeyEffectName, drawKeyParamName, drawKeySplitParamName, isMergeOrRenameOrigin, isValidDrawOrigin, isValidSplitOrigin } from './migration-entries.js'
import { DISCRETE_INT_LIMIT, coerceDiscreteInt } from './discrete-int.js'

const OBJECT_VALUES = Object.values
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_SET = Map.prototype.set
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_DELETE = Map.prototype.delete
const MAP_ENTRIES = Map.prototype.entries
const MAP_KEYS = Map.prototype.keys
const MAP_VALUES = Map.prototype.values
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_FOR_EACH = Set.prototype.forEach
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_DELETE = Set.prototype.delete
const SET_VALUES = Set.prototype.values
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set
const WEAK_MAP_DELETE = WeakMap.prototype.delete

function copyMap(source) {
    const result = new Map()
    MAP_FOR_EACH.call(source, (value, key) => MAP_SET.call(result, key, value))
    return result
}

export function copySet(source, target = new Set()) {
    SET_FOR_EACH.call(source, value => SET_ADD.call(target, value))
    return target
}

/**
 * STRICT ALLOWLIST FOR STRING PARAMETERS
 *
 * !! WARNING: DO NOT EXPAND THIS ALLOWLIST !!
 *
 * Format: "effect.param" where effect is the func name (e.g., "text.text")
 */
const sortU32 = Uint32Array.prototype.sort

function buildSet(...lists) {
    const set = new Set()
    for (let argIndex = 0; argIndex < lists.length; argIndex++) {
        const list = lists[argIndex]
        const count = safeArrayLength(list)
        for (let i = 0; i < count; i++) {
            if (Object.hasOwn(list, i)) SET_ADD.call(set, list[i])
        }
    }
    return set
}

const ALLOWED_STRING_PARAMS = buildSet([
    'text.text',     // Text content for text overlay effect
    'text.font',     // Font family for text overlay effect
    'text.justify',  // Text justification (left/center/right)
    // Named cut within the family ("Bold Italic", or "Argon Medium Italic" for
    // a family bundling several typefaces). Same category as text.font above:
    // the valid values are whatever the host's installed font bundle provides,
    // so this cannot be an enum or a choices map. It has to reach the DSL or
    // the unparser drops it and every recompile reverts the text to the
    // family's first cut.
    'text.style',
    // MIDI input identity mirrors the Web MIDI MIDIPort surface. These are
    // descriptor fields rather than effect parameters, but remain here so
    // every accepted free-form string has one auditable allowlist.
    'midi.name',
    'midi.id',
    // Audio input identity mirrors MediaDeviceInfo. As with MIDI, these are
    // descriptor fields and the only audio strings permitted through the DSL.
    'audio.name',
    'audio.id',
])

const stateSurfaces = buildSet(['time','frame','mouse','resolution','seed','a'])
const stateValues = buildSet(['time','frame','mouse','resolution','seed','a','u1','u2','u3','u4','s1','s2','b1','b2','a1','a2','deltaTime'])
const SCENE_SURFACE_KINDS = buildSet(['output', 'vol', 'tex3d', 'geo', 'xyz', 'vel', 'rgba'])
const OSC_KIND_VALUES = buildSet([0, 1, 2, 3, 4, 5, 6])
const MIDI_MODE_VALUES = buildSet([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
const MIDI_ZONE_VALUES = buildSet([0, 1])
const AUDIO_BAND_VALUES = buildSet([0, 1, 2, 3, 4])
const RANDOM_LET_PARAM_TYPES = buildSet(['color', 'boolean', 'vec2', 'vec3', 'vec4'])
const RANDOM_LET_NODE_TYPES = buildSet(['Oscillator', 'Midi', 'Audio'])
let STARTER_OPS = new Set()

export function getStarterOps() {
    return copySet(STARTER_OPS)
}

export function withStarterOps(nextStarterOps, fn) {
    try {
        SET_HAS.call(nextStarterOps, undefined)
    } catch {
        throw new TypeError('Starter ops must be a Set')
    }
    if (typeof fn !== 'function') throw new TypeError('Callback must be a function')
    const prev = STARTER_OPS
    STARTER_OPS = nextStarterOps
    try {
        return fn()
    } finally {
        STARTER_OPS = prev
    }
}

const SURFACE_PASSTHROUGH_CALLS = buildSet(['read'])

/**
 * Scene DSL function names.
 * These are recognized as scene description primitives and pass through
 * the validator without requiring an ops registration. The scene compiler
 * (a later pipeline stage) is responsible for interpreting them.
 */
// The scene vocabulary is what the stability registry lists.
const SCENE_FUNCTIONS = buildSet(Object.keys(SURFACE.sceneCalls))
const SCENE_CALL_NAMES = buildSet(Object.keys(SURFACE.sceneCalls), Object.keys(SURFACE.sceneValues))

const validatorHooks = Object.create(null)

const AUTOMATION_FIELDS = Object.freeze(Object.assign(Object.create(null), {
    Oscillator: ['oscType', 'min', 'max', 'speed', 'offset', 'seed'],
    Midi: ['channel', 'mode', 'min', 'max', 'sensitivity', 'name', 'id', 'cc', 'nrpn', 'zone', 'members'],
    Audio: ['band', 'min', 'max', 'channel', 'name', 'id']
}))
const MAX_AUTOMATION_DEPTH = 8

export function registerValidatorHook(name, hook) {
    if (typeof name === 'string' && name && typeof hook === 'function') {
        validatorHooks[name] = hook
    }
}

export function registerStarterOps(names = []) {
    const count = safeArrayLength(names)
    for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(names, i)) continue
        const name = names[i]
        if (typeof name === 'string' && name) {
            SET_ADD.call(STARTER_OPS, name)
        }
    }
}

export function isStarterOp(name) {
    if (typeof name !== 'string') { return false }
    // Force particles to be non-starter (workaround for stale manifest/cache)
    if (name === 'particles' || name === 'render.particles') return false
    // Check exact name first
    if (SET_HAS.call(STARTER_OPS, name)) {
        return true
    }
    // For namespaced names like nm.voronoi
    const parts = name.split('.')
    if (parts.length > 1) {
        const canonical = parts[parts.length - 1]
        // If the bare canonical is a starter, check if any namespaced version exists
        if (SET_HAS.call(STARTER_OPS, canonical)) {
            // Look for any "X.canonical" in STARTER_OPS
            let hasNamespaced = false
            SET_FOR_EACH.call(STARTER_OPS, op => {
                if (!hasNamespaced && typeof op === 'string' && op.endsWith('.' + canonical)) {
                    // A namespaced starter exists (e.g., basics.voronoi)
                    // Since our exact name (nm.voronoi) wasn't found, we're not a starter
                    hasNamespaced = true
                }
            })
            if (hasNamespaced) return false
            // No namespaced version - bare name applies
            return true
        }
    }
    return false
}

export function clamp(value, min, max) {
    if (typeof value !== 'number') return value
    const hasMin = typeof min === 'number' && Number.isFinite(min)
    const hasMax = typeof max === 'number' && Number.isFinite(max)
    if (hasMin && hasMax && min > max) return value
    if (hasMin && value < min) return min
    if (hasMax && value > max) return max
    return value
}

// The comments the parser keeps inside calls, arrays and objects
// (keepComments in parser.js) are non-enumerable, so that the IR does not
// change. Every copy of a scene node carries them over itself, so that the
// unparser can write them back.
// A chain link's `leadingComments` is carried only where it is non-enumerable,
// as substitute() keeps it inside scene(); an enumerable one is copied with
// the node's other fields.
const KEPT_COMMENTS = [
    'commentsBefore', 'commentsAtEnd', 'leadingComments', 'trailingComments', '_choiceLiteral',
    '_positionalBeforeBinder', '_duplicateBinderKey', '_outerBinderNames', '_sourceExpr', 'hasAlpha'
]
function carrySourceInfo(from, to) {
    if (!from || typeof from !== 'object' || !to || typeof to !== 'object' || from === to) return to
    copySourceLocation(from, to)
    for (const key of ownArrayItems(KEPT_COMMENTS)) {
        const field = Object.getOwnPropertyDescriptor(from, key)
        if (field && !field.enumerable && !Object.prototype.hasOwnProperty.call(to, key)) {
            Object.defineProperty(to, key, { __proto__: null, value: field.value, enumerable: false, configurable: true, writable: true })
        }
    }
    return to
}

function defineOwnProp(obj, key, value) {
    Object.defineProperty(obj, key, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
    return value
}

function toBoolean(value) {
    return typeof value === 'number' ? value !== 0 : !!value
}

function toSurface(arg) {
    if (!arg) return null
    if (arg.type === 'OutputRef') return {kind:'output', name:arg.name}
    if (arg.type === 'SourceRef') return {kind:'source', name:arg.name}
    if (arg.type === 'XyzRef') return {kind:'xyz', name:arg.name}
    if (arg.type === 'VelRef') return {kind:'vel', name:arg.name}
    if (arg.type === 'RgbaRef') return {kind:'rgba', name:arg.name}
    if (arg.type === 'MeshRef') return {kind:'mesh', name:arg.name}
    if (arg.type === 'Ident' && arg.name === 'none') return {kind:'output', name:'none'}
    if (arg.type === 'Ident' && stateSurfaces.has(arg.name)) return {kind:'state', name:arg.name}
    return null
}

function callToSurface(node) {
    const type = ownProp(node, 'type')
    if (type === 'Chain') {
        const chain = ownProp(node, 'chain')
        return safeArrayLength(chain) === 1 && Object.hasOwn(chain, 0) ? callToSurface(chain[0]) : null
    }
    if (type !== 'Call' || !SURFACE_PASSTHROUGH_CALLS.has(ownProp(node, 'name'))) return null
    const args = ownProp(node, 'args')
    const first = safeArrayLength(args) && Object.hasOwn(args, 0) ? args[0] : null
    const target = first || ownProp(ownProp(node, 'kwargs'), 'tex')
    return isPlainRecord(target) ? toSurface(target) : null
}

function storedResourceRef(type, node) {
    if (!node || typeof node !== 'object') return null
    if (type === 'surface') {
        if (node.type === 'Read' && node.surface && !containsRandom(node.surface)) {
            return toSurface(node.surface)
        }
        return callToSurface(node) || toSurface(node)
    }
    if (type === 'volume') {
        if (node.type === 'Read3D' && node.tex3d && !node.geo && !containsRandom(node.tex3d)) {
            const volName = node.tex3d.name
            return /^vol[0-7]$/.test(volName) ? { kind: 'vol', name: volName } : null
        }
        if (node.type === 'VolRef') return { kind: 'vol', name: node.name }
        if (node.type === 'Ident' && (node.name === 'none' || /^vol[0-7]$/.test(node.name))) {
            return { kind: 'vol', name: node.name }
        }
        return null
    }
    if (type === 'geometry') {
        if (node.type === 'Read3D' && node.tex3d && !node.geo && !containsRandom(node.tex3d)) {
            const geoName = node.tex3d.name
            return /^geo[0-7]$/.test(geoName) ? { kind: 'geo', name: geoName } : null
        }
        if (node.type === 'GeoRef') return { kind: 'geo', name: node.name }
        if (node.type === 'Ident' && (node.name === 'none' || /^geo[0-7]$/.test(node.name))) {
            return { kind: 'geo', name: node.name }
        }
        return null
    }
    return null
}

const SAVED_ARG_VALUE_TYPES = buildSet(['surface', 'volume', 'geometry', 'boolean', 'color', 'vec2', 'vec3', 'vec4'])
const SKIPPED_OSC_FIELDS = ['oscType', 'offset', 'seed']

function storedFiniteVector(node, expectedName, expectedLength) {
    if (node.type !== 'Call' || node.name !== expectedName || node.kwargs || safeArrayLength(node.args) !== expectedLength) {
        return undefined
    }
    const value = []
    for (const arg of ownArrayItems(node.args)) {
        if (arg?.type !== 'Number' || !Number.isFinite(arg.value)) return undefined
        appendOwnArrayItem(value, arg.value)
    }
    return value
}

function storedSavedArgValue(type, node) {
    if (!node || typeof node !== 'object') return undefined
    if (node.type === 'ArrayLiteral') {
        const value = []
        for (const element of ownArrayItems(node.elements)) {
            if (element?.type !== 'Number' || !Number.isFinite(element.value)) return undefined
            appendOwnArrayItem(value, element.value)
        }
        return value
    }
    if (type === 'surface' || type === 'volume' || type === 'geometry') {
        return storedResourceRef(type, node) ?? undefined
    }
    if (type === 'boolean') {
        if (node.type === 'Boolean') return !!node.value
        if (node.type === 'Number') return node.value !== 0
        return undefined
    }
    if (type === 'color') {
        if (node.type === 'Color') return node.hex || node.value
        return storedFiniteVector(node, 'vec3', 3) ?? storedFiniteVector(node, 'vec4', 4)
    }
    if (type === 'vec2') {
        return storedFiniteVector(node, 'vec2', 2)
    }
    if (type === 'vec3') {
        if (node.type === 'Color' && Array.isArray(node.value)) return copyArrayRange(node.value, 0, 3)
        return storedFiniteVector(node, 'vec3', 3)
    }
    if (type === 'vec4') {
        if (node.type === 'Color' && Array.isArray(node.value)) return copyArrayRange(node.value)
        return storedFiniteVector(node, 'vec4', 4)
    }
    return undefined
}

function storedSavedScalarValue(def, node) {
    if (!node || (node.type !== 'Number' && node.type !== 'Boolean')) return undefined
    const raw = node.type === 'Boolean' ? (node.value ? 1 : 0) : node.value
    if (def.type === 'int') {
        const coerced = coerceDiscreteInt(raw, { min: def.min, max: def.max })
        return coerced.ok ? coerced.value : undefined
    }
    if (!Number.isFinite(raw)) return undefined
    let value = raw
    if (def.min !== undefined && value < def.min) value = def.min
    if (def.max !== undefined && value > def.max) value = def.max
    return value
}

// Share the vocabulary and source positions used by S015 and the multi-scene
// dependency analysis. A scene's inputs live in its resolved argument tree.
function visitSceneReads(node, visit, seen = new Set()) {
    if ((!Array.isArray(node) && !isPlainRecord(node)) || SET_HAS.call(seen, node)) return
    SET_ADD.call(seen, node)
    try {
        if (Array.isArray(node)) {
            const len = safeArrayLength(node)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(node, i)) visitSceneReads(node[i], visit, seen)
            }
            return
        }
        const nodeType = ownProp(node, 'type')
        const nodeArgs = ownProp(node, 'args')
        const nodeKwargs = ownProp(node, 'kwargs')
        let argsSnap = null
        let firstArg
        if (Array.isArray(nodeArgs)) {
            argsSnap = []
            const argLen = safeArrayLength(nodeArgs)
            for (let i = 0; i < argLen; i++) {
                if (!Object.hasOwn(nodeArgs, i)) continue
                const val = nodeArgs[i]
                if (i === 0) firstArg = val
                appendOwnArrayItem(argsSnap, val)
            }
        }
        let kwEntries = null
        if (isPlainRecord(nodeKwargs)) {
            kwEntries = []
            const kwKeys = Object.keys(nodeKwargs)
            for (let i = 0; i < kwKeys.length; i++) {
                const k = kwKeys[i]
                if (!Object.prototype.propertyIsEnumerable.call(nodeKwargs, k)) continue
                appendOwnArrayItem(kwEntries, [k, nodeKwargs[k]])
            }
        }
        if (nodeType === 'Call') {
            const nodeName = ownProp(node, 'name')
            let ref
            if (nodeName === 'surface' || nodeName === 'environment' || nodeName === 'volume') {
                ref = firstArg
            } else if (nodeName === 'deform' && kwEntries) {
                for (let i = 0; i < kwEntries.length; i++) {
                    if (kwEntries[i][0] === 'heightMap') {
                        ref = kwEntries[i][1]
                        break
                    }
                }
            } else if (nodeName === 'scatter' && kwEntries) {
                for (let i = 0; i < kwEntries.length; i++) {
                    if (kwEntries[i][0] === 'source') {
                        ref = kwEntries[i][1]
                        break
                    }
                }
            }
            if (isPlainRecord(ref)) {
                const refType = ownProp(ref, 'type')
                if (refType === 'OutputRef' || refType === 'VolRef' || refType === 'XyzRef') {
                    visit(ref, ownProp(ref, 'loc') ?? ownProp(node, 'loc'))
                }
            }
        }
        if (argsSnap) visitSceneReads(argsSnap, visit, seen)
        if (Object.hasOwn(node, 'chain')) visitSceneReads(node.chain, visit, seen)
        if (Object.hasOwn(node, 'elements')) visitSceneReads(node.elements, visit, seen)
        if (kwEntries) {
            for (let i = 0; i < kwEntries.length; i++) {
                visitSceneReads(kwEntries[i][1], visit, seen)
            }
        }
        const propsContainer = ownProp(node, 'properties')
        if (isPlainRecord(propsContainer)) {
            const propKeys = Object.keys(propsContainer)
            for (let i = 0; i < propKeys.length; i++) {
                const k = propKeys[i]
                if (!Object.prototype.propertyIsEnumerable.call(propsContainer, k)) continue
                visitSceneReads(propsContainer[k], visit, seen)
            }
        }
    } finally {
        SET_DELETE.call(seen, node)
    }
}

// Follow unsatisfied prerequisites until a plan repeats. A dependent waiting
// on a cycle need not belong to it. Writer-order edges alone are acyclic.
function sceneCycle(incoming, start) {
    const path = new Map()
    let index = start
    while (!MAP_HAS.call(path, index)) {
        const { 0: before, 1: read } = MAP_ENTRIES.call(incoming[index]).next().value
        MAP_SET.call(path, index, { before, read })
        index = before
    }
    while (!MAP_GET.call(path, index).read) index = MAP_GET.call(path, index).before
    const { name, loc } = MAP_GET.call(path, index).read
    const position = diagnosticLocation(loc)
    return {
        code: 'S005',
        severity: diagnostics.S005.severity,
        message: `Scene dependency cycle at the read of ${name}`,
        identifier: name,
        ...(position && { location: { line: position.line, column: position.column ?? position.col } })
    }
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return 0
    const length = value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function appendOwnArrayItem(list, item) {
    defineOwnProp(list, list.length, item)
}

function snapshotOwnArray(arr) {
    if (!Array.isArray(arr)) return []
    const len = safeArrayLength(arr)
    const out = []
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(arr, i)) appendOwnArrayItem(out, arr[i])
    }
    return out
}

function memberPathName(path) {
    return Array.isArray(path) ? joinOwnArray(path, '.') : undefined
}

function* ownArrayItems(array) {
    const count = safeArrayLength(array)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i)) yield array[i]
    }
}

function mapOwnArray(array, transform) {
    const count = safeArrayLength(array)
    const out = new Array(count)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i)) defineOwnProp(out, i, transform(array[i], i))
    }
    return out
}

function filterOwnArray(array, test) {
    const out = []
    for (const item of ownArrayItems(array)) {
        if (test(item)) appendOwnArrayItem(out, item)
    }
    return out
}

function someOwnArray(array, test) {
    for (const item of ownArrayItems(array)) {
        if (test(item)) return true
    }
    return false
}

function hasColorMixSignalReference(call) {
    if (call.name !== 'colorMix' || call.kwargs || safeArrayLength(call.args) !== 3) return false
    for (let i = 0; i < 2; i++) {
        const color = Object.hasOwn(call.args, i) && call.args[i]
        if (color?.type === 'Call' && isReturnColorCall(color, safeArrayLength(color.args))
            && someOwnArray(color.args, arg => arg?.type === 'Ident'
                || (arg?.type === 'Call' && isNumericReturnSignal(arg, safeArrayLength(arg.args), SIGNAL_PARAMETERS, MATH_ARITY)
                    && someOwnArray(arg.args, inner => inner?.type === 'Ident')))) return true
    }
    const amount = Object.hasOwn(call.args, 2) && call.args[2]
    return amount?.type === 'Call' && isNumericReturnSignal(amount, safeArrayLength(amount.args), SIGNAL_PARAMETERS, MATH_ARITY)
        && someOwnArray(amount.args, arg => arg?.type === 'Ident')
}

function hasMapRangeReference(args) {
    const literalInput = Object.hasOwn(args, 0) && args[0]?.type === 'Number'
    const signalInput = Object.hasOwn(args, 0) && args[0]?.type === 'Call'
        && isNumericReturnSignal(args[0], safeArrayLength(args[0].args), SIGNAL_PARAMETERS, MATH_ARITY)
    return someOwnArray(args, arg => arg?.type === 'Ident'
        || ((literalInput || signalInput) && arg?.type === 'Call' && isReturnVectorCall(arg, 2) && safeArrayLength(arg.args) === 2
            && someOwnArray(arg.args, field => field?.type === 'Ident'
                || (field?.type === 'Call'
                    && isNumericReturnSignal(field, safeArrayLength(field.args), SIGNAL_PARAMETERS, MATH_ARITY)
                    && someOwnArray(field.args, inner => inner?.type === 'Ident')))))
}

function findOwnItem(array, test) {
    for (const item of ownArrayItems(array)) {
        if (test(item)) return item
    }
}

function ownIndexOf(array, value) {
    const count = safeArrayLength(array)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i) && array[i] === value) return i
    }
    return -1
}

function joinOwnArray(array, separator) {
    let text = ''
    const count = safeArrayLength(array)
    for (let i = 0; i < count; i++) {
        if (i > 0) text += separator
        const value = Object.hasOwn(array, i) ? array[i] : undefined
        if (value != null) text += String(value)
    }
    return text
}

function copyArrayRange(array, start = 0, end = Infinity) {
    const limit = Math.min(safeArrayLength(array), end)
    const out = []
    for (let i = start; i < limit; i++) {
        appendOwnArrayItem(out, Object.hasOwn(array, i) ? array[i] : undefined)
    }
    return out
}

function lastOwnItem(array) {
    const count = safeArrayLength(array)
    return count > 0 && Object.hasOwn(array, count - 1) ? array[count - 1] : undefined
}

function popOwnItem(array) {
    const count = safeArrayLength(array)
    if (count === 0) return undefined
    const lastIndex = count - 1
    const value = Object.hasOwn(array, lastIndex) ? array[lastIndex] : undefined
    delete array[lastIndex]
    array.length = lastIndex
    return value
}

function sortOwnArray(array, compare) {
    const count = safeArrayLength(array)
    if (count <= 1) return array
    const items = snapshotOwnArray(array)
    const order = new Uint32Array(items.length)
    for (let i = 0; i < items.length; i++) order[i] = i
    sortU32.call(order, (a, b) => compare(items[a], items[b]) || (a - b))
    array.length = 0
    for (let i = 0; i < order.length; i++) appendOwnArrayItem(array, items[order[i]])
    return array
}

function joinScopeKey(scope, ...tail) {
    const parts = copyArrayRange(scope)
    for (let i = 0; i < tail.length; i++) appendOwnArrayItem(parts, tail[i])
    return Reflect.apply(joinKey, null, parts)
}

function argumentValues(args, kwargs) {
    const values = copyArrayRange(args)
    const named = Object.values(kwargs || {})
    for (let i = 0; i < named.length; i++) appendOwnArrayItem(values, named[i])
    return values
}

function isStandaloneUseStmt(node) {
    const chain = ownProp(node, 'chain')
    if (!Array.isArray(chain) || chain.length !== 1 || !Object.hasOwn(chain, 0)) return false
    return ownProp(chain[0], 'type') === 'Use' && !ownProp(node, 'write') && !ownProp(node, 'write3d')
}

/**
 * Flatten statically resolved statement-level `use(part)` and `maybe(p) { ... }`
 * blocks emitted by validate() as Branch plans with source MaybeStmt or
 * statement Use. Dynamic `if` Branch plans remain intact.
 * @param {object[]} plans
 * @returns {object[]}
 */
export function resolveActivePlans(plans) {
    const resolvedStatementCond = (entry) => {
        const cond = ownProp(entry, 'cond')
        if (typeof cond !== 'boolean') return null
        const src = ownProp(entry, 'source')
        if (!isPlainRecord(src)) return null
        if (ownProp(src, 'type') === 'MaybeStmt' || isStandaloneUseStmt(src)) return cond
        return null
    }
    const flattenPlans = (list, out = [], seen = new Set(), nested = false) => {
        if (!Array.isArray(list)) return out
        const listLen = safeArrayLength(list)
        for (let i = 0; i < listLen; i++) {
            if (!Object.hasOwn(list, i)) continue
            const entry = list[i]
            if (SET_HAS.call(seen, entry)) continue
            const type = ownProp(entry, 'type')
            if (nested && type === 'VarAssign') continue
            const cond = type === 'Branch' ? resolvedStatementCond(entry) : null
            if (cond !== null) {
                SET_ADD.call(seen, entry)
                const thenList = ownProp(entry, 'then')
                if (cond) flattenPlans(thenList, out, seen, true)
                continue
            }
            appendOwnArrayItem(out, entry)
        }
        return out
    }
    return flattenPlans(plans)
}

/**
 * Schedule resolved, active chain plans by original index. The caller marks
 * explicit history at the read site, never by the relative order of chains.
 * Neither the plans used by the unparser nor the steps used as keys move.
 */
export function analyzeSceneDependencies(plans, isFeedback) {
    if (!Array.isArray(plans)) return { order: [], diagnostics: [] }
    const feedbackFn = typeof isFeedback === 'function' ? isFeedback : null
    const planCount = safeArrayLength(plans)
    const indices = new Array(planCount)
    const planSnapshots = new Array(planCount)
    const connected = new Set()
    for (let i = 0; i < planCount; i++) {
        defineOwnProp(indices, i, i)
        if (!Object.hasOwn(plans, i)) continue
        const plan = plans[i]
        if (!isPlainRecord(plan)) continue
        const rawChain = ownProp(plan, 'chain')
        const stepSnaps = []
        if (Array.isArray(rawChain)) {
            const chainLen = safeArrayLength(rawChain)
            for (let j = 0; j < chainLen; j++) {
                if (!Object.hasOwn(rawChain, j)) continue
                const step = rawChain[j]
                if (!isPlainRecord(step)) continue
                const stepOp = ownProp(step, 'op')
                const rawStepArgs = ownProp(step, 'args')
                const stepArgs = isPlainRecord(rawStepArgs) ? rawStepArgs : null
                const skip = ownProp(stepArgs, '_skip') === true
                if (!skip && stepOp === '_scene.scene') {
                    SET_ADD.call(connected, i)
                }
                appendOwnArrayItem(stepSnaps, { step, stepOp, stepArgs, skip })
            }
        }
        defineOwnProp(planSnapshots, i, { plan, stepSnaps })
    }
    if (SET_SIZE.call(connected) < 2) return { order: indices, diagnostics: [] }

    const incoming = mapOwnArray(indices, () => new Map())
    const outgoing = mapOwnArray(indices, () => new Set())
    function precede(before, after, read) {
        if (read || !MAP_HAS.call(incoming[after], before)) MAP_SET.call(incoming[after], before, read)
        SET_ADD.call(outgoing[before], after)
    }

    const surfaces = new Map()
    function surface(name) {
        if (!MAP_HAS.call(surfaces, name)) MAP_SET.call(surfaces, name, { writers: [], reads: [] })
        return MAP_GET.call(surfaces, name)
    }
    for (let index = 0; index < planCount; index++) {
        if (!Object.hasOwn(planSnapshots, index)) continue
        const snap = planSnapshots[index]
        if (!snap) continue
        const { plan, stepSnaps } = snap
        function write(ref) {
            const refName = ownProp(ref, 'name')
            if (typeof refName !== 'string' || !refName || refName === 'none') return
            const { writers } = surface(refName)
            const lastWriter = lastOwnItem(writers)
            if (lastWriter === index) return
            if (writers.length) precede(lastWriter, index)
            appendOwnArrayItem(writers, index)
        }
        for (let j = 0; j < stepSnaps.length; j++) {
            const { step, stepOp, stepArgs, skip } = stepSnaps[j]
            if (skip) continue
            const read = (ref, loc) => {
                const refName = ownProp(ref, 'name')
                if (typeof refName !== 'string' || !refName || refName === 'none' || feedbackFn?.(step, ref)) return
                const { writers, reads } = surface(refName)
                // Inline writes are already visible within their own chain.
                if (lastOwnItem(writers) === index) return
                appendOwnArrayItem(reads, { index, name: refName, loc, version: Math.max(0, writers.length - 1) })
            }
            if (stepOp === '_scene.scene') {
                visitSceneReads(ownProp(stepArgs, '_ast'), read)
            } else if (stepOp === '_write' || stepOp === '_write3d') {
                write(ownProp(stepArgs, 'tex'))
                write(ownProp(stepArgs, 'tex3d'))
                write(ownProp(stepArgs, 'geo'))
            } else if (stepArgs) {
                const argKeys = Object.keys(stepArgs)
                for (let k = 0; k < argKeys.length; k++) {
                    const key = argKeys[k]
                    if (!Object.prototype.propertyIsEnumerable.call(stepArgs, key)) continue
                    const ref = stepArgs[key]
                    const refKind = ownProp(ref, 'kind')
                    if (typeof refKind === 'string' && SET_HAS.call(SCENE_SURFACE_KINDS, refKind)) {
                        read(ref, ownProp(ownProp(ownProp(step, 'rawKwargs'), key), 'loc') ?? ownProp(ownProp(step, 'sourceCall'), 'loc') ?? ownProp(step, 'sourceLoc'))
                    }
                }
            }
        }
        write(ownProp(plan, 'write'))
        const write3d = ownProp(plan, 'write3d')
        write(ownProp(write3d, 'tex3d'))
        write(ownProp(write3d, 'geo'))
    }

    for (const { writers, reads } of MAP_VALUES.call(surfaces)) {
        if (!writers.length) continue
        for (const read of ownArrayItems(reads)) {
            // A forward reference selects the first producer. Otherwise keep
            // the last preceding write visible until its reader has run.
            precede(writers[read.version], read.index, read)
            const next = read.version + 1 < writers.length ? writers[read.version + 1] : undefined
            if (next !== undefined && next !== read.index) precede(read.index, next, read)
        }
    }

    // Leave independent simulation components in program order, including
    // their read-before-write loops. Only walk edges connected to scenes.
    for (const index of SET_VALUES.call(connected)) {
        for (const before of MAP_KEYS.call(incoming[index])) SET_ADD.call(connected, before)
        for (const after of SET_VALUES.call(outgoing[index])) SET_ADD.call(connected, after)
    }
    const pending = new Set()
    for (let i = 0; i < planCount; i++) SET_ADD.call(pending, i)
    const order = []
    while (SET_SIZE.call(pending)) {
        let next
        for (const index of SET_VALUES.call(pending)) {
            if (!SET_HAS.call(connected, index) || !MAP_SIZE.call(incoming[index])) {
                next = index
                break
            }
        }
        if (next === undefined) {
            return { order: [], diagnostics: [sceneCycle(incoming, SET_VALUES.call(pending).next().value)] }
        }
        SET_DELETE.call(pending, next)
        appendOwnArrayItem(order, next)
        for (const after of SET_VALUES.call(outgoing[next])) MAP_DELETE.call(incoming[after], next)
    }
    return { order, diagnostics: [] }
}

/**
 * Semantic validator producing a flattened chain with temporary surfaces
 * @param {object} ast
 * @returns {object} PlannedChain {chain, out, final, diagnostics}
 */
export function validate(ast, options = {}) {
    if (!isPlainRecord(ast)) {
        const result = {
            plans: [],
            diagnostics: [{
                code: 'S001',
                message: 'Invalid AST: expected an object',
                severity: diagnostics.S001.severity,
                nodeId: undefined
            }],
            render: null,
            vars: [],
            searchNamespaces: []
        }
        Object.defineProperty(result, 'letSources', { __proto__: null, value: new Map(), enumerable: false })
        Object.defineProperty(result, 'compileDecisions', { __proto__: null, value: [], enumerable: false })
        Object.defineProperty(result, 'planOrder', { __proto__: null, value: [], enumerable: false })
        return result
    }
    const opts = isPlainRecord(options) ? options : {}
    const diagnosticsList = []
    // An element whose op a migration entry renamed or merged draws under the
    // op's first name, and an input under its own first name, so a migrated
    // program draws the values it drew before (migration-entries.js).
    const migrationEntries = Object.hasOwn(opts, 'migrationEntries') ? (opts.migrationEntries ?? MIGRATION_ENTRIES) : MIGRATION_ENTRIES
    const drawOp = op => drawKeyEffectName(op, migrationEntries)
    const drawParam = (op, param) => drawKeyParamName(op, param, migrationEntries)
    function validDrawOrigin(call, op) {
        const node = call?.kwargs?._drawOp
        if (!node || node.type !== 'String' || node._varRef !== undefined || typeof node.value !== 'string') return null
        const origin = decodeJsonStringLiteralContent(node.value)
        return isValidDrawOrigin(origin, op, migrationEntries) ? origin : null
    }
    // The name an element's occurrence is counted under: its op's first name
    // (honoring a validated migrated `_drawOp:` origin when two effects merged),
    // or the name as written when no entry renames its op.
    function occurrenceOf(call) {
        const op = opNameOf(call)
        const origin = op ? validDrawOrigin(call, op) : null
        const first = origin ? drawOp(origin) : (op ? drawOp(op) : null)
        return first && first !== op ? first.slice(first.lastIndexOf('.') + 1) : call.name
    }
    // Identifier nodes that already have their S003 for a read before the let
    const readsBeforeLet = new WeakSet()
    function pushDiag(code, node, message = diagnostics[code].message) {
        if (node && typeof node === 'object' && readsBeforeLet.has(node)) return
        // Enrich message with identifier/location context when available
        let enrichedMessage = message
        const identName = extractIdentifierName(node)
        // Only append identifier if not already in message
        if (identName && !message.includes(identName) && !message.includes("'")) {
            enrichedMessage = `${message}: '${identName}'`
        }
        // Add source location if available
        let location = null
        if (node?.loc) {
            const loc = diagnosticLocation(node.loc)
            location = { line: loc.line, column: loc.column ?? loc.col }
        }
        appendOwnArrayItem(diagnosticsList, {
            code,
            message: enrichedMessage,
            severity: diagnostics[code].severity,
            nodeId: node?.id,
            ...(location && { location }),
            ...(identName && { identifier: identName })
        })
    }

    /**
     * A scene renders at its chain's place in the program, as any other
     * chain's first step does. It reads this frame of a surface that an
     * earlier chain writes, and the previous frame of a surface that only its
     * own chain or a later one writes. S015 names each surface it reads that
     * way, once.
     *
     * Multi-scene 2.x programs schedule their active plans by dependency order,
     * so S015 checks reads in that scheduled order and skips cyclic graphs that
     * fail with S005. Single-scene and legacy 1.x programs check reads in
     * program order, where a part's use and each branch of an if or maybe stand
     * at their place. A surface that a chain reads before the program writes it
     * is simulation state: every render steps it before the scene
     * (Pipeline.analyzeSimulation()), so the scene reads this render's state
     * of it, and S015 does not name it.
     * @param {object[]} plans - The plans, in program order
     */
    function reportScenePreviousFrameReads(plans) {
        const active = isLegacy1x ? plans : resolveActivePlans(plans)
        const activeScenes = filterOwnArray(active, plan =>
            someOwnArray(plan?.chain, step => step?.op === '_scene.scene' && step.args?._skip !== true)).length
        if (!isLegacy1x && activeScenes >= 2) {
            const deps = analyzeSceneDependencies(active)
            if (deps.diagnostics.length > 0) return
            plans = mapOwnArray(deps.order, index => active[index])
        }
        const leaves = []
        const walk = (nodes) => {
            for (const node of ownArrayItems(nodes)) {
                if (node?.type === 'Branch') {
                    walk(node.then)
                    for (const branch of ownArrayItems(node.elif)) walk(branch.then)
                    walk(node.else)
                } else if (node) {
                    appendOwnArrayItem(leaves, node)
                }
            }
        }
        walk(plans)
        plans = leaves
        if (!someOwnArray(plans, plan => someOwnArray(plan?.chain, step => step?.op === '_scene.scene' && step.args?._skip !== true))) return
        const writes = (plan) => {
            const names = []
            if (plan?.write?.name) appendOwnArrayItem(names, plan.write.name)
            if (plan?.write3d?.tex3d?.name) appendOwnArrayItem(names, plan.write3d.tex3d.name)
            for (const step of ownArrayItems(plan?.chain)) {
                if (step.op === '_write' && step.args?.tex?.name) appendOwnArrayItem(names, step.args.tex.name)
                if (step.op === '_write3d' && step.args?.tex3d?.name) appendOwnArrayItem(names, step.args.tex3d.name)
            }
            return names
        }
        const earlier = new Set()
        // The surfaces a chain other than the scene reads before the program
        // has written them, in program order.
        const surfaceRead = value => (value && typeof value === 'object' && (value.kind === 'output' || value.kind === 'vol' || value.kind === 'xyz') && typeof value.name === 'string') ? value.name : null
        const state = new Set()
        const written = new Set()
        for (const plan of ownArrayItems(plans)) {
            for (const step of ownArrayItems(plan?.chain)) {
                if (step.op === '_write' || step.op === '_write3d') {
                    const name = step.args?.tex?.name ?? step.args?.tex3d?.name
                    if (name) SET_ADD.call(written, name)
                    continue
                }
                if (step.op === '_scene.scene') continue
                for (const value of ownArrayItems(Object.values(step.args ?? {}))) {
                    const name = surfaceRead(value)
                    if (name && !written.has(name)) state.add(name)
                }
            }
            for (const name of ownArrayItems(writes(plan))) SET_ADD.call(written, name)
        }
        const reported = new Set()
        const visit = (ref, loc) => {
            const name = ref.name
            if (name && !earlier.has(name) && written.has(name) && !state.has(name) && !reported.has(name)) {
                reported.add(name)
                pushDiag('S015', { ...ref, loc },
                    `scene() reads the previous frame of ${name}, because no chain before the scene writes it`)
            }
        }
        for (const plan of ownArrayItems(plans)) {
            for (const step of ownArrayItems(plan.chain)) {
                if (step.op === '_scene.scene' && step.args?._skip !== true) visitSceneReads(step.args?._ast, visit)
            }
            for (const name of ownArrayItems(writes(plan))) SET_ADD.call(earlier, name)
        }
    }

    function formatIdentValue(value) {
        if (typeof value === 'string') return value
        if (typeof value === 'symbol') return value.toString()
        try {
            return String(value)
        } catch {
            try {
                return Object.prototype.toString.call(value)
            } catch {
                return '[unformattable]'
            }
        }
    }

    function extractIdentifierName(node) {
        if (!node || typeof node !== 'object') return null
        if (node.type === 'Ident') return node.name !== undefined && node.name !== null ? formatIdentValue(node.name) : null
        if (node.type === 'Member') {
            const path = node.path
            if (Array.isArray(path)) return joinOwnArray(mapOwnArray(path, formatIdentValue), '.')
        }
        if (node.type === 'Call') return node.name !== undefined && node.name !== null ? formatIdentValue(node.name) : null
        if (node.type === 'Func' && typeof node.src === 'string' && node.src) return `{${node.src.slice(0, 30)}${node.src.length > 30 ? '...' : ''}}`
        // Fallback: try to extract any name-like property
        if (node.name) return formatIdentValue(node.name)
        if (node.value || (typeof node.value === 'number' && Number.isNaN(node.value))) return formatIdentValue(node.value)
        // Debug: show what we got
        const type = typeof node.type === 'string' ? node.type : 'unknown'
        return `[${type || 'unknown'}]`
    }
    const plans = []
    const render = ast.render ? ast.render.name : null
    let tempIndex = 0

    // Element ids (`_id:`). An element's `_id:` is checked and copied into
    // its step's args here. Duplicates are settled once the whole program is
    // compiled (settleElementIds): the first element in traversal order, the
    // order of the step numbers, keeps the id, and each later one gets S010
    // and `idDuplicate`, so it keeps its position key. Step numbers survive
    // an unparse round trip, so the same element keeps the id after it. An `_id:` written inside a `let` value carries
    // the number of that value in `_letIdOrigin`; a second element that takes
    // it gets S011 instead.
    const ELEMENT_ID = /^[A-Za-z][A-Za-z0-9_]*$/
    const elementIdRecords = new Map()
    const letIdUses = new Set()
    let letIdOrigins = 0

    function elementId(idNode, element, args) {
        if (idNode === undefined) return
        const at = idNode?.loc ? idNode : element
        if (idNode?.type !== 'String' || idNode._varRef !== undefined || !ELEMENT_ID.test(idNode.value)) {
            pushDiag('S001', at, "_id: takes a string literal of letters, digits and '_' that starts with a letter")
            return
        }
        const id = idNode.value
        args._id = id
        const origin = idNode._letIdOrigin
        if (origin !== undefined) {
            if (SET_HAS.call(letIdUses, origin)) {
                pushDiag('S011', at, `_id: "${id}" is in a 'let' value used more than once, so its uses would share one id`)
                return
            }
            SET_ADD.call(letIdUses, origin)
        }
        MAP_SET.call(elementIdRecords, args, { id, at, scope: idScope() })
    }

    // A read() or read3d() passed as a parameter value is a surface, not a
    // chain element, so it takes no `_id:`.
    function rejectValueId(node) {
        if (node && node._id !== undefined) {
            pushDiag('S001', node._id?.loc ? node._id : node, "_id: names a chain element, and a 'read()' or 'read3d()' passed as a value is not one")
        }
    }

    // Collect ids while the part's use path is active. Keep the validator's
    // string ids separate from the literal nodes consumed by the scene compiler.
    const sceneIdSteps = new Map()
    const cameraIdSteps = []
    function collectSceneIds(root, temp) {
        const signals = []
        function visit(node) {
            if (!node || typeof node !== 'object') return
            if (node.type === 'Call' && isStatefulSignalCall(node.name)) {
                if (!node.kwargs || !Object.hasOwn(node.kwargs, '_id')) {
                    pushDiag('S001', node, `${node.name}() requires a string literal for _id`)
                } else {
                    const args = {}
                    elementId(node.kwargs._id, node, args)
                    if (MAP_HAS.call(elementIdRecords, args)) appendOwnArrayItem(signals, { args, temp })
                }
            }
            for (const child of ownArrayItems(OBJECT_VALUES(node))) visit(child)
        }
        visit(root)
        return signals
    }
    function registerSceneIds(step) {
        const signals = collectSceneIds(step.args._ast, step.temp)
        if (signals.length) MAP_SET.call(sceneIdSteps, step, signals)
    }

    function settleElementIds(plans) {
        const steps = []
        const visit = (node) => {
            if (!node || typeof node !== 'object') return
            if (Array.isArray(node)) {
                for (const item of ownArrayItems(node)) visit(item)
                return
            }
            if (Array.isArray(node.chain)) {
                for (const step of ownArrayItems(node.chain)) {
                    if (step?.args && MAP_HAS.call(elementIdRecords, step.args)) appendOwnArrayItem(steps, step)
                    for (const signal of ownArrayItems(MAP_GET.call(sceneIdSteps, step))) appendOwnArrayItem(steps, signal)
                }
            }
            visit(node.then)
            visit(node.elif)
            visit(node.else)
            visit(node.body)
        }
        for (const signal of ownArrayItems(cameraIdSteps)) appendOwnArrayItem(steps, signal)
        visit(plans)
        const byId = new Map()
        // Ids inside a part body are a namespace of their own for each use
        // of the part.
        for (const step of ownArrayItems(steps)) {
            const record = { ...MAP_GET.call(elementIdRecords, step.args), step }
            // A step in a part body carries its use path: its id names it
            // within that use only.
            if (record.scope) step.idScope = record.scope
            const key = `${record.scope}\u0000${record.id}`
            if (!MAP_HAS.call(byId, key)) MAP_SET.call(byId, key, [])
            appendOwnArrayItem(MAP_GET.call(byId, key), record)
        }
        for (const records of MAP_VALUES.call(byId)) {
            const id = records[0].id
            sortOwnArray(records, (a, b) => a.step.temp - b.step.temp)
            for (const record of ownArrayItems(copyArrayRange(records, 1))) {
                record.step.idDuplicate = true
                pushDiag('S010', record.at, `Duplicate _id: "${id}": another element, compiled before this one, keeps it`)
            }
        }
    }

    // Number each `_id:` written in a `let` value, once, so that every use of
    // the value carries the same origin through `clone()`.
    function markLetIds(node, seen = new Set()) {
        if (!node || typeof node !== 'object' || SET_HAS.call(seen, node)) return
        SET_ADD.call(seen, node)
        if (Array.isArray(node)) {
            const len = safeArrayLength(node)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(node, i)) markLetIds(node[i], seen)
            }
            return
        }
        for (const holder of ownArrayItems([node, ownProp(node, 'kwargs')])) {
            const idNode = holder && typeof holder === 'object' ? ownProp(holder, '_id') : undefined
            if (idNode && typeof idNode === 'object' && idNode._letIdOrigin === undefined) {
                idNode._letIdOrigin = ++letIdOrigins
            }
        }
        for (const value of ownArrayItems(Object.values(node))) markLetIds(value, seen)
    }

    const rawSearchOrder = ownProp(ownProp(ast, 'namespace'), 'searchOrder')
    const programSearchOrder = []
    if (Array.isArray(rawSearchOrder)) {
        const searchLen = safeArrayLength(rawSearchOrder)
        for (let i = 0; i < searchLen; i++) {
            if (!Object.hasOwn(rawSearchOrder, i)) continue
            const ns = rawSearchOrder[i]
            if (typeof ns === 'string' && ns) appendOwnArrayItem(programSearchOrder, ns)
        }
    }
    if (programSearchOrder.length === 0) {
        throw new Error("Missing required 'search' directive. Every program must start with 'search <namespace>, ...' to specify namespace search order.")
    }

    const rawAstPlans = ownProp(ast, 'plans')
    const rawAstPlansLen = safeArrayLength(rawAstPlans)
    const statements = new Array(rawAstPlansLen)
    for (let i = 0; i < rawAstPlansLen; i++) {
        defineOwnProp(statements, i, Object.hasOwn(rawAstPlans, i) ? rawAstPlans[i] : undefined)
    }
    const rawAstParts = ownProp(ast, 'parts')
    const astPartsSnap = snapshotOwnArray(rawAstParts)
    const rawAstVars = ownProp(ast, 'vars')
    const topLevelVars = filterOwnArray(snapshotOwnArray(rawAstVars), v => v && typeof v === 'object')
    const rawCameraStatements = ownProp(ast, 'cameraStatements')
    const programCameraStatements = filterOwnArray(snapshotOwnArray(rawCameraStatements), s => s && typeof s === 'object')

    const symbols = new Map()
    const returnBindings = new WeakMap()
    const returnDeclarations = new WeakMap()
    const literalCallDeclarations = new WeakMap()

    // Seeded randomization. A program without a seed directive draws from 0.
    const programSeed = ast.seed ? ast.seed.value : 0
    const hasSeedDirective = !!ast.seed
    // The key scope of the statement being compiled: an `if` branch adds
    // `if_<n>/b<k>`.
    const keyScope = []
    // Occurrence names: the elements of each effect name, counted in source
    // order across the program.
    let occurrenceCounts = new Map()
    // Key names in one naming body (the program outside parts, or one part
    // body): the authored ids, written anywhere in it; the ids already
    // claimed, in traversal order; and the other key names given so far.
    let namingBody = null
    // The key names of the enclosing uses, outermost first, and whether each
    // has an `_id:`.
    const usePath = []
    const idScope = () => joinOwnArray(mapOwnArray(usePath, u => u.name), '/')

    function authoredIds(nodes) {
        const ids = new Set()
        const seen = new Set()
        const visit = (node) => {
            if (!node || typeof node !== 'object' || SET_HAS.call(seen, node)) return
            SET_ADD.call(seen, node)
            if (Array.isArray(node)) {
                const len = safeArrayLength(node)
                for (let i = 0; i < len; i++) {
                    if (Object.hasOwn(node, i)) visit(node[i])
                }
                return
            }
            if (node.type === 'PartDecl') return
            for (const idNode of ownArrayItems([node._id, node.kwargs?._id])) {
                if (idNode?.type === 'String' && ELEMENT_ID.test(idNode.value)) SET_ADD.call(ids, idNode.value)
            }
            for (const value of ownArrayItems(Object.values(node))) visit(value)
        }
        visit(nodes)
        return ids
    }

    function newNamingBody(nodes) {
        return { authored: authoredIds(nodes), claimed: new Set(), given: new Set() }
    }

    // The key name of an element of a let's chain: the name the let gave it
    // (see markLetElements), which every use shares; or an `_id:` written
    // where the let is called, if no earlier element claimed it, with `'`
    // added while it is one of the let's own names, so the element still
    // draws apart from the let's other uses.
    function letKeyName(call, idNode, at) {
        const own = call._letName
        if (idNode?.type !== 'String' || idNode._varRef !== undefined || !ELEMENT_ID.test(idNode.value) || idNode._letIdOrigin !== undefined) return own
        if (namingBody.claimed.has(idNode.value)) return own
        namingBody.claimed.add(idNode.value)
        const names = letNames.get(joinKey(call._letScope, call._letKey)) || new Set()
        let name = idNode.value
        while (names.has(name)) name += "'"
        if (name !== idNode.value) {
            reportLetName(at, name, `'${idNode.value}' is the let's own name for an element, so this element draws as '${name}'`)
        }
        return name
    }

    // An element's key name: its `_id:` if this is the first element of the
    // body to claim it, otherwise its occurrence name, with `'` added while
    // that name is an authored id or already given.
    function keyNameFor(occurrence, idNode, at) {
        const body = namingBody
        if (idNode?.type === 'String' && ELEMENT_ID.test(idNode.value) && !body.claimed.has(idNode.value)) {
            body.claimed.add(idNode.value)
            return idNode.value
        }
        let name = occurrence
        while (body.authored.has(name) || body.given.has(name)) name += "'"
        body.given.add(name)
        if (name !== occurrence) {
            pushDiag('S014', at, `'${occurrence}' is another element's _id:, so this element draws as '${name}'`)
        }
        return name
    }

    function nextOccurrence(effectName) {
        const n = (MAP_GET.call(occurrenceCounts, effectName) || 0) + 1
        MAP_SET.call(occurrenceCounts, effectName, n)
        return `${effectName}_${n}`
    }
    let ifCount = 0
    // The source positions of the calls written in a `let`, at any depth:
    // their elements are written in the let, so their steps record no names.
    const letCallPositions = new Set()
    const sourcePosition = loc => loc && `${loc.line}:${loc.col}`
    function recordLetCalls(node, seen = new Set()) {
        if (!node || typeof node !== 'object' || SET_HAS.call(seen, node)) return
        SET_ADD.call(seen, node)
        if (Array.isArray(node)) {
            const len = safeArrayLength(node)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(node, i)) recordLetCalls(node[i], seen)
            }
            return
        }
        if (node.type === 'Call' && node.loc) SET_ADD.call(letCallPositions, sourcePosition(node.loc))
        for (const value of ownArrayItems(Object.values(node))) recordLetCalls(value, seen)
    }
    // Declarations of each `let` name in one key scope.
    let letDeclarations = new Map()
    // The key scope of each part instance being compiled, innermost last.
    const partScopes = []
    const partScope = () => (partScopes.length ? partScopes[partScopes.length - 1] : '')
    // The key of the value an effect is passed into, while it compiles.
    const valueKeys = []
    // Whether each value key already carries its scope.
    const valueAbsolute = []
    // The substituted source of each random `let`, by its parser node.
    const letSources = new Map()
    // Active random `let` binding per visible name, for scope-accurate pinning.
    const symbolLets = new Map()
    // Active compile-time control-flow and part-selection decisions, for
    // reseed recompile detection without exposing extra fields on plans.
    const compileDecisions = []
    // The program camera: every camera() declaration, the
    // scene's camera node or the top-level statement, in source order, and the
    // statement itself. A program declares at most one.
    const cameraDeclarations = []
    let cameraStatement = null
    let programHasScene = false
    // Untaken maybe bodies are validated but have no executable steps.
    // Keep scene, filter and reader bindings for saving the enclosing statement.
    let skippingMaybe = false
    let skippedAliases
    function validateSkipped(compile) {
        const outer = skippingMaybe
        skippingMaybe = true
        try {
            return compile()
        } finally {
            skippingMaybe = outer
        }
    }
    let partUseCounter = 0
    const partUseIds = []
    // The seeds of the enclosing `_seed:` scopes, innermost last.
    const seedScopes = []
    const scopeSeed = () => (seedScopes.length ? seedScopes[seedScopes.length - 1] : programSeed)
    // Whether each seed scope is inside a `_seed:`, on an element or a use.
    // A value pushes its element's seed scope too, and inherits only inside
    // a `_seed:` or with a seed directive (decision H).
    const seedScopeOwn = []
    const inOwnSeed = () => seedScopeOwn.length > 0 && seedScopeOwn[seedScopeOwn.length - 1]

    function choicesFor(effect, param) {
        let candidates = []
        const path = effect.type === 'Member' ? effect.path : null
        if (safeArrayLength(path) === 2 && Object.hasOwn(path, 0) && Object.hasOwn(path, 1)) {
            candidates = [`${path[0]}.${path[1]}`]
        } else if (effect.type === 'Ident') {
            const names = mapOwnArray(programSearchOrder, ns => `${ns}.${effect.name}`)
            candidates = filterOwnArray(names, name => ops[name])
            if (candidates.length > 1) {
                throw new RandomCallError(effect, `choices(): effect name '${effect.name}' is ambiguous: ${joinOwnArray(candidates, ', ')}`)
            }
        } else {
            throw new RandomCallError(effect, 'choices() requires an effect name')
        }
        const spec = candidates.length ? ops[candidates[0]] : null
        const effectName = effect.type === 'Member' ? candidates[0] : effect.name
        if (!spec) {
            throw new RandomCallError(effect, `choices(): unknown effect '${effectName}'`)
        }
        if (param.type !== 'Ident') {
            throw new RandomCallError(param, 'choices() requires a parameter name')
        }
        const def = findOwnItem(spec.args, d => d?.name === param.name)
        if (!def) {
            throw new RandomCallError(param, `choices(): effect '${effectName}' has no parameter named '${param.name}'`)
        }
        const table = parameterChoices(def)
        const names = table && typeof table === 'object'
            ? filterOwnArray(Object.keys(table), name => !name.endsWith(':'))
            : []
        if (names.length === 0) {
            throw new RandomCallError(param, `choices(): parameter '${param.name}' of '${effectName}' has no choices`)
        }
        return names
    }

    // Whether the program draws anything: a random call, a maybe decision
    // or an inherited seed. A save keeps let names in a program that draws.
    let draws = hasSeedDirective
    function randomContext(key, seed = scopeSeed(), absolute = false) {
        draws = true
        return {
            seed,
            key: absolute ? key : joinScopeKey(keyScope, key),
            isShadowed: name => symbols.has(name),
            choicesFor
        }
    }

    // Resolve the random calls in a value written at `key`. Returns the
    // resolved value, or undefined after reporting an error.
    function resolveRandomAt(node, key, seed, absolute, nonFiniteCode = null) {
        try {
            // Pure condition arithmetic shares the evaluator without marking a draw.
            return resolveRandom(node, key === null ? {} : randomContext(key, seed, absolute))
        } catch (error) {
            if (!(error instanceof RandomCallError)) throw error
            const code = nonFiniteCode && error.nonFinite ? nonFiniteCode : error.code
            pushDiag(code, error.node || node, error.message)
            return undefined
        }
    }

    // Parts, by name. A part is expanded where it is used; its source stays.
    const partDecls = new Map()
    for (let i = 0; i < astPartsSnap.length; i++) {
        const decl = astPartsSnap[i]
        if (!decl || typeof decl !== 'object') continue
        const declName = ownProp(decl, 'name')
        if (partDecls.has(declName)) pushDiag('S012', decl, `part '${formatIdentValue(declName)}' is declared twice`)
        else partDecls.set(declName, decl)
        const rawBody = ownProp(decl, 'body')
        if (Array.isArray(rawBody)) {
            const bodyLen = safeArrayLength(rawBody)
            for (let j = 0; j < bodyLen; j++) {
                if (!Object.hasOwn(rawBody, j)) continue
                const item = rawBody[j]
                if (!item || typeof item !== 'object') continue
                // `_` names are meta keywords on a use, so a part's lets cannot take them.
                if (item.type === 'VarAssign' && typeof item.name === 'string' && item.name.startsWith('_')) {
                    pushDiag('S012', decl, `part '${formatIdentValue(declName)}': a let name may not start with '_': '${item.name}'`)
                }
            }
        }
    }
    // The top-level statement being compiled, for "declared before use".
    let statementIndex = 0
    const partStack = []
    // Depth protects the call stack; a separate program-wide budget covers
    // repeated sibling uses even when the declaration graph is acyclic.
    const maxPartDepth = 128
    const maxPartExpansions = 4096
    let partExpansions = 0
    const partLimitReached = Symbol('part limit')

    function topLevelLetNames(decl) {
        const body = Array.isArray(decl?.body) ? decl.body : []
        const names = new Set()
        for (const item of ownArrayItems(body)) {
            if (item?.type === 'VarAssign') names.add(item.name)
        }
        return names
    }

    // The part a `use` names: by name, or drawn by pick() at the use's key.
    // Every candidate of a pick is checked against the use's arguments.
    function resolvePartTarget(use, useKey) {
        const argNames = filterOwnArray(Object.keys(use.kwargs || {}), k => !k.startsWith('_'))
        const lookUp = (ident) => {
            const decl = partDecls.get(ident.name)
            if (!decl) {
                const partNames = []
                for (const key of MAP_KEYS.call(partDecls)) appendOwnArrayItem(partNames, key)
                pushDiag('S012', use, `No part named '${ident.name}'. Parts: ${joinOwnArray(partNames, ', ') || 'none'}`)
                return null
            }
            if ((decl.planIndex ?? 0) > statementIndex) {
                pushDiag('S012', use, `part '${ident.name}' is used before it is declared`)
                return null
            }
            const lets = topLevelLetNames(decl)
            for (const name of ownArrayItems(argNames)) {
                if (!lets.has(name)) pushDiag('S012', use, `part '${ident.name}' has no let '${name}'`)
            }
            return decl
        }
        let target = use.target
        if (target && target.type === 'Random') {
            if (target.fn !== 'pick') {
                pushDiag('S012', use, 'use() takes a part name, or pick() of part names')
                return null
            }
            for (const arg of ownArrayItems(target.args)) {
                if (arg.type !== 'Ident') {
                    pushDiag('S012', use, 'use(pick(...)) takes part names')
                    return null
                }
                lookUp(arg)
            }
            target = resolveRandomAt(target, joinKey(useKey, 'part'))
        }
        if (!target || target.type !== 'Ident') {
            if (target) pushDiag('S012', use, 'use() takes a part name, or pick() of part names')
            return null
        }
        const decl = lookUp(target)
        if (decl && ownIndexOf(partStack, decl.name) !== -1) {
            pushDiag('S012', use, `part nesting is circular: ${joinOwnArray(partStack, ' -> ')} -> ${decl.name}`)
            return null
        }
        return decl
    }

    // Run `body` inside a use of `decl`: the use's arguments evaluated where
    // the use is written, the part's lets declared, and the key scope, seed
    // scope and occurrence names of the part body in place.
    function withPart(decl, use, useKey, body) {
        if (partStack.length >= maxPartDepth || partExpansions >= maxPartExpansions) {
            pushDiag('S012', use, partStack.length >= maxPartDepth
                ? `Part nesting exceeds maximum depth of ${maxPartDepth}`
                : `Part expansion limit of ${maxPartExpansions} exceeded`)
            throw partLimitReached
        }
        partExpansions++
        let ownSeed = null
        const seedNode = use.kwargs?._seed
        if (seedNode !== undefined) {
            if (containsRandom(seedNode)) {
                pushDiag('S013', use, 'A random call cannot set _seed: it must be a literal')
            } else if (seedNode.type !== 'Number' || !Number.isInteger(seedNode.value) || seedNode.value < 0 || seedNode.value > 4294967295) {
                pushDiag('S012', use, '_seed must be a whole number from 0 to 4294967295')
            } else {
                ownSeed = seedNode.value
            }
        }
        const overrides = new Map()
        const overrideBindings = new Map()
        const outerUseKey = partUseIds.length ? joinOwnArray(partUseIds, '/') : null
        const outerScope = copyMap(symbolLets)
        for (const { 0: name, 1: value } of ownArrayItems(Object.entries(use.kwargs || {}))) {
            if (name.startsWith('_')) continue
            let resolved = substitute(clone(value))
            let binding = null
            if (containsRandom(resolved)) {
                const drawn = resolved
                resolved = resolveRandomAt(resolved, joinKey(useKey, `arg:${name}`))
                if (resolved !== undefined) {
                    binding = { decl: null, written: value, drawn, useKey: outerUseKey, scope: outerScope }
                }
            } else if (value?.type === 'Ident' && outerScope.has(value.name)) {
                binding = outerScope.get(value.name)
            }
            if (resolved !== undefined) {
                overrides.set(name, resolved)
                overrideBindings.set(name, binding)
            }
        }
        const savedScope = snapshotOwnArray(keyScope)
        keyScope.length = 0
        if (ownSeed !== null) appendOwnArrayItem(keyScope, `part:${decl.name}`)
        else {
            for (const key of ownArrayItems(savedScope)) appendOwnArrayItem(keyScope, key)
            appendOwnArrayItem(keyScope, useKey)
        }
        if (ownSeed !== null) {
            appendOwnArrayItem(seedScopes, ownSeed)
            appendOwnArrayItem(seedScopeOwn, true)
        }
        appendOwnArrayItem(partScopes, joinOwnArray(keyScope, '/'))
        const savedCounts = occurrenceCounts
        occurrenceCounts = new Map()
        // Each instance of the part counts its lets' declarations afresh, so
        // two uses under one `_seed:` draw alike.
        const savedLets = letDeclarations
        letDeclarations = new Map()
        // A part body is its own naming body: its `if` statements are
        // numbered from 1 in each instance.
        const savedIfCount = ifCount
        ifCount = 0
        const savedNaming = namingBody
        namingBody = newNamingBody(decl.body)
        appendOwnArrayItem(usePath, { name: useKey.slice('use@'.length), hasId: use.kwargs?._id !== undefined })
        const shadowed = new Map()
        for (const item of ownArrayItems(decl.body)) {
            if (item.type === 'VarAssign' && !shadowed.has(item.name)) {
                shadowed.set(item.name, {
                    hasSymbol: symbols.has(item.name),
                    symbol: symbols.get(item.name),
                    hasLet: symbolLets.has(item.name),
                    letBinding: symbolLets.get(item.name)
                })
            }
        }
        appendOwnArrayItem(partUseIds, ++partUseCounter)
        appendOwnArrayItem(partStack, decl.name)
        try {
            body(item => {
                // A part's top-level let, replaced by a use argument or not.
                // A replaced let is still validated and drawn; its value is
                // not used. The argument takes the let's place, so its
                // elements, at any depth, come from a let.
                declareVar(item)
                if (overrides.has(item.name)) {
                    recordLetCalls(use.kwargs[item.name])
                    // A copy for each declaration it replaces, so each marks
                    // its own. The argument's ids are written in it, as a
                    // let's are, and every use shares them.
                    const value = clone(overrides.get(item.name))
                    // Its elements draw under the replaced let's key, named by
                    // their place in the argument: they are not counted in
                    // the body.
                    // A let that held no effect gets a key of its own here.
                    if (!letKeys.has(item) && value && (value.type === 'Chain' || value.type === 'Call')) {
                        letKeys.set(item, { _letKey: letKeyOf(item, 'effect'), _letScope: joinOwnArray(keyScope, '/'), _letBody: partScope() })
                    }
                    if (letKeys.has(item) && value && (value.type === 'Chain' || value.type === 'Call')) {
                        const counts = new Map()
                        const own = []
                        for (const c of ownArrayItems(chainCalls(value))) {
                            if (c._letKey !== undefined) continue
                            const n = (counts.get(c.name) || 0) + 1
                            counts.set(c.name, n)
                            Object.assign(c, letKeys.get(item), { _letOccurrence: `${c.name}_${n}` })
                            const id = c.kwargs?._id
                            if (id && typeof id === 'object' && id._letIdOrigin === undefined) id._letIdOrigin = ++letIdOrigins
                            appendOwnArrayItem(own, c)
                        }
                        nameLetElements(own, letKeys.get(item))
                    }
                    symbols.set(item.name, value)
                    const overrideBinding = overrideBindings.get(item.name)
                    if (overrideBinding) symbolLets.set(item.name, overrideBinding)
                    else symbolLets.delete(item.name)
                }
            })
        } finally {
            popOwnItem(partStack)
            popOwnItem(partUseIds)
            for (const { 0: name, 1: previous } of MAP_ENTRIES.call(shadowed)) {
                if (previous.hasSymbol) symbols.set(name, previous.symbol)
                else symbols.delete(name)
                if (previous.hasLet) symbolLets.set(name, previous.letBinding)
                else symbolLets.delete(name)
            }
            occurrenceCounts = savedCounts
            popOwnItem(partScopes)
            letDeclarations = savedLets
            ifCount = savedIfCount
            namingBody = savedNaming
            popOwnItem(usePath)
            if (ownSeed !== null) {
                popOwnItem(seedScopes)
                popOwnItem(seedScopeOwn)
            }
            keyScope.length = 0
            for (const key of ownArrayItems(savedScope)) appendOwnArrayItem(keyScope, key)
        }
    }

    // A use's key name: its `_id:`, checked as an element's, or its
    // occurrence name.
    function useKeyName(use) {
        const idNode = use.kwargs?._id
        if (idNode !== undefined && (idNode?.type !== 'String' || !ELEMENT_ID.test(idNode.value))) {
            pushDiag('S001', idNode?.loc ? idNode : use, "_id: takes a string literal of letters, digits and '_' that starts with a letter")
            return keyNameFor(nextOccurrence('use'), undefined, use)
        }
        return keyNameFor(nextOccurrence('use'), idNode, use)
    }

    let activeMaybeProbabilities = null

    // A maybe's decision, drawn at `<scope>/maybe_<n>/decide`.
    function maybeDecision(node, maybeKey) {
        let p = substitute(clone(node.probability))
        if (containsRandom(p)) p = resolveRandomAt(p, joinKey(maybeKey, 'p'))
        if (!p || p.type !== 'Number' || typeof p.value !== 'number' || !Number.isFinite(p.value) || !(p.value >= 0 && p.value <= 1)) {
            if (p) pushDiag('S012', node, 'maybe(p): the probability must be a number between 0 and 1')
            return false
        }
        if (activeMaybeProbabilities) {
            appendOwnArrayItem(activeMaybeProbabilities, [node, Object.is(p.value, -0) ? 0 : p.value])
        }
        draws = true
        return chanceFrom(drawU32(scopeSeed(), joinScopeKey(keyScope, maybeKey, 'decide')), p.value)
    }

    function hasStructure(calls) {
        return someOwnArray((calls || []), c => c && (
            c.type === 'Use' ||
            c.type === 'MaybeTail' ||
            (c.type === 'Subchain' && hasStructure(c.body))
        ))
    }

    // Whether an effect call, or a chain of them, has a random call among
    // its arguments.
    function callsHaveRandom(node) {
        if (!node || typeof node !== 'object') return false
        if (node.type === 'Chain') return someOwnArray(node.chain, callsHaveRandom)
        if (node.type === 'Call') {
            return someOwnArray(argumentValues(node.args, node.kwargs), arg => containsRandom(arg) || callsHaveRandom(arg))
        }
        return false
    }

    // A let used by name is already substituted here, including when used
    // positionally. A name that resolved to a literal carries its source tag.
    function hasEffectExpressionArgument(node) {
        if (node?.type === 'Chain') return someOwnArray(node.chain, hasEffectExpressionArgument)
        if (node?.type !== 'Call') return false
        const isExpression = value => value?._varRef ||
            value?.type === 'Call' || value?.type === 'Chain' || value?.type === 'Ident'
        return someOwnArray(node.args, isExpression) || someOwnArray(Object.values(node.kwargs || {}), isExpression)
    }

    function resolveEnum(path) {
        const pathLen = safeArrayLength(path)
        if (!pathLen || !Object.hasOwn(path, 0)) return undefined
        const head = path[0]
        if (typeof head !== 'string' || !head) return undefined
        let cur
        if (symbols.has(head)) {
            cur = symbols.get(head)
            if (cur && (cur.type === 'Number' || cur.type === 'Boolean')) cur = cur.value
        } else if (Object.prototype.hasOwnProperty.call(enums, head)) {
            cur = enums[head]
        } else if (Object.prototype.hasOwnProperty.call(stdEnums, head)) {
            // Also check stdEnums for oscKind, oscType, palette, etc.
            cur = stdEnums[head]
        } else {
            return undefined
        }
        for (let i = 1; i < pathLen; i++) {
            if (!Object.hasOwn(path, i)) return undefined
            const part = path[i]
            if (typeof part === 'string' && cur && Object.prototype.hasOwnProperty.call(cur, part)) {
                cur = cur[part]
            } else {
                return undefined
            }
        }
        if (cur && (cur.type === 'Number' || cur.type === 'Boolean')) return cur.value
        return cur
    }

    // Record typed literals before any lookup can turn them into a let.
    // Nested calls and let bodies may be substituted before bindArguments.
    const literals = new WeakSet()
    function markChoices(call) {
        MAP_FOR_EACH.call(enumArguments(call, programSearchOrder), (def, node) => {
            if (node.type === 'Ident' && isOwnChoice(def, node.name)) literals.add(node)
        })
    }

    function isOwnChoice(def, name) {
        return choiceValue(parameterChoices(def), name) !== undefined
    }

    function unknownChoice(node, def, code = 'S003') {
        const names = enumAlternatives(parameterChoices(def))
        pushDiag(code, node, names ? `Unknown value '${extractIdentifierName(node)}' for '${def.name}'. Valid values: ${names}` : undefined)
    }

    // Private positions survive an eager copy without changing its AST fields.
    const literalSources = new WeakMap()
    // A saved scene can expand after a different let takes the same name.
    // Keep the captured binding private across copies and substitutions.
    const sceneBindings = new WeakMap()
    function copySceneBinding(from, to) {
        const binding = resolveArrays && WEAK_MAP_GET.call(sceneBindings, from)
        if (binding) WEAK_MAP_SET.call(sceneBindings, to, binding)
    }
    function literalSource(node) {
        return WEAK_MAP_GET.call(literalSources, node) ?? (node.position
            ? { line: node.position.line, col: node.position.column } : node.loc)
    }

    // A surface argument can be substituted before scene() consumes it.
    // Preserve its private use-site position when rebuilding that value.
    function withLiteralSource(node, result) {
        const source = resolveArrays && WEAK_MAP_GET.call(literalSources, node)
        if (source) WEAK_MAP_SET.call(literalSources, result, source)
        copySceneBinding(node, result)
        return carrySourceInfo(node, result)
    }

    // Each read owns its entire graph. Repeated references within that value
    // stay repeated references, without expanding them into a copied tree.
    // AST fields keep the normalization of the former JSON round trip, except
    // that a negative zero keeps its sign.
    function clone(node) {
        if (!node || typeof node !== 'object') return node
        if (!resolveArrays) return withNegativeZeros(node, JSON.parse(JSON.stringify(node)))
        const copies = new Map()
        function copy(value) {
            if (typeof value === 'number') return Number.isFinite(value) ? value : null
            if (typeof value === 'bigint') throw new TypeError('Cannot copy a BigInt AST field')
            if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol') return undefined
            if (!value || typeof value !== 'object') return value
            if (MAP_HAS.call(copies, value)) return MAP_GET.call(copies, value)
            const out = Array.isArray(value) ? [] : {}
            MAP_SET.call(copies, value, out)
            const source = value.type === 'Ident' ? literalSource(value) : WEAK_MAP_GET.call(literalSources, value)
            if (source) WEAK_MAP_SET.call(literalSources, out, source)
            copySceneBinding(value, out)
            if (Array.isArray(value)) {
                const valueLen = safeArrayLength(value)
                for (let i = 0; i < valueLen; i++) {
                    appendOwnArrayItem(out, Object.hasOwn(value, i) ? (copy(value[i]) ?? null) : null)
                }
            } else {
                const keys = Object.keys(value)
                for (let i = 0; i < keys.length; i++) {
                    const key = keys[i]
                    if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue
                    const child = copy(value[key])
                    if (child !== undefined) {
                        defineOwnProp(out, key, child)
                    }
                }
            }
            return carrySourceInfo(value, out)
        }
        return copy(node)
    }

    // JSON writes a negative zero as 0. Put the sign back wherever the source
    // held one, so the JSON copy differs from the source in nothing else.
    function withNegativeZeros(source, copy) {
        if (!source || typeof source !== 'object' || !copy || typeof copy !== 'object') return copy
        if (typeof source.toJSON === 'function') return copy
        copySourceLocation(source, copy)
        // Identifier positions are private, so JSON drops them when copying a let.
        if (!isLegacy1x && copy.type === 'Ident') {
            const loc = literalSource(source)
            if (loc) WEAK_MAP_SET.call(literalSources, copy, loc)
        }
        if (source._choiceLiteral && !Object.prototype.hasOwnProperty.call(copy, '_choiceLiteral')) {
            Object.defineProperty(copy, '_choiceLiteral', { __proto__: null, value: true, enumerable: false, configurable: true, writable: true })
        }
        for (const key of ownArrayItems(Object.keys(source))) {
            if (!Object.hasOwn(copy, key)) continue
            const value = source[key]
            if (Object.is(value, -0)) {
                Object.defineProperty(copy, key, { __proto__: null, value: -0, enumerable: true, writable: true, configurable: true })
            } else {
                withNegativeZeros(value, copy[key])
            }
        }
        return copy
    }

    function canResolveOpName(name) {
        // Check if a bare op name can resolve via the search order
        for (const ns of ownArrayItems(programSearchOrder)) {
            if (ops[`${ns}.${name}`]) return true
        }
        return false
    }

    // A call written with both positional and keyword arguments. A call
    // merged from a `let` (see resolveCall) has both too, but is not written
    // this way.
    function isWrittenMixed(call) {
        if (call.positionalsByIndex) return false
        return !!(call.args && call.args.length > 0 && call.kwargs && Object.keys(call.kwargs).length > 0)
    }

    // Copies have new nodes but retain the source position of each call.
    function containsCallSite(node, call) {
        if (node.type === 'Chain') return someOwnArray(node.chain, link => containsCallSite(link, call))
        if (node.type !== 'Call') return false
        if (node.name === call.name && sourcePosition(node.loc) === sourcePosition(call.loc)) return true
        return someOwnArray(argumentValues(node.args, node.kwargs), arg => arg && containsCallSite(arg, call))
    }

    function isSceneNamedCall(name) {
        return SET_HAS.call(SCENE_CALL_NAMES, name) && (!canResolveOpName(name) || sceneProgram)
    }

    function resolveCall(call, storedCall = false) {
        // console.log('Resolving call:', call.name, symbols.has(call.name));
        if (MAP_HAS.call(symbols, call.name)) {
            const val = symbols.get(call.name)
            // A `let` that holds the scene call of its own name. A call of
            // that name is applied to it once, where the call is written, and
            // the `let` itself is read as it is. Applied again each time it is
            // read, as a call of an effect is, it would carry each of the
            // let's arguments twice.
            const selfNamed = val.type === 'Call' && val.name === call.name &&
                isSceneNamedCall(call.name)
            if (selfNamed && call.letApplied) return call
            if (selfNamed && lastOwnItem(expanding)?.name === call.name) return {...call, letApplied: true}
            // console.log('Found symbol:', val);
            if (val.type === 'Ident') {
                // An alias. A call that comes from a let keeps the mark, which
                // the copy does not carry.
                const renamed = {...call, name: val.name}
                if (call.heldByLet) Object.defineProperty(renamed, 'heldByLet', { __proto__: null, value: true })
                return renamed
            }
            if (val.type === 'Call') {
                chargeLiteralRead(val)
                const mergedArgs = val.args ? copyArrayRange(val.args) : []
                // Merge positional args: call-site args override stored args by index?
                // Actually, partial application usually appends?
                // "Positional Arguments: Appended to the stored arguments." (LANGUAGE.md)
                // My previous logic was: mergedArgs[i] = call.args[i] (Override/Overlay)

                // Let's fix this to APPEND.
                const callArgs = Array.isArray(call.args) ? call.args : []
                const callArgCount = safeArrayLength(callArgs)
                for (let i = 0; i < callArgCount; i++) {
                    if (Object.hasOwn(callArgs, i)) appendOwnArrayItem(mergedArgs, callArgs[i])
                }

                let mergedKw = isPlainRecord(val.kwargs) ? {...val.kwargs} : undefined
                if (isPlainRecord(call.kwargs)) {
                    mergedKw = mergedKw || {}
                    const kwKeys = Object.keys(call.kwargs)
                    for (let i = 0; i < kwKeys.length; i++) {
                        const k = kwKeys[i]
                        if (!Object.prototype.propertyIsEnumerable.call(call.kwargs, k)) continue
                        defineOwnProp(mergedKw, k, call.kwargs[k])
                    }
                }
                const merged = {type:'Call', name: val.name, args: mergedArgs}
                if (val.namespace) merged.namespace = val.namespace
                // Keywords and positionals that meet only through this merge
                // are not a call in the mixed form: neither part is written
                // that way, so the positionals bind by index (see the binding
                // loop).
                if (mergedKw && mergedArgs.length > 0 && !isWrittenMixed(val) && !isWrittenMixed(call)) {
                    // A stored colour still supplies r/g/b when later keywords
                    // override it. Positionals added after a parameter keyword
                    // bind only their indexed slot. Meta keywords bind no slot.
                    const hasBoundKeyword = someOwnArray(Object.keys(val.kwargs || {}), key => key !== '_skip' && key !== '_id' && key !== '_seed' && key !== '_drawOp')
                    merged.positionalsByIndex = {
                        colorSplatLimit: hasBoundKeyword
                            ? val.positionalsByIndex?.colorSplatLimit ?? val.args.length
                            : mergedArgs.length
                    }
                }
                if (val.letApplied || selfNamed) merged.letApplied = true
                copyLetMarks(val, merged)
                // The let's name, so a save can write the call as written.
                Object.defineProperty(merged, 'letCallName', { __proto__: null, value: call.name })
                // The arguments written where the let is called.
                Object.defineProperty(merged, 'letCallSite', { __proto__: null, value: argumentValues(callArgs, call.kwargs) })
                // Whether the let itself skips its element, before the call's
                // own `_skip:`, so a save can tell a call that un-skips it.
                if (val.kwargs?._skip?.type === 'Boolean' && val.kwargs._skip.value === true) {
                    Object.defineProperty(merged, 'letSkips', { __proto__: null, value: true })
                }
                if (val.kwargs?._drawOp !== undefined && call.kwargs?._drawOp === undefined) {
                    Object.defineProperty(merged, 'letDrawOpFromLet', { __proto__: null, value: true })
                }
                // The let's call, applied where the let's name is called: its
                // element is written in the let (see substitute()).
                Object.defineProperty(merged, 'heldByLet', { __proto__: null, value: true })
                // Carry a source position across the rebuild, preferring the
                // call site over the binding. Without it every diagnostic about
                // a `let`-aliased call reported "line 0 col 0".
                const loc = call.loc ?? val.loc
                if (loc) merged.loc = loc
                if (sceneProgram && merged.name !== 'scene' && call.loc) {
                    WEAK_MAP_SET.call(literalSources, merged, call.loc)
                }
                if (mergedKw) merged.kwargs = mergedKw
                if (call.namespace) {
                    merged.namespace = {...call.namespace}
                } else if (val.namespace) {
                    merged.namespace = {...val.namespace}
                }
                // Only defer the merge when the bound surface still contains
                // this reference. A keyword can replace a positional surface,
                // while an override of another parameter leaves it recursive.
                if (!sceneProgram && !storedCall && expanding.length &&
                    someOwnArray(effectValuesOf(merged), value => containsCallSite(value, call))) return call
                return merged
            }
        }
        // A scene call written where no `let` of its name exists is settled
        // there: a `let` of that name declared later is not applied to it.
        if (!call.letApplied && !MAP_HAS.call(symbols, call.name) &&
            isSceneNamedCall(call.name)) {
            return {...call, letApplied: true}
        }
        return call
    }

    function firstChainCall(node) {
        if (!node || typeof node !== 'object') return null
        if (node.type === 'Call') return node
        if (node.type === 'Chain') {
            const head = node.chain && node.chain[0]
            return head && head.type === 'Call' ? head : null
        }
        return null
    }

    function getStarterInfo(node) {
        if (!node || typeof node !== 'object') return null
        if (node.type === 'Call') {
            // Build namespaced name if namespace exists
            let name = node.name
            if (typeof node.namespace?.resolved === 'string' && node.namespace.resolved && typeof node.name === 'string') {
                name = `${node.namespace.resolved}.${node.name}`
            }
            return isStarterOp(name) ? {call: node, index: 0} : null
        }
        if (node.type === 'Chain') {
            const nodeChain = ownProp(node, 'chain')
            if (!Array.isArray(nodeChain)) return null
            const chainLen = safeArrayLength(nodeChain)
            for (let i = 0; i < chainLen; i++) {
                if (!Object.hasOwn(nodeChain, i)) continue
                const entry = nodeChain[i]
                if (entry && entry.type === 'Call') {
                    let name = entry.name
                    if (typeof entry.namespace?.resolved === 'string' && entry.namespace.resolved && typeof entry.name === 'string') {
                        name = `${entry.namespace.resolved}.${entry.name}`
                    }
                    if (isStarterOp(name)) {
                        return {call: entry, index: i}
                    }
                }
            }
        }
        return null
    }

    function isStarterChain(node) {
        if (!node || node.type !== 'Chain') return false
        const starter = getStarterInfo(node)
        return !!(starter && starter.index === 0)
    }

    const reportedAutomationCycles = new Set()

    const isLegacy1x = typeof ast.shaders?.value === 'string' && /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/.test(ast.shaders.value)
    // A scene can be called directly or through a binding.
    function namesScene(node, seen = new Set()) {
        if (!node || typeof node !== 'object' || SET_HAS.call(seen, node)) return false
        SET_ADD.call(seen, node)
        if (Array.isArray(node)) {
            const len = safeArrayLength(node)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(node, i) && namesScene(node[i], seen)) return true
            }
            return false
        }
        if ((node.type === 'Call' || node.type === 'Ident') && node.name === 'scene') return true
        for (const value of ownArrayItems(Object.values(node))) {
            if (namesScene(value, seen)) return true
        }
        return false
    }
    const astNamesScene = () => {
        if (namesScene(statements) || namesScene(astPartsSnap) || namesScene(topLevelVars) || namesScene(programCameraStatements)) {
            return true
        }
        const astKeys = Object.keys(ast)
        for (let i = 0; i < astKeys.length; i++) {
            const k = astKeys[i]
            if (k === 'plans' || k === 'parts' || k === 'vars' || k === 'cameraStatements') continue
            if (!Object.prototype.propertyIsEnumerable.call(ast, k)) continue
            if (namesScene(ast[k])) return true
        }
        return false
    }
    const sceneProgram = astNamesScene()
    // A program camera needs the same declaration-time array capture as a scene.
    const resolveArrays = sceneProgram || programCameraStatements.length > 0

    // What substitute() is in: the names it is reading through their `let`
    // (innermost last), the depth of the array and object literals around the
    // node, and whether the node belongs to the scene() call being compiled.
    const expanding = []
    const expandingNames = new Set()
    const sceneBinders = new Set()
    let literalDepth = 0
    let inScene = false

    // Tag references inside an outer `let` value expanded within an active
    // iterate() scope so they cannot dynamically capture lexical binders.
    function markOuterBinders(node, blockedNames, seen = new Set()) {
        if (!node || typeof node !== 'object' || SET_HAS.call(seen, node) || SET_SIZE.call(blockedNames) === 0) return
        SET_ADD.call(seen, node)
        if (Array.isArray(node)) {
            const len = safeArrayLength(node)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(node, i)) markOuterBinders(node[i], blockedNames, seen)
            }
            return
        }
        if ((node.type === 'Member' && Array.isArray(node.path) && Object.hasOwn(node.path, 0) && SET_HAS.call(blockedNames, node.path[0])) ||
            (node.type === 'Ident' && SET_HAS.call(blockedNames, node.name))) {
            const existing = node._outerBinderNames
            const merged = existing == null ? new Set() : copySet(existing)
            copySet(blockedNames, merged)
            Object.defineProperty(node, '_outerBinderNames', { __proto__: null, value: merged, enumerable: false, configurable: true, writable: true })
        }
        for (const value of ownArrayItems(Object.values(node))) markOuterBinders(value, blockedNames, seen)
    }
    const literalReadLimit = 4096
    const literalLimitReached = Symbol('literal read limit')
    let literalReadCount = 0
    let eagerObject = null
    const storedSizes = new WeakMap()

    // Cache branch weights, but add them at every occurrence:
    // physical sharing never discounts the tree-expanded logical charge.
    // Saturation avoids counting an already over-limit value without a bound.
    function storedSize(node) {
        if (!node || typeof node !== 'object') return { size: 0, limited: false }
        const cached = WEAK_MAP_GET.call(storedSizes, node)
        if (cached) return cached
        const result = {
            size: typeof node.type === 'string' ? 1 : 0,
            limited: (node.type === 'ArrayLiteral' || node.type === 'Object') && !!node._sceneLiteralLimit
        }
        let hasChildren = false
        for (const key of ownArrayItems(Object.keys(node))) {
            if (key === 'loc') continue
            const value = node[key]
            if (!value || typeof value !== 'object') continue
            hasChildren = true
            const child = storedSize(value)
            result.size = Math.min(literalReadLimit + 1, result.size + child.size)
            result.limited ||= child.limited
        }
        // Leaf weights are cheaper to recompute than to retain in the cache.
        if (hasChildren) WEAK_MAP_SET.call(storedSizes, node, result)
        return result
    }

    function chargeLiteralRead(value) {
        if (!resolveArrays || literalDepth === 0) return
        const { size, limited } = storedSize(value)
        if (limited || size > literalReadLimit - literalReadCount) {
            // Objects outside scene() still copy their properties eagerly. Keep
            // the refusal on that object for a later scene() read instead of
            // discarding the copied values when this budget saturates.
            if (eagerObject && !inScene) {
                eagerObject.limited = true
                literalReadCount = literalReadLimit
                return
            }
            throw literalLimitReached
        }
        literalReadCount += size
    }

    function limitedLiteral(node) {
        const result = { ...node, _sceneLiteralLimit: true }
        delete result._resolvedElements
        return withLiteralSource(node, result)
    }

    // A resolved node keeps the node it was made from: an argument's surface is
    // a rebuilt chain, and a chain that reaches the let the call is saved in is
    // written in terms of the node that let holds. openArguments holds the
    // arguments whose surface chain is being processed right now.
    const argumentOrigins = new WeakMap()
    const openArguments = new Set()
    const argumentOrigin = node => WEAK_MAP_GET.call(argumentOrigins, node) ?? node

    function hasZeroDivisor(node) {
        return node.type === 'Binary' && (node.op === '/' || node.op === '%') &&
            node.left?.type === 'Number' && node.right?.type === 'Number' && node.right.value === 0
    }

    // Resolve one element of an array literal. An element substitute() cannot
    // read, such as a chain that starts with read(), stays as it is written:
    // only scene() reads the result, and it reports what it cannot use. Any
    // other failure is the program's and is thrown on.
    function resolveElement(element) {
        try {
            return substitute(element)
        } catch (error) {
            if (!(error instanceof TypeError)) throw error
            return element
        }
    }

    // The node substitute() is handed stands for what it resolves to, so a
    // result that is a new object remembers the argument it was written as.
    function substitute(node, resolving) {
        const result = substituteNode(node, resolving)
        if (result && typeof result === 'object' && result !== node) WEAK_MAP_SET.call(argumentOrigins, result, argumentOrigin(node))
        return result
    }

    function substituteNode(node, resolving = { path: [], names: new Set() }) {
        if (!node) return node
        if (literals.has(node)) return node
        if (node.type === 'Ident' && node._choiceLiteral) return node
        if (node.type === 'Call' || (typeof node.type === 'string' && Object.hasOwn(descriptorEnumFields, node.type))) markChoices(node)
        if (node.type === 'Ident' && SET_HAS.call(resolving.names, node.name)) {
            // Outside scene() nothing reads the resolved elements of an array
            // literal, and the stable language reports nothing for a name
            // there. The name stays a name.
            if (literalDepth > 0 && !inScene) return node
            const cycleStart = ownIndexOf(resolving.path, node.name)
            const cycle = copyArrayRange(resolving.path, cycleStart)
            appendOwnArrayItem(cycle, node.name)
            const cycleKey = joinOwnArray(cycle, ' -> ')
            if (!reportedAutomationCycles.has(cycleKey)) {
                reportedAutomationCycles.add(cycleKey)
                const loc = !isLegacy1x && !node.loc && literalSource(node)
                pushDiag('S001', loc ? { ...node, loc } : node, `Automation cycle detected: ${cycleKey}`)
            }
            return {type:'Number', value:0, _automationInvalid:true}
        }
        if (inScene && node.type === 'Ident' && SET_HAS.call(sceneBinders, node.name)) {
            return node
        }
        if (node.type === 'Ident' && MAP_HAS.call(symbols, node.name)) {
            // Inside a literal, a name that leads back to the `let` being read
            // stays a name: reading it again would never end.
            if (literalDepth > 0 && SET_HAS.call(expandingNames, node.name)) return node
            chargeLiteralRead(MAP_GET.call(symbols, node.name))
            const stored = clone(MAP_GET.call(symbols, node.name))
            appendOwnArrayItem(expanding, { name: node.name, stored })
            SET_ADD.call(expandingNames, node.name)
            appendOwnArrayItem(resolving.path, node.name)
            SET_ADD.call(resolving.names, node.name)
            const blockedForOuterLet = inScene && SET_SIZE.call(sceneBinders) > 0 ? copySet(sceneBinders) : null
            let result
            try {
                result = substitute(stored, resolving)
            } finally {
                popOwnItem(resolving.path)
                SET_DELETE.call(resolving.names, node.name)
                popOwnItem(expanding)
                SET_DELETE.call(expandingNames, node.name)
            }
            if (result && typeof result === 'object') {
                result._varRef = node.name
                if (resolveArrays) WEAK_MAP_SET.call(sceneBindings, result, MAP_GET.call(symbols, node.name))
                if (inScene && Object.hasOwn(node, 'commentsBefore')) carrySourceInfo(node, result)
                if (blockedForOuterLet) markOuterBinders(result, blockedForOuterLet)
                if (resolveArrays && literalSource(node)) WEAK_MAP_SET.call(literalSources, result, literalSource(node))
            }
            return result
        }
        if (node.type === 'Random') {
            const isChoicesCall = node.fn === 'choices' && !symbols.has('choices')
            const mapped = {
                ...node,
                args: isChoicesCall
                    ? copyArrayRange(node.args)
                    : mapOwnArray(node.args, a => substitute(a, resolving))
            }
            // The call as written in the source, for pinning. Not enumerable.
            Object.defineProperty(mapped, '_origin', { __proto__: null, value: node._origin || node })
            if (node.kwargs) {
                mapped.kwargs = {}
                for (const { 0: k, 1: v } of ownArrayItems(Object.entries(node.kwargs))) defineOwnProp(mapped.kwargs, k, substitute(v, resolving))
            }
            return withLiteralSource(node, mapped)
        }
        if (node.type === 'Binary') {
            // Keep the written expression in the parser. At substitution a
            // zero divisor must follow the parameter's invalid-number path,
            // including its default and the reference to a let, if any.
            if (hasZeroDivisor(node)) {
                // Inline diagnostics name the non-finite result. A saved
                // binding still passes through the normal clone on read.
                const value = node.op === '/' ? node.left.value / node.right.value : node.left.value % node.right.value
                const folded = withLiteralSource(node, {type: 'Number', value, loc: node.loc})
                if (node.op === '%') {
                    Object.defineProperty(folded, '_sourceExpr', { __proto__: null, value: node, enumerable: false, configurable: true, writable: true })
                }
                return folded
            }
            return withLiteralSource(node, {...node, left: substitute(node.left, resolving), right: substitute(node.right, resolving)})
        }
        if (node.type === 'Unary') {
            return withLiteralSource(node, {...node, arg: substitute(node.arg, resolving)})
        }
        if (typeof node.type === 'string' && Object.hasOwn(AUTOMATION_FIELDS, node.type)) {
            const mapped = {...node}
            for (const field of ownArrayItems(AUTOMATION_FIELDS[node.type])) {
                if (node[field] !== undefined) {
                    mapped[field] = substitute(node[field], resolving)
                }
            }
            return withLiteralSource(node, mapped)
        }
        function substituteCallNode(call, resolving) {
            let kw
            let mappedArgs
            if (inScene && call.name === 'iterate') {
                let binderName = null
                if (call.kwargs) {
                    kw = {}
                    const entries = Object.entries(call.kwargs)
                    if (entries.length > 0) binderName = entries[0][0]
                    for (const { 0: k, 1: v } of ownArrayItems(entries)) defineOwnProp(kw, k, substitute(v, resolving))
                }
                const alreadyBound = binderName !== null && sceneBinders.has(binderName)
                if (binderName !== null && !alreadyBound) SET_ADD.call(sceneBinders, binderName)
                try {
                    mappedArgs = mapOwnArray(call.args, a => substitute(a, resolving))
                } finally {
                    if (binderName !== null && !alreadyBound) SET_DELETE.call(sceneBinders, binderName)
                }
            } else {
                mappedArgs = mapOwnArray(call.args, a => substitute(a, resolving))
                if (call.kwargs) {
                    kw = {}
                    for (const { 0: k, 1: v } of ownArrayItems(Object.entries(call.kwargs))) defineOwnProp(kw, k, substitute(v, resolving))
                }
            }
            const mappedCall = { type: 'Call', name: call.name, args: mappedArgs }
            // Carry the source location across the rebuild. Scene nodes are
            // handed to the scene compiler as raw AST, and it reports errors
            // from `loc`; without this every scene error says line 0 col 0.
            if (call.loc) mappedCall.loc = call.loc
            if (call.namespace) mappedCall.namespace = call.namespace
            if (call.positionalsByIndex) mappedCall.positionalsByIndex = call.positionalsByIndex
            if (call.letApplied) mappedCall.letApplied = true
            if (call._varRef) mappedCall._varRef = call._varRef
            copyLetMarks(call, mappedCall)
            // A call that comes from a let: its element is written in the
            // let. Not enumerable, so the compiled output is unchanged. The
            // mark stays when the call is substituted again, as an argument
            // value is.
            if (resolving.path.length > 0 || call.heldByLet) Object.defineProperty(mappedCall, 'heldByLet', { __proto__: null, value: true })
            if (kw) mappedCall.kwargs = kw
            const resolvedCall = (inScene && SET_HAS.call(sceneBinders, call.name))
                ? mappedCall
                : resolveCall(mappedCall, lastOwnItem(expanding)?.stored === call)
            return withLiteralSource(call, resolvedCall)
        }
        if (node.type === 'Chain') {
            const mapped = mapOwnArray(node.chain, c => {
                if (c.type !== 'Call') return substitute(c, resolving)
                markChoices(c)
                const link = substituteCallNode(c, resolving)
                // Inside scene(), a comment before a link of a chain stays with
                // the link for the scene emitter. Not enumerable, so the
                // compiled output is unchanged.
                if (inScene && c.leadingComments?.length && link && typeof link === 'object' &&
                    !Object.prototype.hasOwnProperty.call(link, 'leadingComments')) {
                    Object.defineProperty(link, 'leadingComments', { __proto__: null, value: c.leadingComments, enumerable: false, configurable: true, writable: true })
                }
                return link
            })
            return withLiteralSource(node, {type:'Chain', chain:mapped})
        }
        if (node.type === 'Call') {
            return substituteCallNode(node, resolving)
        }
        // A name inside an array literal resolves only inside scene(). In
        // every other call the elements stay as written, the stable
        // behaviour: an element that is a name is not a number there. In a
        // program that names
        // scene() the literal carries its resolved elements beside the
        // written ones, and scene() takes them
        // (see useResolvedElements). They are resolved again each time the
        // literal is substituted, so a name takes the value it has at the
        // literal's `let`, or at the first later use where it has one.
        if (node.type === 'ArrayLiteral' || node.type === 'Object') {
            if (node.type === 'ArrayLiteral' && !resolveArrays) return node
            const eagerObjectRead = node.type === 'Object' && !inScene && (literalDepth === 0 || eagerObject)
            if (node._sceneLiteralLimit && !eagerObjectRead) {
                if (literalDepth > 0 && resolveArrays) {
                    if (eagerObject && !inScene) eagerObject.limited = true
                    else throw literalLimitReached
                }
                return node
            }
            const outermost = literalDepth === 0
            if (outermost) literalReadCount = 0
            const previousEagerObject = eagerObject
            if (outermost && node.type === 'Object' && !inScene) eagerObject = { limited: false }
            // The marker refuses scene consumption; it does not cache an
            // Object's properties against later eager substitutions.
            if (node._sceneLiteralLimit && eagerObjectRead) {
                eagerObject.limited = true
                literalReadCount = literalReadLimit
            }
            literalDepth++
            try {
                if (node.type === 'ArrayLiteral') {
                    const enclosingEagerObject = eagerObject && !inScene ? eagerObject : null
                    if (enclosingEagerObject?.limited) return limitedLiteral(node)
                    // Bound the array's private scene resolution while the
                    // enclosing non-scene object keeps copying its properties.
                    if (enclosingEagerObject) eagerObject = null
                    try {
                        return withLiteralSource(node, {
                            ...node,
                            _resolvedElements: mapOwnArray(node._resolvedElements ?? node.elements, resolveElement)
                        })
                    } catch (error) {
                        if (error !== literalLimitReached || !enclosingEagerObject) throw error
                        enclosingEagerObject.limited = true
                        literalReadCount = literalReadLimit
                        return limitedLiteral(node)
                    }
                }
                const properties = {}
                for (const { 0: key, 1: value } of ownArrayItems(Object.entries(node.properties || {}))) {
                    defineOwnProp(properties, key, substitute(value))
                }
                return withLiteralSource(node, {
                    ...node,
                    properties,
                    ...(outermost && eagerObject?.limited ? { _sceneLiteralLimit: true } : {})
                })
            } catch (error) {
                if (error !== literalLimitReached || !outermost) throw error
                return limitedLiteral(node)
            } finally {
                literalDepth--
                eagerObject = previousEagerObject
            }
        }
        // The three animation descriptors carry their arguments as named
        // fields rather than in `args`, so a generic walk misses them and the
        // binding never resolves. Rebuilding only Oscillator left the other two
        // behind: the 2D path's resolveMidiParam/resolveAudioParam see an Ident,
        // return undefined and fall back to the parameter's DEFAULT, so
        // `let ch = 5; midi(channel: ch)` silently played channel 1; inside a
        // scene() the same node reaches the scene compiler and throws.
        if (node.type === 'Oscillator') {
            return withLiteralSource(node, {
                ...node,
                oscType: substitute(node.oscType),
                min: substitute(node.min),
                max: substitute(node.max),
                speed: substitute(node.speed),
                offset: substitute(node.offset),
                seed: substitute(node.seed)
            })
        }
        if (node.type === 'Midi') {
            return withLiteralSource(node, {
                ...node,
                channel: substitute(node.channel),
                mode: substitute(node.mode),
                min: substitute(node.min),
                max: substitute(node.max),
                sensitivity: substitute(node.sensitivity),
                name: substitute(node.name),
                id: substitute(node.id)
            })
        }
        if (node.type === 'Audio') {
            return withLiteralSource(node, {
                ...node,
                band: substitute(node.band),
                min: substitute(node.min),
                max: substitute(node.max)
            })
        }
        if (node.type === 'Read') {
            return withLiteralSource(node, {
                ...node,
                surface: substitute(node.surface),
                ...(node._skip && typeof node._skip === 'object' ? { _skip: substitute(node._skip) } : {})
            })
        }
        if (node.type === 'Read3D') {
            return withLiteralSource(node, {
                ...node,
                tex3d: substitute(node.tex3d),
                geo: node.geo ? substitute(node.geo) : null,
                ...(node._skip && typeof node._skip === 'object' ? { _skip: substitute(node._skip) } : {})
            })
        }
        return node
    }

    // Give scene() the resolved elements of every array literal in its
    // arguments. They are bound where each literal was written, so a `let`
    // that holds a literal keeps the values its names had at that `let`.
    function useResolvedElements(node, source) {
        if (!node || typeof node !== 'object') return node
        source ??= WEAK_MAP_GET.call(literalSources, node)
        if (Array.isArray(node)) return carrySourceInfo(node, mapOwnArray(node, value => useResolvedElements(value, source)))
        const mapped = {}
        for (const key of ownArrayItems(Object.keys(node))) {
            if (node.type === 'ArrayLiteral' && key === '_resolvedElements') continue
            if (inScene && key === '_varRef') {
                const binding = WEAK_MAP_GET.call(sceneBindings, node)
                if (binding && binding !== MAP_GET.call(symbols, node[key])) continue
            }
            const value = node.type === 'ArrayLiteral' && key === 'elements'
                ? node._resolvedElements ?? node.elements : node[key]
            defineOwnProp(mapped, key, useResolvedElements(value, source))
        }
        if ((node.type === 'ArrayLiteral' || node.type === 'Object') && node._sceneLiteralLimit) {
            mapped._sceneLiteralLimit = source ?? node.loc ?? {}
        }
        return carrySourceInfo(node, mapped)
    }

    // Remove the marks this function leaves on call and array literal nodes
    // while it compiles. They are its own, and no compiled plan carries one:
    // outside scene() an array literal keeps only its elements as written.
    function dropMarks(node, seen = new Set()) {
        if (!node || typeof node !== 'object' || SET_HAS.call(seen, node)) return
        SET_ADD.call(seen, node)
        if (Array.isArray(node)) {
            const len = safeArrayLength(node)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(node, i)) dropMarks(node[i], seen)
            }
            return
        }
        if (node.type === 'Call') {
            delete node.positionalsByIndex
            delete node.letApplied
            for (const mark of ownArrayItems(LET_MARKS)) delete node[mark]
        }
        if (node.type === 'ArrayLiteral') delete node._resolvedElements
        if ((node.type === 'ArrayLiteral' || node.type === 'Object') && node._sceneLiteralLimit === true) delete node._sceneLiteralLimit
        delete node._letIdOrigin
        for (const value of ownArrayItems(Object.values(node))) dropMarks(value, seen)
    }

    // The op a call names, as the compiler resolves it, or null.
    function opNameOf(call) {
        const candidates = []
        if (call.namespace?.resolved) appendOwnArrayItem(candidates, `${call.namespace.resolved}.${call.name}`)
        const searchOrder = (call.namespace || { searchOrder: programSearchOrder }).searchOrder
        if (Array.isArray(searchOrder)) for (const ns of ownArrayItems(searchOrder)) appendOwnArrayItem(candidates, `${ns}.${call.name}`)
        return findOwnItem(candidates, name => ops[name]) ?? null
    }
    // Bind a call's arguments to its op's parameters, as the compiler does:
    // each parameter's keyword or positional node, unsubstituted, or the
    // component of a positional hex colour that splats over r, g and b.
    function bindArguments(call, specArgs, kw) {
        // Positional arguments are consumed in source order against the
        // slots a keyword has not already filled. `call.args` holds only
        // the positionals (the parser routes keywords into `kw`), so it
        // must be walked with its own cursor rather than indexed by slot
        // — otherwise the first keyword shifts every later positional
        // and the trailing one falls off the end.
        const positionals = Array.isArray(call.args) ? call.args : []
        const posCount = safeArrayLength(positionals)
        const specCount = safeArrayLength(specArgs)
        let posCursor = 0
        // A call not written in the mixed form binds each positional
        // to the slot at its own index instead: a call with no
        // keyword, or one whose keywords and positionals met through
        // a `let`. There a positional whose slot a keyword holds binds
        // to nothing.
        const byIndex = !kw || !!call.positionalsByIndex
        const colorSplatLimit = call.positionalsByIndex?.colorSplatLimit ?? Infinity
        // Members a positional hex colour has claimed but not yet
        // reached, by parameter name.
        let splatValues = null
        let splatSource
        const bound = []
        for (let i = 0; i < specCount; i++) {
            if (!Object.hasOwn(specArgs, i)) continue
            const def = specArgs[i]
            if (byIndex) posCursor = i
            const fromKeyword = Boolean(kw && Object.hasOwn(kw, def.name) && kw[def.name] !== undefined)
            // A single positional hex colour claims a whole r/g/b
            // triple, and a keyword overrides its own member of it.
            // Detected at the 'r' slot whether or not a keyword has
            // filled that slot: gating the detection on `!fromKeyword`
            // stood the splat down for `tint(#804020, r: 0.25)`, so the
            // Color fell into the 'g' float slot, defaulted g AND b and
            // reported a bogus S002 about 'g'.
            //
            // In a call bound by index the colour stands in the places
            // of r, g and b, so the next slot takes the fourth
            // positional.
            if (posCursor < colorSplatLimit && def.type !== 'color' && def.name === 'r' &&
                i + 2 < specCount && Object.hasOwn(specArgs, i + 1) && Object.hasOwn(specArgs, i + 2) &&
                specArgs[i + 1]?.name === 'g' && specArgs[i + 2]?.name === 'b') {
                const source = Object.hasOwn(positionals, posCursor) ? positionals[posCursor] : undefined
                const positional = substitute(source)
                if (positional && positional.type === 'Color') {
                    splatSource = source
                    posCursor++
                    const rgb = positional.value
                    splatValues = Object.assign(Object.create(null), {
                        [def.name]: Object.hasOwn(rgb, 0) ? rgb[0] : undefined,
                        [specArgs[i + 1].name]: Object.hasOwn(rgb, 1) ? rgb[1] : undefined,
                        [specArgs[i + 2].name]: Object.hasOwn(rgb, 2) ? rgb[2] : undefined
                    })
                }
            }
            // A splatted colour supplies this slot: take the component
            // rather than consuming a positional for it.
            if (!fromKeyword && splatValues && Object.hasOwn(splatValues, def.name) && splatValues[def.name] !== undefined) {
                appendOwnArrayItem(bound, { def, splat: splatValues[def.name], node: splatSource })
                continue
            }
            let node
            if (fromKeyword) {
                node = kw[def.name]
            } else if (posCursor < posCount) {
                node = Object.hasOwn(positionals, posCursor) ? positionals[posCursor] : undefined
                posCursor++
            }
            appendOwnArrayItem(bound, { def, node })
        }
        // How many positionals the parameters took, for the check of extra
        // positionals.
        bound.consumed = byIndex ? specCount : posCursor
        return bound
    }
    // The values of a call that the compiler builds as elements of their
    // own: effects and chains bound to the call's surface parameters.
    function effectValuesOf(call) {
        const opName = opNameOf(call)
        const specArgs = opName ? ops[opName].args || [] : []
        const kw = call.kwargs ? {...call.kwargs} : null
        if (kw && opName) resolveParamAliases(opName, kw)
        const bindings = bindArguments(call, specArgs, kw)
        const values = []
        for (const { def, node } of ownArrayItems(bindings)) {
            if (def.type === 'surface' && isEffectValue(node)) appendOwnArrayItem(values, node)
        }
        return values
    }
    function isEffectValue(value) {
        if (!value || (value.type !== 'Chain' && value.type !== 'Call')) return false
        if (callToSurface(value)) return false
        const head = value.type === 'Chain' ? value.chain[0] : value
        return !!(head && head.type === 'Call' && head.name)
    }
    // Whether a value is written in a let.
    function writtenInLet(value) {
        const head = value?.type === 'Chain' ? value.chain[0] : value
        return !!(head && (head.heldByLet || letCallPositions.has(sourcePosition(head.loc))))
    }
    const chainCalls = node => filterOwnArray((node.type === 'Chain' ? node.chain : [node]), c => c && c.type === 'Call' && c.name)
    // Count and mark the elements written in a let, in source order, on its
    // substituted expression: the calls of its chain, keyed by the let, and
    // the effects passed as values to them, at any depth. An element that
    // already carries a mark comes from another let, where it was counted.
    // The marks survive `clone()`, so every use of the let carries them.
    // Each element of the chain is then named within the let, as a body
    // names its elements: an `_id:` written in the let, unless an earlier
    // element of the let took it, else its occurrence name, with `'` added
    // while that name is taken.
    // A call of another let's name written in this let is this let's
    // element, counted at the other let.
    function isSplitContinuationOf(c, splitOrigins) {
        const op = opNameOf(c)
        if (!op) return false
        const origin = validDrawOrigin(c, op)
        return origin !== null &&
            !isMergeOrRenameOrigin(origin, op, migrationEntries) &&
            isValidSplitOrigin(origin, op, migrationEntries) &&
            splitOrigins.has(origin)
    }
    function recordMergeOrigin(c, splitOrigins) {
        const op = opNameOf(c)
        if (!op) return
        const origin = validDrawOrigin(c, op)
        if (origin !== null && isMergeOrRenameOrigin(origin, op, migrationEntries)) {
            splitOrigins.add(origin)
        }
    }
    function markLetElements(node, marks) {
        const own = []
        const letSplitOrigins = new Set()
        for (const c of ownArrayItems(chainCalls(node))) {
            if (c._letKey === undefined) {
                if (isSplitContinuationOf(c, letSplitOrigins)) {
                    Object.assign(c, marks)
                } else {
                    Object.assign(c, marks, { _letOccurrence: nextOccurrence(occurrenceOf(c)) })
                    appendOwnArrayItem(own, c)
                    recordMergeOrigin(c, letSplitOrigins)
                }
            } else if (c.letCallName) {
                Object.assign(c, marks, { _letName: undefined })
                appendOwnArrayItem(own, c)
                recordMergeOrigin(c, letSplitOrigins)
            }
            for (const value of ownArrayItems(effectValuesOf(c))) markLetValue(value)
        }
        nameLetElements(own, marks)
    }
    // Name the elements of a let's chain, or of a use argument that replaces
    // the let, and record the names under the let's key.
    function nameLetElements(own, marks) {
        const names = new Set()
        for (const c of ownArrayItems(own)) {
            const id = c.kwargs?._id
            if (id?.type === 'String' && id._varRef === undefined && ELEMENT_ID.test(id.value) && !SET_HAS.call(names, id.value)) {
                c._letName = id.value
                SET_ADD.call(names, id.value)
            }
        }
        for (const c of ownArrayItems(own)) {
            if (c._letName !== undefined) continue
            let name = c._letOccurrence
            while (names.has(name)) name += "'"
            if (name !== c._letOccurrence) {
                reportLetName(c, name, `'${c._letOccurrence}' is another element's _id: in this let, so this element draws as '${name}'`)
            }
            c._letName = name
            names.add(name)
        }
        MAP_SET.call(letNames, joinKey(marks._letScope, marks._letKey), names)
    }
    // Report S014 for a let's name once for each place, however many part
    // instances compile it.
    const reportedLetNames = new Set()
    function reportLetName(at, name, message) {
        if (at?.loc) {
            const report = `${sourcePosition(at.loc)}|${name}`
            if (reportedLetNames.has(report)) return
            reportedLetNames.add(report)
        }
        pushDiag('S014', at, message)
    }
    function markLetValue(node) {
        const letSplitOrigins = new Set()
        for (const c of ownArrayItems(chainCalls(node))) {
            if (!c._letCounted && c._letKey === undefined) {
                c._letCounted = true
                if (!isSplitContinuationOf(c, letSplitOrigins)) {
                    nextOccurrence(occurrenceOf(c))
                    recordMergeOrigin(c, letSplitOrigins)
                }
            }
            for (const value of ownArrayItems(effectValuesOf(c))) markLetValue(value)
        }
    }
    const LET_MARKS = ['_letKey', '_letScope', '_letBody', '_letOccurrence', '_letName', '_letCounted']
    // The names each let gives its elements, by the let's key.
    const letNames = new Map()
    function copyLetMarks(from, to) {
        for (const mark of ownArrayItems(LET_MARKS)) if (from[mark] !== undefined) to[mark] = from[mark]
    }

    // A let's key segment: `let:<name>`, and `#<k>` from its second
    // declaration in one scope. Lets that hold effects and lets that hold
    // random values are counted apart, so neither moves the other's keys.
    // The key of each let that holds effects, by its declaration.
    const letKeys = new Map()
    function letKeyOf(v, kind) {
        const scopeKey = `${joinOwnArray(keyScope, '/')}|${v.name}|${kind}`
        const k = (MAP_GET.call(letDeclarations, scopeKey) || 0) + 1
        MAP_SET.call(letDeclarations, scopeKey, k)
        return k === 1 ? `let:${v.name}` : `let:${v.name}#${k}`
    }

    function declareVar(v) {
        if (sceneProgram && v.name === 'time') {
            pushDiag('S001', v, "Scene phase 'time' cannot be assigned")
            return
        }
        MAP_DELETE.call(letKeys, v)
        recordLetCalls(v.expr)
        const outerScope = copyMap(symbolLets)
        let nextLetBinding = null
        const resolving = MAP_HAS.call(symbols, v.name)
            ? { path: [], names: new Set() }
            : { path: [v.name], names: buildSet([v.name]) }
        let expr = substitute(clone(v.expr), resolving)
        if (expr && (expr.type === 'Chain' || expr.type === 'Call') && !(expr.type === 'Call' && /^vec[234]$/.test(expr.name))) {
            if (callsHaveRandom(expr)) {
                pushDiag('S013', v, `Random calls in an effect held by a let are not supported yet: '${v.name}'`)
            }
            // The elements written in a let are counted here, once, and not
            // where the let is used. They draw under the let's key.
            // The key carries the scope the let is written in, so every use
            // of the let in its body draws alike, wherever it is.
            const marks = { _letKey: letKeyOf(v, 'effect'), _letScope: joinOwnArray(keyScope, '/'), _letBody: partScope() }
            MAP_SET.call(letKeys, v, marks)
            markLetElements(expr, marks)
        } else if (containsRandom(expr)) {
            const resolved = resolveRandomAt(expr, letKeyOf(v, 'value'))
            if (resolved === undefined) return
            // The substituted source, with each call's draw, for pinning.
            letSources.set(v, expr)
            nextLetBinding = {
                decl: v,
                written: v.expr,
                drawn: expr,
                useKey: partUseIds.length ? joinOwnArray(partUseIds, '/') : null,
                scope: outerScope
            }
            expr = resolved
        } else if (v.expr?.type === 'Ident' && outerScope.has(v.expr.name)) {
            nextLetBinding = outerScope.get(v.expr.name)
        }
        markLetIds(expr)
        if (expr == null || (expr.type === 'Ident' && !expr._choiceLiteral && (expr.name === 'null' || expr.name === 'undefined'))) {
            pushDiag('S004', v)
            return
        }
        if (expr.type === 'Ident' && !expr._choiceLiteral && !symbols.has(expr.name) && !stateValues.has(expr.name) && !ops[expr.name] && !canResolveOpName(expr.name)) {
            pushDiag('S003', expr)
            return
        }
        if (expr.type === 'Chain' && expr.chain.length === 1) {
            symbols.set(v.name, expr.chain[0])
        } else if (expr.type === 'Member') {
            const resolved = resolveEnum(expr.path)
            if (typeof resolved === 'number') {
                symbols.set(v.name, {type:'Number', value: resolved})
            } else if (resolved !== undefined) {
                symbols.set(v.name, resolved)
            } else {
                symbols.set(v.name, expr)
            }
        } else {
            MAP_SET.call(symbols, v.name, expr)
        }
        // Keep the exact declaration used by a return across shadowing and
        // rebindings. Array elements stay as written outside scene(), so
        // remember scalar inputs here without evaluating the array.
        if (expr.type === 'Number' || expr.type === 'Boolean' || expr.type === 'String' || expr.type === 'Color'
            || expr.type === 'Object' || expr.type === 'ArrayLiteral') {
            WEAK_MAP_SET.call(returnDeclarations, expr, v)
            if (v.expr?.type === 'Ident' && v.expr.name !== v.name) {
                const name = v.expr.name
                const dependency = WEAK_MAP_GET.call(returnDeclarations, MAP_GET.call(symbols, name))
                if (dependency?.expr?.type === expr.type) {
                    const inputs = new Map()
                    MAP_SET.call(inputs, name, dependency)
                    WEAK_MAP_SET.call(returnBindings, expr, { declaration: v, inputs })
                }
            }
        } else if (expr.type === 'Call') {
            const count = safeArrayLength(ownProp(expr, 'args'))
            const supported = !ownProp(expr, 'kwargs') && (isReturnColorCall(expr, count)
                || isReturnVectorCall(expr, count) || isNumericReturnSignal(expr, count, SIGNAL_PARAMETERS, MATH_ARITY))
            const hasLiteralNumbers = (list, forbidRef) => {
                if (safeArrayLength(list) !== count) return false
                for (let i = 0; i < count; i++) {
                    if (!Object.hasOwn(list, i)) return false
                    const arg = list[i]
                    if (arg?.type !== 'Number' || !Number.isFinite(arg.value) || (forbidRef && ownProp(arg, '_varRef'))) return false
                }
                return true
            }
            if (supported && v.expr?.type === 'Call' && !ownProp(v.expr, 'kwargs') && v.expr.name === expr.name
                && hasLiteralNumbers(ownProp(v.expr, 'args'), false) && hasLiteralNumbers(ownProp(expr, 'args'), true)) {
                WEAK_MAP_SET.call(literalCallDeclarations, expr, v)
            } else if (supported && v.expr?.type === 'Ident' && v.expr.name !== v.name) {
                const name = v.expr.name
                const dependency = WEAK_MAP_GET.call(literalCallDeclarations, MAP_GET.call(symbols, name))
                if (dependency?.expr?.type === 'Call' && dependency.expr.name === expr.name) {
                    const inputs = new Map()
                    MAP_SET.call(inputs, name, dependency)
                    WEAK_MAP_SET.call(returnBindings, expr, { declaration: v, inputs })
                }
            }
        }
        const arrayInput = expr.type === 'ArrayLiteral' && someOwnArray(expr.elements, item => item?.type === 'Ident')
        if (expr.type === v.expr?.type && (expr.type === 'Call' || expr.type === 'Object' || arrayInput)) {
            const inputs = new Map()
            const binding = { declaration: v, inputs }
            const children = arrayInput ? v.expr.elements : expr.type === 'Call' ? v.expr.args : OBJECT_VALUES(v.expr.properties ?? {})
            const recordInput = (child, allowSignal = true, namedComponent = false) => {
                if (child?.type !== 'Ident') return
                const scalar = MAP_GET.call(symbols, child.name)
                const dependency = WEAK_MAP_GET.call(returnDeclarations, scalar)
                if (dependency && scalar.type !== 'ArrayLiteral' && scalar.type !== 'Object') MAP_SET.call(inputs, child.name, dependency)
                else if (allowSignal && expr.type === 'Call' && scalar?.type === 'Call'
                    && isNumericReturnSignal(scalar, safeArrayLength(scalar.args), SIGNAL_PARAMETERS, MATH_ARITY)) {
                    const literal = WEAK_MAP_GET.call(literalCallDeclarations, scalar)
                    const signal = literal ? { declaration: literal } : WEAK_MAP_GET.call(returnBindings, scalar)
                    const amount = childItems.length === 3 && !v.expr.kwargs
                        && ((expr.name === 'map' && child === childItems[0] && (childItems[1]?.type === 'Ident' || childItems[2]?.type === 'Ident'))
                            || (expr.name === 'colorMix' && child === childItems[2] && (childItems[0]?.type === 'Ident' || childItems[1]?.type === 'Ident')))
                    const component = !v.expr.kwargs && ((expr.name === 'vec2' && childItems.length === 2)
                        || (expr.name === 'rgb' && childItems.length === 3)) && someOwnArray(childItems, item => item === child)
                    if (signal && (!signal.signals || amount || component || namedComponent) && signal.declaration.expr.type === 'Call') {
                        MAP_SET.call(binding.signals ??= new Map(), child.name, signal)
                    }
                }
            }
            const childItems = snapshotOwnArray(children)
            let hasInlineSignal = false
            for (let i = 0; i < childItems.length; i++) {
                const child = childItems[i]
                if (expr.type === 'Call' && child?.type === 'Ident' && childItems.length === 3 && !v.expr.kwargs
                    && ((expr.name === 'map' && i > 0) || (expr.name === 'colorMix' && i < 2))) {
                    const amount = childItems[expr.name === 'map' ? 0 : 2]
                    const resolved = MAP_GET.call(symbols, child.name)
                    const literal = WEAK_MAP_GET.call(literalCallDeclarations, resolved)
                    const target = literal ? { declaration: literal } : WEAK_MAP_GET.call(returnBindings, resolved)
                    const written = target?.declaration.expr
                    const inlineArg = arg => arg?.type === 'Call' && !arg.kwargs
                        && isNumericReturnSignal(arg, safeArrayLength(arg.args), SIGNAL_PARAMETERS, MATH_ARITY)
                        && !someOwnArray(arg.args, item => item?.type !== 'Number' && item?.type !== 'Ident')
                    const namedAmount = amount?.type === 'Ident' && MAP_GET.call(symbols, amount.name)
                    const opposite = childItems[expr.name === 'map' ? 3 - i : 1 - i]
                    const signalAmount = inlineArg(namedAmount) || inlineArg(amount)
                        || inlineArg(WEAK_MAP_GET.call(returnBindings, namedAmount)?.declaration.expr)
                    const inlineSibling = opposite?.type === 'Call' && opposite.name === (expr.name === 'map' ? 'vec2' : 'rgb')
                        && !opposite.kwargs
                    const wholeSibling = inlineSibling || opposite?.type === 'Ident'
                    const scalarInputs = signalAmount
                        && written?.type === 'Call' && !target.signals && !someOwnArray(written.args, inlineArg)
                    if ((amount?.type === 'Number' || namedAmount?.type === 'Number'
                        || (literal && (amount?.type === 'Ident' || inlineArg(amount))) || scalarInputs || (signalAmount && wholeSibling))
                        && written?.type === 'Call' && written.name === (expr.name === 'map' ? 'vec2' : 'rgb')
                        && !someOwnArray(written.args, arg => arg?.type !== 'Number' && arg?.type !== 'Ident' && !inlineArg(arg))
                        && (wholeSibling || !target.signals || (!someOwnArray(written.args, inlineArg) && filterOwnArray(written.args, arg => arg?.type === 'Ident').length === 1))) {
                        MAP_SET.call(binding.wholeCalls ??= new Map(), child.name, target)
                    }
                }
                const mapRange = expr.type === 'Call' && expr.name === 'map' && i > 0
                    && child?.type === 'Call' && child.name === 'vec2' && !child.kwargs
                const mixRgb = expr.type === 'Call' && expr.name === 'colorMix' && i < 2
                    && child?.type === 'Call' && child.name === 'rgb' && !child.kwargs
                if (mapRange || mixRgb) {
                    const inputAmount = childItems[mapRange ? 0 : 2]
                    const amount = inputAmount?.type === 'Ident' ? MAP_GET.call(symbols, inputAmount.name) : inputAmount
                    const opposite = childItems[mapRange ? 3 - i : 1 - i]
                    const inlinePair = childItems.length === 3 && !v.expr.kwargs
                        && opposite?.type === 'Call' && opposite.name === child.name && !opposite.kwargs
                    const numericAmount = amount?.type === 'Number'
                    const amountCall = amount?.type === 'Call'
                        && isNumericReturnSignal(amount, safeArrayLength(amount.args), SIGNAL_PARAMETERS, MATH_ARITY)
                    const signalAmount = amountCall
                        && !someOwnArray(amount.args, item => item?.type !== 'Number'
                            && !(item?.type === 'Ident' && MAP_GET.call(symbols, item.name)?.type === 'Number'))
                    const scalarFed = signalAmount && inputAmount === amount && someOwnArray(amount.args, item => item?.type === 'Ident')
                    const range = mapRange && (numericAmount || scalarFed) && childItems.length === 3 && !v.expr.kwargs
                        && opposite?.type === 'Ident' && MAP_GET.call(symbols, opposite.name)
                    const numericRange = range?.name === 'vec2' && !range.kwargs && safeArrayLength(range.args) === 2
                        && !someOwnArray(range.args, arg => arg?.type !== 'Number')
                        && (numericAmount ? someOwnArray(range.args, arg => !ownProp(arg, '_varRef'))
                            : !someOwnArray(range.args, arg => ownProp(arg, '_varRef') !== undefined))
                    const dependentRange = numericAmount && range?.name === 'vec2' && !range.kwargs && safeArrayLength(range.args) === 2
                        && someOwnArray(range.args, arg => arg?.type === 'Call' && someOwnArray(arg.args, input => input?.type === 'Call'))
                    const allowComponent = (inlinePair && (numericAmount || signalAmount)) || numericRange || dependentRange
                    const allowNamed = allowComponent || (inlinePair && amountCall && inputAmount === amount)
                    for (const bound of ownArrayItems(child.args)) {
                        if (bound?.type === 'Call'
                            && isNumericReturnSignal(bound, safeArrayLength(bound.args), SIGNAL_PARAMETERS, MATH_ARITY)) {
                            const allowInput = allowComponent && !bound.kwargs
                            for (const input of ownArrayItems(bound.args)) recordInput(input, allowInput)
                        } else recordInput(bound, true, allowNamed)
                    }
                } else if (expr.type === 'Call' && expr.name !== 'map' && expr.name !== 'colorMix' && child?.type === 'Call'
                    && isNestedReturnSignal(expr, childItems.length, child, safeArrayLength(child.args), SIGNAL_PARAMETERS, MATH_ARITY)) {
                    if ((expr.name === 'vec2' || expr.name === 'rgb') && !v.expr.kwargs && !child.kwargs
                        && !someOwnArray(child.args, arg => arg?.type !== 'Number')) hasInlineSignal = true
                    const signalComponent = (expr.name === 'vec2' || expr.name === 'rgb') && !v.expr.kwargs
                    for (const bound of ownArrayItems(child.args)) recordInput(bound, signalComponent)
                } else {
                    const allowSignal = expr.type === 'Call'
                        && ((expr.name !== 'map' && expr.name !== 'colorMix')
                            || (expr.name === 'map' && i === 0)
                            || (expr.name === 'colorMix' && i === 2))
                    if (allowSignal && (expr.name === 'map' || expr.name === 'colorMix') && child?.type === 'Call'
                        && isNumericReturnSignal(child, safeArrayLength(child.args), SIGNAL_PARAMETERS, MATH_ARITY)) {
                        const supportedOperands = childItems.length === 3 && !v.expr.kwargs && !child.kwargs
                            && !someOwnArray(childItems, item => item !== child && item?.type !== 'Ident'
                                && !(item?.type === 'Call' && item.name === (expr.name === 'map' ? 'vec2' : 'rgb')
                                    && !item.kwargs && safeArrayLength(item.args) === (expr.name === 'map' ? 2 : 3)))
                        for (const arg of ownArrayItems(child.args)) recordInput(arg, supportedOperands)
                    } else recordInput(child, allowSignal)
                }
            }
            if (arrayInput) {
                binding.elements = mapOwnArray(expr.elements, item => {
                    if (item?.type !== 'Ident' || item.name === v.name) return item
                    const scalar = MAP_GET.call(symbols, item.name)
                    return scalar?.type === 'Number' && Number.isFinite(scalar.value)
                        ? { type: 'Number', value: scalar.value, _varRef: item.name } : item
                })
            }
            if (inputs.size || binding.signals || binding.wholeCalls || hasInlineSignal) WEAK_MAP_SET.call(returnBindings, expr, binding)
        }
        if (resolveArrays) storedSize(MAP_GET.call(symbols, v.name))
        if (nextLetBinding) symbolLets.set(v.name, nextLetBinding)
        else MAP_DELETE.call(symbolLets, v.name)
    }

    // Top-level lets are declared in statement order (see the plan loop).
    // `pendingLets` holds the names of the lets that come after the current
    // statement.
    function readsRandomLet(node) {
        if (!node || typeof node !== 'object') return false
        if (Array.isArray(node)) return someOwnArray(node, readsRandomLet)
        if (node.type === 'Random' && node.fn === 'choices') {
            return node.kwargs ? readsRandomLet(node.kwargs) : false
        }
        if (node.type === 'Ident' && symbolLets.has(node.name)) return true
        return someOwnArray(Object.entries(node), ({ 0: key, 1: value }) => key !== 'loc' && readsRandomLet(value))
    }
    let nextVar = 0
    let pendingLets = new Set()
    function remainingLetNames() {
        const names = new Set()
        for (let i = nextVar; i < topLevelVars.length; i++) names.add(topLevelVars[i].name)
        return names
    }
    function declareVarsBefore(planIndex) {
        while (nextVar < topLevelVars.length && (topLevelVars[nextVar].planIndex ?? 0) <= planIndex) {
            declareVar(topLevelVars[nextVar++])
        }
        pendingLets = remainingLetNames()
    }
    // Declare the first `count` top-level lets, in order: those written
    // before a statement that the parser keeps beside the plans.
    function declareVarCount(count) {
        while (nextVar < topLevelVars.length && nextVar < count) {
            declareVar(topLevelVars[nextVar++])
        }
        pendingLets = remainingLetNames()
    }

    // A statement that reads a variable before any let assigns it gets
    // S003 "Variable used before assignment" at the identifier. Other
    // diagnostics for that identifier node are not added.
    function reportReadsBeforeLet(node) {
        if (pendingLets.size === 0 || !node || typeof node !== 'object') return
        if (Array.isArray(node)) {
            for (const item of ownArrayItems(node)) reportReadsBeforeLet(item)
            return
        }
        if (literals.has(node)) return
        if (node.type === 'Random' && node.fn === 'choices') {
            if (node.kwargs) reportReadsBeforeLet(node.kwargs)
            return
        }
        if (node.type === 'Call' || (typeof node.type === 'string' && Object.hasOwn(descriptorEnumFields, node.type))) markChoices(node)
        if (node.type === 'Ident' && pendingLets.has(node.name) && !symbols.has(node.name)) {
            if (!readsBeforeLet.has(node)) {
                const position = node.position
                pushDiag('S003', position
                    ? { type: 'Ident', name: node.name, loc: { line: position.line, column: position.column } }
                    : { type: 'Ident', name: node.name })
                readsBeforeLet.add(node)
            }
            return
        }
        for (const value of ownArrayItems(Object.values(node))) reportReadsBeforeLet(value)
    }

    function evalExpr(node) {
        const expr = substitute(clone(node))
        if (expr && isStarterChain(expr)) {
            const head = firstChainCall(expr)
            if (head) pushDiag('S006', head)
        }
        if (expr && expr.type === 'Member') {
            const resolved = resolveEnum(expr.path)
            if (typeof resolved === 'number') return {type:'Number', value: resolved}
            if (resolved !== undefined) return resolved
        }
        return expr
    }

    function resolveAutomationEnum(node, enumName, fallback, validValues, descriptorName, fieldName) {
        let resolved
        if (node?.type === 'Number') {
            resolved = node.value
        } else if (node?.type === 'Member') {
            const member = bareMemberName(node, { enum: enumName })
            resolved = member === undefined ? resolveEnum(node.path) : choiceValue(stdEnums[enumName], member)
        } else if (node?.type === 'Ident') {
            resolved = choiceValue(stdEnums[enumName], node.name)
        }
        if (resolved && resolved.type === 'Number') resolved = resolved.value
        if (typeof resolved === 'number' && validValues.has(resolved)) return resolved

        if (node?.type === 'String') {
            pushDiag('S001', node,
                `String literal not allowed for ${descriptorName}() ${fieldName}`)
        } else {
            const message = descriptorName === 'audio' && fieldName === 'band'
                ? `audio() band must resolve to an integer from 0 to 4 (got ${resolved})`
                : `${descriptorName}() ${fieldName} must resolve to a supported enum value`
            pushDiag('S002', node, node?.type === 'Ident'
                ? `${message}: '${node.name}'. Valid values: ${enumAlternatives(stdEnums[enumName])}`
                : message)
        }
        return fallback
    }

    function resolveAutomationString(node, descriptorName, fieldName) {
        if (!node) return undefined
        const allowlistKey = `${descriptorName}.${fieldName}`
        if (!ALLOWED_STRING_PARAMS.has(allowlistKey)) {
            pushDiag('S001', node, `String parameter '${allowlistKey}' is not allowlisted`)
            return undefined
        }
        if (node.type !== 'String') {
            pushDiag('S001', node, `${descriptorName}() ${fieldName} requires a quoted string`)
            return undefined
        }
        if (node.value.length === 0) {
            pushDiag('S001', node, `${descriptorName}() ${fieldName} must not be empty`)
            return undefined
        }
        return decodeJsonStringLiteralContent(node.value)
    }

    function resolveAutomationNumber(node, descriptorName, fieldName, fallback, options = {}, depth = 0) {
        if (!node) return fallback
        const reject = (code, message) => {
            options.onInvalid?.()
            pushDiag(code, node, message)
            return fallback
        }
        let value
        if (node.type === 'Number') {
            value = node.value
        } else if (options.allowBoolean && node.type === 'Boolean') {
            value = node.value ? 1 : 0
        } else if (node.type === 'Member' && options.allowMember !== false) {
            const resolved = resolveEnum(node.path)
            value = resolved && resolved.type === 'Number' ? resolved.value : resolved
        } else if (typeof node.type === 'string' && Object.hasOwn(AUTOMATION_FIELDS, node.type) && options.allowAutomation) {
            const compiled = compileAutomationDescriptor(node, depth + 1)
            if (compiled?._invalid) options.onInvalid?.()
            return compiled
        } else if (node.type === 'String') {
            return reject('S001', `String literal not allowed for ${descriptorName}() ${fieldName}`)
        } else if (node.type === 'Ident') {
            return reject('S003',
                `Undefined automation source '${node.name}' for ${descriptorName}() ${fieldName}`)
        } else {
            return reject('S002',
                `${descriptorName}() ${fieldName} must be a number${options.allowAutomation ? ' or automation source' : ''}`)
        }

        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return reject('S002', `${descriptorName}() ${fieldName} must resolve to a finite number`)
        }
        if (options.integer && !Number.isInteger(value)) {
            return reject('S002', `${descriptorName}() ${fieldName} must be an integer`)
        }
        if (options.min !== undefined && value < options.min) {
            return reject('S002',
                `${descriptorName}() ${fieldName} must be at least ${options.min} (got ${value})`)
        }
        if (options.max !== undefined && value > options.max) {
            return reject('S002',
                `${descriptorName}() ${fieldName} must be at most ${options.max} (got ${value})`)
        }
        if (options.clamp01) return Math.max(0, Math.min(1, value))
        return value
    }

    function compileAutomationDescriptor(node, depth = 0) {
        if (depth > MAX_AUTOMATION_DEPTH) {
            pushDiag('S001', node,
                `Automation nesting exceeds the maximum depth of ${MAX_AUTOMATION_DEPTH}`)
            return 0
        }

        if (node.type === 'Oscillator') {
            const value = {
                type: 'Oscillator',
                oscType: resolveAutomationEnum(
                    node.oscType, 'oscKind', 0, OSC_KIND_VALUES, 'osc', 'type'),
                min: resolveAutomationNumber(node.min, 'osc', 'min', 0,
                    {allowBoolean:true, allowAutomation:true, clamp01:true}, depth),
                max: resolveAutomationNumber(node.max, 'osc', 'max', 1,
                    {allowBoolean:true, allowAutomation:true, clamp01:true}, depth),
                speed: resolveAutomationNumber(node.speed, 'osc', 'speed', 1,
                    {allowBoolean:true, allowAutomation:true}, depth),
                offset: resolveAutomationNumber(node.offset, 'osc', 'offset', 0,
                    {allowBoolean:true, allowAutomation:true}, depth),
                seed: resolveAutomationNumber(node.seed, 'osc', 'seed', 1,
                    {allowBoolean:true, allowAutomation:true}, depth),
                _ast: node,
                ...(node._varRef && { _varRef: node._varRef })
            }
            return value
        }

        if (node.type === 'Midi') {
            const mode = resolveAutomationEnum(
                node.mode, 'midiMode', 4, MIDI_MODE_VALUES, 'midi', 'mode')
            const hasZone = node.zone !== undefined
            const zone = hasZone
                ? resolveAutomationEnum(node.zone, 'midiZone', undefined, MIDI_ZONE_VALUES, 'midi', 'zone')
                : undefined
            let validSelection = !hasZone || zone !== undefined
            let members
            if (node.members !== undefined) {
                members = resolveAutomationNumber(node.members, 'midi', 'members', undefined,
                    {integer:true, min:1, max:15, allowMember:false,
                        onInvalid:() => { validSelection = false }}, depth)
                if (!hasZone) {
                    pushDiag('S002', node, "midi() 'members' requires 'zone'")
                    validSelection = false
                }
            }
            if (hasZone && node.channel !== undefined) {
                pushDiag('S002', node, "midi() 'channel' and 'zone' are mutually exclusive")
                validSelection = false
            }
            let validChannel = true
            const channel = hasZone ? undefined : resolveAutomationNumber(node.channel, 'midi', 'channel', 1,
                {integer:true, min:1, max:16, allowMember:false,
                    onInvalid:() => { validChannel = false }}, depth)
            let validCc = true
            const cc = node.cc !== undefined || mode === 5 || mode === 6
                ? resolveAutomationNumber(node.cc, 'midi', 'cc', 1,
                    {integer:true, min:0, max:mode === 6 ? 31 : 127, allowMember:false,
                        onInvalid:() => { validCc = false }}, depth)
                : undefined
            let nrpn
            if (node.nrpn !== undefined || mode === 7) {
                if (node.nrpn === undefined) {
                    pushDiag('S002', node, 'midi() nrpn mode requires a parameter number')
                    validSelection = false
                }
                nrpn = resolveAutomationNumber(node.nrpn, 'midi', 'nrpn', undefined,
                    {integer:true, min:0, max:16382, allowMember:false,
                        onInvalid:() => { validSelection = false }}, depth)
            }
            return {
                type: 'Midi',
                channel,
                mode,
                ...(cc !== undefined && { cc }),
                ...(nrpn !== undefined && { nrpn }),
                ...(hasZone && { zone }),
                ...(node.members !== undefined && { members }),
                ...((!validCc || !validChannel || !validSelection) && { _invalid: true }),
                min: resolveAutomationNumber(node.min, 'midi', 'min', 0,
                    {allowBoolean:true, allowAutomation:true, clamp01:true}, depth),
                max: resolveAutomationNumber(node.max, 'midi', 'max', 1,
                    {allowBoolean:true, allowAutomation:true, clamp01:true}, depth),
                sensitivity: resolveAutomationNumber(node.sensitivity, 'midi', 'sensitivity', 1,
                    {allowBoolean:true, allowAutomation:true}, depth),
                name: resolveAutomationString(node.name, 'midi', 'name'),
                id: resolveAutomationString(node.id, 'midi', 'id'),
                _ast: node,
                ...(node._varRef && { _varRef: node._varRef })
            }
        }

        if (node.type === 'Audio') {
            const band = resolveAutomationEnum(
                node.band, 'audioBand', undefined, AUDIO_BAND_VALUES, 'audio', 'band')
            let validMin = true
            let validMax = true
            const min = resolveAutomationNumber(node.min, 'audio', 'min', 0,
                {allowAutomation:true, allowMember:false, clamp01:true,
                    onInvalid:() => { validMin = false }}, depth)
            const max = resolveAutomationNumber(node.max, 'audio', 'max', 1,
                {allowAutomation:true, allowMember:false, clamp01:true,
                    onInvalid:() => { validMax = false }}, depth)
            let channel
            let validChannel = true
            if (node.channel !== undefined) {
                if (node.channel.type === 'Number' &&
                    Number.isInteger(node.channel.value) && node.channel.value >= 1 && node.channel.value <= 32) {
                    channel = node.channel.value
                } else {
                    validChannel = false
                    if (node.channel.type === 'String') {
                        pushDiag('S001', node.channel,
                            'String literal not allowed for audio() channel')
                    } else {
                        pushDiag('S002', node.channel,
                            `audio() channel must be a positive integer from 1 to 32 (got ${node.channel.value ?? node.channel.name ?? node.channel.type})`)
                    }
                }
            }
            const name = resolveAutomationString(node.name, 'audio', 'name')
            const id = resolveAutomationString(node.id, 'audio', 'id')
            const validName = node.name === undefined || name !== undefined
            const validId = node.id === undefined || id !== undefined
            return {
                type: 'Audio',
                band,
                min,
                max,
                channel,
                name,
                id,
                _invalid: band === undefined || !validMin || !validMax ||
                    !validName || !validId || !validChannel,
                _ast: node,
                ...(node._varRef && { _varRef: node._varRef })
            }
        }

        return 0
    }

    function evalCondition(node) {
        const expr = evalExpr(node)
        if (!expr) return false
        if (expr.type === 'Number') return toBoolean(expr.value)
        if (expr.type === 'Boolean') return !!expr.value
        if (expr.type === 'Unary' || expr.type === 'Binary') {
            const result = resolveRandomAt(expr, null)
            return result?.type === 'Number' && toBoolean(result.value)
        }
        if (expr.type === 'Func') {
            if (sourceCallsRandom(expr.src)) {
                pushDiag('S013', expr, 'A random call cannot be evaluated in a runtime condition')
                return false
            }
            try {
                const fn = new Function('state', `with(state){ return ${expr.src}; }`)
                return {fn: (state) => toBoolean(fn(state))}
            } catch {
                pushDiag('S001', expr, `Invalid function expression: '${expr.src?.slice(0, 50) || 'unknown'}'`)
                return false
            }
        }
        if (expr.type === 'Ident') {
            if (symbols.has(expr.name)) return evalCondition(symbols.get(expr.name))
            if (stateValues.has(expr.name)) {
                const key = expr.name
                return {fn:(state)=>toBoolean(state[key])}
            }
            pushDiag('S003', expr)
            return false
        }
        if (expr.type === 'Member') {
            const cur = resolveEnum(expr.path)
            if (typeof cur === 'number') return toBoolean(cur)
            if (cur !== undefined) return toBoolean(cur)
            pushDiag('S001', expr, `Unknown enum path: '${memberPathName(expr.path) || 'unknown'}'`)
            return false
        }
        return false
    }

        function buildNamespaceSnapshot(callNamespace) {
            if (!callNamespace || typeof callNamespace !== 'object') { return null }
            const snapshot = {
                call: {
                    name: typeof callNamespace.name === 'string' ? callNamespace.name : null,
                    resolved: typeof callNamespace.resolved === 'string' ? callNamespace.resolved : null,
                    explicit: !!callNamespace.explicit,
                    source: typeof callNamespace.source === 'string' ? callNamespace.source : null
                }
            }
            if (Array.isArray(callNamespace.searchOrder)) {
                snapshot.call.searchOrder = Object.freeze(copyArrayRange(callNamespace.searchOrder))
            }
            if (callNamespace.fromOverride) {
                snapshot.call.fromOverride = true
            }
            // Copy resolved as top-level for downstream consumers
            if (callNamespace.resolved) {
                snapshot.resolved = callNamespace.resolved
            }
            return Object.freeze(snapshot)
        }

    function compileChainStatement(stmt) {
        if (!Array.isArray(stmt?.chain)) {
            pushDiag('S001', stmt, 'Chain statement must have a chain array')
            return null
        }
        const chain = []
        reportReadsBeforeLet(stmt.chain)

        // Check for S006: Starter chain missing write() or write3d()
        const chainNode = { type: 'Chain', chain: stmt.chain }
        const hasWrite = stmt.write || stmt.write3d
        if (!hasWrite && isStarterChain(chainNode)) {
             pushDiag('S006', stmt.chain[0])
        }

        // write or write3d target must be explicit
        if (!hasWrite) {
            pushDiag('S001', stmt.chain[0], 'Chain must have explicit write() or write3d() target')
            return null
        }
        const writeName = stmt.write ? stmt.write.name : null
        const write3dTarget = stmt.write3d ? {
            tex3d: { kind: 'vol', name: stmt.write3d.tex3d?.name || stmt.write3d.tex3d },
            geo: { kind: 'geo', name: stmt.write3d.geo?.name || stmt.write3d.geo }
        } : null
        const states = []

        function processChain(calls, input, options = {}) {
            if (!Array.isArray(calls)) return input
            const allowStarterless = options.allowStarterless === true
            const chainSplitOrigins = options.chainSplitOrigins || new Map()
            const subOptions = { ...options, chainSplitOrigins }
            let current = input
            const callCount = safeArrayLength(calls)
            for (let callIdx = 0; callIdx < callCount; callIdx++) {
                if (!Object.hasOwn(calls, callIdx)) continue
                const original = calls[callIdx]
                if (!original || typeof original !== 'object') continue
                if (original.type === 'MaybeTail') {
                    const maybeKey = nextOccurrence('maybe')
                    const taken = maybeDecision(original, maybeKey)
                    appendOwnArrayItem(compileDecisions, ['maybe', joinScopeKey(keyScope, maybeKey), taken])
                    appendOwnArrayItem(keyScope, maybeKey)
                    try {
                        if (taken) {
                            current = processChain(original.body, current, subOptions)
                        } else {
                            // Validated, then dropped.
                            const saved = {chain: chain.length, states: states.length, temp: tempIndex, decisions: compileDecisions.length}
                            validateSkipped(() => processChain(original.body, current, subOptions))
                            chain.length = saved.chain
                            states.length = saved.states
                            tempIndex = saved.temp
                            compileDecisions.length = saved.decisions
                        }
                    } finally {
                        popOwnItem(keyScope)
                    }
                    continue
                }
                if (original.type === 'Use') {
                    const useKey = `use@${useKeyName(original)}`
                    const decl = resolvePartTarget(original, useKey)
                    appendOwnArrayItem(compileDecisions, ['use', joinScopeKey(keyScope, useKey), decl?.name ?? null])
                    if (!decl) continue
                    withPart(decl, original, useKey, declare => {
                        for (const item of ownArrayItems(decl.body)) {
                            if (item.type === 'VarAssign') {
                                declare(item)
                            } else if (item.type === 'ChainTail' || (item.chain && !item.write && !item.write3d)) {
                                current = processChain(item.chain, current, subOptions)
                            } else {
                                pushDiag('S005', original, `part '${decl.name}' holds whole chains; use it as a statement, not in a chain`)
                            }
                        }
                    })
                    continue
                }
                // Handle Read node (pipeline built-in for reading 2D surfaces)
                if (original.type === 'Read') {
                    // GUARD: read() is a STARTER NODE. It MUST NOT be chained inline.
                    // If current !== null, someone wrote .read() which is semantically invalid.
                    if (current !== null) {
                        pushDiag('S001', original, 'read() is a starter node and cannot be chained inline. Use standalone read() to start a new chain.')
                        continue
                    }
                    const surfaceNode = substitute(original.surface)
                    if (containsRandom(surfaceNode)) {
                        pushDiag('S013', original, 'A random call cannot choose a surface')
                        continue
                    }
                    const surface = toSurface(surfaceNode)
                    if (!surface) {
                        pushDiag('S001', original, 'read() requires a valid surface reference')
                        continue
                    }
                    const idx = tempIndex++
                    const stepArgs = { tex: surface }
                    const skipBinding = readerSkip(original, stepArgs)
                    elementId(original._id, original, stepArgs)
                    const step = {
                        op: '_read',
                        args: stepArgs,
                        from: null,
                        temp: idx,
                        builtin: true
                    }
                    if (surfaceNode._varRef || skipBinding !== undefined) {
                        const sourceArgValues = {}
                        if (surfaceNode._varRef) defineOwnProp(sourceArgValues, 'tex', argValueKey(surface))
                        if (skipBinding !== undefined) defineOwnProp(sourceArgValues, '_skip', argValueKey(skipBinding))
                        Object.defineProperty(step, 'sourceArgValues', { __proto__: null, value: sourceArgValues })
                        if (skippingMaybe) appendOwnArrayItem(skippedAliases ??= [], step)
                    }
                    Object.defineProperty(step, 'sourceLoc', { __proto__: null, value: original.loc })
                    if (original.leadingComments) { step.leadingComments = original.leadingComments }
                    appendOwnArrayItem(chain, withSource(step, original))
                    current = idx
                    continue
                }

                // Handle Read3D node (pipeline built-in for reading 3D textures)
                // Two-arg form: read3d(vol0, geo0) - starter node
                // Single-arg form is handled in param resolution, not here
                if (original.type === 'Read3D') {
                    // GUARD: read3d() is a STARTER NODE. It MUST NOT be chained inline.
                    // If current !== null, someone wrote .read3d() which is semantically invalid.
                    if (current !== null) {
                        pushDiag('S001', original, 'read3d() is a starter node and cannot be chained inline. Use standalone read3d() to start a new chain.')
                        continue
                    }
                    const tex3dNode = substitute(original.tex3d)
                    const geoNode = original.geo ? substitute(original.geo) : null
                    if (containsRandom(tex3dNode) || containsRandom(geoNode)) {
                        pushDiag('S013', original, 'A random call cannot choose a surface')
                        continue
                    }
                    // Preserve the type for VolRef/GeoRef vs plain Ident
                    const tex3d = tex3dNode?.name
                        ? {
                            kind: tex3dNode.type === 'VolRef' ? 'vol' : 'tex3d',
                            name: tex3dNode.name
                        }
                        : null
                    const geo = geoNode?.name
                        ? {
                            kind: geoNode.type === 'GeoRef' ? 'geo' : 'geo',
                            name: geoNode.name
                        }
                        : null
                    if (!tex3d || !geo) {
                        pushDiag('S001', original, 'read3d() as starter requires tex3d and geo references')
                        continue
                    }
                    const idx = tempIndex++
                    const stepArgs = { tex3d, geo }
                    const skipBinding = readerSkip(original, stepArgs)
                    elementId(original._id, original, stepArgs)
                    const step = {
                        op: '_read3d',
                        args: stepArgs,
                        from: null,
                        temp: idx,
                        builtin: true
                    }
                    if (tex3dNode._varRef || geoNode._varRef || skipBinding !== undefined) {
                        const sourceArgValues = {}
                        if (tex3dNode._varRef) defineOwnProp(sourceArgValues, 'tex3d', argValueKey(tex3d))
                        if (geoNode._varRef) defineOwnProp(sourceArgValues, 'geo', argValueKey(geo))
                        if (skipBinding !== undefined) defineOwnProp(sourceArgValues, '_skip', argValueKey(skipBinding))
                        Object.defineProperty(step, 'sourceArgValues', { __proto__: null, value: sourceArgValues })
                        if (skippingMaybe) appendOwnArrayItem(skippedAliases ??= [], step)
                    }
                    Object.defineProperty(step, 'sourceLoc', { __proto__: null, value: original.loc })
                    if (original.leadingComments) { step.leadingComments = original.leadingComments }
                    appendOwnArrayItem(chain, withSource(step, original))
                    current = idx
                    continue
                }

                // Handle Write node (pipeline built-in for writing to surfaces - chainable)
                if (original.type === 'Write') {
                    const surface = toSurface(original.surface)
                    if (!surface) {
                        pushDiag('S001', original, 'write() requires a valid surface reference')
                        continue
                    }
                    if (current === null) {
                        pushDiag('S005', original, 'write() requires an input - cannot be first in chain')
                        continue
                    }
                    const idx = tempIndex++
                    const writeArgs = { tex: surface }
                    elementId(original._id, original, writeArgs)
                    const step = {
                        op: '_write',
                        args: writeArgs,
                        from: current,
                        temp: idx,
                        builtin: true
                    }
                    if (original.leadingComments) { step.leadingComments = original.leadingComments }
                    appendOwnArrayItem(chain, withSource(step, original))
                    current = idx
                    continue
                }

                // Handle Write3D node (pipeline built-in for writing 3D volumes and geometry - chainable)
                if (original.type === 'Write3D') {
                    const tex3d = original.tex3d?.name
                        ? {
                            kind: original.tex3d.type === 'VolRef' ? 'vol' : 'tex3d',
                            name: original.tex3d.name
                        }
                        : null
                    const geo = original.geo?.name
                        ? {
                            kind: original.geo.type === 'GeoRef' ? 'geo' : 'geo',
                            name: original.geo.name
                        }
                        : null
                    if (!tex3d || !geo) {
                        pushDiag('S001', original, 'write3d() requires tex3d and geo references')
                        continue
                    }
                    if (current === null) {
                        pushDiag('S005', original, 'write3d() requires an input - cannot be first in chain')
                        continue
                    }
                    const idx = tempIndex++
                    const write3dArgs = { tex3d, geo }
                    elementId(original._id, original, write3dArgs)
                    const step = {
                        op: '_write3d',
                        args: write3dArgs,
                        from: current,
                        temp: idx,
                        builtin: true
                    }
                    if (original.leadingComments) { step.leadingComments = original.leadingComments }
                    appendOwnArrayItem(chain, withSource(step, original))
                    current = idx
                    continue
                }

                // Handle Subchain node (first-class grouping of contiguous effects)
                if (original.type === 'Subchain') {
                    // Surface parser-attached subchain-argument reports
                    // once per subchain node, in source order.
                    const argDiagnostics = original.subchainArgumentDiagnostics
                    if (Array.isArray(argDiagnostics)) {
                        for (const report of ownArrayItems(argDiagnostics)) {
                            appendOwnArrayItem(diagnosticsList, {
                                code: report.code,
                                message: report.message,
                                severity: report.severity,
                                nodeId: original?.id,
                                ...(report.location && { location: report.location })
                            })
                        }
                    }
                    if (current === null) {
                        pushDiag('S005', original, 'subchain() requires an input - cannot be first in chain')
                        continue
                    }
                    // Add subchain begin marker
                    const beginIdx = tempIndex++
                    const beginStep = {
                        op: '_subchain_begin',
                        args: {
                            name: original.name ?? null,
                            id: original.id ?? null
                        },
                        from: current,
                        temp: beginIdx,
                        builtin: true
                    }
                    if (original.leadingComments) { beginStep.leadingComments = original.leadingComments }
                    appendOwnArrayItem(chain, beginStep)
                    current = beginIdx

                    // Process the subchain body by recursively calling processChain
                    // This reuses all the existing argument resolution and validation logic
                    const body = original.body
                    current = processChain(body, current, { chainSplitOrigins })

                    // Add subchain end marker
                    const endIdx = tempIndex++
                    const endStep = {
                        op: '_subchain_end',
                        args: {
                            name: original.name ?? null,
                            id: original.id ?? null
                        },
                        from: current,
                        temp: endIdx,
                        builtin: true
                    }
                    // The body's trailing comments belong immediately before the closing brace.
                    const trailing = Array.isArray(body) && Object.getOwnPropertyDescriptor(body, 'trailingComments')?.value
                    if (Array.isArray(trailing)) {
                        Object.defineProperty(endStep, 'leadingComments', { __proto__: null, value: trailing })
                    }
                    appendOwnArrayItem(chain, endStep)
                    current = endIdx
                    continue
                }

                const call = resolveCall({...original})
                const effectiveNamespace = call.namespace || { searchOrder: programSearchOrder }
                let opName = null
                let spec = null

                const candidateNames = []
                if (call.namespace && call.namespace.resolved) {
                    appendOwnArrayItem(candidateNames, `${call.namespace.resolved}.${call.name}`)
                }
                const searchOrder = effectiveNamespace.searchOrder
                if (Array.isArray(searchOrder)) {
                    for (const ns of ownArrayItems(searchOrder)) {
                        appendOwnArrayItem(candidateNames, `${ns}.${call.name}`)
                    }
                }
                for (const candidate of ownArrayItems(candidateNames)) {
                    if (candidate && ops[candidate]) {
                        opName = candidate
                        spec = ops[candidate]
                        break
                    }
                }
                if (!spec) {
                    // Only scene() is a chain element. Its vocabulary — camera,
                    // mesh, light, material and the rest — lives *inside* the
                    // call, preserved as AST and never reaching this loop. Any
                    // of those names appearing here is a mistake, and passing
                    // them through turned a typo into a silent no-op that
                    // compiled clean and rendered nothing.
                    if (call.name !== 'scene' && SCENE_FUNCTIONS.has(call.name)) {
                        pushDiag('S001', original, `Unknown effect: '${call.name}'. Scene nodes like ${call.name}() are only valid inside scene().`)
                        continue
                    }
                    // scene() passes through the validator without an ops
                    // registration; the scene compiler interprets it later.
                    if (call.name === 'scene') {
                        // scene() renders the scene it describes; it has no
                        // input. Mid-chain it compiled clean and silently threw
                        // the incoming surface away. This also catches a second
                        // scene() in one chain before the scene compiler's
                        // one-scene-per-program check.
                        if (current !== null) {
                            pushDiag('S001', original, 'scene() is a generator and must start a chain')
                            continue
                        }
                        let sceneAst
                        inScene = true
                        try {
                            const resolved = substitute(clone(original))
                            // An alias of the whole scene does not relocate
                            // the written arguments inside that scene.
                            WEAK_MAP_DELETE.call(literalSources, resolved)
                            sceneAst = useResolvedElements(resolved)
                        } finally {
                            inScene = false
                        }
                        programHasScene = true
                        // The scene's camera() node declares the program camera.
                        for (const node of sceneCameras(sceneAst)) {
                            appendOwnArrayItem(cameraDeclarations, { node, kind: 'scene' })
                        }
                        const idx = tempIndex++
                        const step = {
                            op: `_scene.${call.name}`,
                            args: { _ast: sceneAst },
                            from: current,
                            temp: idx,
                            scene: true
                        }
                        Object.defineProperty(step, 'sourceCall', { __proto__: null, value: original })
                        if (skippingMaybe && MAP_SIZE.call(symbols) > 0) appendOwnArrayItem(skippedAliases ??= [], step)
                        registerSceneIds(step)
                        if (original.leadingComments) { step.leadingComments = original.leadingComments }
                        appendOwnArrayItem(chain, step)
                        current = idx
                        continue
                    }
                    pushDiag('S001', original, `Unknown effect: '${call.name}'`)
                    continue
                }
                // Check for deprecated effect aliases
                const effectAliasWarning = checkEffectAlias(opName)
                if (effectAliasWarning) {
                    pushDiag('S008', original, effectAliasWarning)
                }
                if (opName === 'prev') {
                    const idx = tempIndex++
                    const args = {tex:{kind:'output', name: writeName}}
                    const namespaceSnapshot = buildNamespaceSnapshot(call.namespace)
                    const step = {op: opName, args, from: current, temp: idx}
                    if (namespaceSnapshot) { step.namespace = namespaceSnapshot }
                    if (original.leadingComments) { step.leadingComments = original.leadingComments }
                    appendOwnArrayItem(chain, step)
                    current = idx
                    continue
                }
                // The element's key for its draws: its occurrence name, or,
                // for an effect passed as a value, the key of that value.
                // An element that comes from a let is written in the let, at
                // any depth, or is the let's call applied where the let's name
                // is called. It was counted at the let (see declareVar), and
                // an element of the let's chain draws under the let's key with
                // the name it was given there, or its `_id:`.
                const heldByLet = original.heldByLet || call.heldByLet ||
                    letCallPositions.has(sourcePosition(original.loc))
                // A let used inside a part instance it is not written in
                // draws under that instance's scope, so instances differ, and
                // under `outer`, so it stays apart from the part's own lets.
                const outerLet = call._letKey !== undefined && call._letBody !== partScope()
                const letKey = call._letKey === undefined
                    ? undefined
                    : outerLet
                        ? joinKey(partScope(), 'outer', call._letScope, call._letKey)
                        : joinKey(call._letScope, call._letKey)
                const originOp = validDrawOrigin(call, opName)
                const isMergeOrigin = originOp !== null && isMergeOrRenameOrigin(originOp, opName, migrationEntries)
                const isSplitStep = originOp !== null && !isMergeOrigin && isValidSplitOrigin(originOp, opName, migrationEntries)
                const splitParent = isSplitStep ? chainSplitOrigins.get(originOp) : null
                const keyOp = originOp ? drawOp(originOp) : drawOp(opName)
                const paramKeyOp = originOp ?? opName
                const paramKey = name => isSplitStep
                    ? drawKeySplitParamName(originOp, opName, name, migrationEntries)
                    : drawParam(paramKeyOp, name)
                let occurrence
                let keyName
                let elementSeed = null
                let callSeed
                let restartsKeys
                let absoluteKey
                let absoluteKind
                let elementKey
                let elementKeyHere
                let inherits
                if (splitParent) {
                    occurrence = splitParent.occurrence
                    keyName = splitParent.keyName
                    callSeed = splitParent.callSeed
                    restartsKeys = splitParent.restartsKeys
                    absoluteKey = splitParent.absoluteKey
                    absoluteKind = splitParent.absoluteKind
                    elementKey = splitParent.elementKey
                    elementKeyHere = splitParent.elementKeyHere
                    inherits = false
                } else {
                    occurrence = heldByLet ? (call._letOccurrence ?? occurrenceOf(call)) : nextOccurrence(occurrenceOf(call))
                    keyName = !heldByLet
                        ? keyNameFor(occurrence, call.kwargs?._id, original)
                        : letKey !== undefined ? letKeyName(call, call.kwargs?._id, original) : occurrence
                    if (call.kwargs?._id !== undefined && someOwnArray(usePath, u => !u.hasId)) {
                        pushDiag('S001', original, "an _id: inside a part needs an _id: on every use of that part")
                    }
                    // `_seed:` gives the element a scope of its own: its draws
                    // use that seed, and their keys restart at the element.
                    const ownSeed = call.kwargs?._seed
                    if (ownSeed !== undefined) {
                        if (containsRandom(ownSeed)) {
                            pushDiag('S013', original, 'A random call cannot set _seed: it must be a literal')
                        } else if (ownSeed.type !== 'Number' || !Number.isInteger(ownSeed.value) || ownSeed.value < 0 || ownSeed.value > 4294967295) {
                            pushDiag('S012', ownSeed.loc ? ownSeed : original, '_seed must be a whole number from 0 to 4294967295')
                        } else {
                            elementSeed = ownSeed.value
                        }
                    }
                    callSeed = elementSeed ?? scopeSeed()
                    restartsKeys = elementSeed !== null
                    // A key that already carries its scope: an element of a let,
                    // a value written inside one, or a value inside an element
                    // with `_seed:`, whose keys restart there.
                    const parentAbsolute = valueKeys.length > 0 ? valueAbsolute[valueAbsolute.length - 1] : false
                    absoluteKey = !restartsKeys && (letKey !== undefined || parentAbsolute === 'seed' ||
                        (heldByLet && parentAbsolute === 'let'))
                    absoluteKind = restartsKeys || parentAbsolute === 'seed' ? 'seed' : absoluteKey ? 'let' : false
                    elementKey = restartsKeys
                        ? keyOp
                        : letKey !== undefined
                            ? joinKey(letKey, `${keyOp}@${keyName}`)
                            : valueKeys.length
                                ? `${valueKeys[valueKeys.length - 1]}/e:${keyOp}`
                                : `${keyOp}@${keyName}`
                    // The element's key without the scope it is used in, for a
                    // value written where a let is called: that value draws in the
                    // scope it is written in.
                    elementKeyHere = letKey === undefined
                        ? elementKey
                        : joinKey(outerLet ? joinKey('outer', call._letScope, call._letKey) : call._letKey, `${keyOp}@${keyName}`)
                    // Whether unseeded effect seeds inherit here: with a seed
                    // directive, or inside a `_seed:` scope.
                    inherits = hasSeedDirective || restartsKeys || inOwnSeed()
                    if (isMergeOrigin) {
                        chainSplitOrigins.set(originOp, {
                            occurrence, keyName, elementKey, elementKeyHere,
                            callSeed, restartsKeys, absoluteKey, absoluteKind
                        })
                    }
                }
                let randomSources = null
                const authoredSeeds = []
                const inheritable = []
                const isStarter = isStarterOp(opName)
                const starterlessRoot = current === null
                const allowPassthroughRoot = allowStarterless && SURFACE_PASSTHROUGH_CALLS.has(opName)
                if (starterlessRoot && !isStarter && !allowPassthroughRoot) {
                    pushDiag('S005', original)
                    continue
                }
                // Use the already-resolved isStarter, not getStarterInfo which uses the bare name
                const starterHasInput = !!(isStarter && current !== null)
                if (starterHasInput && isLegacy1x) {
                    pushDiag('S005', original)
                }
                const fromInput = starterHasInput && isLegacy1x ? null : current
                const authoredInputs = starterHasInput && !isLegacy1x ? [] : null
                const args = {}
                // Sidecar map remembering the source form of each arg
                // (e.g. 'array' when the source was a literal `[…]`).
                // Stays null until something sets a form, so existing
                // programs add no new keys to the compiled step.
                let argSources = null
                const kw = call.kwargs
                // Resolve deprecated param aliases
                if (kw) {
                    const aliasWarnings = resolveParamAliases(opName, kw)
                    for (const w of ownArrayItems(aliasWarnings)) {
                        pushDiag('S007', call, w)
                    }
                }
                const seen = new Set()
                const specArgs = spec.args || []
                markChoices(call)
                const bindings = bindArguments(call, specArgs, kw)
                let vectorBindings
                for (const binding of ownArrayItems(bindings)) {
                    const def = binding.def
                    // A splatted colour supplies this slot.
                    if (binding.splat !== undefined) {
                        defineOwnProp(args, def.name, binding.splat)
                        continue
                    }
                    let node = substitute(binding.node)
                    const argKey = def.name
                    // A zero substituted after a diagnostic is not a captured component.
                    if (current != null && binding.node?.type === 'Call'
                        && ((binding.node.name === def.type && (def.type === 'vec2' || def.type === 'vec3' || def.type === 'vec4'))
                            || (def.type === 'color' && (binding.node.name === 'vec3' || binding.node.name === 'vec4')))
                        && someOwnArray(binding.node.args, part => part?.type === 'Ident')) {
                        const resolved = storedSavedArgValue(def.type, node)
                        if (resolved) defineOwnProp(vectorBindings ??= {}, argKey, argValueKey(resolved))
                    }
                    if (authoredInputs && binding.node !== undefined &&
                        (def.type === 'surface' || def.type === 'volume' || def.type === 'geometry')) {
                        appendOwnArrayItem(authoredInputs, def.name)
                    }
                    if (kw && Object.hasOwn(kw, def.name) && kw[def.name] !== undefined) seen.add(def.name)
                    if (node?.type === 'Chain' && someOwnArray(node.chain, entry => entry.type !== 'Call')) {
                        pushDiag('S001', node.chain[0], `Chain for argument '${def.name}' in ${call.name}() may contain only effect calls`)
                        defineOwnProp(args, argKey, null)
                        continue
                    }
                    const isSeedParam = def.name === 'seed' || def.inheritsSeed === true
                    if (isSeedParam && inherits) {
                        if (node !== undefined) appendOwnArrayItem(authoredSeeds, def.name)
                        else appendOwnArrayItem(inheritable, def)
                    }
                    if (node && node.type === 'Func' && sourceCallsRandom(node.src)) {
                        pushDiag('S013', original, `A random call cannot be evaluated at run time, in '${def.name}' of ${call.name}()`)
                        node = undefined
                    }
                    if (node && containsRandom(node)) {
                        const source = node
                        node = resolveRandomAt(node, joinKey(elementKey, paramKey(def.name)), callSeed, restartsKeys || absoluteKey, def.type === 'int' ? 'S016' : null)
                        if (node !== undefined) {
                            randomSources = randomSources || {}
                            defineOwnProp(randomSources, argKey, source)
                        }
                    } else if (node && readsRandomLet(binding.node) && (
                        RANDOM_LET_PARAM_TYPES.has(def.type) ||
                        RANDOM_LET_NODE_TYPES.has(node.type)
                    )) {
                        // A random let was already drawn at its declaration.
                        // Keep the authored expression beside the runtime value.
                        randomSources = randomSources || {}
                        defineOwnProp(randomSources, argKey, binding.node)
                    }
                    // Array literal — additive input form. Only fires when
                    // the source contains a literal `[…]`. Existing programs
                    // can never produce ArrayLiteral nodes (the lexer only
                    // emits LBRACKET when the source has `[`), so this
                    // branch is invisible to every program written before
                    // the array literal feature shipped. No length/type
                    // gating: pass the elements through as a numeric array
                    // and let the runtime decide what's valid. The source
                    // form is recorded so the unparser can round-trip back
                    // to `[…]` instead of any other form.
                    if (node && node.type === 'ArrayLiteral') {
                        let hasNonFinite = false
                        const value = []
                        for (const element of ownArrayItems(node.elements)) {
                            // Other array elements stay as authored. A zero
                            // divisor gets the same diagnostic as a vector component.
                            const el = hasZeroDivisor(element) ? substitute(element) : element
                            if (el.type === 'Number') {
                                if (!Number.isFinite(el.value)) {
                                    pushDiag('S002', el, `Argument out of range for '${def.name}' in ${call.name}() (got ${el.value}, requires a finite number)`)
                                    hasNonFinite = true
                                } else {
                                    appendOwnArrayItem(value, el.value)
                                }
                            } else {
                                pushDiag('S002', el, `Array element must be a number for '${def.name}' in ${call.name}()`)
                                appendOwnArrayItem(value, 0)
                            }
                        }
                        if (hasNonFinite) {
                            defineOwnProp(args, argKey, Array.isArray(def.default)
                                ? copyArrayRange(def.default)
                                : (def.type === 'vec3' ? [0, 0, 0] : def.type === 'vec4' ? [0, 0, 0, 1] : def.default))
                            continue
                        }
                        defineOwnProp(args, argKey, value)
                        argSources = argSources || {}
                        defineOwnProp(argSources, argKey, 'array')
                        continue
                    }
                    if (def.type === 'surface') {
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for surface parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default ? toSurface({ type: 'Ident', name: def.default }) : null)
                            continue
                        }
                        let surf = null
                        let invalidStarterChain = false
                        let alreadyDiagnosed = false
                        const starter = node ? getStarterInfo(node) : null
                    // Handle Read nodes (parser creates special Read type for read() calls)
                    if (node && (node.type === 'Read' || node.type === 'Read3D')) {
                        rejectValueId(node)
                        if (node._skip && typeof node._skip === 'object' && containsRandom(node._skip)) {
                            pushDiag('S013', node, 'A random call cannot set _skip')
                        }
                    }
                    if (node && node.type === 'Read' && node.surface) {
                        if (containsRandom(node.surface)) {
                            pushDiag('S013', node, 'A random call cannot choose a surface')
                            alreadyDiagnosed = true
                        } else {
                            surf = toSurface(node.surface)
                        }
                    }
                    const inlineSurface = surf || callToSurface(node)
                    if (inlineSurface) {
                        surf = inlineSurface
                    } else if (node && (node.type === 'Chain' || node.type === 'Call') &&
                        openArguments.has(argumentOrigin(binding.node))) {
                        // The saved call this argument is written in is still
                        // being processed: its surface reaches the let it is
                        // saved in.
                        pushDiag('S005', original)
                        alreadyDiagnosed = true
                    } else if (node && node.type === 'Chain') {
                        appendOwnArrayItem(valueKeys, joinKey(writtenInLet(node) ? elementKey : elementKeyHere, paramKey(argKey)))
                        appendOwnArrayItem(valueAbsolute, absoluteKind === 'seed' ? 'seed' : writtenInLet(node) && absoluteKind)
                        appendOwnArrayItem(seedScopes, callSeed)
                        appendOwnArrayItem(seedScopeOwn, restartsKeys || inOwnSeed())
                        const diagCountBefore = diagnosticsList.length
                        let idx
                        try {
                            openArguments.add(argumentOrigin(binding.node))
                            idx = processChain(node.chain, null, {allowStarterless: true})
                        } finally {
                            openArguments.delete(argumentOrigin(binding.node))
                            popOwnItem(valueKeys)
                            popOwnItem(valueAbsolute)
                            popOwnItem(seedScopes)
                            popOwnItem(seedScopeOwn)
                        }
                        if (idx !== null && idx !== undefined) {
                            surf = {kind:'temp', index: idx}
                        } else if (diagnosticsList.length > diagCountBefore) {
                            alreadyDiagnosed = true
                        }
                    } else if (node && node.type === 'Call') {
                        appendOwnArrayItem(valueKeys, joinKey(writtenInLet(node) ? elementKey : elementKeyHere, paramKey(argKey)))
                        appendOwnArrayItem(valueAbsolute, absoluteKind === 'seed' ? 'seed' : writtenInLet(node) && absoluteKind)
                        appendOwnArrayItem(seedScopes, callSeed)
                        appendOwnArrayItem(seedScopeOwn, restartsKeys || inOwnSeed())
                        const diagCountBefore = diagnosticsList.length
                        let idx
                        try {
                            openArguments.add(argumentOrigin(binding.node))
                            idx = processChain([node], null, {allowStarterless: true})
                        } finally {
                            openArguments.delete(argumentOrigin(binding.node))
                            popOwnItem(valueKeys)
                            popOwnItem(valueAbsolute)
                            popOwnItem(seedScopes)
                            popOwnItem(seedScopeOwn)
                        }
                        if (idx !== null && idx !== undefined) {
                            surf = {kind:'temp', index: idx}
                        } else if (diagnosticsList.length > diagCountBefore) {
                            alreadyDiagnosed = true
                        }
                    } else if (starter) {
                        pushDiag('S005', starter.call)
                        invalidStarterChain = true
                    } else {
                        surf = toSurface(node)
                    }
                        if (!surf) {
                            if (invalidStarterChain) {
                                defineOwnProp(args, argKey, surf)
                                continue
                            }
                            if (!alreadyDiagnosed) {
                                if (!node) {
                                    if (!def.default) {
                                        pushDiag('S001', call, `Missing required surface argument '${def.name}' for ${call.name}()`)
                                    }
                                } else if (node.type === 'Ident' && !symbols.has(node.name)) {
                                    pushDiag('S003', node, `Undefined variable '${node.name}' for '${def.name}' in ${call.name}()`)
                                } else {
                                    const nodeName = node.name ?? memberPathName(node.path) ?? node.value ?? node.type ?? 'invalid'
                                    pushDiag('S001', node, `Invalid surface reference '${nodeName}' for '${def.name}' in ${call.name}()`)
                                }
                            }
                            // Fall back to default surface when resolution fails
                            if (def.default) {
                                surf = toSurface({ type: 'Ident', name: def.default }) || { kind: 'pipeline', name: def.default }
                            }
                        }
                        if (surf?.kind === 'temp' && node._varRef) {
                            // Keep the source name beside the runtime temp, including for positional arguments.
                            Object.defineProperty(surf, 'sourceLet', { __proto__: null, value: node._varRef })
                            // A let whose expression has no effect argument is
                            // written inline on save unless the program draws.
                            if (!hasEffectExpressionArgument(node)) Object.defineProperty(surf, 'sourceLetPlain', { __proto__: null, value: true })
                        }
                        defineOwnProp(args, argKey, surf)
                    } else if (node && node.type === 'Call' && node.args?.length === (node.name === 'vec3' ? 3 : 4) &&
                        def.type === 'color' && !node.kwargs && (node.name === 'vec3' || node.name === 'vec4')) {
                        // Color constructors preserve the supplied components,
                        // independently of the parameter's default length.
                        // Invalid constructor arity takes the branches below.
                        let hasNonFinite = false
                        const components = mapOwnArray(node.args, arg => {
                            if (arg.type === 'Number') {
                                if (!Number.isFinite(arg.value)) {
                                    pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}() (got ${arg.value}, requires a finite number)`)
                                    hasNonFinite = true
                                    return 0
                                }
                                return arg.value
                            }
                            pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}()`)
                            return 0
                        })
                        defineOwnProp(args, argKey, hasNonFinite
                            ? (Array.isArray(def.default) ? copyArrayRange(def.default) : def.default)
                            : components)
                    } else if (def.type === 'color') {
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for color parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default)
                            continue
                        }
                        let value
                        if (node && node.type === 'Color') {
                            // Keep hex colors as hex strings (e.g., "#ff0000")
                            value = node.hex || node.value
                        } else {
                            if (node && node.type === 'Ident' && !stateValues.has(node.name)) {
                                pushDiag('S003', node)
                            } else if (node && node.type) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}()`)
                            }
                            value = def.default
                        }
                        defineOwnProp(args, argKey, value)
                    } else if (def.type === 'vec2') {
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for vec2 parameter '${def.name}'`)
                            defineOwnProp(args, argKey, Array.isArray(def.default) ? copyArrayRange(def.default) : [0, 0])
                            continue
                        }
                        let value
                        if (node && node.type === 'Call' && node.name === 'vec2' && !node.kwargs && node.args && node.args.length === 2) {
                            let hasNonFinite = false
                            value = []
                            for (const arg of ownArrayItems(node.args)) {
                                if (arg.type === 'Number') {
                                    if (!Number.isFinite(arg.value)) {
                                        pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}() (got ${arg.value}, requires a finite number)`)
                                        hasNonFinite = true
                                    } else {
                                        appendOwnArrayItem(value, arg.value)
                                    }
                                } else {
                                    pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}()`)
                                    appendOwnArrayItem(value, 0)
                                }
                            }
                            if (hasNonFinite) {
                                value = Array.isArray(def.default) ? copyArrayRange(def.default) : [0, 0]
                            }
                        } else {
                            if (node && node.type === 'Ident' && !stateValues.has(node.name)) {
                                pushDiag('S003', node)
                            } else if (node && node.type) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}()`)
                            }
                            value = Array.isArray(def.default) ? copyArrayRange(def.default) : [0, 0]
                        }
                        defineOwnProp(args, argKey, value)
                    } else if (def.type === 'vec3') {
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for vec3 parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default ? copyArrayRange(def.default) : [0,0,0])
                            continue
                        }
                        let value
                        if (node && node.type === 'Call' && node.name === 'vec3' && !node.kwargs && node.args && node.args.length === 3) {
                            // A component is a number literal or a binding:
                            // osc(), midi(), audio(), or a name a let binds to
                            // one of them (substitute() has already put the
                            // bound node, with its _varRef, in its place). A
                            // binding selects within the parameter's range for
                            // that component, at run time.
                            let hasNonFinite = false
                            value = []
                            for (const arg of ownArrayItems(node.args)) {
                                if (arg.type === 'Number') {
                                    if (!Number.isFinite(arg.value)) {
                                        pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}() (got ${arg.value}, requires a finite number)`)
                                        hasNonFinite = true
                                    } else {
                                        appendOwnArrayItem(value, arg.value)
                                    }
                                } else if (typeof arg.type === 'string' && Object.hasOwn(AUTOMATION_FIELDS, arg.type)) {
                                    appendOwnArrayItem(value, compileAutomationDescriptor(arg))
                                } else {
                                    pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}()`)
                                    appendOwnArrayItem(value, 0)
                                }
                            }
                            if (hasNonFinite) {
                                value = Array.isArray(def.default) ? copyArrayRange(def.default) : [0,0,0]
                            }
                        } else if (node && node.type === 'Color') {
                            value = copyArrayRange(node.value, 0, 3)
                        } else {
                            if (node && node.type === 'Ident' && !stateValues.has(node.name)) {
                                pushDiag('S003', node)
                            } else if (node && node.type) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}()`)
                            }
                            value = def.default ? copyArrayRange(def.default) : [0,0,0]
                        }
                        defineOwnProp(args, argKey, value)
                    } else if (def.type === 'vec4') {
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for vec4 parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default ? copyArrayRange(def.default) : [0,0,0,1])
                            continue
                        }
                        let value
                        if (node && node.type === 'Call' && node.name === 'vec4' && !node.kwargs && node.args && node.args.length === 4) {
                            let hasNonFinite = false
                            value = []
                            for (const arg of ownArrayItems(node.args)) {
                                if (arg.type === 'Number') {
                                    if (!Number.isFinite(arg.value)) {
                                        pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}() (got ${arg.value}, requires a finite number)`)
                                        hasNonFinite = true
                                    } else {
                                        appendOwnArrayItem(value, arg.value)
                                    }
                                } else {
                                    pushDiag('S002', arg, `Argument out of range for '${def.name}' in ${call.name}()`)
                                    appendOwnArrayItem(value, 0)
                                }
                            }
                            if (hasNonFinite) {
                                value = Array.isArray(def.default) ? copyArrayRange(def.default) : [0,0,0,1]
                            }
                        } else if (node && node.type === 'Color') {
                            // Color nodes already have 4 components [r, g, b, a]
                            value = copyArrayRange(node.value)
                        } else {
                            if (node && node.type === 'Ident' && !stateValues.has(node.name)) {
                                pushDiag('S003', node)
                            } else if (node && node.type) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}()`)
                            }
                            value = def.default ? copyArrayRange(def.default) : [0,0,0,1]
                        }
                        defineOwnProp(args, argKey, value)
                    } else if (def.type === 'boolean') {
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for boolean parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default !== undefined ? !!def.default : false)
                            continue
                        }
                        let value
                        if (node && node.type === 'Boolean') {
                            value = !!node.value
                        } else if (node && node.type === 'Number') {
                            value = node.value !== 0
                        } else if (node && node.type === 'Func') {
                            try {
                                const fn = new Function('state', `with(state){ return ${node.src}; }`)
                                // _ast keeps the source text for the unparser.
                                value = {fn: (state) => !!fn(state), _ast: node}
                            } catch {
                                pushDiag('S001', node, `Invalid function for '${def.name}': '${node.src?.slice(0, 50) || 'unknown'}'`)
                                value = def.default !== undefined ? !!def.default : false
                            }
                        } else if (node && node.type === 'Ident' && stateValues.has(node.name)) {
                            const key = node.name
                            value = {fn: (state) => !!state[key]}
                        } else {
                            if (node && node.type === 'Ident' && !stateValues.has(node.name)) {
                                pushDiag('S003', node)
                            } else if (node && node.type && node.type !== 'Ident') {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}()`)
                            }
                            value = def.default !== undefined ? !!def.default : false
                        }
                        defineOwnProp(args, argKey, value)
                    } else if (def.type === 'member') {
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for member/enum parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default)
                            continue
                        }
                        const prefix = normalizeMemberPath(def.enumPath || def.enum)
                        let path = null
                        let rawMemberPath = null
                        let invalidMemberNode = false
                        if (node && node.type === 'Member') {
                            const member = bareMemberName(node, def)
                            if (member !== undefined) {
                                defineOwnProp(args, argKey, choiceValue(parameterChoices(def), member))
                                continue
                            }
                            path = normalizeMemberPath(node.path)
                            rawMemberPath = path ? copyArrayRange(path) : null
                        } else if (node && node.type === 'Number') {
                            if (typeof node.value !== 'number' || !Number.isFinite(node.value)) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}() (got ${node.value}, requires a finite number)`)
                                invalidMemberNode = true
                            } else {
                                defineOwnProp(args, argKey, node.value)
                                continue
                            }
                        } else if (node && node.type === 'Boolean') {
                            defineOwnProp(args, argKey, node.value ? 1 : 0)
                            continue
                        } else if (node?.type === 'Ident' && isOwnChoice(def, node.name)) {
                            defineOwnProp(args, argKey, choiceValue(parameterChoices(def), node.name))
                            continue
                        } else if (node && node.type === 'Ident' && stateValues.has(node.name)) {
                            const key = node.name
                            defineOwnProp(args, argKey, {fn: (state) => state[key]})
                            continue
                        } else if (node && node.type === 'Ident') {
                            path = [node.name]
                        } else if (node) {
                            invalidMemberNode = true
                            pushDiag('S001', node, `Invalid enum value for '${def.name}' in ${call.name}()`)
                        }
                        if (!path) {
                            path = normalizeMemberPath(def.default)
                        }
                        let resolved = path ? resolveEnum(path) : undefined
                        if (resolved && resolved.type === 'Number') { resolved = resolved.value }
                        if (resolved && resolved.type === 'Boolean') { resolved = resolved.value ? 1 : 0 }
                        if (typeof resolved !== 'number') {
                            path = applyEnumPrefix(path || [], prefix)
                            resolved = path ? resolveEnum(path) : undefined
                            if (resolved && resolved.type === 'Number') { resolved = resolved.value }
                            if (resolved && resolved.type === 'Boolean') { resolved = resolved.value ? 1 : 0 }
                        }
                        const resolvedFromInput = typeof resolved === 'number'
                        if (!resolvedFromInput) {
                            if (node && !invalidMemberNode) {
                                if (node.type === 'Ident') {
                                    unknownChoice(node, def)
                                } else if (node.type === 'Member') {
                                    if (prefix && rawMemberPath && !pathStartsWith(rawMemberPath, prefix)) {
                                        pushDiag('S001', node, `Invalid enum value for '${def.name}': expected path starting with '${joinOwnArray(prefix, '.')}'`)
                                    } else {
                                        pushDiag('S001', node, `Invalid enum value '${memberPathName(rawMemberPath) || ''}' for '${def.name}' in ${call.name}()`)
                                    }
                                }
                            }
                            const fallback = normalizeMemberPath(def.default)
                            let fallbackValue = fallback ? resolveEnum(fallback) : undefined
                            if (fallbackValue && fallbackValue.type === 'Number') {
                                fallbackValue = fallbackValue.value
                            }
                            if (fallbackValue && fallbackValue.type === 'Boolean') {
                                fallbackValue = fallbackValue.value ? 1 : 0
                            }
                            if (typeof fallbackValue === 'number') {
                                resolved = fallbackValue
                            } else {
                                resolved = 0
                            }
                        }
                        defineOwnProp(args, argKey, resolved)
                        if (node && node.type === 'Member' && resolvedFromInput && path) {
                            node.path = copyArrayRange(path)
                        }
                    } else if (def.type === 'volume') {
                        // Volume reference parameter (vol0-vol7 or "none")
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for volume parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default ? { kind: 'vol', name: def.default } : null)
                            continue
                        }
                        let value = null
                        // Handle Read3D nodes with single arg (read3d(vol0) for param use)
                        if (node && (node.type === 'Read' || node.type === 'Read3D')) {
                            rejectValueId(node)
                            if (node._skip && typeof node._skip === 'object' && containsRandom(node._skip)) {
                                pushDiag('S013', node, 'A random call cannot set _skip')
                            }
                        }
                        if (node && node.type === 'Read3D' && node.tex3d && !node.geo) {
                            if (containsRandom(node.tex3d)) {
                                pushDiag('S013', node, 'A random call cannot choose a surface')
                                value = def.default ? { kind: 'vol', name: def.default } : null
                            } else {
                                const volName = node.tex3d.name
                                if (/^vol[0-7]$/.test(volName)) {
                                    value = { kind: 'vol', name: volName }
                                } else {
                                    pushDiag('S001', node, `Invalid volume reference '${volName}' in read3d() for '${def.name}' - expected vol0-vol7`)
                                    value = def.default ? { kind: 'vol', name: def.default } : null
                                }
                            }
                        } else if (node && node.type === 'VolRef') {
                            value = { kind: 'vol', name: node.name }
                        } else if (node && node.type === 'Ident') {
                            if (node.name === 'none') {
                                value = { kind: 'vol', name: 'none' }
                            } else if (/^vol[0-7]$/.test(node.name)) {
                                value = { kind: 'vol', name: node.name }
                            } else {
                                pushDiag('S001', node, `Invalid volume reference '${node.name}' for '${def.name}' - expected vol0-vol7 or none`)
                                value = def.default ? { kind: 'vol', name: def.default } : null
                            }
                        } else if (node) {
                            const nodeName = node.name ?? memberPathName(node.path) ?? node.value ?? node.type ?? 'invalid'
                            pushDiag('S001', node, `Invalid volume reference '${nodeName}' for '${def.name}' - expected vol0-vol7 or none`)
                            value = def.default ? { kind: 'vol', name: def.default } : null
                        } else if (def.default) {
                            value = { kind: 'vol', name: def.default }
                        }
                        defineOwnProp(args, argKey, value)
                    } else if (def.type === 'geometry') {
                        // Geometry reference parameter (geo0-geo7 or "none")
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for geometry parameter '${def.name}'`)
                            defineOwnProp(args, argKey, def.default ? { kind: 'geo', name: def.default } : null)
                            continue
                        }
                        let value = null
                        // Handle Read3D nodes with single arg (read3d(geo0) for param use)
                        if (node && (node.type === 'Read' || node.type === 'Read3D')) {
                            rejectValueId(node)
                            if (node._skip && typeof node._skip === 'object' && containsRandom(node._skip)) {
                                pushDiag('S013', node, 'A random call cannot set _skip')
                            }
                        }
                        if (node && node.type === 'Read3D' && node.tex3d && !node.geo) {
                            if (containsRandom(node.tex3d)) {
                                pushDiag('S013', node, 'A random call cannot choose a surface')
                                value = def.default ? { kind: 'geo', name: def.default } : null
                            } else {
                                const geoName = node.tex3d.name
                                if (/^geo[0-7]$/.test(geoName)) {
                                    value = { kind: 'geo', name: geoName }
                                } else {
                                    pushDiag('S001', node, `Invalid geometry reference '${geoName}' in read3d() for '${def.name}' - expected geo0-geo7`)
                                    value = def.default ? { kind: 'geo', name: def.default } : null
                                }
                            }
                        } else if (node && node.type === 'GeoRef') {
                            value = { kind: 'geo', name: node.name }
                        } else if (node && node.type === 'Ident') {
                            if (node.name === 'none') {
                                value = { kind: 'geo', name: 'none' }
                            } else if (/^geo[0-7]$/.test(node.name)) {
                                value = { kind: 'geo', name: node.name }
                            } else {
                                pushDiag('S001', node, `Invalid geometry reference '${node.name}' for '${def.name}' - expected geo0-geo7 or none`)
                                value = def.default ? { kind: 'geo', name: def.default } : null
                            }
                        } else if (node) {
                            const nodeName = node.name ?? memberPathName(node.path) ?? node.value ?? node.type ?? 'invalid'
                            pushDiag('S001', node, `Invalid geometry reference '${nodeName}' for '${def.name}' - expected geo0-geo7 or none`)
                            value = def.default ? { kind: 'geo', name: def.default } : null
                        } else if (def.default) {
                            value = { kind: 'geo', name: def.default }
                        }
                        defineOwnProp(args, argKey, value)
                    } else if (def.type === 'string') {
                        // STRICT STRING PARAMETER VALIDATION
                        // Extract func name from opName (e.g., "filter.text" -> "text")
                        const funcName = opName.includes('.') ? lastOwnItem(opName.split('.')) : opName
                        const allowlistKey = `${funcName}.${def.name}`

                        if (!ALLOWED_STRING_PARAMS.has(allowlistKey)) {
                            pushDiag('S001', node || original, `String parameter '${def.name}' on effect '${funcName}' is NOT in the allowed string params list. String params are strictly controlled - use enums or choices instead.`)
                            defineOwnProp(args, argKey, def.default)
                            continue
                        }

                        // String type parameters - only accept String AST nodes or use default
                        let value
                        if (node && node.type === 'String') {
                            value = node.value
                        } else if (def.choices && (node?.type === 'Ident' || node?.type === 'Member')) {
                            const name = node.type === 'Ident' ? node.name : bareMemberName(node, def)
                            value = choiceValue(parameterChoices(def), name)
                            if (typeof value !== 'string') {
                                unknownChoice(node, def, 'S001')
                                value = def.default
                            }
                        } else if (node) {
                            pushDiag('S001', node, `String parameter '${def.name}' requires a quoted string literal, got ${node.type}`)
                            value = def.default
                        } else {
                            value = def.default
                        }
                        defineOwnProp(args, argKey, value)
                    } else {
                        // Numeric types - REJECT String nodes
                        if (node && node.type === 'String') {
                            pushDiag('S001', node, `String literal not allowed for numeric parameter '${def.name}' - strings are only valid for type: "string" parameters`)
                            defineOwnProp(args, argKey, def.default)
                            continue
                        }
                        let value
                        const numericDefault = () => {
                            const key = def.defaultFrom
                            return key && Object.hasOwn(args, key) && args[key] !== undefined ? args[key] : def.default
                        }
                        const coerceIntArg = (raw) => {
                            const coerced = coerceDiscreteInt(raw, { min: def.min, max: def.max })
                            if (!coerced.ok) {
                                const detail = coerced.reason === 'non-finite'
                                    ? `Integer parameter '${def.name}' in ${call.name}() requires a finite number (got ${raw})`
                                    : `Integer parameter '${def.name}' in ${call.name}() must round to an exact integer within |value| < ${DISCRETE_INT_LIMIT} (got ${raw})`
                                pushDiag('S016', node, detail)
                                return { ok: false, value: def.default }
                            }
                            if (coerced.outOfRange) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}() (got ${coerced.rounded}, clamped to ${coerced.value})`)
                            }
                            return { ok: true, value: coerced.value }
                        }
                        const coerceChoice = raw => {
                            if (def.type === 'int') return coerceIntArg(raw).value
                            const clamped = clamp(raw, def.min, def.max)
                            if (clamped !== raw) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}() (got ${raw}, clamped to ${clamped})`)
                            }
                            return clamped
                        }
                        if (node && (node.type === 'Number' || node.type === 'Boolean')) {
                            const raw = node.type === 'Boolean' ? (node.value ? 1 : 0) : node.value
                            if (def.type === 'int') {
                                const coerced = coerceIntArg(raw)
                                value = coerced.value
                                if (coerced.ok && node._varRef) {
                                    value = { _varRef: node._varRef, value }
                                }
                            } else if (!Number.isFinite(raw)) {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}() (got ${raw}, requires a finite number)`)
                                value = numericDefault()
                                if (node._varRef) {
                                    value = { _varRef: node._varRef, value }
                                }
                            } else {
                                value = raw
                                const clamped = clamp(value, def.min, def.max)
                                if (clamped !== value) {
                                    pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}() (got ${value}, clamped to ${clamped})`)
                                }
                                value = clamped
                                // Preserve variable reference marker for unparser round-trip
                                if (node._varRef) {
                                    value = { _varRef: node._varRef, value }
                                }
                            }
                        } else if (node && node.type === 'Func') {
                            try {
                                const body = `with(state){ return ${node.src}; }`
                                let fn
                                if (def.type === 'int') {
                                    const evaluate = new Function('state', 'seed', body)
                                    fn = (state) => evaluate(state, callSeed)
                                } else {
                                    fn = new Function('state', body)
                                }
                                // _ast keeps the source text for the unparser.
                                value = {fn, min:def.min, max:def.max, _ast: node}
                            } catch {
                                pushDiag('S001', node, `Invalid function for '${def.name}': '${node.src?.slice(0, 50) || 'unknown'}'`)
                                value = def.default
                            }
                        } else if (node && node.type === 'Oscillator') {
                            value = compileAutomationDescriptor(node)
                        } else if (node && node.type === 'Midi') {
                            value = compileAutomationDescriptor(node)
                        } else if (node && node.type === 'Audio') {
                            value = compileAutomationDescriptor(node)
                        } else if (node && node.type === 'Member') {
                            const member = bareMemberName(node, def)
                            const cur = member === undefined ? resolveEnum(node.path) : choiceValue(parameterChoices(def), member)
                            if (typeof cur === 'number' || typeof cur === 'boolean') {
                                value = coerceChoice(Number(cur))
                            } else {
                                pushDiag('S001', node, `Cannot resolve enum value for '${def.name}': '${memberPathName(node?.path) || node?.name || 'unknown'}'`)
                                value = def.default
                            }
                        } else if (node && node.type === 'Ident' && stateValues.has(node.name) && !isOwnChoice(def, node.name)) {
                            const key = node.name
                            const fn = def.type === 'int' && key === 'seed'
                                ? (state) => state.seed ?? callSeed
                                : (state) => state[key]
                            value = {fn, min:def.min, max:def.max, _ast: node}
                        } else if (node?.type === 'Ident' && (def.enum || def.enumPath || def.choices)) {
                            const resolved = choiceValue(parameterChoices(def), node.name)
                            if (typeof resolved === 'number') {
                                value = coerceChoice(resolved)
                            } else {
                                unknownChoice(node, def)
                                value = def.default
                            }
                        } else {
                            if (node && node.type === 'Ident' && !stateValues.has(node.name)) {
                                pushDiag('S003', node)
                            } else if (node && node.type && node.type !== 'Ident') {
                                pushDiag('S002', node, `Argument out of range for '${def.name}' in ${call.name}()`)
                            }
                            value = numericDefault()
                        }
                        defineOwnProp(args, argKey, value)
                    }
                }

                // The element's own seed is kept for the unparser.
                if (kw && kw._seed !== undefined) {
                    if (elementSeed !== null) args._seed = elementSeed
                    seen.add('_seed')
                }

                // Effect seeds the program did not set inherit from the
                // scope's seed: a draw over the parameter's whole-number range.
                let inheritedSeeds = null
                for (const def of ownArrayItems(inheritable)) {
                    if (!Number.isFinite(def.min) || !Number.isFinite(def.max)) continue
                    const key = restartsKeys || absoluteKey
                        ? joinKey(elementKey, paramKey(def.name), 'inherit')
                        : joinScopeKey(keyScope, elementKey, paramKey(def.name), 'inherit')
                    draws = true
                    defineOwnProp(args, def.name, randIntFrom(drawU32(callSeed, key), Math.ceil(def.min), Math.floor(def.max)))
                    inheritedSeeds = inheritedSeeds || {}
                    defineOwnProp(inheritedSeeds, def.name, true)
                }

                // The element id (`_id:` meta-argument)
                if (kw && kw._id !== undefined) {
                    elementId(kw._id, call, args)
                    seen.add('_id')
                }

                // Migrated draw-key origin (`_drawOp:` meta-argument)
                if (kw && kw._drawOp !== undefined) {
                    const originNode = kw._drawOp
                    if (containsRandom(originNode)) {
                        pushDiag('S013', original, 'A random call cannot set _drawOp: it must be a literal string')
                    } else if (originNode?.type !== 'String' || originNode._varRef !== undefined || typeof originNode.value !== 'string') {
                        pushDiag('S001', originNode?.loc ? originNode : original, '_drawOp must be a literal string naming a migrated effect op')
                    } else {
                        const origin = decodeJsonStringLiteralContent(originNode.value)
                        if (!isValidDrawOrigin(origin, opName, migrationEntries)) {
                            pushDiag('S001', originNode.loc ? originNode : original, `_drawOp '${origin}' is not a recorded migration origin for '${opName}'`)
                        } else {
                            args._drawOp = origin
                        }
                    }
                    seen.add('_drawOp')
                }

                // Handle _skip meta-argument (skip this step in the pipeline)
                if (kw && kw._skip !== undefined) {
                    const skipNode = substitute(kw._skip)
                    args._skip = false
                    if (containsRandom(skipNode)) {
                        pushDiag('S013', original, 'A random call cannot set _skip')
                    } else if (skipNode?.type === 'Boolean' && typeof skipNode.value === 'boolean') {
                        args._skip = skipNode.value
                    } else {
                        pushDiag('S001', original, '_skip must be a boolean')
                    }
                    seen.add('_skip')
                }

                if (kw) {
                    for (const key of ownArrayItems(Object.keys(kw))) {
                        if (!seen.has(key)) {
                            pushDiag('S001', kw[key], `Unknown argument '${key}' for ${call.name}()`)
                        }
                    }
                }

                // Positionals left over after every slot is filled correspond to
                // no parameter, so they would bind to nothing. On 2.x that is an
                // error: a program that passes them does not compile.
                if (bindings.consumed < safeArrayLength(call.args)) {
                    const extra = Object.hasOwn(call.args, bindings.consumed) ? call.args[bindings.consumed] : undefined
                    pushDiag('S009', extra || call, `Too many positional arguments for ${call.name}(): '${call.name}' takes ${specArgs.length}`)
                }
                const hook = typeof call.name === 'string' && Object.hasOwn(validatorHooks, call.name)
                    ? validatorHooks[call.name]
                    : null
                if (typeof hook === 'function') {
                    const starterInfo = getStarterInfo(original)
                    const hookResult = hook({
                        call,
                        originalCall: original,
                        args,
                        writeName,
                        from: fromInput,
                        allocateTemp: () => tempIndex++,
                        addStep: (step) => {
                            if (step && typeof step === 'object') {
                                appendOwnArrayItem(chain, step)
                            }
                        },
                        addState: (state) => {
                            if (state && typeof state === 'object') {
                                appendOwnArrayItem(states, state)
                            }
                        },
                        pushDiagnostic: pushDiag,
                        states,
                        starter: starterInfo
                    })
                    if (hookResult && hookResult.handled) {
                        if (hookResult.current !== undefined && hookResult.current !== null) {
                            current = hookResult.current
                        }
                        continue
                    }
                }
                const idx = tempIndex++
                const namespaceSnapshot = buildNamespaceSnapshot(call.namespace)
                const step = {op: opName, args, from: fromInput, temp: idx}
                // The element's names, for a host that names it: its occurrence
                // name, its key name and, in a part body, its use path. A step
                // whose element comes from a let has none.
                // A call of a let's name, for a save to write back by name.
                // Not enumerable, so the compiled output is unchanged.
                const letCallName = call.letCallName ?? original.letCallName
                if (letCallName) {
                    Object.defineProperty(step, 'letCall', { __proto__: null, value: letCallName })
                    Object.defineProperty(step, 'letCallOp', { __proto__: null, value: opName })
                    // The parameters written where the let is called; the let
                    // supplies the others.
                    const site = buildSet(call.letCallSite ?? original.letCallSite)
                    const supplied = filterOwnArray(bindings, b => b.node !== undefined && site.has(b.node))
                    Object.defineProperty(step, 'letCallKeys', { __proto__: null, value: mapOwnArray(supplied, b => b.def.name) })
                    if (call.kwargs?._id?._letIdOrigin !== undefined) Object.defineProperty(step, 'letCallIdFromLet', { __proto__: null, value: true })
                    if (call.letDrawOpFromLet ?? original.letDrawOpFromLet) Object.defineProperty(step, 'letCallDrawOpFromLet', { __proto__: null, value: true })
                    if (call.letSkips ?? original.letSkips) Object.defineProperty(step, 'letSkips', { __proto__: null, value: true })
                }
                if (!heldByLet) {
                    step.occurrence = occurrence
                    step.keyName = keyName
                    if (usePath.length > 0) step.usePath = mapOwnArray(usePath, u => u.name)
                }
                if (namespaceSnapshot) { step.namespace = namespaceSnapshot }
                if (original.leadingComments) { step.leadingComments = original.leadingComments }
                // Preserve raw kwargs from original AST for automation UI extraction
                if (original.kwargs && Object.keys(original.kwargs).length > 0) {
                    step.rawKwargs = original.kwargs
                }
                // Sidecar source-form metadata for unparser round-trip.
                // Absent when no arg used a source-tagged input form, so
                // existing programs add no new fields to compiled output.
                if (argSources) { step.argSources = argSources }
                if (randomSources) { step.randomSources = randomSources }
                if (authoredSeeds.length) { step.authoredSeeds = authoredSeeds }
                if (inheritedSeeds) { step.inheritedSeeds = inheritedSeeds }
                if (starterHasInput && !isLegacy1x) {
                    step.inlineStarter = true
                    if (authoredInputs.length) { step.authoredInputs = authoredInputs }
                }
                // The values a let call compiled to, so a save can tell which
                // a host has changed in place since. Not enumerable.
                if (step.letCall) {
                    const letCallArgs = {}
                    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(args))) {
                        defineOwnProp(letCallArgs, key, argValueKey(value))
                    }
                    Object.defineProperty(step, 'letCallArgs', { __proto__: null, value: letCallArgs })
                }
                if (symbolLets.size > 0 || letSources.size > 0) {
                    Object.defineProperty(step, 'letBindings', { __proto__: null, value: copyMap(symbolLets) })
                }
                if (partUseIds.length > 0) {
                    Object.defineProperty(step, 'partUseKey', { __proto__: null, value: joinOwnArray(partUseIds, '/') })
                }
                if (original) {
                    Object.defineProperty(step, 'sourceCall', { __proto__: null, value: original })
                    const sourceArgValues = vectorBindings ?? {}
                    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(original.kwargs || {}))) {
                        if (value?.type === 'Ident' && Object.hasOwn(args, key)) {
                            defineOwnProp(sourceArgValues, key, argValueKey(args[key]))
                        }
                    }
                    const sourceArgs = original.args
                    if (safeArrayLength(sourceArgs) > 0) {
                        const positionalMap = new Map()
                        for (const b of ownArrayItems(bindings)) {
                            if (b.node !== undefined) {
                                const posIdx = ownIndexOf(sourceArgs, b.node)
                                if (posIdx !== -1) {
                                    if (!positionalMap.has(posIdx)) positionalMap.set(posIdx, [])
                                    appendOwnArrayItem(positionalMap.get(posIdx), b.def.name)
                                    if (b.node?.type === 'Ident' && Object.hasOwn(args, b.def.name) && !Object.hasOwn(sourceArgValues, b.def.name)) {
                                        defineOwnProp(sourceArgValues, b.def.name, argValueKey(args[b.def.name]))
                                    }
                                }
                            }
                        }
                        if (positionalMap.size > 0) {
                            Object.defineProperty(step, 'sourcePositionalParams', { __proto__: null, value: positionalMap })
                        }
                    }
                    if (step.letCall) {
                        const savedArgRefs = {}
                        const callSiteKeys = step.letCallKeys || []
                        for (const b of ownArrayItems(bindings)) {
                            const def = b.def
                            const key = def.name
                            if (!Object.hasOwn(args, key) || Object.hasOwn(sourceArgValues, key)) continue
                            if (ownIndexOf(callSiteKeys, key) !== -1) continue
                            const argVal = args[key]
                            if (isPlainRecord(argVal) && typeof ownProp(argVal, '_varRef') === 'string' && Object.hasOwn(argVal, 'value')) {
                                const varRef = argVal._varRef
                                if (!MAP_HAS.call(symbols, varRef)) continue
                                const liveScalar = storedSavedScalarValue(def, MAP_GET.call(symbols, varRef))
                                if (liveScalar !== undefined && Object.is(liveScalar, argVal.value)) {
                                    defineOwnProp(sourceArgValues, key, argValueKey(argVal))
                                    defineOwnProp(savedArgRefs, key, varRef)
                                }
                                continue
                            }
                            if (!SET_HAS.call(SAVED_ARG_VALUE_TYPES, def.type) && b.node?.type !== 'ArrayLiteral') continue
                            const varRef = b.node?._varRef
                            if (typeof varRef !== 'string' || !MAP_HAS.call(symbols, varRef)) continue
                            const liveValue = storedSavedArgValue(def.type, MAP_GET.call(symbols, varRef))
                            const compiledKey = argValueKey(argVal)
                            if (liveValue !== undefined && argValueKey(liveValue) === compiledKey) {
                                defineOwnProp(sourceArgValues, key, compiledKey)
                                defineOwnProp(savedArgRefs, key, varRef)
                            }
                        }
                        if (Object.keys(savedArgRefs).length > 0) {
                            Object.defineProperty(step, 'savedArgRefs', { __proto__: null, value: savedArgRefs })
                        }
                    }
                    if (Object.keys(sourceArgValues).length > 0) {
                        // A resolved value can lose its let name (notably a
                        // colour becomes an array, or a surface/vol/geo binding
                        // resolves to its target ref). Keep its original value so
                        // the unparser can preserve an unchanged authored let,
                        // while still writing a host edit as a literal.
                        Object.defineProperty(step, 'sourceArgValues', { __proto__: null, value: sourceArgValues })
                    }
                }
                if (skippingMaybe && step.from != null) {
                    const boundSkip = !step.letCall && Boolean(step.sourceArgValues
                        && Object.hasOwn(step.sourceArgValues, '_skip')
                        && typeof ownProp(args, '_skip') === 'boolean')
                    const boundValue = boundSkip || someOwnArray(bindings, ({ def, node }) => {
                        const key = def.name
                        if (node?.type === 'Oscillator' && node.speed?.type === 'Ident') {
                            return Number.isFinite(ownProp(ownProp(args, key), 'speed'))
                        }
                        if (node?.type === 'Midi' || node?.type === 'Ident') {
                            const ast = ownProp(ownProp(args, key), '_ast')
                            if (ownProp(ast, 'type') === 'Midi') {
                                return node.type === 'Ident' || someOwnArray(Object.keys(ast),
                                    field => typeof ownProp(ownProp(ast, field), '_varRef') === 'string')
                            }
                        }
                        const value = ownProp(args, key)
                        if (ownProp(value, 'type') === 'Oscillator') {
                            const ast = ownProp(value, '_ast')
                            if (node?.type === 'Ident' && ownProp(ast, '_varRef') === node.name) return true
                            if (typeof ownProp(ownProp(ast, 'min'), '_varRef') === 'string'
                                || typeof ownProp(ownProp(ast, 'max'), '_varRef') === 'string') return true
                            if (node?.type === 'Oscillator') {
                                for (let j = 0; j < SKIPPED_OSC_FIELDS.length; j++) {
                                    const field = SKIPPED_OSC_FIELDS[j]
                                    if (ownProp(node, field)?.type === 'Ident' && Number.isFinite(ownProp(value, field))) return true
                                }
                            }
                            return false
                        }
                        if (ownProp(value, 'type') === 'Audio') {
                            const ast = ownProp(value, '_ast')
                            if (node?.type === 'Ident' && ownProp(ast, '_varRef') === node.name) return true
                            return someOwnArray(AUTOMATION_FIELDS.Audio, field =>
                                field !== 'name' && field !== 'id' && typeof ownProp(ownProp(ast, field), '_varRef') === 'string')
                        }
                        if (!step.sourceArgValues || !Object.hasOwn(step.sourceArgValues, key)) return false
                        if (SET_HAS.call(SAVED_ARG_VALUE_TYPES, def.type)) return true
                        if (typeof ownProp(value, '_varRef') === 'string' && Number.isFinite(ownProp(value, 'value'))) return true
                        const isEnumDef = ownProp(def, 'type') === 'member' || Boolean(ownProp(def, 'enum')) || Boolean(ownProp(def, 'choices'))
                        return isEnumDef && (typeof value === 'number' || typeof value === 'string' || ownProp(value, 'type') === 'Member')
                    })
                    if (step.letCall || boundValue) appendOwnArrayItem(skippedAliases ??= [], step)
                }
                appendOwnArrayItem(chain, step)
                current = idx
            }
            return current
        }

        const finalIndex = processChain(stmt.chain, null)
        let writeSurf = null
        if (stmt.write) {
            writeSurf = {kind:'output', name: stmt.write.name}
        }
        const plan = {chain, write: writeSurf, write3d: write3dTarget, final: finalIndex, states}
        // Preserve plan-level leading comments (from the statement)
        if (stmt.leadingComments) { plan.leadingComments = stmt.leadingComments }
        return plan
    }

    function compileBlock(body) {
        const result = []
        // A `let` inside a block applies to the rest of that block only, so a
        // block cannot change how statements outside it compile.
        const shadowed = new Map()
        const bodyLen = safeArrayLength(body)
        for (let i = 0; i < bodyLen; i++) {
            if (!Object.hasOwn(body, i)) continue
            const s = body[i]
            if (!s || typeof s !== 'object') continue
            if (s.type === 'VarAssign') {
                if (!shadowed.has(s.name)) {
                    shadowed.set(s.name, {
                        hasSymbol: symbols.has(s.name),
                        symbol: symbols.get(s.name),
                        hasLet: symbolLets.has(s.name),
                        letBinding: symbolLets.get(s.name)
                    })
                }
                declareVar(s)
                // Kept as the parser node, like the top-level `vars` entries
                appendOwnArrayItem(result, s)
                continue
            }
            const compiled = compileStmt(s)
            if (compiled) appendOwnArrayItem(result, compiled)
        }
        for (const { 0: name, 1: previous } of MAP_ENTRIES.call(shadowed)) {
            if (previous.hasSymbol) symbols.set(name, previous.symbol)
            else symbols.delete(name)
            if (previous.hasLet) symbolLets.set(name, previous.letBinding)
            else symbolLets.delete(name)
        }
        return result
    }

    // Only true is stored on the compiled reader. Remember a bound false
    // separately so a later edit to the declaration can still mute the reader.
    function readerSkip(original, args) {
        if (original._skip === true) {
            args._skip = true
        } else if (original._skip && typeof original._skip === 'object') {
            const node = substitute(original._skip)
            if (containsRandom(node)) {
                pushDiag('S013', original, 'A random call cannot set _skip')
            } else if (node?.type === 'Boolean') {
                if (node.value === true) args._skip = true
                if (node._varRef) return node.value
            }
        }
    }

    // Keep the original statement or surface call for control-flow expressions
    // and argument comments without changing the public compiled shape.
    function withSource(plan, stmt) {
        Object.defineProperty(plan, 'source', { __proto__: null, value: stmt, enumerable: false })
        return plan
    }

    // A camera() call statement: the program camera of a program with no
    // scene. It writes no surface, so it has no write().
    function isCameraStatement(stmt) {
        return stmt?.chain?.length === 1 && stmt.chain[0]?.type === 'Call' &&
            stmt.chain[0].name === 'camera' && !stmt.write && !stmt.write3d
    }

    // Record the program's camera statement. Its let names resolve as an
    // effect argument's do, array elements included, which substitute()
    // otherwise leaves as written outside scene(). The scene compiler reads
    // the resolved call (compileProgramCamera); the unparser writes `source`.
    function declareCameraStatement(stmt) {
        const call = stmt.chain[0]
        reportReadsBeforeLet(stmt.chain)
        const resolved = useResolvedElements(substitute(clone(call)))
        appendOwnArrayItem(cameraDeclarations, { node: call, kind: 'statement' })
        if (!cameraStatement) {
            // Its statement order, as the parser counted it: the plans, lets
            // and parts written before it.
            cameraStatement = {
                source: stmt,
                call: resolved,
                planIndex: stmt.planIndex ?? plans.length,
                varsBefore: stmt.varsBefore ?? 0,
                partsBefore: stmt.partsBefore ?? 0
            }
        }
        for (const signal of ownArrayItems(collectSceneIds(resolved, tempIndex - 0.5))) {
            appendOwnArrayItem(cameraIdSteps, signal)
        }
    }

    function compileStmt(stmt) {
        if (!stmt || typeof stmt !== 'object') return null
        if (isCameraStatement(stmt)) {
            // Statements inside a block, a branch or a part body reach here.
            pushDiag('S001', stmt.chain[0], 'camera() is a program statement: write it in the program body, not inside a block')
            return null
        }
        if (stmt.type === 'IfStmt') {
            const ifKey = `if_${++ifCount}`
            const resolveCondition = (condition, k) => {
                if (!containsRandom(condition)) return condition
                return resolveRandomAt(substitute(clone(condition)), joinKey(ifKey, `cond${k}`)) ?? {type: 'Boolean', value: false}
            }
            const inBranch = (k, body) => {
                appendOwnArrayItem(keyScope, `${ifKey}/b${k}`)
                try {
                    return compileBlock(body)
                } finally {
                    popOwnItem(keyScope)
                }
            }
            reportReadsBeforeLet(stmt.condition)
            const cond = evalCondition(resolveCondition(stmt.condition, 0))
            let hasBoundCond = stmt.condition?.type === 'Ident' && typeof cond === 'boolean'
            const ifEntry = ['if', joinScopeKey(keyScope, ifKey), typeof cond === 'boolean' ? cond : 'dynamic']
            appendOwnArrayItem(compileDecisions, ifEntry)
            let staticTaken = cond === true ? 0 : -1
            const beforeThen = compileDecisions.length
            const thenBranch = inBranch(0, stmt.then)
            if (cond === false) compileDecisions.length = beforeThen
            const elif = []
            let branch = 0
            const rawElif = ownProp(stmt, 'elif')
            const elifLen = safeArrayLength(rawElif)
            for (let ei = 0; ei < elifLen; ei++) {
                if (!Object.hasOwn(rawElif, ei)) continue
                const e = rawElif[ei]
                if (!e || typeof e !== 'object') continue
                branch++
                reportReadsBeforeLet(e.condition)
                const eCond = evalCondition(resolveCondition(e.condition, branch))
                if (e.condition?.type === 'Ident' && typeof eCond === 'boolean') hasBoundCond = true
                const reachable = staticTaken === -1
                if (reachable) {
                    appendOwnArrayItem(ifEntry, typeof eCond === 'boolean' ? eCond : 'dynamic')
                    if (eCond === true) staticTaken = branch
                }
                const beforeElif = compileDecisions.length
                const eThen = inBranch(branch, e.then)
                if (!reachable || eCond === false) compileDecisions.length = beforeElif
                appendOwnArrayItem(elif, {cond: eCond, then: eThen})
            }
            const beforeElse = compileDecisions.length
            const elseBranch = inBranch(branch + 1, stmt.else)
            if (staticTaken !== -1) compileDecisions.length = beforeElse
            const compiled = withSource({type:'Branch', cond, then: thenBranch, elif, else: elseBranch}, stmt)
            if (skippingMaybe && hasBoundCond) appendOwnArrayItem(skippedAliases ??= [], compiled)
            return compiled
        }
        if (stmt.type === 'Break') {
            return withSource({type:'Break'}, stmt)
        }
        if (stmt.type === 'Continue') {
            return withSource({type:'Continue'}, stmt)
        }
        if (stmt.type === 'Return') {
            const node = {type:'Return'}
            if (stmt.value) {
                reportReadsBeforeLet(stmt.value)
                node.value = evalExpr(stmt.value)
            }
            const compiled = withSource(node, stmt)
            const binding = stmt.value?.type === 'Ident' && WEAK_MAP_GET.call(returnBindings, MAP_GET.call(symbols, stmt.value.name))
            if (binding) Object.defineProperty(compiled, 'returnBinding', { __proto__: null, value: binding })
            if (stmt.value?.type === 'Object') {
                let bindings
                for (const key of ownArrayItems(Object.keys(stmt.value.properties ?? {}))) {
                    const field = ownProp(stmt.value.properties, key)
                    if (field?.type !== 'Ident') continue
                    const target = MAP_GET.call(symbols, field.name)
                    const entry = WEAK_MAP_GET.call(returnBindings, target)
                    if (!entry) continue
                    if (target?.type === 'Call') {
                        const count = safeArrayLength(target.args)
                        if (target.name !== 'map' && target.name !== 'colorMix'
                            && !isNumericReturnSignal(target, count, SIGNAL_PARAMETERS, MATH_ARITY)
                            && !isReturnVectorCall(target, count) && !isReturnColorCall(target, count)) continue
                    } else if (target.type !== 'Object' && target.type !== 'ArrayLiteral' && entry.declaration.expr.type !== 'Ident') continue
                    bindings ??= Object.create(null)
                    bindings[key] = entry
                }
                if (bindings) Object.defineProperty(compiled, 'returnPropertyBindings', { __proto__: null, value: bindings })
            }
            if (skippingMaybe && stmt.value?.type === 'Ident') {
                const resolvedType = ownProp(node.value, 'type')
                const name = resolvedType === 'Call' && ownProp(node.value, 'name')
                const count = safeArrayLength(ownProp(node.value, 'args'))
                const retainedSignal = arg => ownProp(arg, 'type') === 'Call'
                    && (typeof ownProp(arg, '_varRef') === 'string' || (binding && ownProp(arg, '_varRef') === undefined))
                    && isNumericReturnSignal(arg, safeArrayLength(ownProp(arg, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)
                const literalMixEndpoint = arg => ownProp(arg, 'type') === 'Call'
                    && (!ownProp(arg, '_varRef') || typeof ownProp(arg, '_varRef') === 'string')
                    && ownProp(arg, 'name') === 'rgb' && safeArrayLength(ownProp(arg, 'args')) === 3
                const numericCall = resolvedType === 'Call' && (isReturnColorCall(node.value, count)
                    || (name === 'map' && count === 3 && !node.value.kwargs && Object.hasOwn(node.value.args, 0)
                        && (ownProp(node.value.args[0], 'type') === 'Number' || retainedSignal(node.value.args[0])))
                    || (name === 'colorMix' && count === 3 && !node.value.kwargs && binding?.wholeCalls
                        && Object.hasOwn(node.value.args, 0) && literalMixEndpoint(node.value.args[0])
                        && Object.hasOwn(node.value.args, 1) && literalMixEndpoint(node.value.args[1])
                        && Object.hasOwn(node.value.args, 2) && ((ownProp(node.value.args[2], 'type') === 'Number'
                            && (!ownProp(node.value.args[2], '_varRef') || typeof ownProp(node.value.args[2], '_varRef') === 'string'))
                            || retainedSignal(node.value.args[2])))
                    || (name === 'colorMix' && count === 3 && !node.value.kwargs
                        && Object.hasOwn(node.value.args, 0) && ownProp(node.value.args[0], 'type') === 'Call' && !ownProp(node.value.args[0], '_varRef')
                        && isReturnColorCall(node.value.args[0], safeArrayLength(ownProp(node.value.args[0], 'args')))
                        && Object.hasOwn(node.value.args, 1) && ownProp(node.value.args[1], 'type') === 'Call' && !ownProp(node.value.args[1], '_varRef')
                        && isReturnColorCall(node.value.args[1], safeArrayLength(ownProp(node.value.args[1], 'args')))
                        && Object.hasOwn(node.value.args, 2) && (ownProp(node.value.args[2], 'type') === 'Number' || retainedSignal(node.value.args[2])))
                    || isNumericReturnSignal(node.value, count, SIGNAL_PARAMETERS, MATH_ARITY))
                const vector = (name === 'vec2' || name === 'vec3' || name === 'vec4')
                    && (storedSavedArgValue(name, node.value)
                        || (isReturnVectorCall(node.value, count)
                            && someOwnArray(node.value.args, arg => arg?.type === 'Call'
                                && isNumericReturnSignal(arg, safeArrayLength(arg.args), SIGNAL_PARAMETERS, MATH_ARITY))))
                const automation = resolvedType === 'Audio' || resolvedType === 'Oscillator' || resolvedType === 'Midi'
                const numericArray = resolvedType === 'ArrayLiteral' && (binding?.elements || storedSavedArgValue(null, node.value))
                if (resolvedType === 'Number' || resolvedType === 'Boolean' || resolvedType === 'String' || resolvedType === 'Color'
                    || vector || numericCall || automation || numericArray || resolvedType === 'Object') {
                    appendOwnArrayItem(skippedAliases ??= [], compiled)
                }
            } else if (skippingMaybe && stmt.value?.type === 'Object'
                && someOwnArray(Object.keys(stmt.value.properties || {}), propKey => {
                    const field = ownProp(stmt.value.properties, propKey)
                    if (field?.type === 'Ident') return true
                    if (field?.type === 'Object') {
                        return someOwnArray(OBJECT_VALUES(field.properties || {}), leaf => leaf?.type === 'Ident')
                    }
                    if (field?.type === 'Call') {
                        const fieldCount = safeArrayLength(field.args)
                        const allowInlineMath = isNumericReturnSignal(field, fieldCount, SIGNAL_PARAMETERS, MATH_ARITY) || isReturnVectorCall(field, fieldCount)
                            || isReturnColorCall(field, fieldCount)
                        return (isInlineReturnPropertyCall(field, fieldCount, SIGNAL_PARAMETERS, MATH_ARITY)
                            && someOwnArray(field.args, arg => arg?.type === 'Ident'
                                || (allowInlineMath && arg?.type === 'Call'
                                    && isNestedReturnSignal(field, fieldCount, arg, safeArrayLength(arg.args), SIGNAL_PARAMETERS, MATH_ARITY)
                                    && someOwnArray(arg.args, inner => inner?.type === 'Ident'))))
                            || hasColorMixSignalReference(field)
                            || (!field.kwargs && fieldCount === 3
                                && isReturnMapInput(field, 3, SIGNAL_PARAMETERS.map)
                                && (hasMapRangeReference(field.args)
                                    || (field.args[0]?.type === 'Call'
                                        && isNumericReturnSignal(field.args[0], safeArrayLength(field.args[0].args), SIGNAL_PARAMETERS, MATH_ARITY)
                                        && someOwnArray(field.args[0].args, inner => inner?.type === 'Ident'))))
                    }
                    if (field?.type === 'Audio' || field?.type === 'Oscillator' || field?.type === 'Midi') {
                        const resField = ownProp(node.value?.properties, propKey)
                        if (ownProp(resField, 'type') !== field.type) return false
                        const fields = field.type === 'Audio'
                            ? ['min', 'max', 'channel']
                            : field.type === 'Oscillator'
                                ? ['min', 'max', 'speed', 'offset', 'seed']
                                : ['channel', 'min', 'max', 'sensitivity', 'cc', 'nrpn', 'members']
                        if (someOwnArray(fields, control => {
                            const srcControl = ownProp(field, control)
                            const resControl = ownProp(resField, control)
                            if (isInlineAutomationMath(field.type, control, srcControl, safeArrayLength(srcControl?.args), SIGNAL_PARAMETERS, MATH_ARITY)
                                && someOwnArray(srcControl.args, arg => arg?.type === 'Ident')) return true
                            if (srcControl?.type !== 'Ident' || ownProp(resControl, '_varRef') !== srcControl.name) return false
                            const type = ownProp(resControl, 'type')
                            if (type === 'Number') return Number.isFinite(ownProp(resControl, 'value'))
                            if ((control === 'min' || control === 'max') && type !== field.type
                                && (type === 'Midi' || type === 'Oscillator' || type === 'Audio')) {
                                return true
                            }
                            if (field.type === 'Oscillator' && (control === 'speed' || control === 'offset' || control === 'seed') && (type === 'Midi' || type === 'Audio')) return true
                            return field.type === 'Midi' && control === 'sensitivity' && (type === 'Oscillator' || type === 'Audio')
                        })) return true
                        const enumFields = field.type === 'Audio'
                            ? ['band']
                            : field.type === 'Oscillator'
                                ? ['oscType']
                                : ['mode', 'zone']
                        return someOwnArray(enumFields, control => {
                            const srcControl = ownProp(field, control)
                            const resControl = ownProp(resField, control)
                            const resType = ownProp(resControl, 'type')
                            return srcControl?.type === 'Ident'
                                && ownProp(resControl, '_varRef') === srcControl.name
                                && ((resType === 'Number' && Number.isFinite(ownProp(resControl, 'value')))
                                    || resType === 'Member' || resType === 'Ident')
                        })
                    }
                    return false
                })) {
                appendOwnArrayItem(skippedAliases ??= [], compiled)
            } else if (skippingMaybe && stmt.value?.type === 'Call' && stmt.value.name === 'colorMix'
                && ownProp(stmt.value.kwargs, 'amount')?.type === 'Ident'
                && safeArrayLength(stmt.value.args) <= 2) {
                appendOwnArrayItem(skippedAliases ??= [], compiled)
            } else if (skippingMaybe && stmt.value?.type === 'Call' && stmt.value.name === 'hsl' && stmt.value.kwargs
                && ((safeArrayLength(stmt.value.args) === 0
                    && someOwnArray(SIGNAL_PARAMETERS.hsl, key => ownProp(stmt.value.kwargs, key)?.type === 'Ident'))
                    || (isMixedReturnHslCall(stmt.value, safeArrayLength(stmt.value.args), SIGNAL_PARAMETERS.hsl)
                        && (someOwnArray(stmt.value.args, arg => arg?.type === 'Ident')
                            || someOwnArray(SIGNAL_PARAMETERS.hsl, key => ownProp(stmt.value.kwargs, key)?.type === 'Ident'))))) {
                appendOwnArrayItem(skippedAliases ??= [], compiled)
            } else if (skippingMaybe && stmt.value?.type === 'Call' && stmt.value.name === 'colorMix'
                && ((Array.isArray(stmt.value.args)
                    && ((Object.hasOwn(stmt.value.args, 0) && stmt.value.args[0]?.type === 'Ident')
                        || (Object.hasOwn(stmt.value.args, 1) && stmt.value.args[1]?.type === 'Ident')
                        || (Object.hasOwn(stmt.value.args, 2) && stmt.value.args[2]?.type === 'Ident'
                            && safeArrayLength(stmt.value.args) <= 4)))
                    || hasColorMixSignalReference(stmt.value)
                    || ownProp(stmt.value.kwargs, 'a')?.type === 'Ident'
                    || ownProp(stmt.value.kwargs, 'b')?.type === 'Ident')) {
                appendOwnArrayItem(skippedAliases ??= [], compiled)
            } else if (skippingMaybe && isReturnMapInput(stmt.value, safeArrayLength(stmt.value?.args), SIGNAL_PARAMETERS.map)
                && Object.hasOwn(stmt.value.args, 0) && (stmt.value.args[0]?.type === 'Ident'
                    || (!stmt.value.kwargs && safeArrayLength(stmt.value.args) === 3
                        && (hasMapRangeReference(stmt.value.args)
                            || (stmt.value.args[0]?.type === 'Call'
                                && isNumericReturnSignal(stmt.value.args[0], safeArrayLength(stmt.value.args[0].args), SIGNAL_PARAMETERS, MATH_ARITY)
                                && someOwnArray(stmt.value.args[0].args, inner => inner?.type === 'Ident')))))) {
                appendOwnArrayItem(skippedAliases ??= [], compiled)
            } else if (skippingMaybe && stmt.value?.type === 'Call' && !stmt.value.kwargs) {
                const args = stmt.value.args
                const count = safeArrayLength(args)
                const vector = isReturnVectorCall(stmt.value, count)
                const color = isReturnColorCall(stmt.value, count)
                const numericSignal = isNumericReturnSignal(stmt.value, count, SIGNAL_PARAMETERS, MATH_ARITY)
                if ((vector || color || numericSignal)
                    && someOwnArray(args, arg => arg?.type === 'Ident'
                        || (arg?.type === 'Call' && isNestedReturnSignal(stmt.value, count, arg, safeArrayLength(arg.args), SIGNAL_PARAMETERS, MATH_ARITY)
                            && someOwnArray(arg.args, inner => inner?.type === 'Ident')))) {
                    appendOwnArrayItem(skippedAliases ??= [], compiled)
                }
            } else if (skippingMaybe && stmt.value && (stmt.value.type === 'Audio' || stmt.value.type === 'Oscillator' || stmt.value.type === 'Midi')) {
                const hasDetachedAutomationControl = (srcNode, resNode) => {
                    const resolvedType = ownProp(resNode, 'type')
                    if (resolvedType !== srcNode?.type) return false
                    const fields = resolvedType === 'Audio'
                        ? ['min', 'max', 'channel']
                        : resolvedType === 'Oscillator'
                            ? ['min', 'max', 'speed', 'offset', 'seed']
                            : ['channel', 'min', 'max', 'sensitivity', 'cc', 'nrpn', 'members']
                    for (let fi = 0; fi < fields.length; fi++) {
                        const field = fields[fi]
                        const srcField = ownProp(srcNode, field)
                        const resField = ownProp(resNode, field)
                        const resFieldType = ownProp(resField, 'type')
                        if (srcNode === stmt.value && isReturnAutomationMath(resolvedType, field, srcField, safeArrayLength(srcField?.args), SIGNAL_PARAMETERS, MATH_ARITY)
                            && someOwnArray(srcField.args, arg => arg?.type === 'Ident')) return true
                        if (srcField?.type === 'Ident' && ownProp(resField, '_varRef') === srcField.name) {
                            if (resFieldType === 'Number' && Number.isFinite(ownProp(resField, 'value'))) return true
                            if (resFieldType === 'Audio' || resFieldType === 'Oscillator' || resFieldType === 'Midi') return true
                        } else if ((resFieldType === 'Audio' || resFieldType === 'Oscillator' || resFieldType === 'Midi')
                            && srcField?.type === resFieldType && hasDetachedAutomationControl(srcField, resField)) {
                            return true
                        }
                    }
                    const enumFields = resolvedType === 'Audio'
                        ? ['band']
                        : resolvedType === 'Oscillator'
                            ? ['oscType']
                            : ['mode', 'zone']
                    for (let fi = 0; fi < enumFields.length; fi++) {
                        const field = enumFields[fi]
                        const srcField = ownProp(srcNode, field)
                        const resField = ownProp(resNode, field)
                        const resType = ownProp(resField, 'type')
                        if (srcField?.type === 'Ident' && ownProp(resField, '_varRef') === srcField.name
                            && ((resType === 'Number' && Number.isFinite(ownProp(resField, 'value')))
                                || resType === 'Member' || resType === 'Ident')) {
                            return true
                        }
                    }
                    return false
                }
                if (hasDetachedAutomationControl(stmt.value, node.value)) {
                    appendOwnArrayItem(skippedAliases ??= [], compiled)
                }
            }
            return compiled
        }
        if (stmt.type === 'MaybeStmt') {
            const maybeKey = nextOccurrence('maybe')
            const taken = maybeDecision(stmt, maybeKey)
            appendOwnArrayItem(compileDecisions, ['maybe', joinScopeKey(keyScope, maybeKey), taken])
            const savedTemp = tempIndex
            const savedDecisions = compileDecisions.length
            const savedProgramHasScene = programHasScene
            const savedCameras = cameraDeclarations.length
            appendOwnArrayItem(keyScope, maybeKey)
            let body
            try {
                body = taken ? compileBlock(stmt.body) : validateSkipped(() => compileBlock(stmt.body))
            } finally {
                popOwnItem(keyScope)
            }
            if (!taken) {
                tempIndex = savedTemp
                compileDecisions.length = savedDecisions
                programHasScene = savedProgramHasScene
                cameraDeclarations.length = savedCameras
            }
            return withSource({type: 'Branch', cond: evalCondition({type: 'Boolean', value: taken}), then: taken ? body : [], elif: [], else: []}, stmt)
        }
        if (isStandaloneUseStmt(stmt)) {
            const use = stmt.chain[0]
            const useKey = `use@${useKeyName(use)}`
            const decl = resolvePartTarget(use, useKey)
            appendOwnArrayItem(compileDecisions, ['use', joinScopeKey(keyScope, useKey), decl?.name ?? null])
            const body = []
            if (decl) {
                withPart(decl, use, useKey, declare => {
                    const declBody = ownProp(decl, 'body')
                    const bodyLen = safeArrayLength(declBody)
                    for (let bi = 0; bi < bodyLen; bi++) {
                        if (!Object.hasOwn(declBody, bi)) continue
                        const item = declBody[bi]
                        if (!item || typeof item !== 'object') continue
                        if (item.type === 'VarAssign') {
                            declare(item)
                        } else if (item.type === 'MaybeStmt' || item.type === 'IfStmt' || item.write || item.write3d || isStandaloneUseStmt(item)) {
                            const compiled = compileStmt(item)
                            if (compiled) appendOwnArrayItem(body, compiled)
                        } else {
                            pushDiag('S005', use, `part '${decl.name}' continues a chain; use it in a chain`)
                        }
                    }
                })
            }
            return withSource({type: 'Branch', cond: evalCondition({type: 'Boolean', value: true}), then: body, elif: [], else: []}, stmt)
        }
        const plan = compileChainStatement(stmt)
        // A chain with a use or a maybe is written back from its source,
        // never from its expansion.
        if (plan && hasStructure(stmt.chain)) withSource(plan, stmt)
        return plan
    }

    // Statements compile in order. Each one sees the lets written before it,
    // and the latest assignment of a name wins. Lets that come after the
    // last statement are still declared, so their own checks run.
    namingBody = newNamingBody([statements, topLevelVars])
    // The parser keeps a program's camera(…) statements beside its plans, as
    // it keeps its lets. Each one is declared in statement order: after the
    // lets written before it and before those written after it, so a name it
    // reads takes the value it has where the camera is written.
    let nextCamera = 0
    function declareCamerasBefore(planIndex) {
        while (nextCamera < programCameraStatements.length &&
            (programCameraStatements[nextCamera].planIndex ?? 0) <= planIndex) {
            const stmt = programCameraStatements[nextCamera++]
            declareVarCount(stmt.varsBefore ?? 0)
            declareCameraStatement(stmt)
        }
    }
    for (let index = 0; index < statements.length; index++) {
        statementIndex = index
        declareCamerasBefore(index)
        declareVarsBefore(index)
        const stmt = statements[index]
        if (!stmt || typeof stmt !== 'object') continue
        skippedAliases = undefined
        const stmtMaybeProbabilities = []
        activeMaybeProbabilities = stmtMaybeProbabilities
        let compiled
        try {
            compiled = compileStmt(stmt)
        } catch (error) {
            if (error !== partLimitReached) throw error
            // Stop the entire expansion, not just the innermost use.
            break
        } finally {
            activeMaybeProbabilities = null
        }
        if (compiled) {
            if (skippedAliases) {
                Object.defineProperty(compiled, 'skippedAliases', { __proto__: null, value: skippedAliases })
            }
            if (stmtMaybeProbabilities.length > 0) {
                Object.defineProperty(compiled, 'maybeProbabilities', { __proto__: null, value: stmtMaybeProbabilities })
            }
            appendOwnArrayItem(plans, compiled)
        }
    }
    declareCamerasBefore(Infinity)
    declareVarsBefore(Infinity)
    // One camera per program: a second declaration, in any combination of the
    // statement and the scene's node, is an error where it is written.
    if (cameraDeclarations.length > 1) {
        const first = cameraDeclarations[0].node
        const where = first.loc ? ` (line ${first.loc.line}, column ${first.loc.col ?? first.loc.column})` : ''
        for (const { node } of ownArrayItems(copyArrayRange(cameraDeclarations, 1))) {
            pushDiag('S001', node, `A program has one camera: this camera() is a second declaration; the first is earlier${where}`)
        }
    } else if (cameraStatement && programHasScene) {
        pushDiag('S001', cameraStatement.source.chain[0],
            'A program with a scene declares its camera inside scene(): move this camera() into the scene')
    }
    settleElementIds(plans)
    dropMarks(plans)

    // Include original variable declarations for unparsing
    const vars = rawAstVars || []

    // Include search order for transform operations
    const searchNamespaces = programSearchOrder || []

    // Preserve trailing comments from program
    reportScenePreviousFrameReads(plans)

    const result = {plans, diagnostics: diagnosticsList, render, vars, searchNamespaces}
    if (hasSeedDirective) { result.seed = programSeed }
    if (ast.gamut) { result.gamut = ast.gamut.value }
    if (ast.migration) { result.migration = ast.migration.value }
    if (ast.shaders) { result.shaders = ast.shaders.value }
    if (rawAstParts) { result.parts = rawAstParts }
    Object.defineProperty(result, 'letSources', { __proto__: null, value: letSources, enumerable: false })
    Object.defineProperty(result, 'compileDecisions', { __proto__: null, value: compileDecisions, enumerable: false })
    // The program's camera statement, kept beside the plans like the lets: its
    // parser node for the unparser, its resolved call for compileProgramCamera,
    // and the plan it comes before. A program without one carries none.
    if (cameraStatement) Object.defineProperty(result, 'cameraStatement', { __proto__: null, value: cameraStatement, enumerable: false })
    // Recorded only for a program that draws, so the compiled output of
    // every other program is unchanged, and kept by a copy.
    if (draws) result.draws = true
    if (ast.trailingComments) { result.trailingComments = ast.trailingComments }
    // The comments before each directive, kept for the unparser as the
    // parser keeps them: non-enumerable, so the IR does not change.
    if (ast.directiveComments) Object.defineProperty(result, 'directiveComments', { __proto__: null, value: ast.directiveComments, enumerable: false })
    // The comments before render(), likewise: the compiled render is its name.
    if (ast.render?.leadingComments?.length) Object.defineProperty(result, 'renderComments', { __proto__: null, value: ast.render.leadingComments, enumerable: false })
    // The plans in source order. A let's `planIndex` points into this list,
    // so the unparser can keep statement order after hosts remove plans.
    Object.defineProperty(result, 'planOrder', { __proto__: null, value: copyArrayRange(plans), enumerable: false })
    return result
}
