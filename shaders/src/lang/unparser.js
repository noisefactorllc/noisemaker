/**
 * DSL Unparser - Converts AST back to source code.
 *
 * This module takes a parsed/validated AST and serializes it back to valid DSL source.
 * It preserves the semantic structure while regenerating the text representation.
 */

import { isBareName } from './descriptorEnums.js'
import { MATH_ARITY, SIGNAL_PARAMETERS, STATEFUL_PARAMETERS } from '../scene/signal-specs.js'
import { bareMemberName, enumArguments, parameterChoices, choiceValue } from './enumPaths.js'
import { stdEnums } from './std_enums.js'
import { decodeJsonStringLiteralContent } from './stringLiterals.js'
import { ops } from './ops.js'
import { getEffect } from '../runtime/registry.js'
import { argValueKey, isInlineAutomationMath, isInlineReturnPropertyCall, isMixedReturnHslCall, isNestedReturnSignal, isNumericReturnSignal, isReturnAutomationMath, isReturnColorCall, isReturnMapInput, isReturnVectorCall } from './argValues.js'
import { owningPart, partInstanceCount, visitPlanSteps } from './seeding.js'

/**
 * Map oscillator type number to oscKind enum name
 */
const oscKindNames = ['sine', 'tri', 'saw', 'sawInv', 'square', 'noise1d', 'noise2d']

/**
 * Map MIDI mode number to midiMode enum name
 */
const midiModeNames = ['noteChange', 'gateNote', 'gateVelocity', 'triggerNote', 'velocity', 'cc', 'cc14', 'nrpn', 'pitchBend', 'pressure', 'polyPressure']

/**
 * Map audio band number to audioBand enum name
 */
const audioBandNames = ['low', 'mid', 'high', 'vol', 'raw']

const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_DELETE = Set.prototype.delete
const SET_FOR_EACH = Set.prototype.forEach
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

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

function safeMapGet(map, key) {
    if (!map) return undefined
    return isNativeMap(map) ? MAP_GET.call(map, key) : map.get?.(key)
}

function safeSetHas(set, key) {
    if (!set) return false
    return isNativeSet(set) ? SET_HAS.call(set, key) : Boolean(set.has?.(key))
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const len = value.length
    return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(array, value) {
    Object.defineProperty(array, array.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
}

function joinOwnStrings(items, separator) {
    let out = ''
    for (let i = 0; i < items.length; i++) {
        if (i > 0) out += separator
        out += ownArrayItem(items, i) ?? ''
    }
    return out
}

function arrayIncludes(arr, target) {
    const len = safeArrayLength(arr)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(arr, i) && arr[i] === target) return true
    }
    return false
}

function arrayIndexOf(arr, target) {
    const len = safeArrayLength(arr)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(arr, i) && arr[i] === target) return i
    }
    return -1
}

function arrayEvery(arr, pred) {
    for (let i = 0; i < arr.length; i++) {
        if (!pred(arr[i], i)) return false
    }
    return true
}

function arraySome(arr, pred) {
    for (let i = 0; i < arr.length; i++) {
        if (pred(arr[i], i)) return true
    }
    return false
}

function sortOwnArray(items, compare) {
    const out = []
    const len = safeArrayLength(items)
    for (let i = 0; i < len; i++) {
        if (!Object.hasOwn(items, i)) continue
        const item = items[i]
        let pos = out.length
        appendOwnArrayItem(out, item)
        while (pos > 0 && compare(out[pos - 1], item) > 0) {
            out[pos] = out[pos - 1]
            pos -= 1
        }
        out[pos] = item
    }
    return out
}

function ownEntries(record) {
    const out = []
    if (!isRecord(record)) return out
    const keys = Object.keys(record)
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        appendOwnArrayItem(out, [key, record[key]])
    }
    return out
}

function ownArrayItem(array, index) {
    return Number.isInteger(index) && index >= 0 && index < safeArrayLength(array) && Object.hasOwn(array, index)
        ? array[index] : undefined
}

function indexedName(names, index, fallback) {
    return ownArrayItem(names, index) ?? fallback
}

function ownProp(obj, key) {
    return (typeof key === 'string' || typeof key === 'number') &&
        isRecord(obj) && Object.hasOwn(obj, key)
        ? obj[key]
        : undefined
}

function safeSceneToken(value) {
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

const UNREAD = Symbol('unread')

function formatOscillatorAst(expr, options, keepVisibleDefaults = false) {
    const visibleLets = ownProp(options, 'visibleLets')
    const hasVisibleLets = isNativeSet(visibleLets)
    const varRef = ownProp(expr, '_varRef')
    if (typeof varRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, varRef))) {
        return varRef
    }
    const formatField = (node, spec) => {
        const nodeVarRef = ownProp(node, '_varRef')
        if (typeof nodeVarRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, nodeVarRef))) {
            return nodeVarRef
        }
        const nodeType = ownProp(node, 'type')
        if (nodeType === 'Oscillator') {
            return formatOscillatorAst(node, options, keepVisibleDefaults)
        }
        if (nodeType === 'Midi') {
            return keepVisibleDefaults ? formatStructuredMidi(null, node, options, new WeakMap()) : formatMidiAst(node, options)
        }
        if (nodeType === 'Audio') {
            return formatAudioAst(node, options, keepVisibleDefaults)
        }
        const plainNode = typeof nodeVarRef === 'string' ? { ...node, _varRef: undefined } : node
        return formatLetExpr(plainNode, options, spec, child => formatField(child))
    }
    const numVal = (node) => (ownProp(node, 'type') === 'Number') ? ownProp(node, 'value') : undefined
    const oscType = ownProp(expr, 'oscType')
    const oscTypeVarRef = ownProp(oscType, '_varRef')
    const oscTypeValue = ownProp(oscType, 'value')
    const typeStr = ownProp(oscType, 'type') === 'Number'
        ? (typeof oscTypeVarRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, oscTypeVarRef))
            ? oscTypeVarRef
            : indexedName(oscKindNames, oscTypeValue, safeSceneToken(oscTypeValue)))
        : oscType ? formatField(oscType, { enum: 'oscKind' }) : 'sine'
    const parts = [`type: ${typeStr}`]
    const pushIfNonDefault = (name, node, def) => {
        if (!node) return
        const v = numVal(node)
        if (v !== undefined && v === def) {
            const ref = ownProp(node, '_varRef')
            if (!keepVisibleDefaults || typeof ref !== 'string' || !safeSetHas(visibleLets, ref)) return
        }
        appendOwnArrayItem(parts, `${name}: ${formatField(node)}`)
    }
    pushIfNonDefault('min', ownProp(expr, 'min'), 0)
    pushIfNonDefault('max', ownProp(expr, 'max'), 1)
    pushIfNonDefault('speed', ownProp(expr, 'speed'), 1)
    pushIfNonDefault('offset', ownProp(expr, 'offset'), 0)
    pushIfNonDefault('seed', ownProp(expr, 'seed'), 1)
    return `osc(${joinOwnStrings(parts, ', ')})`
}

/**
 * Format an oscillator value for DSL output
 * @param {object} osc - Oscillator configuration object
 * @returns {string} DSL representation of the oscillator
 */
function formatOscillator(osc, preReadAst = UNREAD, preReadAstType = UNREAD, options = undefined) {
    const ownOscType = ownProp(osc, 'oscType')
    if (isRecord(ownOscType) && Object.hasOwn(ownOscType, 'type') && ownOscType.type) {
        return formatOscillatorAst(osc, options)
    }
    const ownAst = preReadAst === UNREAD ? ownRecord(ownProp(osc, '_ast')) : preReadAst
    const ownAstType = preReadAstType === UNREAD ? ownProp(ownAst, 'type') : preReadAstType
    if (ownAst && ownAstType === 'Oscillator') {
        return formatOscillatorAst(ownAst, options)
    }
    const typeName = indexedName(oscKindNames, ownOscType, 'sine')
    const parts = [`type: ${typeName}`]

    // Only include non-default values
    const ownMin = ownProp(osc, 'min')
    if (ownMin !== undefined && ownMin !== 0) {
        appendOwnArrayItem(parts, `min: ${formatNumberText(ownMin)}`)
    }
    const ownMax = ownProp(osc, 'max')
    if (ownMax !== undefined && ownMax !== 1) {
        appendOwnArrayItem(parts, `max: ${formatNumberText(ownMax)}`)
    }
    const ownSpeed = ownProp(osc, 'speed')
    if (ownSpeed !== undefined && ownSpeed !== 1) {
        appendOwnArrayItem(parts, `speed: ${formatNumberText(ownSpeed)}`)
    }
    const ownOffset = ownProp(osc, 'offset')
    if (ownOffset !== undefined && ownOffset !== 0) {
        appendOwnArrayItem(parts, `offset: ${formatNumberText(ownOffset)}`)
    }
    const ownSeed = ownProp(osc, 'seed')
    if (ownSeed !== undefined && ownSeed !== 1 && (ownOscType === 5 || ownOscType === 6)) {  // Only the noise kinds read the seed
        appendOwnArrayItem(parts, `seed: ${formatNumberText(ownSeed)}`)
    }

    return `osc(${joinOwnStrings(parts, ', ')})`
}

/**
 * Format a MIDI value for DSL output
 * @param {object} midi - MIDI configuration object
 * @returns {string} DSL representation of the midi() call
 */
/**
 * Render a preserved scene AST back to DSL source.
 *
 * Scene calls are not validated against the effect registry — the validator
 * stores the original AST on the step and the scene compiler interprets it
 * later — so there is no arg spec to format against. This walks the AST
 * directly. Without it, scene steps fell through to the generic path and
 * stringified as `_scene.scene(_ast: [object Object])`, which does not reparse.
 * @param {object} node - AST node from the preserved scene tree
 * @returns {string} DSL source for the node
 */
/**
 * Calls whose arguments are emitted one per line when a block indent is in
 * effect. A scene is routinely thirty lines of nodes; joined with ', ' it came
 * back from the demo's parameter round-trip as a single unreadable line.
 */
const SCENE_BLOCK_CALLS = new Set()
const blockCalls = ['scene', 'group', 'replicate', 'iterate', 'scatter', 'echo']
for (let i = 0; i < blockCalls.length; i++) SET_ADD.call(SCENE_BLOCK_CALLS, blockCalls[i])

function keyRanks(keys) {
    const ranks = new Map()
    const count = safeArrayLength(keys)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(keys, i)) MAP_SET.call(ranks, keys[i], i)
    }
    return ranks
}

const REPLICATE_KEY_RANK = keyRanks(['copies', 'origin', 'translation', 'rotation', 'orientation', 'scale', 'curve', 'mode', 'id'])
const FOG_CANONICAL_KEYS = Object.freeze(['mode', 'distance', 'color', 'near', 'far', 'density'])
const FOG_KEY_RANK = keyRanks(FOG_CANONICAL_KEYS)
const GI_KEY_RANK = keyRanks(['mode', 'intensity', 'radius'])
const ECHO_KEY_RANK = keyRanks(['copies', 'step', 'span', 'boundary', 'order', 'curve', 'opacity', 'scale', 'id'])
const DEFORM_KEY_RANK = keyRanks(['mode', 'strength', 'frequency', 'phase', 'seed', 'heightMap'])
const CAMERA_KEY_RANK = keyRanks(['projection', 'height', 'fov', 'near', 'far', 'pos', 'target', 'up'])
const SIGNAL_KEY_RANK = new Map()
const signalParameters = { ...SIGNAL_PARAMETERS, ...STATEFUL_PARAMETERS }
const signalNames = Object.keys(signalParameters)
for (let i = 0; i < signalNames.length; i++) {
    const name = signalNames[i]
    MAP_SET.call(SIGNAL_KEY_RANK, name, keyRanks(signalParameters[name]))
}
function denseArray(value) {
    const count = safeArrayLength(value)
    const out = []
    if (count <= 0) return out
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(value, i)) appendOwnArrayItem(out, value[i])
    }
    return out
}

function ownRecord(value) {
    return isRecord(value) ? value : null
}

function canonicalSceneKeywords(callName, kwargsOrEntries) {
    let entries
    if (Array.isArray(kwargsOrEntries)) {
        entries = denseArray(kwargsOrEntries)
    } else {
        entries = ownEntries(ownRecord(kwargsOrEntries))
    }
    let hasProjection = false
    if (callName === 'camera') {
        for (let i = 0; i < entries.length; i++) {
            const pair = entries[i]
            if (pair[0] === 'projection' && pair[1]) {
                hasProjection = true
                break
            }
        }
    }
    const ranks = callName === 'fog' ? FOG_KEY_RANK
        : callName === 'gi' ? GI_KEY_RANK
        : callName === 'replicate' ? REPLICATE_KEY_RANK
        : callName === 'echo' ? ECHO_KEY_RANK
        : callName === 'deform' ? DEFORM_KEY_RANK
        : hasProjection ? CAMERA_KEY_RANK : MAP_GET.call(SIGNAL_KEY_RANK, callName)
    if (!ranks || entries.length <= 1) return entries
    return sortOwnArray(entries, (a, b) => (MAP_GET.call(ranks, a[0]) ?? Infinity) - (MAP_GET.call(ranks, b[0]) ?? Infinity))
}

function getSnappedNode(node, snapped) {
    let entry = WEAK_MAP_GET.call(snapped, node)
    if (!entry) {
        entry = Object.create(null)
        WEAK_MAP_SET.call(snapped, node, entry)
    }
    return entry
}

function getSnappedRecord(node, key, snapped) {
    const entry = getSnappedNode(node, snapped)
    if (!(key in entry)) {
        const raw = ownRecord(ownProp(node, key))
        const entries = ownEntries(raw)
        const record = raw ? Object.create(null) : null
        if (record) {
            for (let i = 0; i < entries.length; i++) {
                const pair = entries[i]
                record[pair[0]] = pair[1]
            }
        }
        entry[key] = { raw, entries, record }
    }
    return entry[key]
}

// Comment discovery and emission must walk the same entries, even for getters.
function getSnappedArray(node, key, snapped) {
    if (!snapped || !isRecord(node)) return denseArray(ownProp(node, key))
    const entry = getSnappedNode(node, snapped)
    if (!(key in entry)) entry[key] = denseArray(ownProp(node, key))
    return entry[key]
}

function getSnappedBody(node, snapped, withComments) {
    const entry = getSnappedNode(node, snapped)
    if (!('body' in entry)) {
        const raw = ownProp(node, 'body')
        entry.body = { raw, items: denseArray(raw) }
    }
    const body = entry.body
    if (withComments && !Object.hasOwn(body, 'trailing')) {
        body.trailing = Array.isArray(body.raw) && Object.hasOwn(body.raw, 'trailingComments')
            ? denseArray(body.raw.trailingComments) : []
    }
    return body
}

// The comments the parser keeps inside a call, an array or an object
// (keepComments in parser.js): before an entry, and after the last one.
const commentsBefore = (node, snapped) => getSnappedArray(node, 'commentsBefore', snapped)
const commentsAtEnd = (node, snapped) => getSnappedArray(node, 'commentsAtEnd', snapped)

// The fields of the value nodes that osc(), audio() and midi() become, in the
// parser's parameter order, with the call that writes each.
const VALUE_NODE_FIELDS = Object.freeze({
    Oscillator: { name: 'osc', keys: [['type', 'oscType'], 'min', 'max', 'speed', 'offset', 'seed'] },
    Audio: { name: 'audio', keys: ['band', 'min', 'max', 'channel', 'name', 'id'] },
    Midi: { name: 'midi', keys: ['channel', 'mode', 'min', 'max', 'sensitivity', 'cc', 'nrpn', 'zone', 'members', 'name', 'id'] }
})

const OSCILLATOR_FILTER_FIELDS = ['oscType', 'min', 'max', 'speed', 'offset', 'seed']

/** A value node's call name and its written fields, as [keyword, node] pairs. */
function valueNodeFields(node) {
    const nodeType = ownProp(node, 'type')
    const spec = typeof nodeType === 'string' && Object.hasOwn(VALUE_NODE_FIELDS, nodeType)
        ? VALUE_NODE_FIELDS[nodeType]
        : null
    if (!spec) return { name: '', fields: [] }
    const { name, keys } = spec
    const fields = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const keyword = Array.isArray(key) ? key[0] : key
        const field = Array.isArray(key) ? key[1] : key
        const value = ownProp(node, field)
        if (value !== undefined) appendOwnArrayItem(fields, [keyword, value])
    }
    return { name, fields }
}

/** The entries of a call, array, object or value node that the scene emitter lays out. */
function sceneChildren(node, snapped = new WeakMap()) {
    if (!isRecord(node)) return []
    switch (ownProp(node, 'type')) {
        case 'Random':
        case 'Call': {
            const out = []
            const kwEntries = getSnappedRecord(node, 'kwargs', snapped).entries
            for (let i = 0; i < kwEntries.length; i++) appendOwnArrayItem(out, kwEntries[i][1])
            const args = getSnappedArray(node, 'args', snapped)
            for (let i = 0; i < args.length; i++) appendOwnArrayItem(out, args[i])
            return out
        }
        case 'Use': {
            const out = []
            const target = ownProp(node, 'target')
            if (target !== undefined) appendOwnArrayItem(out, target)
            const kwEntries = getSnappedRecord(node, 'kwargs', snapped).entries
            for (let i = 0; i < kwEntries.length; i++) appendOwnArrayItem(out, kwEntries[i][1])
            return out
        }
        case 'Read': {
            const out = []
            const candidates = [ownProp(node, '_id'), ownProp(node, 'surface'), ownProp(node, '_skip')]
            for (let i = 0; i < candidates.length; i++) {
                if (isRecord(candidates[i])) appendOwnArrayItem(out, candidates[i])
            }
            return out
        }
        case 'Read3D': {
            const out = []
            const candidates = [ownProp(node, '_id'), ownProp(node, 'tex3d'), ownProp(node, 'geo'), ownProp(node, '_skip')]
            for (let i = 0; i < candidates.length; i++) {
                if (isRecord(candidates[i])) appendOwnArrayItem(out, candidates[i])
            }
            return out
        }
        case 'MaybeTail': {
            const out = []
            const prob = ownProp(node, 'probability')
            if (prob !== undefined) appendOwnArrayItem(out, prob)
            const body = getSnappedBody(node, snapped, true).items
            for (let i = 0; i < body.length; i++) appendOwnArrayItem(out, body[i])
            return out
        }
        case 'Subchain': return getSnappedBody(node, snapped, true).items
        case 'ArrayLiteral': return getSnappedArray(node, 'elements', snapped)
        case 'Object': {
            const out = []
            const propEntries = getSnappedRecord(node, 'properties', snapped).entries
            for (let i = 0; i < propEntries.length; i++) appendOwnArrayItem(out, propEntries[i][1])
            return out
        }
        case 'Chain': return getSnappedArray(node, 'chain', snapped)
        case 'Binary': return [ownProp(node, 'left'), ownProp(node, 'right')]
        case 'Unary': return [ownProp(node, 'arg')]
        case 'Oscillator':
        case 'Audio':
        case 'Midi': {
            const out = []
            const fields = valueNodeFields(node).fields
            for (let i = 0; i < fields.length; i++) appendOwnArrayItem(out, fields[i][1])
            return out
        }
        default: return []
    }
}

// Keep the written scene intact unless a resolved binding has lost its declaration.
function hasDetachedSceneLet(node, visible, snapped, seen = new Set()) {
    if (!isRecord(node) || SET_HAS.call(seen, node)) return false
    SET_ADD.call(seen, node)
    const name = ownProp(node, '_varRef')
    if (typeof name === 'string') return !safeSetHas(visible, name)
    return arraySome(sceneChildren(node, snapped), child => hasDetachedSceneLet(child, visible, snapped, seen))
}

/**
 * Whether a comment is written anywhere inside a node: before one of its
 * entries, after its last entry, or before a link of a chain within it.
 */
function hasSceneComments(node, seen = new Set(), snapped = new WeakMap()) {
    if (!isRecord(node) || typeof ownProp(node, '_varRef') === 'string' || SET_HAS.call(seen, node)) return false
    SET_ADD.call(seen, node)
    if (commentsAtEnd(node, snapped).length) return true
    const nodeType = ownProp(node, 'type')
    if (nodeType === 'MaybeTail' || nodeType === 'Subchain') {
        if (getSnappedBody(node, snapped, true).trailing.length) return true
    }
    const children = sceneChildren(node, snapped)
    for (let index = 0; index < children.length; index++) {
        const child = children[index]
        if (commentsBefore(child, snapped).length > 0 ||
            ((nodeType === 'Chain' && index > 0 || nodeType === 'MaybeTail' || nodeType === 'Subchain') &&
                getSnappedArray(child, 'leadingComments', snapped).length > 0) ||
            hasSceneComments(child, seen, snapped)) {
            return true
        }
    }
    return false
}

/**
 * One entry per line at `inner`, each after its own comments, with the
 * container's closing comments after the last entry.
 * @param {{node: object, text: string}[]} entries
 */
function blockLines(entries, container, inner, snapped) {
    const lines = []
    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index]
        const before = commentsBefore(entry.node, snapped)
        for (let c = 0; c < before.length; c++) appendOwnArrayItem(lines, `${inner}${before[c]}`)
        appendOwnArrayItem(lines, `${inner}${entry.text}${index < entries.length - 1 ? ',' : ''}`)
    }
    const atEnd = commentsAtEnd(container, snapped)
    for (let c = 0; c < atEnd.length; c++) appendOwnArrayItem(lines, `${inner}${atEnd[c]}`)
    return joinOwnStrings(lines, '\n')
}

/**
 * @param {object} node - AST node from the preserved scene tree
 * @param {?string} [indent] - Current line indent when emitting the scene as
 *   a block (one argument per line); null emits everything inline, which is
 *   what array and object literals outside a scene want.
 */
function formatSceneAst(node, indent = null, searchOrder, active = new Set(), snapped = new WeakMap(), visibleLets = null) {
    if (node === null || node === undefined) return 'null'
    if (typeof node !== 'object') return String(node)
    const rawDsl = trustedRawDslText(node)
    if (typeof rawDsl === 'string') return rawDsl
    // A let binding that reached this arg was inlined by the validator's
    // substitute(), which tags the copy with the name it came from. Emitting
    // the literal instead dissolves the binding the user wrote; the 2D path
    // has honoured this tag all along. When declarations are detached from
    // `visibleLets`, fall through to emit the resolved value instead of an
    // unavailable identifier.
    const varRef = ownProp(node, '_varRef')
    if (typeof varRef === 'string' && (visibleLets === null || safeSetHas(visibleLets, varRef))) return varRef
    if (SET_HAS.call(active, node)) {
        throw new Error('unparse: cyclic scene AST detected')
    }
    SET_ADD.call(active, node)
    try {
        const nodeType = ownProp(node, 'type')
        switch (nodeType) {
            case 'Random':
            case 'Call': {
                const rawName = ownProp(node, nodeType === 'Random' ? 'fn' : 'name')
                const callName = safeSceneToken(rawName)
                const nsObj = nodeType === 'Call' ? ownRecord(ownProp(node, 'namespace')) : null
                const fromNs = nsObj && ownProp(nsObj, 'fromOverride')
                    ? (ownProp(nsObj, 'resolved') || ownProp(nsObj, 'name'))
                    : null
                const wrapFrom = text => fromNs ? `from(${safeSceneToken(fromNs)}, ${text})` : text
                const positionals = getSnappedArray(node, 'args', snapped)
                const { entries: rawKwargEntries, record: kwargsRecord } = getSnappedRecord(node, 'kwargs', snapped)
                const slots = enumArguments(
                    { type: nodeType, name: rawName, namespace: nsObj, args: positionals, kwargs: kwargsRecord },
                    searchOrder
                )
                const argText = (value, depth) => bareMemberName(value, safeMapGet(slots, value)) ??
                    formatSceneAst(value, depth, searchOrder, active, snapped, visibleLets)
                const keywords = canonicalSceneKeywords(rawName, rawKwargEntries)
                if (indent !== null && positionals.length + keywords.length + commentsAtEnd(node, snapped).length > 0 &&
                    (SET_HAS.call(SCENE_BLOCK_CALLS, rawName) || hasSceneComments(node, new Set(), snapped))) {
                    // Settings first, then children, one per line. Positional and
                    // keyword arguments are stored apart, so their interleaving in
                    // the source is not recoverable; this order reads naturally.
                    // Any other call with a comment inside it is laid out the same
                    // way, because a line comment cannot share a line with code.
                    const inner = `${indent}  `
                    const entries = []
                    for (let i = 0; i < keywords.length; i++) {
                        const key = keywords[i][0]
                        const value = keywords[i][1]
                        const text = argText(value, inner)
                        const scalar = rawName === 'replicate' && key === 'scale' && ownProp(value, 'type') === 'Number'
                        appendOwnArrayItem(entries, { node: value, text: `${key}: ${scalar ? `[${text}, ${text}, ${text}]` : text}` })
                    }
                    for (let i = 0; i < positionals.length; i++) {
                        const arg = positionals[i]
                        appendOwnArrayItem(entries, { node: arg, text: argText(arg, inner) })
                    }
                    return wrapFrom(`${callName}(\n${blockLines(entries, node, inner, snapped)}\n${indent})`)
                }
                const parts = []
                if (rawName === 'iterate' || rawName === 'scatter' || rawName === 'echo') {
                    for (let i = 0; i < keywords.length; i++) {
                        appendOwnArrayItem(parts, `${keywords[i][0]}: ${argText(keywords[i][1], null)}`)
                    }
                    for (let i = 0; i < positionals.length; i++) {
                        appendOwnArrayItem(parts, argText(positionals[i], null))
                    }
                } else {
                    for (let i = 0; i < positionals.length; i++) {
                        appendOwnArrayItem(parts, argText(positionals[i], null))
                    }
                    for (let i = 0; i < keywords.length; i++) {
                        appendOwnArrayItem(parts, `${keywords[i][0]}: ${argText(keywords[i][1], null)}`)
                    }
                }
                return wrapFrom(`${callName}(${joinOwnStrings(parts, ', ')})`)
            }
            case 'Use': {
                const target = ownProp(node, 'target')
                const kwEntries = getSnappedRecord(node, 'kwargs', snapped).entries
                if (indent !== null && hasSceneComments(node, new Set(), snapped)) {
                    const inner = `${indent}  `
                    const entries = []
                    if (target !== undefined) {
                        appendOwnArrayItem(entries, { node: target, text: formatSceneAst(target, inner, searchOrder, active, snapped, visibleLets) })
                    }
                    for (let i = 0; i < kwEntries.length; i++) {
                        const key = kwEntries[i][0]
                        const value = kwEntries[i][1]
                        appendOwnArrayItem(entries, { node: value, text: `${key}: ${formatSceneAst(value, inner, searchOrder, active, snapped, visibleLets)}` })
                    }
                    return `use(\n${blockLines(entries, node, inner, snapped)}\n${indent})`
                }
                const parts = []
                if (target !== undefined) {
                    appendOwnArrayItem(parts, formatSceneAst(target, null, searchOrder, active, snapped, visibleLets))
                }
                for (let i = 0; i < kwEntries.length; i++) {
                    appendOwnArrayItem(parts, `${kwEntries[i][0]}: ${formatSceneAst(kwEntries[i][1], null, searchOrder, active, snapped, visibleLets)}`)
                }
                return `use(${joinOwnStrings(parts, ', ')})`
            }
            case 'Read':
            case 'Read3D': {
                const is3d = nodeType === 'Read3D'
                const rawId = ownProp(node, '_id')
                const rawSkip = ownProp(node, '_skip')
                const named = rawId !== undefined || rawSkip !== undefined
                const formatId = (depth) => {
                    const id = elementIdValue(rawId)
                    return id !== undefined
                        ? `_id: ${formatStringLiteral(id)}`
                        : `_id: ${formatSceneAst(rawId, depth, searchOrder, active, snapped, visibleLets)}`
                }
                const formatSkip = (depth) => rawSkip === true
                    ? '_skip: true'
                    : `_skip: ${formatSceneAst(rawSkip, depth, searchOrder, active, snapped, visibleLets)}`
                const buildEntries = (depth) => {
                    const entries = []
                    if (rawId !== undefined) appendOwnArrayItem(entries, { node: rawId, text: formatId(depth) })
                    if (is3d) {
                        const tex3d = ownProp(node, 'tex3d')
                        const geo = ownProp(node, 'geo')
                        if (tex3d !== undefined) {
                            const text = formatSceneAst(tex3d, depth, searchOrder, active, snapped, visibleLets)
                            appendOwnArrayItem(entries, { node: tex3d, text: named ? `tex3d: ${text}` : text })
                        }
                        if (geo !== undefined && geo !== null) {
                            const text = formatSceneAst(geo, depth, searchOrder, active, snapped, visibleLets)
                            appendOwnArrayItem(entries, { node: geo, text: named ? `geo: ${text}` : text })
                        }
                    } else {
                        const surface = ownProp(node, 'surface')
                        if (surface !== undefined) {
                            const text = formatSceneAst(surface, depth, searchOrder, active, snapped, visibleLets)
                            appendOwnArrayItem(entries, { node: surface, text: named ? `surface: ${text}` : text })
                        }
                    }
                    if (rawSkip !== undefined) appendOwnArrayItem(entries, { node: rawSkip, text: formatSkip(depth) })
                    return entries
                }
                const name = is3d ? 'read3d' : 'read'
                if (indent !== null && hasSceneComments(node, new Set(), snapped)) {
                    const inner = `${indent}  `
                    return `${name}(\n${blockLines(buildEntries(inner), node, inner, snapped)}\n${indent})`
                }
                const built = buildEntries(null)
                const texts = []
                for (let i = 0; i < built.length; i++) appendOwnArrayItem(texts, built[i].text)
                return `${name}(${joinOwnStrings(texts, ', ')})`
            }
            case 'MaybeTail': {
                const prob = formatSceneAst(ownProp(node, 'probability'), indent, searchOrder, active, snapped, visibleLets)
                const { items: body, trailing } = getSnappedBody(node, snapped, indent !== null)
                const closeIndent = indent ?? ''
                const bodyIndent = `${closeIndent}  `
                const lines = []
                for (let i = 0; i < body.length; i++) {
                    const el = body[i]
                    if (indent !== null) {
                        const leading = getSnappedArray(el, 'leadingComments', snapped)
                        for (let c = 0; c < leading.length; c++) {
                            appendOwnArrayItem(lines, `${bodyIndent}${leading[c]}`)
                        }
                    }
                    const prefix = ownProp(el, 'type') === 'MaybeTail' ? '' : '.'
                    appendOwnArrayItem(lines, `${bodyIndent}${prefix}${formatSceneAst(el, bodyIndent, searchOrder, active, snapped, visibleLets)}`)
                }
                if (indent !== null) {
                    for (let c = 0; c < trailing.length; c++) {
                        appendOwnArrayItem(lines, `${bodyIndent}${trailing[c]}`)
                    }
                }
                return `maybe(${prob}) {\n${joinOwnStrings(lines, '\n')}\n${closeIndent}}`
            }
            case 'Subchain': {
                const meta = []
                const name = ownProp(node, 'name')
                const id = ownProp(node, 'id')
                if (name != null) appendOwnArrayItem(meta, `name: ${formatStringLiteral(name)}`)
                if (id != null) appendOwnArrayItem(meta, `id: ${formatStringLiteral(id)}`)
                const { items: body, trailing } = getSnappedBody(node, snapped, indent !== null)
                const closeIndent = indent ?? ''
                const bodyIndent = `${closeIndent}  `
                const lines = []
                for (let i = 0; i < body.length; i++) {
                    const el = body[i]
                    if (indent !== null) {
                        const leading = getSnappedArray(el, 'leadingComments', snapped)
                        for (let c = 0; c < leading.length; c++) {
                            appendOwnArrayItem(lines, `${bodyIndent}${leading[c]}`)
                        }
                    }
                    appendOwnArrayItem(lines, `${bodyIndent}.${formatSceneAst(el, bodyIndent, searchOrder, active, snapped, visibleLets)}`)
                }
                if (indent !== null) {
                    for (let c = 0; c < trailing.length; c++) {
                        appendOwnArrayItem(lines, `${bodyIndent}${trailing[c]}`)
                    }
                }
                return `subchain(${joinOwnStrings(meta, ', ')}) {\n${joinOwnStrings(lines, '\n')}\n${closeIndent}}`
            }
            case 'Func':
                return `() => ${safeSceneToken(ownProp(node, 'src'))}`
            case 'Chain': {
                // A comment before a link of the chain goes on its own line, with
                // the link on the next.
                const items = getSnappedArray(node, 'chain', snapped)
                let out = ''
                for (let index = 0; index < items.length; index++) {
                    const el = items[index]
                    const comments = index > 0 && indent !== null ? getSnappedArray(el, 'leadingComments', snapped) : []
                    const inner = `${indent}  `
                    const text = formatSceneAst(el, comments.length ? inner : indent, searchOrder, active, snapped, visibleLets)
                    if (!comments.length) {
                        out += index > 0 ? `.${text}` : text
                    } else {
                        const cLines = []
                        for (let c = 0; c < comments.length; c++) appendOwnArrayItem(cLines, `${inner}${comments[c]}`)
                        out += `\n${joinOwnStrings(cLines, '\n')}\n${inner}.${text}`
                    }
                }
                return out
            }
            case 'ArrayLiteral': {
                const elements = getSnappedArray(node, 'elements', snapped)
                if (indent !== null && hasSceneComments(node, new Set(), snapped)) {
                    const inner = `${indent}  `
                    const entries = []
                    for (let i = 0; i < elements.length; i++) {
                        appendOwnArrayItem(entries, { node: elements[i], text: formatSceneAst(elements[i], inner, searchOrder, active, snapped, visibleLets) })
                    }
                    return `[\n${blockLines(entries, node, inner, snapped)}\n${indent}]`
                }
                const texts = []
                for (let i = 0; i < elements.length; i++) {
                    appendOwnArrayItem(texts, formatSceneAst(elements[i], null, searchOrder, active, snapped, visibleLets))
                }
                return `[${joinOwnStrings(texts, ', ')}]`
            }
            case 'Object': {
                const properties = getSnappedRecord(node, 'properties', snapped).entries
                if (indent !== null && hasSceneComments(node, new Set(), snapped)) {
                    const inner = `${indent}  `
                    const entries = []
                    for (let i = 0; i < properties.length; i++) {
                        const key = properties[i][0]
                        const value = properties[i][1]
                        appendOwnArrayItem(entries, { node: value, text: `${key}: ${formatSceneAst(value, inner, searchOrder, active, snapped, visibleLets)}` })
                    }
                    return `{\n${blockLines(entries, node, inner, snapped)}\n${indent}}`
                }
                const entries = []
                for (let i = 0; i < properties.length; i++) {
                    appendOwnArrayItem(entries, `${properties[i][0]}: ${formatSceneAst(properties[i][1], null, searchOrder, active, snapped, visibleLets)}`)
                }
                return `{${joinOwnStrings(entries, ', ')}}`
            }
            case 'Oscillator':
            case 'Audio':
            case 'Midi': {
                // Field order matches the parser's parameter order so the emitted
                // call reparses to the same node. A comment inside lays the call
                // out one field per line, each after its comments.
                const { name, fields } = valueNodeFields(node)
                const slots = enumArguments(node)
                const fieldText = (value, depth) => bareMemberName(value, safeMapGet(slots, value)) ?? formatSceneAst(value, depth, searchOrder, active, snapped, visibleLets)
                if (indent !== null && hasSceneComments(node, new Set(), snapped)) {
                    const inner = `${indent}  `
                    const entries = []
                    for (let i = 0; i < fields.length; i++) {
                        appendOwnArrayItem(entries, { node: fields[i][1], text: `${fields[i][0]}: ${fieldText(fields[i][1], inner)}` })
                    }
                    return `${name}(\n${blockLines(entries, node, inner, snapped)}\n${indent})`
                }
                const texts = []
                for (let i = 0; i < fields.length; i++) {
                    appendOwnArrayItem(texts, `${fields[i][0]}: ${fieldText(fields[i][1], null)}`)
                }
                return `${name}(${joinOwnStrings(texts, ', ')})`
            }
            case 'Binary':
            case 'Unary': {
                const exprNode = typeof varRef === 'string' ? { ...node, _varRef: undefined } : node
                return formatLetExpr(exprNode, {}, undefined, child => formatSceneAst(child, indent, searchOrder, active, snapped, visibleLets))
            }
            case 'Member': {
                const segs = denseArray(ownProp(node, 'path'))
                const tokens = []
                for (let i = 0; i < segs.length; i++) appendOwnArrayItem(tokens, safeSceneToken(segs[i]))
                return joinOwnStrings(tokens, '.')
            }
            case 'Ident':
                return safeSceneToken(ownProp(node, 'name'))
            case 'OutputRef':
            case 'VolRef':
            case 'GeoRef':
            case 'SourceRef':
            case 'MeshRef':
            case 'RgbaRef':
            case 'VelRef':
            case 'XyzRef':
                return safeSceneToken(ownProp(node, 'name'))
            case 'String':
                return formatStringLiteral(ownProp(node, 'value'))
            case 'Boolean':
                return ownProp(node, 'value') ? 'true' : 'false'
            case 'Number': {
                const sourceExpr = ownProp(node, '_sourceExpr')
                if (isRecord(sourceExpr)) {
                    return formatSceneAst(sourceExpr, null, searchOrder, active, snapped, visibleLets)
                }
                return formatNumber(ownProp(node, 'value'))
            }
            case 'Color':
                return formatColorLiteral(ownProp(node, 'value'), node)
            default:
                // Returning '' here spliced the node out of the emitted source —
                // `intensity: audio(...)` became `intensity: )` — silently
                // corrupting the user's program. A loud failure is strictly
                // better than a mangled round-trip.
                throw new Error(`unparse: no scene emitter for AST node type '${safeSceneToken(nodeType)}'`)
        }
    } finally {
        SET_DELETE.call(active, node)
    }
}

/** Shortest representation that reparses to the same number. */
function formatNumber(value) {
    return formatLosslessNumber(value)
}

// Hex loses precision and cannot express negative components or highlight headroom.
function extendedColorLiteral(arr, preserveVector = false) {
    if ((arr.length !== 3 && arr.length !== 4) || !arrayEvery(arr, Number.isFinite)) return null
    if (!preserveVector && !arraySome(arr, v => v < 0 || v > 1)) return null
    const parts = []
    for (let i = 0; i < arr.length; i++) appendOwnArrayItem(parts, formatLosslessNumber(arr[i]))
    return `vec${arr.length}(${joinOwnStrings(parts, ', ')})`
}

const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayProto, Symbol.toStringTag).get
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayProto, 'length').get
const typedArrayAt = typedArrayProto.at
const typedArrayValues = typedArrayProto.values

function numericViewEntries(value, fallback = null) {
    if (!ArrayBuffer.isView(value)) return fallback
    const tag = typedArrayTag.call(value)
    if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') {
        if (fallback) return fallback
        const kind = tag ? 'BigInt typed array' : 'DataView'
        throw new TypeError(`unparse: ${kind} is not a numeric vector`)
    }
    try {
        typedArrayValues.call(value)
        const len = typedArrayLength.call(value)
        const out = []
        for (let i = 0; i < len; i++) {
            appendOwnArrayItem(out, typedArrayAt.call(value, i))
        }
        return out
    } catch {
        if (fallback) return fallback
        throw new TypeError('unparse: detached typed array buffer or out-of-bounds view')
    }
}

function ownArrayEntries(arr, length) {
    const count = length === undefined
        ? safeArrayLength(arr)
        : (typeof length === 'number' && Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : -1)
    const out = []
    if (count <= 0) return out
    for (let i = 0; i < count; i++) {
        appendOwnArrayItem(out, Object.hasOwn(arr, i) ? arr[i] : undefined)
    }
    return out
}

function formatColorLiteral(components, node) {
    const hex = (v) => {
        const n = typeof v === 'number' && Number.isFinite(v) ? v : 0
        return Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, '0')
    }
    const arr = Array.isArray(components)
        ? ownArrayEntries(components)
        : numericViewEntries(components, [])
    const extended = extendedColorLiteral(arr)
    if (extended) return extended
    const r = arr.length > 0 ? arr[0] : 0
    const g = arr.length > 1 ? arr[1] : 0
    const b = arr.length > 2 ? arr[2] : 0
    const a = arr.length >= 4 && typeof arr[3] === 'number' && Number.isFinite(arr[3]) ? arr[3] : 1
    const base = `#${hex(r)}${hex(g)}${hex(b)}`
    return a >= 1 && ownProp(node, 'hasAlpha') !== true ? base : `${base}${hex(a)}`
}

function formatMidiAst(expr, options) {
    const visibleLets = ownProp(options, 'visibleLets')
    const hasVisibleLets = isNativeSet(visibleLets)
    const varRef = ownProp(expr, '_varRef')
    if (typeof varRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, varRef))) {
        return varRef
    }
    const formatField = (node, spec) => {
        const nodeVarRef = ownProp(node, '_varRef')
        if (typeof nodeVarRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, nodeVarRef))) {
            return nodeVarRef
        }
        const nodeType = ownProp(node, 'type')
        if (nodeType === 'Oscillator') return formatOscillatorAst(node, options)
        if (nodeType === 'Audio') return formatAudioAst(node, options)
        if (nodeType === 'Midi') return formatMidiAst(node, options)
        const plainNode = typeof nodeVarRef === 'string' ? { ...node, _varRef: undefined } : node
        return formatLetExpr(plainNode, options, spec, child => formatField(child))
    }
    const numVal = (node) => (ownProp(node, 'type') === 'Number') ? ownProp(node, 'value') : undefined
    const parts = []
    const channel = ownProp(expr, 'channel')
    const modeNode = ownProp(expr, 'mode')
    const zone = ownProp(expr, 'zone')
    if (channel) appendOwnArrayItem(parts, `channel: ${formatField(channel)}`)
    if (modeNode) {
        const modeVarRef = ownProp(modeNode, '_varRef')
        const mode = ownProp(modeNode, 'type') === 'Number'
            ? (typeof modeVarRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, modeVarRef))
                ? modeVarRef
                : indexedName(midiModeNames, ownProp(modeNode, 'value'), safeSceneToken(ownProp(modeNode, 'value'))))
            : formatField(modeNode, { enum: 'midiMode' })
        if (mode !== 'velocity' && mode !== '4') appendOwnArrayItem(parts, `mode: ${mode}`)
    }
    const pushMidiField = (name, node, def) => {
        if (!node) return
        const v = numVal(node)
        if (v !== undefined && v === def) return
        appendOwnArrayItem(parts, `${name}: ${formatField(node)}`)
    }
    pushMidiField('min', ownProp(expr, 'min'), 0)
    pushMidiField('max', ownProp(expr, 'max'), 1)
    pushMidiField('sensitivity', ownProp(expr, 'sensitivity'), 1)
    pushMidiField('cc', ownProp(expr, 'cc'), undefined)
    pushMidiField('nrpn', ownProp(expr, 'nrpn'), undefined)
    if (zone) {
        const zoneVarRef = ownProp(zone, '_varRef')
        const zoneValue = ownProp(zone, 'value')
        const zoneStr = ownProp(zone, 'type') === 'Number'
            ? (typeof zoneVarRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, zoneVarRef))
                ? zoneVarRef
                : zoneValue === 0 ? 'lower' : zoneValue === 1 ? 'upper' : formatField(zone, { enum: 'midiZone' }))
            : formatField(zone, { enum: 'midiZone' })
        appendOwnArrayItem(parts, `zone: ${zoneStr}`)
    }
    pushMidiField('members', ownProp(expr, 'members'), undefined)
    appendDeviceIdentity(parts, expr)
    return `midi(${joinOwnStrings(parts, ', ')})`
}

function formatMidi(midi, preReadAst = UNREAD, preReadAstType = UNREAD, options = undefined) {
    const ownChannel = ownProp(midi, 'channel')
    const ownZone = ownProp(midi, 'zone')
    if (isRecord(ownChannel) || isRecord(ownZone)) return formatMidiAst(midi, options)
    const ownAst = preReadAst === UNREAD ? ownRecord(ownProp(midi, '_ast')) : preReadAst
    const ownAstType = preReadAstType === UNREAD ? ownProp(ownAst, 'type') : preReadAstType
    if (ownAst && ownAstType === 'Midi') {
        return formatMidiAst(ownAst, options)
    }
    const parts = ownZone !== undefined
        ? [`zone: ${ownZone === 0 ? 'lower' : 'upper'}`]
        : [`channel: ${ownChannel}`]
    const ownMembers = ownProp(midi, 'members')
    if (ownMembers !== undefined) appendOwnArrayItem(parts, `members: ${ownMembers}`)

    // Only include non-default values
    const modeName = indexedName(midiModeNames, ownProp(midi, 'mode'), 'velocity')
    if (modeName !== 'velocity') {
        appendOwnArrayItem(parts, `mode: ${modeName}`)
    }
    const ownCc = ownProp(midi, 'cc')
    if (ownCc !== undefined) appendOwnArrayItem(parts, `cc: ${ownCc}`)
    const ownNrpn = ownProp(midi, 'nrpn')
    if (ownNrpn !== undefined) appendOwnArrayItem(parts, `nrpn: ${ownNrpn}`)
    const ownMin = ownProp(midi, 'min')
    if (ownMin !== undefined && ownMin !== 0) {
        appendOwnArrayItem(parts, `min: ${formatNumberText(ownMin)}`)
    }
    const ownMax = ownProp(midi, 'max')
    if (ownMax !== undefined && ownMax !== 1) {
        appendOwnArrayItem(parts, `max: ${formatNumberText(ownMax)}`)
    }
    const ownSensitivity = ownProp(midi, 'sensitivity')
    if (ownSensitivity !== undefined && ownSensitivity !== 1) {
        appendOwnArrayItem(parts, `sensitivity: ${formatNumberText(ownSensitivity)}`)
    }
    const ownName = ownProp(midi, 'name')
    if (typeof ownName === 'string' && ownName.length > 0) {
        appendOwnArrayItem(parts, `name: ${JSON.stringify(ownName)}`)
    }
    const ownId = ownProp(midi, 'id')
    if (typeof ownId === 'string' && ownId.length > 0) {
        appendOwnArrayItem(parts, `id: ${JSON.stringify(ownId)}`)
    }

    return `midi(${joinOwnStrings(parts, ', ')})`
}

function formatAudioAst(expr, options, keepVisibleDefaults = false) {
    const visibleLets = ownProp(options, 'visibleLets')
    const hasVisibleLets = isNativeSet(visibleLets)
    const varRef = ownProp(expr, '_varRef')
    if (typeof varRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, varRef))) {
        return varRef
    }
    const formatField = (node, spec) => {
        const nodeVarRef = ownProp(node, '_varRef')
        if (typeof nodeVarRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, nodeVarRef))) {
            return nodeVarRef
        }
        const nodeType = ownProp(node, 'type')
        if (nodeType === 'Oscillator') return formatOscillatorAst(node, options, keepVisibleDefaults)
        if (nodeType === 'Midi') return keepVisibleDefaults ? formatStructuredMidi(null, node, options, new WeakMap()) : formatMidiAst(node, options)
        if (nodeType === 'Audio') return formatAudioAst(node, options, keepVisibleDefaults)
        if (nodeType === 'String') return JSON.stringify(decodeJsonStringLiteralContent(ownProp(node, 'value')))
        const plainNode = typeof nodeVarRef === 'string' ? { ...node, _varRef: undefined } : node
        return formatLetExpr(plainNode, options, spec, child => formatField(child))
    }
    const numVal = (node) => (ownProp(node, 'type') === 'Number') ? ownProp(node, 'value') : undefined
    const band = ownProp(expr, 'band')
    const bandVarRef = ownProp(band, '_varRef')
    const bandStr = ownProp(band, 'type') === 'Number'
        ? (typeof bandVarRef === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, bandVarRef))
            ? bandVarRef
            : indexedName(audioBandNames, ownProp(band, 'value'), safeSceneToken(ownProp(band, 'value'))))
        : band ? formatField(band, { enum: 'audioBand' }) : 'low'
    const parts = [`band: ${bandStr}`]
    const pushAudioField = (name, node, defaultValue) => {
        if (!node) return
        const numeric = numVal(node)
        if (numeric !== undefined && numeric === defaultValue) {
            const ref = ownProp(node, '_varRef')
            if (!keepVisibleDefaults || typeof ref !== 'string' || !safeSetHas(visibleLets, ref)) return
        }
        appendOwnArrayItem(parts, `${name}: ${formatField(node)}`)
    }
    pushAudioField('min', ownProp(expr, 'min'), 0)
    pushAudioField('max', ownProp(expr, 'max'), 1)
    pushAudioField('channel', ownProp(expr, 'channel'), undefined)
    appendDeviceIdentity(parts, expr)
    return `audio(${joinOwnStrings(parts, ', ')})`
}

/**
 * Format an audio value for DSL output
 * @param {object} audio - Audio configuration object
 * @returns {string} DSL representation of the audio() call
 */
function formatAudio(audio, preReadAst = UNREAD, preReadAstType = UNREAD, options = undefined) {
    const ownBand = ownProp(audio, 'band')
    const channel = ownProp(audio, 'channel')
    if (isRecord(ownBand) || isRecord(channel)) return formatAudioAst(audio, options)
    const ownAst = preReadAst === UNREAD ? ownRecord(ownProp(audio, '_ast')) : preReadAst
    const ownAstType = preReadAstType === UNREAD ? ownProp(ownAst, 'type') : preReadAstType
    if (ownAst && ownAstType === 'Audio') {
        return formatAudioAst(ownAst, options)
    }
    const bandName = indexedName(audioBandNames, ownBand, 'low')
    const parts = [`band: ${bandName}`]

    // Only include non-default values
    const ownMin = ownProp(audio, 'min')
    if (ownMin !== undefined && ownMin !== 0) {
        appendOwnArrayItem(parts, `min: ${formatNumberText(ownMin)}`)
    }
    const ownMax = ownProp(audio, 'max')
    if (ownMax !== undefined && ownMax !== 1) {
        appendOwnArrayItem(parts, `max: ${formatNumberText(ownMax)}`)
    }
    if (Number.isInteger(channel) && channel >= 1) {
        appendOwnArrayItem(parts, `channel: ${channel}`)
    }
    const ownName = ownProp(audio, 'name')
    if (typeof ownName === 'string' && ownName.length > 0) {
        appendOwnArrayItem(parts, `name: ${JSON.stringify(ownName)}`)
    }
    const ownId = ownProp(audio, 'id')
    if (typeof ownId === 'string' && ownId.length > 0) {
        appendOwnArrayItem(parts, `id: ${JSON.stringify(ownId)}`)
    }

    return `audio(${joinOwnStrings(parts, ', ')})`
}

/**
 * Format a number without rounding and without exponent notation, which is
 * not part of the DSL's numeric literal grammar. A value that is not finite
 * has no literal, so it is written as the division that the parser folds
 * back to the same value.
 */
function formatLosslessNumber(value) {
    if (Number.isNaN(value)) return '0 / 0'
    if (value === Infinity) return '1 / 0'
    if (value === -Infinity) return '-1 / 0'
    if (Object.is(value, -0)) return '-0'
    const text = String(value)
    if (!/[eE]/.test(text)) return text

    const expParts = text.toLowerCase().split('e')
    const coefficient = expParts[0]
    const exponent = Number(expParts[1])
    const negative = coefficient.startsWith('-')
    const unsigned = negative ? coefficient.slice(1) : coefficient
    const dotParts = unsigned.split('.')
    const integerPart = dotParts[0]
    const fractionPart = dotParts.length > 1 ? dotParts[1] : ''
    const digits = integerPart + fractionPart
    const decimalIndex = integerPart.length + exponent
    const sign = negative ? '-' : ''

    if (decimalIndex <= 0) {
        return `${sign}0.${'0'.repeat(-decimalIndex)}${digits}`
    }
    if (decimalIndex >= digits.length) {
        return `${sign}${digits}${'0'.repeat(decimalIndex - digits.length)}`
    }
    return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`
}

/**
 * Format a numeric field of an automation descriptor (osc, midi, audio).
 * Numbers use the lossless form; other values keep their String() text.
 */
function formatNumberText(value) {
    return typeof value === 'number' ? formatLosslessNumber(value) : safeSceneToken(value)
}

/**
 * True when the lexer scan of `"value"` or `'value'` stops at the closing
 * quote. The scan stops at an unescaped quote or newline, and a backslash
 * always takes the next character with it.
 */
function quotedScanEndsAtClose(value, quote) {
    const text = value + quote
    let i = 0
    while (i < text.length && text[i] !== quote && text[i] !== '\n' && text[i] !== '\r') {
        if (text[i] === '\\' && i + 1 < text.length) {
            i += text.startsWith('\r\n', i + 1) ? 3 : 2
        } else {
            i++
        }
    }
    return i === value.length
}

/**
 * The first quote form whose literal the lexer reads back as `value`, or
 * null. Triple quotes come first for multi-line values.
 */
function stringQuoteFor(value) {
    const forms = value.includes('\n') ? ['"""', '"', "'"] : ['"', "'", '"""']
    for (let i = 0; i < forms.length; i++) {
        const form = forms[i]
        const ok = form === '"""'
            ? (value + '"""').indexOf('"""') === value.length
            : quotedScanEndsAtClose(value, form)
        if (ok) return form
    }
    return null
}

// The lexer retains escapes verbatim. Inserting one here would change the value.
function formatStringLiteral(value) {
    const quote = stringQuoteFor(value)
    if (!quote) throw new Error('unparse: cannot represent value as a DSL string literal')
    return `${quote}${value}${quote}`
}

/**
 * Format a value for DSL output
 * @param {any} value - The value to format
 * @param {object} spec - Optional parameter spec for type hints
 * @param {object} options - Optional options { customFormatter, enums }
 * @returns {string} Formatted string representation
 */
function formatValue(value, spec, options = {}, sourceForm) {
    const safeOptions = typeof options === 'function'
        ? { customFormatter: options } // Legacy: 3rd arg was customFormatter
        : (isRecord(options) ? options : {})
    const valueRecord = ownRecord(value)
    const ownKind = ownProp(valueRecord, 'kind')
    // Temporary surfaces represent nested effect chains, not named surfaces.
    const formatTemp = ownProp(safeOptions, 'formatTemp')
    if (ownKind === 'temp' && formatTemp) {
        return formatTemp(ownProp(valueRecord, 'index'))
    }
    const customFormatter = ownProp(safeOptions, 'customFormatter')
    const rawEnums = ownProp(safeOptions, 'enums')
    const enums = rawEnums === undefined ? {} : rawEnums

    // Try custom formatter first if provided
    if (customFormatter) {
        const custom = customFormatter(value, spec)
        if (custom !== null && custom !== undefined) {
            return custom
        }
    }

    if (value === null || value === undefined) {
        return 'null'
    }

    const denseVector = Array.isArray(value)
        ? ownArrayEntries(value)
        : numericViewEntries(value)

    const type = ownProp(spec, 'type')
    const isLosslessVector = type === 'vec4'
        && ownProp(ownProp(spec, 'ui'), 'format') === 'vector'
        && denseVector !== null
        && denseVector.length === 4
        && arrayEvery(denseVector, Number.isFinite)
    if (isLosslessVector) {
        const nums = []
        for (let i = 0; i < denseVector.length; i++) appendOwnArrayItem(nums, formatLosslessNumber(denseVector[i]))
        return `[${joinOwnStrings(nums, ', ')}]`
    }

    // Round-trip array literal source form: when the validator tagged an
    // arg as having come from a `[…]` source, emit it back as `[…]`.
    // Existing programs never tag args this way, so this branch is
    // invisible to every program written before the array-literal
    // feature. The `vecN(...)` and hex-color paths below are not
    // touched.
    if (sourceForm === 'array' && denseVector !== null) {
        const items = []
        for (let i = 0; i < denseVector.length; i++) appendOwnArrayItem(items, formatValue(denseVector[i], null, safeOptions))
        return `[${joinOwnStrings(items, ', ')}]`
    }

    // Handle variable reference marker - output just the variable name
    const ownVarRef = ownProp(valueRecord, '_varRef')
    const earlyAst = ownRecord(ownProp(valueRecord, '_ast'))
    const earlyAstType = ownProp(earlyAst, 'type')
    const ownType = ownProp(valueRecord, 'type')
    const ownOscillator = ownProp(valueRecord, 'oscillator')
    const isCompiledOscillator = ownType === 'Oscillator' || ownOscillator === true || earlyAstType === 'Oscillator'
    const isCompiledMidi = ownType === 'Midi' || earlyAstType === 'Midi'
    const isCompiledAudio = ownType === 'Audio' || earlyAstType === 'Audio'
    if (ownVarRef) {
        const visibleLets = ownProp(safeOptions, 'visibleLets')
        if ((!isCompiledOscillator && !isCompiledMidi && !isCompiledAudio) || !isNativeSet(visibleLets) || safeSetHas(visibleLets, ownVarRef)) {
            return ownVarRef
        }
    }

    if (earlyAstType === 'Ident') {
        return ownProp(earlyAst, 'name')
    }

    if ((type === 'color' || sourceForm === 'colorVector') && denseVector !== null) {
        const extended = extendedColorLiteral(denseVector, sourceForm === 'colorVector')
        if (extended) return extended
    }

    // Arrow-function arguments compile to {fn} objects that keep their
    // parser Func node, which carries the let name when one was used.
    if (earlyAstType === 'Func') {
        return formatLetExpr(earlyAst, safeOptions, undefined, undefined, earlyAstType)
    }

    if (typeof value === 'boolean') {
        return value ? 'true' : 'false'
    }

    const table = parameterChoices(spec, enums)
    if (table && (typeof value === 'number' || typeof value === 'string')) {
        const tableNames = Object.keys(table)
        for (let i = 0; i < tableNames.length; i++) {
            const name = tableNames[i]
            if (choiceValue(table, name) === value && isBareName(name)) return name
        }
        if (typeof value === 'string') {
            const bare = bareMemberName({ type: 'Member', path: value.split('.') }, spec)
            if (bare !== undefined) return bare
        }
    }
    if (ownType === 'Member') {
        const memberPath = denseArray(ownProp(valueRecord, 'path'))
        return bareMemberName({ type: 'Member', path: memberPath }, spec) ?? joinOwnStrings(memberPath, '.')
    }

    // Handle surface type
    if (type === 'surface') {
        // Handle object surface references (e.g., {kind: 'output', name: 'o1'})
        const objName = ownProp(valueRecord, 'name')
        if (objName) {
            if (objName === 'none') {
                return 'none'
            }
            return `read(${objName})`
        }
        if (typeof value !== 'string' || value.length === 0) {
            const defaultSurface = ownProp(spec, 'default') || 'inputTex'
            if (defaultSurface === 'none') {
                return 'none'
            }
            return `read(${defaultSurface})`
        }
        if (value === 'none') {
            return 'none'
        }
        if (value.includes('(')) {
            return value
        }
        return `read(${value})`
    }

    // Handle volume type
    if (type === 'volume') {
        const objName = ownProp(valueRecord, 'name')
        if (objName) {
            return objName
        }
        if (typeof value !== 'string' || value.length === 0) {
            return ownProp(spec, 'default') || 'vol0'
        }
        return value
    }

    // Handle geometry type
    if (type === 'geometry') {
        const objName = ownProp(valueRecord, 'name')
        if (objName) {
            return objName
        }
        if (typeof value !== 'string' || value.length === 0) {
            return ownProp(spec, 'default') || 'none'
        }
        return value
    }

    // Handle member type (enum path already formatted)
    if (type === 'member') {
        return value
    }

    // Handle palette type
    if (type === 'palette') {
        return value
    }

    // Handle automation objects (Oscillator, Midi, Audio)
    if (valueRecord) {
        if (ownType === 'Oscillator' || ownOscillator === true) {
            return formatOscillator(value, earlyAst, earlyAstType, safeOptions)
        }
        if (ownType === 'Midi') {
            return formatMidi(value, earlyAst, earlyAstType, safeOptions)
        }
        if (ownType === 'Audio') {
            return formatAudio(value, earlyAst, earlyAstType, safeOptions)
        }
    }

    if (typeof value === 'number') {
        // Emit the shortest representation that reparses to the same
        // value. Rounding here changed programs on every save/regenerate
        // round trip (noisemaker issue #304) — literals must survive
        // compile → unparse → compile exactly.
        return formatLosslessNumber(value)
    }

    if (typeof value === 'string') {
        // Valid hex color literals (#RGB, #RRGGBB, #RRGGBBAA) stay unquoted
        // unless the parameter explicitly requires a quoted string literal.
        if (type !== 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)) {
            return value
        }

        // Check if this looks like a valid unquoted identifier
        // Valid identifiers: start with letter/underscore, contain only alphanumeric/underscore
        const isValidIdentifier = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)

        // Check if it's an enum path (like oscKind.sine)
        const isEnumPath = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+$/.test(value)

        // Quote strings when:
        // 1. spec.type is 'string' (freeform text like text content)
        // 2. The value contains whitespace or special characters that would break parsing
        // 3. The value is not a valid identifier or enum path
        const needsQuoting = type === 'string' || (!isValidIdentifier && !isEnumPath)

        if (needsQuoting) {
            return formatStringLiteral(value)
        }
        return value
    }

    // Handle both regular arrays and typed arrays (Float32Array, etc.)
    if (denseVector !== null) {
        const arr = denseVector
        const formatVecItems = (limit = arr.length) => {
            const out = []
            const count = Math.min(arr.length, limit)
            for (let i = 0; i < count; i++) appendOwnArrayItem(out, formatValue(arr[i], null, safeOptions))
            return joinOwnStrings(out, ', ')
        }
        const isNumber = v => typeof v === 'number'

        // Handle vec2 explicitly if spec says so
        if (type === 'vec2' && arr.length === 2 && arrayEvery(arr, isNumber)) {
            return `vec2(${formatVecItems()})`
        }

        // Check if this is a color param (should format as hex regardless of vec3/vec4 type)
        const isColorControl = type === 'color'
        const toHex = (n) => Math.max(0, Math.min(255, Math.round((Number.isFinite(n) ? n : 0) * 255))).toString(16).padStart(2, '0')
        const formatVec4 = () => {
            if (arrayEvery(arr, v => Number.isFinite(v) && v >= 0 && v <= 1)) {
                return `#${toHex(arr[0])}${toHex(arr[1])}${toHex(arr[2])}${toHex(arr[3])}`
            }
            if (arrayEvery(arr, Number.isFinite)) {
                return `vec4(${formatVecItems()})`
            }
            return `#${toHex(arr[0])}${toHex(arr[1])}${toHex(arr[2])}${toHex(arr[3])}`
        }

        // Handle vec3 explicitly if spec says so
        if (type === 'vec3' && arr.length === 3 && arrayEvery(arr, isNumber)) {
            // If it's a color control, format as hex (6-digit, no alpha)
            if (isColorControl) {
                return `#${toHex(arr[0])}${toHex(arr[1])}${toHex(arr[2])}`
            }
            return `vec3(${formatVecItems()})`
        }

        // Handle vec4 explicitly if spec says so: 8-digit hex in [0, 1], lossless vec4(...) outside [0, 1]
        if (type === 'vec4' && arr.length === 4 && arrayEvery(arr, isNumber)) {
            return formatVec4()
        }

        // Infer type from array length for numeric arrays
        if (arrayEvery(arr, isNumber)) {
            if (arr.length === 2) {
                return `vec2(${formatVecItems()})`
            }
            if (arr.length === 3) {
                // If it's a color control, format as hex (6-digit, no alpha)
                if (isColorControl) {
                    return `#${toHex(arr[0])}${toHex(arr[1])}${toHex(arr[2])}`
                }
                return `vec3(${formatVecItems()})`
            }
            if (arr.length === 4) {
                return formatVec4()
            }
        }
        // Fallback for other arrays - this should not happen in valid DSL
        // If it's a color control, format as hex
        if (isColorControl && arr.length >= 3) {
            return `#${toHex(arr[0])}${toHex(arr[1])}${toHex(arr[2])}`
        }
        return `vec3(${formatVecItems(3)})`
    }

    if (valueRecord) {
        // Handle String AST node
        if (ownType === 'String') {
            return formatStringLiteral(ownProp(valueRecord, 'value'))
        }
        // Handle oscillator AST from _ast property
        if (earlyAstType === 'Oscillator') {
            return formatOscillator(value, earlyAst, earlyAstType, safeOptions)
        }
        // Handle MIDI AST from _ast property
        if (earlyAstType === 'Midi') {
            return formatMidi(value, earlyAst, earlyAstType, safeOptions)
        }
        // Handle Audio AST from _ast property
        if (earlyAstType === 'Audio') {
            return formatAudio(value, earlyAst, earlyAstType, safeOptions)
        }
        // Handle Read node (pipeline built-in)
        if (ownType === 'Read') {
            const rawSurface = ownProp(valueRecord, 'surface')
            const surfaceName = ownProp(rawSurface, 'name') || rawSurface
            const id = elementIdValue(ownProp(valueRecord, '_id'))
            return id !== undefined ? `read(_id: ${formatStringLiteral(id)}, surface: ${surfaceName})` : `read(${surfaceName})`
        }
        // Handle Read3D node (pipeline built-in)
        // 1 arg: read3d(vol0) - for param use
        // 2 args: read3d(vol0, geo0) - starter node
        if (ownType === 'Read3D') {
            const rawTex3d = ownProp(valueRecord, 'tex3d')
            const tex3dName = ownProp(rawTex3d, 'name') || rawTex3d
            const id = elementIdValue(ownProp(valueRecord, '_id'))
            const idPart = id !== undefined ? `_id: ${formatStringLiteral(id)}, ` : ''
            const rawGeo = ownProp(valueRecord, 'geo')
            if (rawGeo) {
                const geoName = ownProp(rawGeo, 'name') || rawGeo
                return id !== undefined ? `read3d(${idPart}tex3d: ${tex3dName}, geo: ${geoName})` : `read3d(${tex3dName}, ${geoName})`
            } else {
                return id !== undefined ? `read3d(${idPart}tex3d: ${tex3dName})` : `read3d(${tex3dName})`
            }
        }
        if (ownType === 'OutputRef') {
            return ownProp(valueRecord, 'name')
        }
        if (ownType === 'SourceRef') {
            return ownProp(valueRecord, 'name')
        }
        if (ownType === 'VolRef') {
            return ownProp(valueRecord, 'name')
        }
        if (ownType === 'GeoRef') {
            return ownProp(valueRecord, 'name')
        }
        if (ownType === 'Number') {
            return formatValue(ownProp(valueRecord, 'value'), spec, options)
        }
        if (ownType === 'Boolean') {
            return ownProp(valueRecord, 'value') ? 'true' : 'false'
        }
        // Surface reference - wrap in read() if spec indicates surface type
        if (ownKind === 'output' || ownKind === 'feedback' || ownKind === 'source') {
            const refName = ownProp(valueRecord, 'name')
            if (type === 'surface') {
                return `read(${refName})`
            }
            return refName
        }
    }

    // Array-like numeric inputs use the same formatting as typed vectors.
    const length = ownProp(value, 'length')
    if (Number.isInteger(length) && length >= 2 && length <= 4) {
        const arr = ownArrayEntries(value, length)
        if (arrayEvery(arr, v => typeof v === 'number')) {
            return formatValue(arr, spec, { ...safeOptions, customFormatter: null }, sourceForm)
        }
    }

    return safeSceneToken(value)
}

/**
 * The `_id:` keyword a builtin step writes back, or null when it has none.
 * An override that holds an `_id` key takes precedence over the step's, and a
 * null or undefined one removes the id, as for an effect call.
 * @param {object} step - Compiled builtin step
 * @param {object} [override] - The step's overrides
 * @returns {string|null}
 */
function builtinIdPart(step, override) {
    const id = isRecord(override) && Object.hasOwn(override, '_id') ? override._id : ownProp(ownProp(step, 'args'), '_id')
    return typeof id === 'string' ? `_id: ${formatStringLiteral(id)}` : null
}

function isSurfaceStep(step) {
    return step.builtin && (step.op === '_read' || step.op === '_read3d' ||
        step.op === '_write' || step.op === '_write3d')
}

// Preserve a reader's binding only while its target is unchanged. The editor
// can change the targets, skip state and identity independently of the call.
function formatSurfaceStep(step, override, read, indent, visibleLets) {
    const source = ownProp(step, 'source')
    const name = step.op.slice(1)
    const is3d = name === 'read3d' || name === 'write3d'
    const args = step.args
    const targetName = (key, sourceKey) => {
        const target = ownProp(args, key)
        const node = ownProp(source, sourceKey)
        if (read && node?.type === 'Ident' && SET_HAS.call(visibleLets, node.name)
            && ownProp(step.sourceArgValues, key) === argValueKey(target)) return node.name
        return target?.name || target
    }
    const id = builtinIdPart(step, override)
    const skip = read ? ownProp(override, '_skip') : undefined
    const skipped = read && (skip !== undefined ? skip === true : args?._skip === true)
    const sourceSkip = read && ownProp(source, '_skip')
    const boundSkip = skip === undefined && sourceSkip?.type === 'Ident' && SET_HAS.call(visibleLets, sourceSkip.name)
        && ownProp(step.sourceArgValues, '_skip') === argValueKey(skipped)
    const named = read && (id || skipped || boundSkip)
    const entries = []
    const add = (key, text) => appendOwnArrayItem(entries, { node: ownProp(source, key), text })
    if (read && id) add('_id', id)
    const key = is3d ? 'tex3d' : 'surface'
    const surface = targetName(is3d ? 'tex3d' : 'tex', key)
    add(key, named ? `${key}: ${surface}` : `${surface}`)
    if (is3d) {
        const geo = targetName('geo', 'geo')
        add('geo', named ? `geo: ${geo}` : `${geo}`)
    }
    if (boundSkip) add('_skip', `_skip: ${sourceSkip.name}`)
    else if (skipped) appendOwnArrayItem(entries, { text: '_skip: true' })
    if (!read && id) add('_id', id)

    const snapped = new WeakMap()
    const omittedId = !id ? commentsBefore(ownProp(source, '_id'), snapped) : []
    // Literal skip flags carry their comments at the end of the call, as in keepReadSkip.
    const omittedSkip = boundSkip ? [] : commentsBefore(sourceSkip, snapped)
    let container = source
    if (omittedId.length || omittedSkip.length) {
        const trailing = []
        for (let i = 0; i < omittedId.length; i++) appendOwnArrayItem(trailing, omittedId[i])
        for (let i = 0; i < omittedSkip.length; i++) appendOwnArrayItem(trailing, omittedSkip[i])
        const existingEnd = commentsAtEnd(source, snapped)
        for (let i = 0; i < existingEnd.length; i++) appendOwnArrayItem(trailing, existingEnd[i])
        container = { commentsAtEnd: trailing }
    }
    if (commentsAtEnd(container, snapped).length || arraySome(entries, entry => commentsBefore(entry.node, snapped).length)) {
        return `${name}(\n${blockLines(entries, container, indent + '  ', snapped)}\n${indent})`
    }
    const parts = []
    for (let i = 0; i < entries.length; i++) appendOwnArrayItem(parts, entries[i].text)
    return `${name}(${joinOwnStrings(parts, ', ')})`
}

/**
 * An element id as a string: a compiled step carries it as a string, and a
 * `let` value or a parsed node as a String node.
 * @param {*} value
 * @returns {string|undefined}
 */
function elementIdValue(value) {
    if (typeof value === 'string') return value
    if (isRecord(value) && ownProp(value, 'type') === 'String') {
        const inner = ownProp(value, 'value')
        if (typeof inner === 'string') return inner
    }
    return undefined
}

// Omitting a surface can bind the chain image or inherit an emitter map.
// Keep an authored or edited none, but not an echo of an omitted default.
function keepSurfaceNone(step, key, spec, formatted, effectDef) {
    if (formatted !== 'none' || spec.type !== 'surface' || step?.from == null) return false
    const original = ownProp(step.args, key)
    const authored = arrayIncludes(step.authoredInputs, key) || ownProp(step.rawKwargs, key) !== undefined
    if (!authored && (original?.name ?? original) === 'none') return false
    if (step.inlineStarter) return true
    const definition = effectDef ?? getEffect(step.op)
    const groups = denseArray(ownProp(definition, 'cooperatingGroups'))
    for (let i = 0; i < groups.length; i++) {
        const entry = groups[i]
        if (isRecord(entry) && entry.group === 'particles' && entry.role === 'reader-writer') return true
    }
    return false
}

// Map a compiled parameter key back to its positional AST argument when present.
// When a `seen` Set is supplied, each positional index is claimed at most once
// so multi-key splats do not duplicate a single annotation across every alias.
function positionalSourceArg(step, key, seen = null) {
    if (!isNativeMap(step?.sourcePositionalParams)) return undefined
    let source
    let matchedIndex
    MAP_FOR_EACH.call(step.sourcePositionalParams, (names, index) => {
        if (matchedIndex === undefined && arrayIncludes(names, key)) {
            matchedIndex = index
            if (!seen || !SET_HAS.call(seen, index)) {
                source = ownArrayItem(step.sourceCall?.args, index)
            }
        }
    })
    if (seen && matchedIndex !== undefined && source !== undefined) {
        SET_ADD.call(seen, matchedIndex)
    }
    return source
}

// The host can send a copy of every parameter when editing just one.
// Keep a color constructor only while all its original channels match.
function authoredColorVector(step, key, value, binding) {
    let vec = null
    if (Array.isArray(value)) {
        vec = ownArrayEntries(value)
    } else if (ArrayBuffer.isView(value)) {
        try {
            vec = numericViewEntries(value)
        } catch {
            return false
        }
    }
    if (!vec || (vec.length !== 3 && vec.length !== 4)) return false
    let source = ownProp(step?.sourceCall?.kwargs, key) ?? positionalSourceArg(step, key)
    // An inline expansion inherits arguments from the let declaration.
    // Follow the bindings visible at declaration time, including partial calls.
    if (!source && binding && !arrayIncludes(step?.letCallKeys, key)) {
        const opArgs = denseArray(ownProp(ownProp(ops, step.op), 'args'))
        let position = -1
        for (let i = 0; i < opArgs.length; i++) {
            if (ownProp(opArgs[i], 'name') === key) {
                position = i
                break
            }
        }
        for (let current = binding; current; current = current.parent) {
            const keyword = ownProp(current.expr.kwargs, key)
            if (keyword) {
                source = safeMapGet(current.vectors, keyword) ?? keyword
                break
            }
            const index = position - (current.parent?.arity ?? 0)
            const argument = ownArrayItem(current.expr.args, index)
            if (argument !== undefined) {
                source = safeMapGet(current.vectors, argument) ?? argument
            }
        }
    }
    const sourceArgs = ownProp(source, 'args')
    if (ownProp(source, 'type') !== 'Call' || ownProp(source, 'name') !== `vec${vec.length}` || !Array.isArray(sourceArgs)) {
        return false
    }
    const snappedSourceArgs = ownArrayEntries(sourceArgs)
    return snappedSourceArgs.length === vec.length &&
        arrayEvery(snappedSourceArgs, (arg, i) => ownProp(arg, 'type') === 'Number' && Object.is(ownProp(arg, 'value'), vec[i]))
}

function formatSpecFor(specs, schemaSpecs, key, rawKwarg) {
    const spec = ownProp(specs, key)
    if (spec) return spec
    const schema = ownProp(schemaSpecs, key)
    if (schema?.choices || schema?.enum || schema?.enumPath || schema?.type === 'string') return schema
    return ownProp(rawKwarg, 'type') === 'String' ? { type: 'string' } : null
}

/**
 * Unparse a Call node
 * @param {object} call - Call AST node
 * @param {object} options - Unparse options (includes customFormatter, multilineKwargs)
 * @returns {string} DSL source for the call
 */
function unparseCall(call, options = {}) {
    const name = ownProp(call, 'name')
    const callLeadingArgs = ownProp(call, 'leadingArgs')
    const snapped = ownProp(options, 'snapped')
    const callKwargs = snapped ? null : ownProp(call, 'kwargs')
    const callArgs = snapped ? null : ownProp(call, 'args')
    const snappedArgs = snapped ? getSnappedArray(call, 'args', snapped) : (Array.isArray(callArgs) ? denseArray(callArgs) : [])
    const kwargSnap = snapped ? getSnappedRecord(call, 'kwargs', snapped) : null
    const callKwargsRecord = snapped ? kwargSnap.raw : ownRecord(callKwargs)
    const kwargEntries = snapped ? kwargSnap.entries : ownEntries(callKwargsRecord)
    const kwargSnapRecord = snapped ? kwargSnap.record : (callKwargsRecord ? Object.create(null) : null)
    if (!snapped && kwargSnapRecord) {
        for (let i = 0; i < kwargEntries.length; i++) kwargSnapRecord[kwargEntries[i][0]] = kwargEntries[i][1]
    }
    const parts = []
    const specs = ownProp(options, 'specs') || {}
    const slots = enumArguments(
        { type: ownProp(call, 'type'), name, namespace: ownProp(call, 'namespace'), args: snappedArgs, kwargs: kwargSnapRecord },
        ownProp(options, 'searchNamespaces')
    )
    const multilineKwargs = ownProp(options, 'multilineKwargs') !== false // default true
    const rawIndent = ownProp(options, 'indent')
    const baseIndent = Number.isFinite(rawIndent) ? rawIndent : 0
    const parentIndent = ' '.repeat(Math.max(0, baseIndent))
    const childIndent = ' '.repeat(Math.max(0, baseIndent + 2))

    // Let declarations retain parser nodes. The host's value formatter works
    // on compiled parameters, so write the binding's expressions as DSL here.
    const formatArgument = (value, spec, sourceForm) => {
        const valueType = ownProp(value, 'type')
        const valueData = ownProp(value, 'value')
        // A hex colour written as a positional argument in a let's call.
        if (valueType === 'Color' && Array.isArray(valueData)) return formatColorLiteral(valueData, value)
        if (valueType === 'Member') {
            const bare = bareMemberName(value, spec ?? safeMapGet(slots, value))
            if (bare !== undefined) return bare
        }
        if (ownProp(options, 'letArguments') && valueType) {
            if (valueType === 'Color') return formatColorLiteral(valueData, value)
            return formatLetExpr(value, options, spec ?? safeMapGet(slots, value))
        }
        return formatValue(value, spec, options, sourceForm)
    }

    // Source-preserved positional arguments that must precede keywords.
    // Ordinary compiled calls retain the established kwargs-first path.
    if (Array.isArray(callLeadingArgs)) {
        const denseLeading = denseArray(callLeadingArgs)
        for (let i = 0; i < denseLeading.length; i++) appendOwnArrayItem(parts, formatArgument(denseLeading[i], null))
    }

    let idEntry = null
    for (let i = 0; i < kwargEntries.length; i++) {
        if (kwargEntries[i][0] === '_id') {
            idEntry = kwargEntries[i]
            break
        }
    }
    const rawId = idEntry
        ? idEntry[1]
        : (callKwargsRecord && Object.hasOwn(callKwargsRecord, '_id') && !Object.prototype.propertyIsEnumerable.call(callKwargsRecord, '_id')
            ? callKwargsRecord._id
            : undefined)
    // The element id goes first among the keywords
    const elementId = elementIdValue(rawId)
    const source = ownProp(call, 'sourceCall')
    const sourceKwargs = ownProp(source, 'kwargs')
    const sourceId = ownProp(sourceKwargs, '_id')
    const sourceSkip = ownProp(sourceKwargs, '_skip')
    const annotations = source ? new WeakMap() : null
    const omittedId = sourceId && elementId === undefined ? commentsBefore(sourceId, annotations) : null
    const skip = ownProp(kwargSnapRecord, '_skip')
    const omittedSkip = sourceSkip && !call.writeSkipFalse && skip !== true && !ownProp(skip, '_varRef')
        ? commentsBefore(sourceSkip, annotations) : null
    const positions = omittedId?.length || omittedSkip?.length ? new Map() : null
    const keyword = (key, text) => {
        if (positions) MAP_SET.call(positions, key, parts.length)
        appendOwnArrayItem(parts, text)
    }
    if (elementId !== undefined) {
        keyword('_id', `_id: ${formatStringLiteral(elementId)}`)
    }

    // Handle kwargs (named arguments)
    if (kwargEntries.length > 0) {
        const schemaSpecs = ownProp(options, 'schemaSpecs')
        const seenPositionalComments = isNativeMap(call.step?.sourcePositionalParams) ? new Set() : null
        for (let i = 0; i < kwargEntries.length; i++) {
            const key = kwargEntries[i][0]
            const value = kwargEntries[i][1]
            // An override of null or undefined removes the id
            if (key === '_id' && (elementId !== undefined || value === null || value === undefined)) continue
            // Migrated draw-key origin for merged effects stays quoted like _id
            if (key === '_drawOp') {
                const origin = elementIdValue(value)
                if (origin !== undefined) keyword(key, `_drawOp: ${formatStringLiteral(origin)}`)
                continue
            }
            // Skip _skip: false, unless it overrides a let that skips
            if (key === '_skip' && value === false && !call.writeSkipFalse) continue

            const schema = ownProp(schemaSpecs, key)
            const spec = formatSpecFor(specs, schemaSpecs, key, ownProp(call.step?.rawKwargs, key))
            const defaultSpec = spec || schema || null
            const preserveVector = defaultSpec?.type === 'color' &&
                (call.detachedFilter || authoredColorVector(call.step, key, value, call.letBinding))
            const sourceForm = preserveVector ? 'colorVector' : ownProp(call.argSources, key)

            // An inherited effect seed is drawn from the program seed; the
            // source never holds it.
            if (ownProp(call.inheritedSeeds, key)) continue

            // A value drawn by a random call is written as the call.
            const rawSource = ownProp(call.step?.rawKwargs, key)
            const comments = commentsBefore(
                rawSource !== undefined
                    ? rawSource
                    : (positionalSourceArg(call.step, key, seenPositionalComments) ?? value)
            )
            const labelParts = []
            for (let c = 0; c < comments.length; c++) appendOwnArrayItem(labelParts, comments[c])
            appendOwnArrayItem(labelParts, key)
            const label = joinOwnStrings(labelParts, '\n' + childIndent)
            const randomSource = ownProp(call.randomSources, key)
            if (randomSource) {
                keyword(key, `${label}: ${formatLetExpr(randomSource, { ...options, letArguments: true }, spec)}`)
                continue
            }

            // Check against default value. An authored seed is kept in a
            // program with a seed directive, where leaving it out would make
            // the effect inherit the program seed.
            const keepAuthoredSeed = arrayIncludes(call.authoredSeeds, key)
            // A call of a let's name keeps each argument it writes: the let
            // would supply its own value otherwise.
            if (!comments.length && defaultSpec && defaultSpec.default !== undefined && !keepAuthoredSeed && !safeSetHas(call.keepKeys, key)) {
                const formattedValue = formatArgument(value, spec, sourceForm)
                const formattedDefault = formatValue(defaultSpec.default, spec, options, preserveVector ? sourceForm : undefined)

                if (formattedValue === formattedDefault && !keepSurfaceNone(call.step, key, defaultSpec, formattedValue, call.effectDef)) {
                    continue
                }
            }

            keyword(key, `${label}: ${formatArgument(value, spec, sourceForm)}`)
        }
    }

    // Handle positional args
    for (let i = 0; i < snappedArgs.length; i++) {
        appendOwnArrayItem(parts, formatArgument(snappedArgs[i], null))
    }

    const callName = safeSceneToken(name)
    // Keep the rendered values (including edits) and attach the original call's annotations.
    if (source) {
        let idNode = elementId !== undefined ? sourceId : undefined
        let container = source
        if (positions) {
            // Follow source order, carrying each removed annotation to the next
            // emitted keyword or to the close if no keyword follows it.
            let pending = []
            const keys = Object.keys(sourceKwargs)
            for (let k = 0; k < keys.length; k++) {
                const key = keys[k]
                const before = key === '_id' ? omittedId : key === '_skip' ? omittedSkip : null
                if (before?.length) {
                    for (let i = 0; i < before.length; i++) appendOwnArrayItem(pending, before[i])
                } else if (pending.length && MAP_HAS.call(positions, key)) {
                    const index = MAP_GET.call(positions, key)
                    if (key === '_id') idNode = { commentsBefore: [...pending, ...commentsBefore(idNode, annotations)] }
                    else parts[index] = joinOwnStrings([...pending, parts[index]], '\n' + childIndent)
                    pending = []
                }
            }
            if (pending.length) container = { commentsAtEnd: [...pending, ...commentsAtEnd(source, annotations)] }
        }
        if (commentsAtEnd(container, annotations).length || commentsBefore(idNode, annotations).length) {
            const entries = []
            for (let i = 0; i < parts.length; i++) {
                appendOwnArrayItem(entries, { node: i === 0 ? idNode : undefined, text: parts[i] })
            }
            return `${callName}(\n${blockLines(entries, container, childIndent, annotations)}\n${parentIndent})`
        }
    }

    // Use multiline formatting only if more than 2 kwargs; 1-2 params stay inline
    const hasKwargs = kwargEntries.length > 0 && parts.length > 0
    if (multilineKwargs && hasKwargs && parts.length > 2) {
        // Multiline format: args indented 1 level (2 spaces) below parent's indent level
        // Parent indent is 0 for first call in chain, 2 for subsequent chained calls.
        const indented = []
        for (let i = 0; i < parts.length; i++) appendOwnArrayItem(indented, `${childIndent}${parts[i]}`)
        return `${callName}(\n${joinOwnStrings(indented, ',\n')}\n${parentIndent})`
    }

    return `${callName}(${joinOwnStrings(parts, ', ')})`
}

/**
 * Unparse a chain of calls
 * @param {Array} chain - Array of Call nodes
 * @param {object} options - Unparse options
 * @returns {string} DSL source for the chain
 */
function unparseChain(chain, options = {}) {
    if (!Array.isArray(chain)) return ''
    const dense = denseArray(chain)
    const parts = []
    for (let idx = 0; idx < dense.length; idx++) {
        const call = dense[idx]
        const rendered = unparseCall(call, { ...options, indent: idx === 0 ? 0 : 2 })
        const nsObj = ownProp(call, 'namespace')
        const ns = ownProp(nsObj, 'fromOverride') ? (ownProp(nsObj, 'resolved') || ownProp(nsObj, 'name')) : null
        appendOwnArrayItem(parts, ns ? `from(${ns}, ${rendered})` : rendered)
    }
    // Join with line break after closing paren, 2-space indent on next line
    return joinOwnStrings(parts, '\n  .')
}

// An effect expression in a binding needs the AST writer for the whole chain,
// including sibling arguments. Keep ordinary bindings on the host formatter.
function isLetAstExpression(arg) {
    const type = ownProp(arg, 'type')
    return type === 'Call' || type === 'Chain' || type === 'Ident' ||
        type === 'Random' || type === 'Binary' || type === 'Unary' ||
        type === 'ArrayLiteral' || type === 'Func'
}

function callHasLetAstExpression(call, snapped) {
    if (ownProp(call, 'type') !== 'Call') return false
    const args = getSnappedArray(call, 'args', snapped)
    if (arraySome(args, isLetAstExpression)) return true
    const kw = snapped ? getSnappedRecord(call, 'kwargs', snapped).record : ownRecord(ownProp(call, 'kwargs'))
    if (kw) {
        const keys = Object.keys(kw)
        for (let i = 0; i < keys.length; i++) {
            if (isLetAstExpression(kw[keys[i]])) return true
        }
    }
    return false
}

function returnColorComponents(value) {
    const components = Array.isArray(value) && safeArrayLength(value) === 4 ? ownArrayEntries(value) : null
    return components && arrayEvery(components, Number.isFinite) ? components : null
}

function isReturnScalar(type, value) {
    return (type === 'Number' && Number.isFinite(value)) || (type === 'String' && typeof value === 'string')
        || (type === 'Boolean' && typeof value === 'boolean')
}

function isReturnObjectLiteral(node) {
    return ownProp(node, 'type') === 'Object' && !ownProp(node, '_varRef')
}

function inlineReturnArguments(node, visibleLets, allowMath, localLets = null, componentSignals = false) {
    const rawArgs = ownProp(node, 'args')
    const count = safeArrayLength(rawArgs)
    const args = []
    for (let j = 0; j < count; j++) {
        const component = ownArrayItem(rawArgs, j)
        const value = ownProp(component, 'value')
        const ref = ownProp(component, '_varRef')
        if (ownProp(component, 'type') === 'Number' && Number.isFinite(value)) {
            const stripLocal = allowMath !== 'component' && allowMath !== 'alias' && safeSetHas(localLets, ref)
            appendOwnArrayItem(args, typeof ref === 'string' && !stripLocal && (visibleLets === null || safeSetHas(visibleLets, ref))
                ? { type: 'Number', value, _varRef: ref } : { type: 'Number', value })
        } else if (allowMath && allowMath !== 'alias' && !ref && ownProp(component, 'type') === 'Call'
            && isNestedReturnSignal(node, count, component, safeArrayLength(ownProp(component, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)) {
            const aliases = componentSignals && componentSignals !== 'alias' && 'alias'
            const inputs = inlineReturnArguments(component, null, aliases, null, componentSignals === 'component' && 'positional')
            appendOwnArrayItem(args, { type: 'Call', name: component.name, args: inputs })
        } else if (allowMath === 'component' || allowMath === 'alias') {
            const dependent = componentSignals === 'positional' || componentSignals === 'alias' || componentSignals === 'component'
            appendOwnArrayItem(args, resolvedSignalAlias(component, visibleLets, localLets, dependent))
        } else {
            appendOwnArrayItem(args, null)
        }
    }
    return args
}

function retainSharedArguments(args, previous) {
    for (let i = 0; i < args.length; i++) {
        const current = args[i]
        const earlier = previous[i]
        if (current?.type === 'Call' && earlier?.type === 'Call' && !ownProp(current, '_varRef') && !ownProp(earlier, '_varRef')
            && current.name === earlier.name && current.args.length === earlier.args.length) {
            retainSharedArguments(current.args, earlier.args)
        } else if (!current || !earlier || argValueKey(current) !== argValueKey(earlier)) {
            args[i] = null
        }
    }
}

function resolvedReturnObject(resolved, visibleLets, direct = false, literal = direct, localLets = null) {
    if (ownProp(resolved, 'type') !== 'Object') return null
    const raw = ownProp(resolved, 'properties')
    if (!isRecord(raw)) return null
    const properties = Object.create(null)
    const entries = ownEntries(raw)
    for (let i = 0; i < entries.length; i++) {
        const [key, node] = entries[i]
        const type = ownProp(node, 'type')
        if (literal && type === 'ArrayLiteral' && typeof ownProp(node, '_varRef') === 'string') {
            const array = resolvedReturnArray(node, visibleLets)
            if (!array) return null
            properties[key] = visibleLets === null ? { ...array, _varRef: ownProp(node, '_varRef') } : array
            continue
        }
        if (literal && type === 'Call' && typeof ownProp(node, '_varRef') === 'string') {
            const name = ownProp(node, 'name')
            if (direct && name === 'colorMix') {
                const call = resolvedReturnColorMix(node)
                if (call) {
                    properties[key] = visibleLets === null ? { ...call, _varRef: ownProp(node, '_varRef') } : call
                    continue
                }
            }
            const call = resolvedReturnNumericCall(node, direct)
            if (!call) return null
            if (direct && arraySome(call.args, arg => arg.type === 'Call')) {
                properties[key] = visibleLets === null
                    ? { ...call, _varRef: ownProp(node, '_varRef') }
                    : visibleReturnCall(call, visibleLets, { localLets })
                continue
            }
            for (let j = 0; j < call.args.length; j++) {
                const component = call.args[j]
                const ref = ownProp(component, '_varRef')
                const value = ownProp(component, 'value')
                call.args[j] = typeof ref === 'string' && (visibleLets === null || safeSetHas(visibleLets, ref))
                    ? { type: 'Number', value, _varRef: ref } : { type: 'Number', value }
            }
            properties[key] = visibleLets === null ? { ...call, _varRef: ownProp(node, '_varRef') } : call
            continue
        }
        if (direct && type === 'Call' && !ownProp(node, '_varRef')) {
            const name = ownProp(node, 'name')
            if (name === 'map') {
                const mapped = resolvedReturnMap(node, true, visibleLets, true, localLets)
                if (!mapped) return null
                properties[key] = mapped
                continue
            }
            const rawArgs = ownProp(node, 'args')
            const count = safeArrayLength(rawArgs)
            if (ownProp(node, 'kwargs') || !isInlineReturnPropertyCall({ name }, count, SIGNAL_PARAMETERS, MATH_ARITY)) return null
            if (name === 'colorMix') {
                const call = resolvedReturnColorMix(node, true, visibleLets, localLets)
                if (!call) return null
                properties[key] = call
                continue
            }
            const args = inlineReturnArguments(node, visibleLets, 'component', localLets, 'component')
            properties[key] = { type: 'Call', name, args }
            continue
        }
        if (literal && isAutomationNodeType(type)) {
            properties[key] = node
            continue
        }
        if (direct && type === 'Object') {
            const ref = ownProp(node, '_varRef')
            const nested = resolvedReturnObject(node, visibleLets, false, typeof ref !== 'string')
            if (!nested) return null
            properties[key] = visibleLets === null && typeof ref === 'string' ? { ...nested, _varRef: ref } : nested
            continue
        }
        const rawValue = ownProp(node, 'value')
        const color = literal && type === 'Color' && returnColorComponents(rawValue)
        const value = color || rawValue
        if (!color && !isReturnScalar(type, value)) return null
        const ref = ownProp(node, '_varRef')
        // Structured returns decide which names remain visible when the block is printed.
        properties[key] = typeof ref === 'string' && (visibleLets === null || safeSetHas(visibleLets, ref))
            ? { type, value, _varRef: ref } : { type, value }
    }
    return { type: 'Object', properties }
}

function returnObjectExpression(expression, resolved, visibleLets, options, direct = true, hasSource = true) {
    // Nested properties have already been normalized with their enclosing literal.
    const normalized = direct ? resolvedReturnObject(resolved, visibleLets, true, true, ownProp(options, 'localLets')) : resolved
    if (!normalized) return expression
    const properties = Object.create(null)
    const entries = ownEntries(ownProp(expression, 'properties'))
    const sceneFormat = hasSceneComments(expression)
    let changed = false
    for (let i = 0; i < entries.length; i++) {
        const [key, node] = entries[i]
        const ref = ownProp(node, 'type') === 'Ident' ? ownProp(node, 'name') : ownProp(node, '_varRef')
        const propValue = ownProp(normalized.properties, key)
        if (direct && typeof ref === 'string' && propValue?.type === 'Call'
            && (isReturnVectorCall(propValue, safeArrayLength(propValue.args)) || isReturnColorCall(propValue, safeArrayLength(propValue.args))
                || propValue.name === 'map' || propValue.name === 'colorMix'
                || isNumericReturnSignal(propValue, safeArrayLength(propValue.args), SIGNAL_PARAMETERS, MATH_ARITY))
            && arraySome(propValue.args, arg => arg?.type === 'Call')
            && ownProp(ownProp(ownProp(resolved, 'properties'), key), '_varRef') !== ref) {
            properties[key] = node
            continue
        }
        if (direct && isReturnObjectLiteral(node) && isReturnObjectLiteral(propValue)) {
            const nested = returnObjectExpression(node, propValue, visibleLets, options, false, hasSource)
            properties[key] = nested === node ? node : { ...nested, commentsBefore: commentsBefore(node) }
            if (nested !== node) changed = true
        } else if (direct && isAutomationNodeType(ownProp(node, 'type')) && !ownProp(node, '_varRef')
            && ownProp(propValue, 'type') === ownProp(node, 'type') && !ownProp(propValue, '_varRef')) {
            const updated = directAutomationReturnExpression(node, propValue, visibleLets, hasSource, options, sceneFormat, false)
            if (updated !== node) {
                properties[key] = { ...updated, commentsBefore: commentsBefore(node) }
                changed = true
            } else {
                properties[key] = node
            }
        } else if (direct && ownProp(node, 'type') === 'Call' && !ownProp(node, '_varRef')
            && ownProp(propValue, 'type') === 'Call' && !ownProp(propValue, '_varRef')
            && ownProp(node, 'name') === ownProp(propValue, 'name')) {
            const nodeArgs = denseArray(ownProp(node, 'args'))
            const resArgs = denseArray(ownProp(propValue, 'args'))
            let argsChanged = false
            if (nodeArgs.length === resArgs.length) {
                for (let j = 0; j < nodeArgs.length; j++) {
                    const arg = nodeArgs[j]
                    const entry = resArgs[j]
                    const argRef = ownProp(arg, 'type') === 'Ident' ? ownProp(arg, 'name') : ownProp(arg, '_varRef')
                    const count = safeArrayLength(ownProp(arg, 'args'))
                    const mapRange = ownProp(node, 'name') === 'map' && j > 0 && count === 2 && isReturnVectorCall(arg, count)
                    const mapInput = ownProp(node, 'name') === 'map' && j === 0 && nodeArgs.length === 3 && !ownProp(node, 'kwargs')
                        && isNumericReturnSignal(arg, count, SIGNAL_PARAMETERS, MATH_ARITY)
                    const mixColor = ownProp(node, 'name') === 'colorMix' && j < 2 && nodeArgs.length === 3 && !ownProp(node, 'kwargs')
                        && isReturnColorCall(arg, count)
                    if (!argRef && arg?.type === 'Call' && entry?.type === 'Call' && !ownProp(entry, '_varRef')
                        && arg.name === entry.name && count === safeArrayLength(entry.args)
                        && ((ownProp(node, 'name') === 'colorMix' && nodeArgs.length === 3 && !ownProp(node, 'kwargs')
                                && (j < 2 ? isReturnColorCall(arg, count) : isNumericReturnSignal(arg, count, SIGNAL_PARAMETERS, MATH_ARITY)))
                            || mapRange
                            || mapInput
                            || ((isNumericReturnSignal(node, nodeArgs.length, SIGNAL_PARAMETERS, MATH_ARITY) || isReturnVectorCall(node, nodeArgs.length)
                                || isReturnColorCall(node, nodeArgs.length))
                                && isNestedReturnSignal(node, nodeArgs.length, arg, count, SIGNAL_PARAMETERS, MATH_ARITY)))) {
                        const mapNestedRange = mapRange && (resArgs[0] === null || ownProp(resArgs[0], 'type') === 'Number'
                            || (resArgs[0]?.type === 'Call'
                                && isNumericReturnSignal(resArgs[0], safeArrayLength(ownProp(resArgs[0], 'args')), SIGNAL_PARAMETERS, MATH_ARITY)))
                        const componentSignal = isReturnVectorCall(node, nodeArgs.length) || isReturnColorCall(node, nodeArgs.length)
                        const numericSignal = isNumericReturnSignal(node, nodeArgs.length, SIGNAL_PARAMETERS, MATH_ARITY)
                        const operandSignal = componentSignal || numericSignal || mapInput || (ownProp(node, 'name') === 'colorMix' && j === 2)
                        const components = numericReturnComponents(hasSource ? arg : entry, entry, count, undefined, false,
                            mixColor ? 'mixColor' : mapNestedRange ? 'mapRange'
                                : operandSignal && 'signalAlias', operandSignal)
                        const nested = applyReturnComponents(arg, components, visibleLets, options)
                        if (nested !== arg) {
                            nodeArgs[j] = { ...nested, commentsBefore: commentsBefore(arg) }
                            argsChanged = true
                        }
                        continue
                    }
                    if (!entry || typeof argRef !== 'string') continue
                    const mix = ownProp(node, 'name') === 'colorMix'
                    const range = ownProp(node, 'name') === 'map' && (j > 0 || ownProp(entry, 'type') === 'Call')
                    const componentAlias = !mix && !range && !ownProp(node, 'kwargs')
                        && (isReturnVectorCall(node, nodeArgs.length) || isReturnColorCall(node, nodeArgs.length)
                            || isNumericReturnSignal(node, nodeArgs.length, SIGNAL_PARAMETERS, MATH_ARITY))
                        && ownProp(entry, 'type') === 'Call'
                    if ((mix || range || componentAlias) && ownProp(entry, '_varRef') !== argRef) continue
                    const mixCall = mix && nodeArgs.length === 3 && !ownProp(node, 'kwargs') && ownProp(entry, 'type') === 'Call'
                    if (range || mixCall || componentAlias || (mix && j < 2 && ownProp(entry, 'type') === 'Color')) {
                        if (safeSetHas(visibleLets, argRef)) {
                            if (ownProp(arg, 'type') === 'Ident') continue
                            nodeArgs[j] = { type: 'Ident', name: argRef, commentsBefore: commentsBefore(arg) }
                        } else {
                            nodeArgs[j] = range || mixCall || componentAlias
                                ? { ...entry, args: visibleReturnArguments(entry, visibleLets, options),
                                    _varRef: undefined, commentsBefore: commentsBefore(arg) }
                                : { type: 'Color', value: ownProp(entry, 'value'), commentsBefore: commentsBefore(arg) }
                        }
                        argsChanged = true
                        continue
                    }
                    if (safeSetHas(visibleLets, argRef)) continue
                    if (ownProp(entry, 'type') === 'Number' && Number.isFinite(ownProp(entry, 'value'))) {
                        nodeArgs[j] = { type: 'Number', value: ownProp(entry, 'value'), commentsBefore: commentsBefore(arg) }
                        argsChanged = true
                    }
                }
            }
            if (argsChanged) {
                properties[key] = { ...node, args: nodeArgs, commentsBefore: commentsBefore(node), commentsAtEnd: commentsAtEnd(node) }
                changed = true
            } else {
                properties[key] = node
            }
        } else if (typeof ref === 'string' && !safeSetHas(visibleLets, ref) && propValue) {
            if (isAutomationNodeType(ownProp(propValue, 'type'))) {
                if (sceneFormat) {
                    const stripped = { ...propValue, _varRef: undefined, commentsBefore: commentsBefore(node) }
                    properties[key] = directAutomationReturnExpression(stripped, propValue, visibleLets, false, options, true)
                    changed = true
                } else {
                    const text = formatResolvedAutomation(propValue, options)
                    if (typeof text === 'string') {
                        properties[key] = { [TRUSTED_RAW_DSL]: text, commentsBefore: commentsBefore(node) }
                        changed = true
                    } else {
                        properties[key] = node
                    }
                }
            } else {
                properties[key] = { ...propValue, commentsBefore: commentsBefore(node) }
                changed = true
            }
        } else {
            properties[key] = node
        }
    }
    return changed ? { type: 'Object', properties, commentsAtEnd: commentsAtEnd(expression) } : expression
}

function resolvedReturnArray(resolved, visibleLets) {
    if (ownProp(resolved, 'type') !== 'ArrayLiteral') return null
    const raw = ownProp(resolved, 'elements')
    if (!Array.isArray(raw)) return null
    const entries = ownArrayEntries(raw)
    const elements = []
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const value = ownProp(entry, 'value')
        if (ownProp(entry, 'type') !== 'Number' || !Number.isFinite(value)) return null
        const ref = ownProp(entry, '_varRef')
        appendOwnArrayItem(elements, typeof ref === 'string' && safeSetHas(visibleLets, ref)
            ? { type: 'Number', value, _varRef: ref } : { type: 'Number', value })
    }
    return { type: 'ArrayLiteral', elements }
}

function resolvedReturnNumericCall(resolved, allowDirectCall = false, expectedRef = ownProp(resolved, '_varRef')) {
    if (ownProp(resolved, 'type') !== 'Call' || ownProp(resolved, 'kwargs')) return null
    const name = ownProp(resolved, 'name')
    const rawArgs = ownProp(resolved, 'args')
    const args = ownArrayEntries(rawArgs)
    const vector = args.length >= 2 && args.length <= 4 && name === `vec${args.length}`
    const color = isReturnColorCall({ name }, args.length)
    if (allowDirectCall && arraySome(args, arg => ownProp(arg, 'type') === 'Call')) {
        if (typeof expectedRef !== 'string' || ownProp(resolved, '_varRef') !== expectedRef) return null
        if (name === 'map' && args.length === 3) return resolvedReturnMap(resolved)
        if (name === 'colorMix' && safeArrayLength(rawArgs) === 3 && args.length === 3) {
            const amount = args[2]
            const amountVal = ownProp(amount, 'value')
            const amountRef = ownProp(amount, '_varRef')
            if (ownProp(amount, 'type') !== 'Number' || !Number.isFinite(amountVal) || (amountRef && typeof amountRef !== 'string')) return null
            const endpoints = []
            for (let i = 0; i < 2; i++) {
                const ep = args[i]
                if (ownProp(ep, 'type') !== 'Call' || ownProp(ep, 'kwargs') || ownProp(ep, '_varRef')
                    || ownProp(ep, 'name') !== 'rgb' || safeArrayLength(ownProp(ep, 'args')) !== 3) return null
                const epArgs = ownArrayEntries(ownProp(ep, 'args'))
                if (epArgs.length !== 3) return null
                const components = []
                for (let j = 0; j < 3; j++) {
                    const comp = epArgs[j]
                    const compVal = ownProp(comp, 'value')
                    const compRef = ownProp(comp, '_varRef')
                    if (ownProp(comp, 'type') !== 'Number' || !Number.isFinite(compVal) || (compRef && typeof compRef !== 'string')) return null
                    appendOwnArrayItem(components, typeof compRef === 'string'
                        ? { type: 'Number', value: compVal, _varRef: compRef } : { type: 'Number', value: compVal })
                }
                appendOwnArrayItem(endpoints, { type: 'Call', name: 'rgb', args: components })
            }
            appendOwnArrayItem(endpoints, typeof amountRef === 'string'
                ? { type: 'Number', value: amountVal, _varRef: amountRef } : { type: 'Number', value: amountVal })
            return { type: 'Call', name: 'colorMix', args: endpoints }
        }
        if (!vector && !color) {
            const signal = resolvedSignalAlias(resolved, null, null, true)
            return signal ? { type: 'Call', name, args: signal.args } : null
        }
        const components = inlineReturnArguments(resolved, null, 'component')
        return arrayEvery(components, arg => arg && (arg.type === 'Number' || hasNumericMapArguments(arg, false)))
            ? { type: 'Call', name, args: components } : null
    }
    if (!vector && !(allowDirectCall && (color || isNumericReturnSignal({ name }, args.length, SIGNAL_PARAMETERS, MATH_ARITY)))) return null
    if (!arrayEvery(args, arg => ownProp(arg, 'type') === 'Number' && Number.isFinite(ownProp(arg, 'value')))) return null
    return { type: 'Call', name, args }
}

function visibleReturnCall(call, visibleLets, options) {
    if (isReturnVectorCall(call, safeArrayLength(call.args)) && !arraySome(call.args, arg => arg.type === 'Call')) return call
    return { ...call, args: visibleReturnArguments(call, visibleLets, options) }
}

function resolvedReturnVector(resolved) {
    return resolvedReturnNumericCall(resolved, false)
}

function resolvedMixColorCall(node) {
    const raw = ownProp(node, 'args')
    if (ownProp(node, 'type') !== 'Call' || !isReturnColorCall(node, safeArrayLength(raw))) return null
    const ref = ownProp(node, '_varRef')
    const args = inlineReturnArguments(node, null, 'component', null, 'component')
    const call = { type: 'Call', name: node.name, args }
    if (!ref) return call
    if (typeof ref === 'string' && arrayEvery(args, arg => arg?.type === 'Number')) return { ...call, _varRef: ref }
    const isAliasedSignal = item => item?.type === 'Call' && ownProp(item, '_varRef')
    const validArg = arg => arg && (arg.type === 'Number'
        || (ownProp(arg, '_varRef') ? hasNumericMapArguments(arg, false, true)
            : hasNumericMapArguments(arg, false, 'positional')
                && arrayEvery(arg.args, item => item?.type === 'Number' || isAliasedSignal(item))))
    return typeof ref === 'string' && arrayEvery(args, validArg)
        ? { ...call, _varRef: ref } : null
}

function resolvedSignalAlias(node, visibleLets, localLets, allowSignalInput = false) {
    const ref = ownProp(node, '_varRef')
    if (typeof ref !== 'string' || ownProp(node, 'type') !== 'Call'
        || !isNumericReturnSignal(node, safeArrayLength(ownProp(node, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)
        || !hasNumericMapArguments(node, false, allowSignalInput)) return null
    return { type: 'Call', name: node.name, args: inlineReturnArguments(node, visibleLets, allowSignalInput && 'alias', localLets), _varRef: ref }
}

function resolvedReturnColorMix(resolved, inline = false, visibleLets = null, localLets = null) {
    const args = denseArray(ownProp(resolved, 'args'))
    if (args.length !== 3 || ownProp(resolved, 'kwargs')) return null
    const ref = ownProp(args[2], '_varRef')
    if (!inline && ref) return null
    const amount = ownProp(args[2], 'value')
    const alias = inline && resolvedSignalAlias(args[2], visibleLets, localLets, true)
    const signal = inline && !ref && ownProp(args[2], 'type') === 'Call'
        && isNumericReturnSignal(args[2], safeArrayLength(ownProp(args[2], 'args')), SIGNAL_PARAMETERS, MATH_ARITY)
    const colors = inline && [resolvedMixColorCall(args[0]), resolvedMixColorCall(args[1])]
    const nested = inline && (colors[0] || colors[1] || alias
        || (visibleLets !== null && (args[0] === null || args[1] === null || args[2] === null)))
    // Shared part uses leave null in slots with conflicting values.
    if (!alias && !signal && !(nested && args[2] === null) && (ownProp(args[2], 'type') !== 'Number' || !Number.isFinite(amount))) return null
    for (let i = 0; i < 2; i++) {
        if (nested && (colors[i] || args[i] === null)) {
            args[i] = colors[i]
            continue
        }
        const colorRef = ownProp(args[i], '_varRef')
        if (colorRef && (!inline || typeof colorRef !== 'string')) return null
        const value = returnColorComponents(ownProp(args[i], 'value'))
        if (ownProp(args[i], 'type') !== 'Color' || !value) return null
        args[i] = colorRef ? { type: 'Color', value, _varRef: colorRef } : { type: 'Color', value }
    }
    if (alias) {
        args[2] = alias
    } else if (signal) {
        args[2] = { type: 'Call', name: args[2].name, args: inlineReturnArguments(args[2], null, 'alias', null, 'positional') }
    } else if (args[2] !== null) {
        args[2] = inline && typeof ref === 'string'
            ? { type: 'Number', value: amount, _varRef: ref } : { type: 'Number', value: amount }
    }
    return { type: 'Call', name: 'colorMix', args }
}

function hasNumericMapArguments(call, allowMissing, allowSignalAlias = false) {
    const raw = ownProp(call, 'args')
    const args = denseArray(raw)
    return args.length === safeArrayLength(raw) && arrayEvery(args, item => (allowMissing && item === null)
        || (ownProp(item, 'type') === 'Number' && Number.isFinite(ownProp(item, 'value')))
        || (allowSignalAlias && !!resolvedSignalAlias(item, null, null, allowSignalAlias === 'positional')))
}

function resolvedReturnMap(resolved, allowInputRef = false, visibleLets = null, allowRangeRefs = false, localLets = null) {
    const args = denseArray(ownProp(resolved, 'args'))
    if (args.length !== 3 || ownProp(resolved, 'kwargs')
        || !isReturnMapInput(resolved, args.length, SIGNAL_PARAMETERS.map)) return null
    const x = args[0]
    const scalarAlias = !allowInputRef && !allowRangeRefs
    let signalInput = false
    const aliasInput = allowRangeRefs && resolvedSignalAlias(x, visibleLets, localLets, true)
    if (allowInputRef && x === null) {
        args[0] = null
    } else if (aliasInput) {
        args[0] = allowInputRef ? aliasInput : { ...aliasInput, _varRef: undefined }
    } else if ((allowInputRef || allowRangeRefs) && !ownProp(x, '_varRef') && ownProp(x, 'type') === 'Call'
        && isNumericReturnSignal(x, safeArrayLength(ownProp(x, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)) {
        signalInput = hasNumericMapArguments(x, allowInputRef, 'positional')
        if (!allowInputRef && !signalInput) return null
        args[0] = { type: 'Call', name: x.name, args: inlineReturnArguments(x, null, 'alias', localLets, 'positional') }
    } else {
        const value = ownProp(x, 'value')
        const ref = ownProp(x, '_varRef')
        if (ownProp(x, 'type') !== 'Number' || !Number.isFinite(value) || (scalarAlias && ref && typeof ref !== 'string')) return null
        args[0] = (allowInputRef || scalarAlias) && typeof ref === 'string' && (visibleLets === null || safeSetHas(visibleLets, ref))
            ? { type: 'Number', value, _varRef: ref } : { type: 'Number', value }
    }
    const scalarInput = x === null || ownProp(x, 'type') === 'Number'
    const literalInput = ownProp(x, 'type') === 'Number' && !ownProp(x, '_varRef')
    const ref1 = ownProp(args[1], '_varRef')
    const ref2 = ownProp(args[2], '_varRef')
    const allowMissing = allowInputRef && visibleLets !== null
    const singleWholeRange = Boolean(ref1) !== Boolean(ref2)
        || (allowMissing && ((args[1] === null && args[2] && !ref2) || (args[2] === null && args[1] && !ref1)))
    const pairedRanges = (typeof ref1 === 'string' || (allowMissing && args[1] === null))
        && (typeof ref2 === 'string' || (allowMissing && args[2] === null))
    const allowWholeRange = allowRangeRefs && (literalInput || ((scalarInput || signalInput || aliasInput) && (singleWholeRange || pairedRanges)))
    const inlineRanges = allowRangeRefs && (scalarInput || signalInput || aliasInput)
        && !ref1 && !ref2
    for (let i = 1; i < args.length; i++) {
        const ref = ownProp(args[i], '_varRef')
        if (ref && !allowWholeRange) return null
        if (allowMissing && allowWholeRange && args[i] === null) continue
        if ((inlineRanges || (allowWholeRange && !ref)) && ownProp(args[i], 'type') === 'Call' && !ownProp(args[i], 'kwargs')
            && ownProp(args[i], 'name') === 'vec2' && safeArrayLength(ownProp(args[i], 'args')) === 2) {
            const rawRange = denseArray(ownProp(args[i], 'args'))
            if (rawRange.length !== 2) return null
            const rangeArgs = []
            for (let j = 0; j < rawRange.length; j++) {
                const component = rawRange[j]
                if (allowInputRef && component === null) {
                    appendOwnArrayItem(rangeArgs, null)
                    continue
                }
                const componentRef = ownProp(component, '_varRef')
                const value = ownProp(component, 'value')
                if (ownProp(component, 'type') === 'Number' && Number.isFinite(value)) {
                    appendOwnArrayItem(rangeArgs, allowInputRef && typeof componentRef === 'string'
                        ? { type: 'Number', value, _varRef: componentRef } : { type: 'Number', value })
                } else if ((inlineRanges || ((scalarInput || signalInput || aliasInput) && singleWholeRange)) && (!componentRef || typeof componentRef === 'string') && ownProp(component, 'type') === 'Call'
                    && isNumericReturnSignal(component, safeArrayLength(ownProp(component, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)) {
                    if ((!inlineRanges || aliasInput || componentRef) && !hasNumericMapArguments(component, allowMissing && !componentRef, componentRef ? true : 'positional')) return null
                    appendOwnArrayItem(rangeArgs, { type: 'Call', name: component.name, _varRef: componentRef,
                        args: inlineReturnArguments(component, null, 'alias', localLets, !componentRef && 'positional') })
                } else {
                    return null
                }
            }
            args[i] = { type: 'Call', name: 'vec2', args: rangeArgs }
            continue
        }
        if (ref && allowWholeRange
            && ownProp(args[i], 'type') === 'Call' && !ownProp(args[i], 'kwargs')
            && ownProp(args[i], 'name') === 'vec2' && safeArrayLength(ownProp(args[i], 'args')) === 2) {
            const keepChildRef = refName => typeof refName === 'string'
                && (visibleLets === null || (safeSetHas(visibleLets, refName) && !safeSetHas(localLets, refName)))
            const rawWhole = denseArray(ownProp(args[i], 'args'))
            if (rawWhole.length !== 2) return null
            const wholeArgs = []
            for (let j = 0; j < rawWhole.length; j++) {
                const component = rawWhole[j]
                const componentRef = ownProp(component, '_varRef')
                const value = ownProp(component, 'value')
                if (ownProp(component, 'type') === 'Number' && Number.isFinite(value)) {
                    appendOwnArrayItem(wholeArgs, keepChildRef(componentRef) ? { type: 'Number', value, _varRef: componentRef } : { type: 'Number', value })
                } else if ((!componentRef || typeof componentRef === 'string') && ownProp(component, 'type') === 'Call'
                    && isNumericReturnSignal(component, safeArrayLength(ownProp(component, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)
                    && hasNumericMapArguments(component, false, componentRef ? true : 'positional')) {
                    const rawCompArgs = denseArray(ownProp(component, 'args'))
                    const compArgs = []
                    for (let k = 0; k < rawCompArgs.length; k++) {
                        const argItem = rawCompArgs[k]
                        const argRef = ownProp(argItem, '_varRef')
                        const argAlias = resolvedSignalAlias(argItem, visibleLets, localLets, !componentRef)
                        if (argAlias) {
                            appendOwnArrayItem(compArgs, keepChildRef(argRef) ? argAlias : { ...argAlias, _varRef: undefined })
                        } else {
                            const argVal = ownProp(argItem, 'value')
                            appendOwnArrayItem(compArgs, keepChildRef(argRef) ? { type: 'Number', value: argVal, _varRef: argRef } : { type: 'Number', value: argVal })
                        }
                    }
                    appendOwnArrayItem(wholeArgs, { type: 'Call', name: component.name, args: compArgs, _varRef: keepChildRef(componentRef) ? componentRef : undefined })
                } else {
                    return null
                }
            }
            const wholeRange = { type: 'Call', name: 'vec2', args: wholeArgs }
            args[i] = allowInputRef && typeof ref === 'string' ? { ...wholeRange, _varRef: ref } : wholeRange
            continue
        }
        const range = resolvedReturnVector(args[i])
        if (range?.name !== 'vec2') return null
        for (let j = 0; j < range.args.length; j++) {
            const component = range.args[j]
            const componentRef = ownProp(component, '_varRef')
            if (componentRef && !allowWholeRange && (!scalarAlias || typeof componentRef !== 'string')) return null
            const value = ownProp(component, 'value')
            const keepRef = typeof componentRef === 'string'
                && (visibleLets === null || (safeSetHas(visibleLets, componentRef) && !safeSetHas(localLets, componentRef)))
            range.args[j] = keepRef ? { type: 'Number', value, _varRef: componentRef } : { type: 'Number', value }
        }
        args[i] = allowInputRef && typeof ref === 'string' ? { ...range, _varRef: ref } : range
    }
    return { type: 'Call', name: 'map', args }
}

function numericReturnValue(arg, component, fromPlan) {
    const ref = arg?.type === 'Ident' ? arg.name : fromPlan && ownProp(arg, '_varRef')
    const value = ownProp(component, 'value')
    return typeof ref === 'string' && ownProp(component, '_varRef') === ref
        && ownProp(component, 'type') === 'Number' && Number.isFinite(value) ? value : undefined
}

function returnAutomationComponent(arg, component, fromPlan, prior, previous) {
    const type = ownProp(component, 'type')
    const ref = arg?.type === 'Ident' ? arg.name : fromPlan && ownProp(arg, '_varRef')
    if (typeof ref !== 'string' || ownProp(component, '_varRef') !== ref || !isAutomationNodeType(type)) return undefined
    const key = automationReturnKey(component, type)
    if (key === null || (prior && (previous?.kind !== 'automation' || previous.key !== key))) return undefined
    return { kind: 'automation', node: component, key }
}

function numericReturnComponents(call, resolved, count, prior, allowKwargs = false, allowNestedMath = true, allowSignalInput = false) {
    const args = ownProp(resolved, 'args')
    const sameCall = ownProp(resolved, 'type') === 'Call' && ownProp(resolved, 'name') === call.name
        && (allowKwargs ? isRecord(ownProp(resolved, 'kwargs')) : !ownProp(resolved, 'kwargs'))
        && safeArrayLength(args) === count
    const components = []
    const allowAutomation = allowNestedMath !== 'mixColor' && (isReturnVectorCall(call, count) || isReturnColorCall(call, count))
    const nestedMath = sameCall && allowNestedMath && allowNestedMath !== 'signalAlias'
        && (isReturnVectorCall(call, count) || isNumericReturnSignal(call, count, SIGNAL_PARAMETERS, MATH_ARITY) || isReturnColorCall(call, count))
    const mapInputMath = sameCall && allowNestedMath && call.name === 'map' && count === 3 && !call.kwargs
    const mapped = sameCall && call.name === 'map' && count === 3 && !call.kwargs
        ? resolvedReturnMap(resolved, false, null, true) : null
    // Only detach an identifier whose value agrees across part uses.
    for (let i = 0; i < count; i++) {
        const arg = ownArrayItem(call.args, i)
        const component = ownArrayItem(args, i)
        const priorVal = prior ? ownArrayItem(prior, i) : undefined
        if (call.name === 'map' && (i !== 0 || (mapped && ownProp(component, '_varRef') && mapped.args[0]?.type === 'Call'))) {
            const ref = arg?.type === 'Ident' ? arg.name : call === resolved && ownProp(arg, '_varRef')
            const range = mapped?.args[i]
            if (range && arg?.type === 'Call' && isReturnVectorCall(arg, 2) && !ownProp(component, '_varRef')
                && safeArrayLength(arg.args) === 2 && (!prior || Array.isArray(priorVal))) {
                const nestedRange = ownProp(args[0], 'type') === 'Number'
                    || (args[0]?.type === 'Call'
                        && isNumericReturnSignal(args[0], safeArrayLength(ownProp(args[0], 'args')), SIGNAL_PARAMETERS, MATH_ARITY))
                appendOwnArrayItem(components, numericReturnComponents(arg, component, 2, priorVal, false, nestedRange && 'mapRange'))
                continue
            }
            const matches = range && typeof ref === 'string' && ownProp(component, '_varRef') === ref
                && (!prior || (priorVal && argValueKey(priorVal) === argValueKey(range)))
            appendOwnArrayItem(components, matches ? range : undefined)
            continue
        }
        if ((nestedMath || (mapInputMath && i === 0)) && arg?.type === 'Call' && !ownProp(arg, '_varRef') && !ownProp(component, '_varRef')) {
            const innerCount = safeArrayLength(arg.args)
            const innerAllowed = mapInputMath && i === 0
                ? isNumericReturnSignal(arg, innerCount, SIGNAL_PARAMETERS, MATH_ARITY)
                : isNestedReturnSignal(call, count, arg, innerCount, SIGNAL_PARAMETERS, MATH_ARITY)
            if (innerAllowed && (!prior || Array.isArray(priorVal))) {
                const aliases = (mapInputMath && i === 0) || (allowNestedMath === true && nestedMath) || allowNestedMath === 'mapRange' || allowNestedMath === 'mixColor'
                appendOwnArrayItem(components, numericReturnComponents(arg, component, innerCount, priorVal, false,
                    aliases && 'signalAlias', aliases))
                continue
            }
        }
        const allowSignalAlias = (sameCall && (allowNestedMath === 'mapRange' || allowNestedMath === 'mixColor' || allowNestedMath === 'signalAlias'))
            || (allowNestedMath === true && nestedMath)
        const signalAlias = allowSignalAlias && resolvedSignalAlias(component, null, null, !allowKwargs && (allowSignalInput || allowNestedMath !== 'signalAlias'))
        if (signalAlias) {
            const ref = arg?.type === 'Ident' ? arg.name : call === resolved && ownProp(arg, '_varRef')
            const signal = { type: 'Call', name: signalAlias.name, args: signalAlias.args }
            const matches = ref === signalAlias._varRef && (!prior || (priorVal && argValueKey(priorVal) === argValueKey(signal)))
            appendOwnArrayItem(components, matches ? signal : undefined)
            continue
        }
        const value = numericReturnValue(arg, component, call === resolved)
        if (sameCall && value !== undefined) {
            const matches = !prior || Object.is(priorVal, value)
            appendOwnArrayItem(components, matches ? value : undefined)
        } else if (sameCall && allowAutomation) {
            appendOwnArrayItem(components, returnAutomationComponent(arg, component, call === resolved, prior, priorVal))
        } else {
            appendOwnArrayItem(components, undefined)
        }
    }
    return components
}

function numericReturnKeywords(call, resolved, prior) {
    if (!isRecord(call.kwargs)) return null
    const count = safeArrayLength(call.args)
    const mix = call.name === 'colorMix' && count >= 0 && count <= 2
    const mixedHsl = isMixedReturnHslCall(call, count, SIGNAL_PARAMETERS.hsl)
    if (!mix && !(call.name === 'hsl' && count === 0) && !mixedHsl) return null
    const values = Object.create(null)
    if (ownProp(resolved, 'type') !== 'Call' || ownProp(resolved, 'name') !== call.name
        || safeArrayLength(ownProp(resolved, 'args')) !== count) return values
    const kwargs = ownProp(resolved, 'kwargs')
    const fields = SIGNAL_PARAMETERS[call.name]
    for (let i = 0; i < fields.length; i++) {
        const key = fields[i]
        if (mix && key !== 'amount') continue
        if (mixedHsl && i < count) continue
        const arg = ownProp(call.kwargs, key)
        const component = ownProp(kwargs, key)
        const previous = ownProp(prior, key)
        const value = numericReturnValue(arg, component, call === resolved)
        if (value !== undefined) {
            if (!prior || Object.is(previous, value)) values[key] = value
        } else if (mix || (call.name === 'hsl' && count === 0)) {
            const automation = returnAutomationComponent(arg, component, call === resolved, prior, previous)
            if (automation) values[key] = automation
        }
    }
    return values
}

function colorReturnValue(arg, component, fromPlan) {
    const ref = arg?.type === 'Ident' ? arg.name : fromPlan && ownProp(arg, '_varRef')
    if (typeof ref !== 'string' || ownProp(component, '_varRef') !== ref || ownProp(component, 'type') !== 'Color') return undefined
    const components = returnColorComponents(ownProp(component, 'value'))
    return components ? { type: 'Color', value: components } : undefined
}

function colorMixReturnOperands(call, resolved, prior) {
    if (call?.type !== 'Call' || call.name !== 'colorMix') return null
    const sameCall = ownProp(resolved, 'type') === 'Call' && ownProp(resolved, 'name') === 'colorMix'
    const count = safeArrayLength(call.args)
    const resArgs = ownProp(resolved, 'args')
    const sameArgs = sameCall && safeArrayLength(resArgs) === count
    const fromPlan = call === resolved
    const positional = []
    for (let i = 0; i < Math.min(count, 2); i++) {
        const arg = ownArrayItem(call.args, i)
        const component = sameArgs && ownArrayItem(resArgs, i)
        const priorColor = prior ? ownArrayItem(prior.positional, i) : undefined
        if (sameArgs && count === 3 && !call.kwargs && !ownProp(resolved, 'kwargs')
            && arg?.type === 'Call' && !ownProp(arg, '_varRef') && isReturnColorCall(arg, safeArrayLength(arg.args))
            && (!prior || Array.isArray(priorColor))) {
            const nested = resolvedMixColorCall(component)
            if (nested && !ownProp(nested, '_varRef') && arg.name === nested.name) {
                appendOwnArrayItem(positional, numericReturnComponents(fromPlan ? nested : arg, nested, nested.args.length, priorColor, false, 'mixColor'))
                continue
            }
        }
        const ref = arg?.type === 'Ident' ? arg.name : fromPlan && ownProp(arg, '_varRef')
        const endpoint = sameArgs && count === 3 && !call.kwargs && !ownProp(resolved, 'kwargs')
            && typeof ref === 'string' && ownProp(component, '_varRef') === ref && resolvedMixColorCall(component)
        const color = endpoint || (sameArgs ? colorReturnValue(arg, component, fromPlan) : undefined)
        const matches = color !== undefined && (!prior || (priorColor && argValueKey(priorColor) === argValueKey(color)))
        appendOwnArrayItem(positional, matches ? color : undefined)
    }
    if (sameArgs && ((count === 4 && !call.kwargs)
        || (count === 3 && (!call.kwargs || (ownProp(call.kwargs, 'space') && Object.keys(call.kwargs).length === 1))))) {
        const arg = ownArrayItem(call.args, 2)
        const component = ownArrayItem(resArgs, 2)
        const amount = numericReturnValue(arg, component, fromPlan)
        const previous = prior && ownArrayItem(prior.positional, 2)
        const positionalMix = count === 3 && !call.kwargs && !ownProp(resolved, 'kwargs')
        const ref = arg?.type === 'Ident' ? arg.name : fromPlan && ownProp(arg, '_varRef')
        const alias = positionalMix && typeof ref === 'string' && ownProp(component, '_varRef') === ref
            && resolvedSignalAlias(component, null, null, true)
        if (alias && (!prior || (previous?.type === 'Call' && argValueKey(previous) === argValueKey(alias)))) {
            appendOwnArrayItem(positional, alias)
        } else if (positionalMix
            && arg?.type === 'Call' && !ownProp(arg, '_varRef') && !ownProp(component, '_varRef')
            && isNumericReturnSignal(arg, safeArrayLength(arg.args), SIGNAL_PARAMETERS, MATH_ARITY) && (!prior || Array.isArray(previous))) {
            appendOwnArrayItem(positional, numericReturnComponents(arg, component, safeArrayLength(arg.args), previous, false, 'signalAlias', true))
        } else if (amount !== undefined && (!prior || (previous?.type === 'Number' && Object.is(previous.value, amount)))) {
            appendOwnArrayItem(positional, { type: 'Number', value: amount })
        } else {
            const automation = returnAutomationComponent(arg, component, fromPlan, prior, previous)
            if (automation) appendOwnArrayItem(positional, automation)
        }
    }
    const named = Object.create(null)
    if (isRecord(call.kwargs)) {
        const resKwargs = sameCall ? ownProp(resolved, 'kwargs') : null
        const fields = ['a', 'b']
        for (let i = 0; i < fields.length; i++) {
            const key = fields[i]
            const color = isRecord(resKwargs)
                ? colorReturnValue(ownProp(call.kwargs, key), ownProp(resKwargs, key), fromPlan) : undefined
            const priorColor = prior ? ownProp(prior.named, key) : undefined
            const matches = color !== undefined && (!prior || (priorColor && argValueKey(priorColor) === argValueKey(color)))
            if (matches) named[key] = color
        }
    }
    return { positional, named }
}

function applyColorMixReturnOperands(expression, operands, visible, options) {
    if (!operands) return expression
    let argsChanged = false
    const args = denseArray(expression.args)
    if (Array.isArray(operands.positional)) {
        for (let i = 0; i < operands.positional.length && i < args.length; i++) {
            const operand = ownArrayItem(operands.positional, i)
            const arg = args[i]
            if (Array.isArray(operand) && arg?.type === 'Call') {
                const nested = applyReturnComponents(arg, operand, visible, options)
                if (nested !== arg) {
                    args[i] = { ...nested, commentsBefore: commentsBefore(arg) }
                    argsChanged = true
                }
                continue
            }
            if (operand?.type === 'Call' && arg) {
                const ref = ownProp(operand, '_varRef')
                if (safeSetHas(visible, ref)) {
                    if (arg.type === 'Ident') continue
                    args[i] = { type: 'Ident', name: ref, commentsBefore: commentsBefore(arg) }
                } else {
                    const values = visibleReturnArguments(operand, visible, options)
                    args[i] = { type: 'Call', name: operand.name, args: values, commentsBefore: commentsBefore(arg) }
                }
                argsChanged = true
                continue
            }
            if (!operand || !arg || safeSetHas(visible, arg.name ?? ownProp(arg, '_varRef'))) continue
            args[i] = operand.kind === 'automation'
                ? returnAutomationExpression(operand, arg, visible, options)
                : { ...operand, commentsBefore: commentsBefore(arg) }
            argsChanged = true
        }
    }
    let nextKwargs = expression.kwargs
    if (isRecord(operands.named) && isRecord(expression.kwargs)) {
        const keys = Object.keys(operands.named)
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            const color = ownProp(operands.named, key)
            const arg = ownProp(expression.kwargs, key)
            if (!color || !arg || safeSetHas(visible, arg.name ?? ownProp(arg, '_varRef'))) continue
            if (nextKwargs === expression.kwargs) nextKwargs = { ...nextKwargs }
            nextKwargs[key] = { type: 'Color', value: color.value, commentsBefore: commentsBefore(arg) }
        }
    }
    if (!argsChanged && nextKwargs === expression.kwargs) return expression
    const next = { ...expression, commentsAtEnd: commentsAtEnd(expression) }
    if (argsChanged) next.args = args
    if (nextKwargs !== expression.kwargs) next.kwargs = nextKwargs
    return next
}

function returnAutomationExpression(entry, arg, visible, options) {
    const stripped = { ...entry.node, _varRef: undefined, commentsBefore: commentsBefore(arg) }
    return directAutomationReturnExpression(stripped, entry.node, visible, false, options, true)
}

function returnExpression(source, options, resolved) {
    const expression = source.value
    const edit = safeMapGet(ownProp(options, 'sourceCallEdits'), source)
    let components = edit?.returnComponents
    let keywords = edit?.returnKeywords
    let colorMixOperands = edit?.returnColorMixOperands
    if (resolved && expression?.type === 'Call' && !ownProp(expression, '_varRef')) {
        const count = safeArrayLength(expression.args)
        if (!components) {
            if (isReturnVectorCall(expression, count) || isReturnColorCall(expression, count)
                || isNumericReturnSignal(expression, count, SIGNAL_PARAMETERS, MATH_ARITY)
                || isMixedReturnHslCall(expression, count, SIGNAL_PARAMETERS.hsl)
                || isReturnMapInput(expression, count, SIGNAL_PARAMETERS.map)) {
                components = numericReturnComponents(expression, resolved, count, undefined, !!expression.kwargs)
            }
        }
        if (!keywords) keywords = numericReturnKeywords(expression, resolved)
        if (!colorMixOperands) colorMixOperands = colorMixReturnOperands(expression, resolved)
    }
    const visible = ownProp(options, 'visibleLets')
    let result = expression
    if (keywords) {
        let kwargs = result.kwargs
        const keys = Object.keys(keywords)
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            const arg = ownProp(result.kwargs, key)
            if (!arg || safeSetHas(visible, arg.name ?? ownProp(arg, '_varRef'))) continue
            if (kwargs === result.kwargs) kwargs = { ...kwargs }
            const entry = keywords[key]
            kwargs[key] = typeof entry === 'number'
                ? { type: 'Number', value: entry, commentsBefore: commentsBefore(arg) }
                : returnAutomationExpression(entry, arg, visible, options)
        }
        if (kwargs !== result.kwargs) result = { ...result, kwargs, commentsAtEnd: commentsAtEnd(result) }
    }
    result = applyReturnComponents(result, components, visible, options)
    return colorMixOperands ? applyColorMixReturnOperands(result, colorMixOperands, visible, options) : result
}

function visibleReturnArguments(entry, visible, options) {
    const localLets = ownProp(options, 'localLets')
    const keepChildRef = refName => typeof refName === 'string' && safeSetHas(visible, refName) && !safeSetHas(localLets, refName)
    const depthLimit = ownProp(entry, 'name') === 'vec2' || isReturnColorCall(entry, safeArrayLength(ownProp(entry, 'args'))) ? 3 : 2
    const stripNode = (item, depth = 0) => {
        const itemRef = ownProp(item, '_varRef')
        if (depth < depthLimit && item?.type === 'Call' && !keepChildRef(itemRef)) {
            const callArgs = denseArray(item.args)
            const nextCallArgs = []
            for (let k = 0; k < callArgs.length; k++) appendOwnArrayItem(nextCallArgs, stripNode(callArgs[k], depth + 1))
            return { ...item, args: nextCallArgs, _varRef: undefined }
        }
        return typeof itemRef === 'string' && !keepChildRef(itemRef) ? { ...item, _varRef: undefined } : item
    }
    const rangeArgs = denseArray(entry.args)
    const nextArgs = []
    for (let j = 0; j < rangeArgs.length; j++) appendOwnArrayItem(nextArgs, stripNode(rangeArgs[j]))
    return nextArgs
}

function applyReturnComponents(result, components, visible, options) {
    if (components) {
        const args = denseArray(result.args)
        if (args.length === components.length) {
            const sceneFormat = hasSceneComments(result)
            let changed = false
            for (let i = 0; i < args.length; i++) {
                const entry = ownArrayItem(components, i)
                const arg = args[i]
                if (entry === undefined) continue
                if (Array.isArray(entry) && (result.name === 'map' || isReturnVectorCall(result, args.length)
                    || isNumericReturnSignal(result, args.length, SIGNAL_PARAMETERS, MATH_ARITY) || isReturnColorCall(result, args.length))) {
                    const nested = applyReturnComponents(arg, entry, visible, options)
                    if (nested !== arg) {
                        args[i] = { ...nested, commentsBefore: commentsBefore(arg) }
                        changed = true
                    }
                    continue
                }
                const range = entry?.type === 'Call' && (result.name === 'map' || isReturnVectorCall(result, args.length)
                    || isReturnColorCall(result, args.length) || isNumericReturnSignal(result, args.length, SIGNAL_PARAMETERS, MATH_ARITY))
                const ref = range && arg.type === 'Call' ? ownProp(arg, '_varRef') : arg.name ?? ownProp(arg, '_varRef')
                if (safeSetHas(visible, ref)) continue
                if (typeof entry === 'number') {
                    args[i] = { type: 'Number', value: entry, commentsBefore: commentsBefore(arg) }
                    changed = true
                } else if (range) {
                    const nextArgs = visibleReturnArguments(entry, visible, options)
                    args[i] = { ...entry, args: nextArgs, commentsBefore: commentsBefore(arg) }
                    changed = true
                } else if (entry && entry.kind === 'automation') {
                    if (sceneFormat) {
                        args[i] = returnAutomationExpression(entry, arg, visible, options)
                        changed = true
                    } else {
                        const text = formatResolvedAutomation(entry.node, options)
                        if (typeof text !== 'string') continue
                        args[i] = { [TRUSTED_RAW_DSL]: text, commentsBefore: commentsBefore(arg) }
                        changed = true
                    }
                }
            }
            if (changed) result = { ...result, args, commentsAtEnd: commentsAtEnd(result) }
        }
    }
    return result
}

const AUTOMATION_NUMERIC_CONTROL_FIELDS = Object.freeze({
    Audio: Object.freeze(['min', 'max', 'channel']),
    Oscillator: Object.freeze(['min', 'max', 'speed', 'offset', 'seed']),
    Midi: Object.freeze(['channel', 'min', 'max', 'sensitivity', 'cc', 'nrpn', 'members'])
})

const AUTOMATION_ENUM_CONTROL_FIELDS = Object.freeze({
    Audio: Object.freeze({ band: audioBandNames }),
    Oscillator: Object.freeze({ oscType: oscKindNames }),
    Midi: Object.freeze({ mode: midiModeNames, zone: ['lower', 'upper'] })
})

const TRUSTED_RAW_DSL = Symbol('trustedRawDsl')

function trustedRawDslText(node) {
    return isRecord(node) && Object.hasOwn(node, TRUSTED_RAW_DSL) ? node[TRUSTED_RAW_DSL] : null
}

function isAutomationNodeType(type) {
    return type === 'Audio' || type === 'Oscillator' || type === 'Midi'
}

function formatResolvedAutomation(resolved, options) {
    const resolvedType = ownProp(resolved, 'type')
    if (resolvedType === 'Audio') return formatAudioAst(resolved, options, true)
    if (resolvedType === 'Oscillator') return formatOscillatorAst(resolved, options, true)
    if (resolvedType === 'Midi') return formatStructuredMidi(null, resolved, options, new WeakMap())
    return null
}

function automationReturnKey(node, type) {
    const keyOptions = { visibleLets: new Set() }
    if (type === 'Audio') return formatAudioAst(node, keyOptions, false)
    if (type === 'Oscillator') return formatOscillatorAst(node, keyOptions, false)
    if (type === 'Midi') return formatStructuredMidi(null, node, keyOptions, new WeakMap())
    return null
}

function resolvedAutomationEnumValue(resField, names) {
    const resType = ownProp(resField, 'type')
    if (resType === 'Number') {
        const name = indexedName(names, ownProp(resField, 'value'), null)
        return typeof name === 'string' ? { type: 'Ident', name } : null
    }
    if (resType === 'Member') {
        const path = denseArray(ownProp(resField, 'path'))
        return path.length > 0 ? { type: 'Member', path } : null
    }
    if (resType === 'Ident') {
        const name = ownProp(resField, 'name')
        return typeof name === 'string' && name.length > 0 ? { type: 'Ident', name } : null
    }
    return null
}

function resolvedAutomationEnumNode(resField, names, srcField) {
    const base = resolvedAutomationEnumValue(resField, names)
    return base ? { ...base, commentsBefore: commentsBefore(srcField) } : null
}

function isLiteralAutomationNode(node, expectedType) {
    if (ownProp(node, 'type') !== expectedType) return false
    const numericFields = AUTOMATION_NUMERIC_CONTROL_FIELDS[expectedType]
    for (let i = 0; i < numericFields.length; i++) {
        const val = ownProp(node, numericFields[i])
        if (val === undefined) continue
        if (ownProp(val, '_varRef') || ownProp(val, 'type') !== 'Number' || !Number.isFinite(ownProp(val, 'value'))) return false
    }
    const enumSpecs = AUTOMATION_ENUM_CONTROL_FIELDS[expectedType]
    const enumFields = Object.keys(enumSpecs)
    for (let i = 0; i < enumFields.length; i++) {
        const val = ownProp(node, enumFields[i])
        if (val === undefined) continue
        if (ownProp(val, '_varRef') || !resolvedAutomationEnumValue(val, enumSpecs[enumFields[i]])) return false
    }
    if (expectedType === 'Midi' || expectedType === 'Audio') {
        for (let i = 0; i < DEVICE_IDENTITY_KEYS.length; i++) {
            const val = ownProp(node, DEVICE_IDENTITY_KEYS[i])
            if (val !== undefined && ownProp(val, '_varRef')) return false
        }
    }
    return true
}

function isInlineAutomationAlias(ownerType, control, node) {
    if (control === 'min' || control === 'max') {
        if ((ownerType === 'Oscillator' || ownerType === 'Audio') && isLiteralAutomationNode(node, 'Midi')) return true
        if ((ownerType === 'Midi' || ownerType === 'Audio') && isLiteralAutomationNode(node, 'Oscillator')) return true
        return (ownerType === 'Oscillator' || ownerType === 'Midi') && isLiteralAutomationNode(node, 'Audio')
    }
    if (control === 'speed' || control === 'offset' || control === 'seed') {
        return ownerType === 'Oscillator' && (isLiteralAutomationNode(node, 'Midi') || isLiteralAutomationNode(node, 'Audio'))
    }
    if (control === 'sensitivity') {
        return ownerType === 'Midi' && (isLiteralAutomationNode(node, 'Oscillator') || isLiteralAutomationNode(node, 'Audio'))
    }
    return false
}

function automationMathComponents(type, field, call, resolved, prior) {
    const count = safeArrayLength(ownProp(call, 'args'))
    if (ownProp(resolved, '_varRef') || !isReturnAutomationMath(type, field, call, count, SIGNAL_PARAMETERS, MATH_ARITY)) return undefined
    return numericReturnComponents(call, resolved, count, prior, false, false)
}

function applyControlMath(expression, next, field, components, visible, options) {
    const call = ownProp(expression, field)
    const updated = applyReturnComponents(call, components, visible, options)
    if (updated === call) return next
    if (next === expression) next = { ...expression }
    next[field] = { ...updated, commentsBefore: commentsBefore(call) }
    return next
}

function directAutomationReturnExpression(expression, resolved, visibleLets, hasSource, options, sceneFormat = hasSceneComments(expression), allowNested = true, direct = false) {
    const resolvedType = ownProp(resolved, 'type')
    if (typeof resolvedType !== 'string' || !Object.hasOwn(AUTOMATION_NUMERIC_CONTROL_FIELDS, resolvedType)) return expression
    if (!isNativeSet(visibleLets) || (hasSource && ownProp(expression, 'type') !== resolvedType)) return expression
    const fields = AUTOMATION_NUMERIC_CONTROL_FIELDS[resolvedType]
    let next = expression
    for (let i = 0; i < fields.length; i++) {
        const field = fields[i]
        const srcField = ownProp(expression, field)
        const resField = ownProp(resolved, field)
        const resFieldType = ownProp(resField, 'type')
        const detached = hasSource
            ? (ownProp(srcField, 'type') === 'Ident'
                && ownProp(resField, '_varRef') === ownProp(srcField, 'name')
                && !safeSetHas(visibleLets, ownProp(srcField, 'name')))
            : (typeof ownProp(srcField, '_varRef') === 'string'
                && !safeSetHas(visibleLets, ownProp(srcField, '_varRef')))
        if (resFieldType === 'Number') {
            const num = ownProp(resField, 'value')
            if (!Number.isFinite(num) || !detached) continue
            if (next === expression) next = { ...expression }
            next[field] = { type: 'Number', value: num, commentsBefore: commentsBefore(srcField) }
        } else if (resFieldType === 'Call' && (direct || (!allowNested
            && isInlineAutomationMath(resolvedType, field, srcField, safeArrayLength(ownProp(srcField, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)))) {
            const components = automationMathComponents(resolvedType, field, srcField, resField)
            if (components) next = applyControlMath(expression, next, field, components, visibleLets, options)
        } else if (isAutomationNodeType(resFieldType) && (allowNested
            || (detached && isInlineAutomationAlias(resolvedType, field, resField)))) {
            if (detached) {
                if (sceneFormat) {
                    const stripped = { ...resField, _varRef: undefined, commentsBefore: commentsBefore(srcField) }
                    if (next === expression) next = { ...expression }
                    next[field] = allowNested
                        ? directAutomationReturnExpression(stripped, resField, visibleLets, false, options, true)
                        : stripped
                } else {
                    const text = formatResolvedAutomation(resField, options)
                    if (typeof text !== 'string') continue
                    if (next === expression) next = { ...expression }
                    next[field] = { [TRUSTED_RAW_DSL]: text, commentsBefore: commentsBefore(srcField) }
                }
            } else if (allowNested && (hasSource ? ownProp(srcField, 'type') === resFieldType : typeof ownProp(srcField, '_varRef') !== 'string')) {
                const updated = directAutomationReturnExpression(srcField, resField, visibleLets, hasSource, options, sceneFormat)
                if (updated !== srcField) {
                    if (next === expression) next = { ...expression }
                    next[field] = updated
                }
            }
        }
    }
    const enumSpecs = AUTOMATION_ENUM_CONTROL_FIELDS[resolvedType]
    const enumFields = Object.keys(enumSpecs)
    for (let i = 0; i < enumFields.length; i++) {
        const field = enumFields[i]
        const srcField = ownProp(expression, field)
        const resField = ownProp(resolved, field)
        if (!resField) continue
        const detached = hasSource
            ? (ownProp(srcField, 'type') === 'Ident'
                && ownProp(resField, '_varRef') === ownProp(srcField, 'name')
                && !safeSetHas(visibleLets, ownProp(srcField, 'name')))
            : (typeof ownProp(srcField, '_varRef') === 'string'
                && !safeSetHas(visibleLets, ownProp(srcField, '_varRef')))
        if (!detached) continue
        const replacement = resolvedAutomationEnumNode(resField, enumSpecs[field], srcField)
        if (!replacement) continue
        if (next === expression) next = { ...expression }
        next[field] = replacement
    }
    return next === expression ? expression : { ...next, commentsAtEnd: commentsAtEnd(expression) }
}

function applyStructuredAutomationControls(expression, controls, visible, options, sceneFormat) {
    if (!controls) return expression
    const exprType = ownProp(expression, 'type')
    if (typeof exprType !== 'string' || !Object.hasOwn(AUTOMATION_NUMERIC_CONTROL_FIELDS, exprType)) return expression
    const fields = AUTOMATION_NUMERIC_CONTROL_FIELDS[exprType]
    let next = expression
    for (let i = 0; i < fields.length; i++) {
        const field = fields[i]
        const entry = ownProp(controls, field)
        const srcField = ownProp(expression, field)
        if (typeof entry === 'number') {
            if (ownProp(srcField, 'type') !== 'Ident' || safeSetHas(visible, ownProp(srcField, 'name'))) continue
            if (next === expression) next = { ...expression }
            next[field] = { type: 'Number', value: entry, commentsBefore: commentsBefore(srcField) }
        } else if (entry && entry.kind === 'automation') {
            if (ownProp(srcField, 'type') !== 'Ident' || safeSetHas(visible, ownProp(srcField, 'name'))) continue
            if (sceneFormat) {
                const stripped = { ...entry.node, _varRef: undefined, commentsBefore: commentsBefore(srcField) }
                if (next === expression) next = { ...expression }
                next[field] = directAutomationReturnExpression(stripped, entry.node, visible, false, options, true)
            } else {
                const text = formatResolvedAutomation(entry.node, options)
                if (typeof text !== 'string') continue
                if (next === expression) next = { ...expression }
                next[field] = { [TRUSTED_RAW_DSL]: text, commentsBefore: commentsBefore(srcField) }
            }
        } else if (Array.isArray(entry)) {
            next = applyControlMath(expression, next, field, entry, visible, options)
        } else if (entry && entry.kind === 'nested') {
            if (!isAutomationNodeType(ownProp(srcField, 'type'))) continue
            const updated = applyStructuredAutomationControls(srcField, entry.controls, visible, options, sceneFormat)
            if (updated !== srcField) {
                if (next === expression) next = { ...expression }
                next[field] = updated
            }
        }
    }
    const enumSpecs = AUTOMATION_ENUM_CONTROL_FIELDS[exprType]
    const enumFields = Object.keys(enumSpecs)
    for (let i = 0; i < enumFields.length; i++) {
        const field = enumFields[i]
        const enumVal = ownProp(controls, field)
        const srcField = ownProp(expression, field)
        if (!enumVal || ownProp(srcField, 'type') !== 'Ident' || safeSetHas(visible, ownProp(srcField, 'name'))) continue
        if (next === expression) next = { ...expression }
        next[field] = { ...enumVal, commentsBefore: commentsBefore(srcField) }
    }
    return next === expression ? expression : { ...next, commentsAtEnd: commentsAtEnd(expression) }
}

function structuredAutomationReturnExpression(source, options) {
    const expression = source.value
    const controls = safeMapGet(ownProp(options, 'sourceCallEdits'), source)?.returnControls
    if (!controls) return expression
    const visible = ownProp(options, 'visibleLets')
    return applyStructuredAutomationControls(expression, controls, visible, options, hasSceneComments(expression))
}

function visibleReturnDependency(name, dependency, visibleLets, visibleDeclarations) {
    if (!safeSetHas(visibleLets, name)) return false
    const active = MAP_GET.call(visibleDeclarations, name)
    const currentLoc = ownProp(ownProp(active, 'expr'), 'loc')
    const originalLoc = ownProp(ownProp(dependency, 'expr'), 'loc')
    return active === dependency || !currentLoc || !originalLoc
        || (currentLoc.line === originalLoc.line && currentLoc.col === originalLoc.col)
}

function returnedLetExpression(declaration, edit, visibleLets, visibleDeclarations) {
    const expr = declaration.expr
    const value = edit?.value
    if (!value) return expr
    if (ownProp(expr, 'type') === 'Ident') {
        const name = ownProp(expr, 'name')
        const dependency = safeMapGet(ownProp(edit.binding, 'inputs'), name)
        if (!dependency || visibleReturnDependency(name, dependency, visibleLets, visibleDeclarations)) return expr
        const literal = ownProp(dependency, 'expr')
        const type = ownProp(value, 'type')
        if (ownProp(literal, 'type') !== type || ownProp(value, '_varRef') !== declaration.name) return expr
        if (type === 'Call') {
            if (ownProp(literal, 'kwargs') || ownProp(literal, 'name') !== ownProp(value, 'name')) return expr
            const call = resolvedReturnNumericCall(value, true, declaration.name)
            if (!call || arraySome(call.args, arg => arg.type !== 'Number')) return expr
            const litArgs = ownProp(literal, 'args')
            if (safeArrayLength(litArgs) !== call.args.length || safeArrayLength(ownProp(value, 'args')) !== call.args.length) return expr
            const args = []
            for (let i = 0; i < call.args.length; i++) {
                const written = ownArrayItem(litArgs, i)
                const resolved = call.args[i]
                if (ownProp(written, 'type') !== 'Number' || !Object.is(ownProp(written, 'value'), resolved.value)) return expr
                appendOwnArrayItem(args, { type: 'Number', value: resolved.value, commentsBefore: commentsBefore(written) })
            }
            return { type: 'Call', name: call.name, args, commentsBefore: commentsBefore(expr), commentsAtEnd: commentsAtEnd(literal) }
        }
        const raw = ownProp(value, 'value')
        if (type === 'ArrayLiteral' || type === 'Object') {
            const collection = returnedLetInputs(literal, value, edit.binding, visibleLets, visibleDeclarations, true)
            return collection ? { ...collection, commentsBefore: commentsBefore(expr) } : expr
        }
        const color = type === 'Color' && returnColorComponents(raw)
        if (!color && !isReturnScalar(type, raw)) return expr
        const original = ownProp(literal, 'value')
        if (color ? argValueKey(original) !== argValueKey(color) : !Object.is(original, raw)) return expr
        const result = { type, value: color || raw, commentsBefore: commentsBefore(expr) }
        if (color && ownProp(literal, 'hasAlpha')) result.hasAlpha = true
        return result
    }
    return returnedLetInputs(expr, value, edit.binding, visibleLets, visibleDeclarations) ?? expr
}

function retainedNumericSignal(input) {
    return ownProp(input, '_varRef') === undefined && ownProp(input, 'type') === 'Call'
        && isNumericReturnSignal(input, safeArrayLength(ownProp(input, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)
        && hasNumericMapArguments(input, false)
        ? { type: 'Call', name: input.name, args: inlineReturnArguments(input, null, false) }
        : resolvedSignalAlias(input, null, null, false)
}

function retainedInlineSignalWithAliases(input) {
    return ownProp(input, '_varRef') === undefined && ownProp(input, 'type') === 'Call'
        && !ownProp(input, 'kwargs')
        && isNumericReturnSignal(input, safeArrayLength(ownProp(input, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)
        && hasNumericMapArguments(input, false, true)
        ? { type: 'Call', name: input.name, args: inlineReturnArguments(input, null, 'alias') } : null
}

function hasScalarFedMapAmount(args) {
    const amount = ownArrayItem(args, 0)
    return ownProp(amount, '_varRef') === undefined && !!retainedNumericSignal(amount)
        && arraySome(ownArrayEntries(ownProp(amount, 'args')), arg => typeof ownProp(arg, '_varRef') === 'string')
}

function hasDependentRangeSignal(range) {
    return arraySome(ownArrayEntries(ownProp(range, 'args')), arg => ownProp(arg, 'type') === 'Call'
        && arraySome(ownArrayEntries(ownProp(arg, 'args')), input => ownProp(input, 'type') === 'Call'))
}

function hasOnlyRangeCalls(range) {
    return arrayEvery(ownArrayEntries(ownProp(range, 'args')), arg => ownProp(arg, 'type') === 'Call')
}

function hasDistinctRangeReferences(left, right) {
    const first = ownProp(left, '_varRef')
    const second = ownProp(right, '_varRef')
    return first !== second && (first === undefined || typeof first === 'string')
        && (second === undefined || typeof second === 'string')
}

function hasScalarFedSignalPair(args) {
    const left = ownArrayItem(args, 1)
    const right = ownArrayItem(args, 2)
    const ref = ownProp(left, '_varRef')
    const repeated = typeof ref === 'string' && ref === ownProp(right, '_varRef')
        && (hasSharedRangeScalar(left, right) || (hasOnlyRangeCalls(left) && hasOnlyRangeCalls(right)))
    return (hasDistinctRangeReferences(left, right) || repeated) && hasScalarFedMapAmount(args)
        && hasDependentRangeSignal(left) && hasDependentRangeSignal(right)
}

function scalarFedMapRange(args) {
    if (!hasScalarFedMapAmount(args)) return null
    const left = ownArrayItem(args, 1)
    const right = ownArrayItem(args, 2)
    if (!hasDistinctRangeReferences(left, right)) return null
    const range = hasNumericMapArguments(left, false) ? right : left
    const opposite = range === left ? right : left
    if (!hasNumericMapArguments(opposite, false)) return null
    const components = ownArrayEntries(ownProp(opposite, 'args'))
    if (!arraySome(components, arg => ownProp(arg, '_varRef') === undefined)) return null
    return hasDependentRangeSignal(range) ? range : null
}

function resolvedRetainedSignalCall(value, expectedRef) {
    const direct = resolvedReturnNumericCall(value, true, expectedRef)
    if (direct) return direct
    if (ownProp(value, 'type') !== 'Call' || ownProp(value, 'kwargs')
        || typeof expectedRef !== 'string' || ownProp(value, '_varRef') !== expectedRef) return null
    const name = ownProp(value, 'name')
    const rawArgs = ownProp(value, 'args')
    if ((name === 'vec2' && safeArrayLength(rawArgs) === 2) || (name === 'rgb' && safeArrayLength(rawArgs) === 3)) {
        const args = inlineReturnArguments(value, null, 'component', null, 'positional')
        return arrayEvery(args, arg => arg && (arg.type === 'Number'
            || hasNumericMapArguments(arg, false, true)))
            ? { type: 'Call', name, args } : null
    }
    if (name !== 'map' && name !== 'colorMix') {
        const count = safeArrayLength(rawArgs)
        if (!isNumericReturnSignal(value, count, SIGNAL_PARAMETERS, MATH_ARITY)) return null
        const args = inlineReturnArguments(value, null, true)
        if (args.length !== count || !arrayEvery(args, arg => arg && (arg.type === 'Number' || hasNumericMapArguments(arg, false)))) return null
        return { type: 'Call', name, args }
    }
    if (safeArrayLength(rawArgs) !== 3) return null
    const args = ownArrayEntries(rawArgs)
    if (args.length !== 3) return null
    const sigIndex = name === 'map' ? 0 : 2
    const input = args[sigIndex]
    const amountRef = ownProp(input, '_varRef')
    const numericAmount = ownProp(input, 'type') === 'Number' && Number.isFinite(ownProp(input, 'value'))
        && (amountRef === undefined || typeof amountRef === 'string')
    if (name === 'map' && (numericAmount || scalarFedMapRange(args) || hasScalarFedSignalPair(args))
        && (typeof ownProp(args[1], '_varRef') === 'string' || typeof ownProp(args[2], '_varRef') === 'string')) {
        return resolvedReturnMap(value, true, null, true)
    }
    if (name === 'colorMix' && numericAmount
        && (typeof ownProp(args[0], '_varRef') === 'string' || typeof ownProp(args[1], '_varRef') === 'string')) {
        const nextArgs = []
        for (let i = 0; i < 2; i++) {
            const ep = args[i]
            const epRef = ownProp(ep, '_varRef')
            const epRaw = ownProp(ep, 'args')
            if (ownProp(ep, 'type') !== 'Call' || ownProp(ep, 'kwargs') || ownProp(ep, 'name') !== 'rgb'
                || (epRef !== undefined && typeof epRef !== 'string') || safeArrayLength(epRaw) !== 3) return null
            const epArgs = ownArrayEntries(epRaw)
            if (epArgs.length !== 3) return null
            for (let j = 0; j < epArgs.length; j++) {
                const c = epArgs[j]
                if (ownProp(c, 'type') === 'Number' && Number.isFinite(ownProp(c, 'value'))
                    && (ownProp(c, '_varRef') === undefined || typeof ownProp(c, '_varRef') === 'string')) continue
                const signal = retainedNumericSignal(c)
                if (!signal) return null
                epArgs[j] = signal
            }
            appendOwnArrayItem(nextArgs, typeof epRef === 'string'
                ? { type: 'Call', name: 'rgb', args: epArgs, _varRef: epRef } : { type: 'Call', name: 'rgb', args: epArgs })
        }
        appendOwnArrayItem(nextArgs, amountRef === undefined ? { type: 'Number', value: input.value }
            : { type: 'Number', value: input.value, _varRef: amountRef })
        return { type: 'Call', name: 'colorMix', args: nextArgs }
    }
    const whole = typeof ownProp(args[name === 'map' ? 1 : 0], '_varRef') === 'string'
        || typeof ownProp(args[name === 'map' ? 2 : 1], '_varRef') === 'string'
    const signal = retainedNumericSignal(input) || (whole && resolvedSignalAlias(input, null, null, true))
    const aliasAmount = !signal && (retainedInlineSignalWithAliases(input) || resolvedSignalAlias(input, null, null, true))
    if (signal || aliasAmount) {
        const allowDeps = whole || name === 'map'
            || (ownProp(args[0], 'name') === 'rgb' && safeArrayLength(ownProp(args[0], 'args')) === 3
                && ownProp(args[1], 'name') === 'rgb' && safeArrayLength(ownProp(args[1], 'args')) === 3)
        const nextArgs = []
        const allowAlias = !whole && !(aliasAmount && typeof amountRef === 'string')
        let hasComponentSignal = false
        let aliasComponent
        for (let i = 0; i < 3; i++) {
            if (i === sigIndex) {
                appendOwnArrayItem(nextArgs, signal || aliasAmount)
                continue
            }
            const child = args[i]
            const childRaw = ownProp(child, 'args')
            const childCount = safeArrayLength(childRaw)
            const allowed = name === 'map' ? ownProp(child, 'name') === 'vec2' && childCount === 2
                : (whole || aliasAmount) ? ownProp(child, 'name') === 'rgb' && childCount === 3 : isReturnColorCall(child, childCount)
            const ref = ownProp(child, '_varRef')
            if (ownProp(child, 'type') !== 'Call' || ownProp(child, 'kwargs') || !allowed
                || (ref !== undefined && typeof ref !== 'string')) return null
            const childArgs = ownArrayEntries(childRaw)
            if (childArgs.length !== childCount) return null
            const nextChildArgs = []
            for (let j = 0; j < childCount; j++) {
                const c = childArgs[j]
                if (ownProp(c, 'type') === 'Number' && Number.isFinite(ownProp(c, 'value'))
                    && (ownProp(c, '_varRef') === undefined || (allowDeps && typeof ownProp(c, '_varRef') === 'string'))) {
                    appendOwnArrayItem(nextChildArgs, c)
                    continue
                }
                if (aliasComponent) {
                    const repeated = ownProp(aliasComponent, '_varRef') === undefined
                        ? retainedInlineSignalWithAliases(c) : resolvedSignalAlias(c, null, null, true)
                    if (!repeated || argValueKey(repeated) !== argValueKey(aliasComponent)) return null
                    appendOwnArrayItem(nextChildArgs, repeated)
                    continue
                }
                let cSig = allowDeps && retainedNumericSignal(c)
                if (!cSig && allowDeps && allowAlias && !hasComponentSignal) {
                    cSig = retainedInlineSignalWithAliases(c)
                    if (!cSig) cSig = resolvedSignalAlias(c, null, null, true)
                    if (cSig && aliasAmount) {
                        let key
                        const sameSignal = arg => {
                            if (arg.type === 'Number') return true
                            const current = argValueKey(arg)
                            key ??= current
                            return current === key
                        }
                        if (!arrayEvery(aliasAmount.args, sameSignal) || !key || !arrayEvery(cSig.args, sameSignal)) return null
                    }
                    aliasComponent = cSig
                }
                if (!cSig) return null
                hasComponentSignal = true
                appendOwnArrayItem(nextChildArgs, cSig)
            }
            const item = { type: 'Call', name: child.name, args: nextChildArgs }
            if (ref !== undefined) item._varRef = ref
            appendOwnArrayItem(nextArgs, item)
        }
        return { type: 'Call', name, args: nextArgs }
    }
    const inputRef = ownProp(input, '_varRef')
    if (ownProp(input, 'type') !== 'Number' || !Number.isFinite(ownProp(input, 'value'))
        || (inputRef !== undefined && typeof inputRef !== 'string')) return null
    const nextArgs = []
    let signalCount = 0
    let aliasCount = 0
    let firstAlias
    let aliasesMatch = true
    let repeatedAlias = false
    let namedComponent
    for (let i = 0; i < 3; i++) {
        if (i === sigIndex) {
            appendOwnArrayItem(nextArgs, typeof inputRef === 'string'
                ? { type: 'Number', value: input.value, _varRef: inputRef } : { type: 'Number', value: input.value })
            continue
        }
        const child = args[i]
        const childRaw = ownProp(child, 'args')
        const childCount = safeArrayLength(childRaw)
        const allowed = name === 'map' ? ownProp(child, 'name') === 'vec2' && childCount === 2
            : ownProp(child, 'name') === 'rgb' && childCount === 3
        if (ownProp(child, 'type') !== 'Call' || ownProp(child, 'kwargs') || ownProp(child, '_varRef') || !allowed) return null
        const childArgs = ownArrayEntries(childRaw)
        if (childArgs.length !== childCount) return null
        const nextChildArgs = []
        let hasAliasComponent = false
        for (let j = 0; j < childCount; j++) {
            const c = childArgs[j]
            let cSig = retainedNumericSignal(c)
            if (!cSig && (!signalCount || namedComponent)) {
                cSig = resolvedSignalAlias(c, null, null, true)
                if (cSig) namedComponent ??= cSig
            }
            if (!cSig) {
                cSig = retainedInlineSignalWithAliases(c)
                if (cSig) {
                    if (hasAliasComponent) repeatedAlias = true
                    if (firstAlias && argValueKey(cSig) !== argValueKey(firstAlias)) aliasesMatch = false
                    firstAlias ??= cSig
                    hasAliasComponent = true
                    aliasCount++
                }
            }
            if (cSig) {
                if (namedComponent && signalCount && argValueKey(cSig) !== argValueKey(namedComponent)) return null
                signalCount++
                appendOwnArrayItem(nextChildArgs, cSig)
                continue
            }
            const cRef = ownProp(c, '_varRef')
            if (ownProp(c, 'type') !== 'Number' || !Number.isFinite(ownProp(c, 'value'))
                || (cRef !== undefined && typeof cRef !== 'string')) return null
            appendOwnArrayItem(nextChildArgs, typeof cRef === 'string'
                ? { type: 'Number', value: c.value, _varRef: cRef } : { type: 'Number', value: c.value })
        }
        appendOwnArrayItem(nextArgs, { type: 'Call', name: child.name, args: nextChildArgs })
    }
    if (repeatedAlias) {
        if (!aliasesMatch || signalCount !== aliasCount) return null
    } else if (aliasCount > 1 && signalCount > 2) return null
    return signalCount ? { type: 'Call', name, args: nextArgs } : null
}

function matchesRangeScalar(node, binding, name, sibling) {
    const ref = ownProp(node, '_varRef')
    if (ownProp(node, 'type') === 'Number') {
        if (ref === undefined || (name !== undefined && ref !== name)) return true
        const declaration = safeMapGet(ownProp(binding, 'inputs'), ref)
        if (sibling && declaration !== safeMapGet(ownProp(sibling, 'inputs'), ref)) return false
        const source = ownProp(declaration, 'expr')
        return ownProp(declaration, 'name') === ref && ownProp(source, 'type') === 'Number'
            && Object.is(ownProp(source, 'value'), ownProp(node, 'value'))
    }
    const target = ref === undefined ? binding : safeMapGet(ownProp(binding, 'signals'), ref)
    if (sibling && ref !== undefined) {
        sibling = safeMapGet(ownProp(sibling, 'signals'), ref)
        if (!target || !sibling || ownProp(target, 'declaration') !== ownProp(sibling, 'declaration')) return false
        if (!returnedLetInputs(target.declaration.expr, node, target, null, null, !target.inputs, false, true)) return false
    }
    return arrayEvery(ownArrayEntries(ownProp(node, 'args')), arg => matchesRangeScalar(arg, target, name, sibling))
}

function sharedRangeSignalKey(range, written, binding, shared, sibling, allowAdjacent = false) {
    const args = ownArrayEntries(ownProp(range, 'args'))
    let key
    let adjacent
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (ownProp(arg, 'type') === 'Number') {
            const literal = ownArrayItem(written, i)
            if ((!sibling || allowAdjacent) && binding && ownProp(literal, 'type') === 'Ident') {
                adjacent = ownProp(literal, 'name')
                if (typeof adjacent !== 'string' || ownProp(arg, '_varRef') !== adjacent) return false
                continue
            }
            if (ownProp(literal, 'type') !== 'Number' || ownProp(arg, '_varRef') !== undefined
                || !Object.is(ownProp(literal, 'value'), ownProp(arg, 'value'))) return false
            continue
        }
        const signal = retainedInlineSignalWithAliases(arg) || resolvedSignalAlias(arg, null, null, true)
        if (!signal || !arraySome(signal.args, input => ownProp(input, 'type') === 'Call')) return false
        const current = argValueKey(signal)
        key ??= current
        if (key !== current) return false
    }
    if (key === undefined) return false
    if (sibling) return arrayEvery(args, arg => ownProp(arg, 'type') === 'Number'
        ? matchesRangeScalar(arg, binding) : matchesRangeScalar(arg, binding, undefined, sibling)) && key
    if (adjacent === undefined) return key
    if (shared && (!shared.binding || !matchesRangeScalar(shared.amount, shared.mapBinding, adjacent)
        || !arraySome(ownArrayEntries(ownProp(shared.range, 'args')), arg =>
            ownProp(arg, '_varRef') === adjacent && matchesRangeScalar(arg, shared.binding, adjacent)))) return false
    return arrayEvery(args, arg => matchesRangeScalar(arg, binding, adjacent)) && key
}

function hasSharedRangeScalar(left, right) {
    return arraySome(ownArrayEntries(ownProp(left, 'args')), arg => {
        const ref = ownProp(arg, '_varRef')
        return ownProp(arg, 'type') === 'Number' && typeof ref === 'string'
            && arraySome(ownArrayEntries(ownProp(right, 'args')), other => ownProp(other, 'type') === 'Number' && ownProp(other, '_varRef') === ref)
    })
}

function hasRepeatedRangeSignal(resolved, binding, wholeCalls, written) {
    const amount = ownArrayItem(resolved, 0)
    const numeric = ownProp(amount, 'type') === 'Number'
    if ((!numeric && !hasScalarFedSignalPair(resolved)) || !matchesRangeScalar(amount, binding)) return false
    const left = ownArrayItem(resolved, 1)
    const right = ownArrayItem(resolved, 2)
    const first = ownProp(left, '_varRef') === undefined ? binding : safeMapGet(wholeCalls, ownProp(left, '_varRef'))
    const second = ownProp(right, '_varRef') === undefined ? binding : safeMapGet(wholeCalls, ownProp(right, '_varRef'))
    if (!first || !second) return false
    if (first === second) {
        const name = ownProp(ownProp(first, 'declaration'), 'name')
        if (first === binding || typeof name !== 'string' || !arrayEvery([1, 2], index => {
            const input = ownArrayItem(written, index)
            return ownProp(input, 'type') === 'Ident' && ownProp(input, 'name') === name
                && ownProp(ownArrayItem(resolved, index), '_varRef') === name
        }) || argValueKey(left) !== argValueKey(right)) return false
    }
    const leftExpr = first === binding ? ownArrayItem(written, 1) : first.declaration.expr
    const rightExpr = second === binding ? ownArrayItem(written, 2) : second.declaration.expr
    const hasLiteral = expr => arraySome(ownArrayEntries(ownProp(expr, 'args')), arg => ownProp(arg, 'type') === 'Number')
    const sharedScalar = hasSharedRangeScalar(left, right)
    const allowAdjacent = (expr, range) => hasLiteral(expr) || sharedScalar
        || ((numeric || first !== second) && hasOnlyRangeCalls(range))
    const key = sharedRangeSignalKey(left, ownProp(leftExpr, 'args'), first, null, second, allowAdjacent(rightExpr, right))
    return !!key && key === sharedRangeSignalKey(right, ownProp(rightExpr, 'args'), second, null, first, allowAdjacent(leftExpr, left))
}

function returnedLetInputs(expr, value, binding, visibleLets, visibleDeclarations, literal = false, whole = false, strictRange = false) {
    const type = ownProp(expr, 'type')
    if (ownProp(value, 'type') !== type) return null
    const object = type === 'Object'
    const array = type === 'ArrayLiteral'
    const topLevel = expr === binding.declaration.expr
    const declName = ownProp(binding.declaration.expr, 'name')
    const inlineAmount = (declName === 'map' || declName === 'colorMix')
        && expr === ownArrayItem(binding.declaration.expr.args, declName === 'map' ? 0 : 2)
    const nestedRangeOrRgb = (declName === 'map' && expr.name === 'vec2')
        || (declName === 'colorMix' && expr.name === 'rgb')
    if (!object && !array && (type !== 'Call' || ownProp(expr, 'kwargs') || ownProp(expr, 'name') !== ownProp(value, 'name')
        || (topLevel ? !resolvedRetainedSignalCall(value, binding.declaration.name) : ownProp(value, 'kwargs') || ownProp(value, '_varRef')))) return null
    const map = type === 'Call' && expr.name === 'map'
    const colorMix = type === 'Call' && expr.name === 'colorMix'
    const wholeCalls = (map || colorMix) && ownProp(binding, 'wholeCalls')
    const field = object ? 'properties' : array ? 'elements' : 'args'
    const written = ownProp(expr, field)
    const resolved = array && !literal ? ownProp(binding, 'elements') : ownProp(value, field)
    if (object ? !isRecord(written) || !isRecord(resolved) : !Array.isArray(written) || !Array.isArray(resolved)) return null
    const keys = Object.keys(written)
    if (keys.length !== Object.keys(resolved).length || (!object && (keys.length !== safeArrayLength(written)
        || keys.length !== safeArrayLength(resolved)))) return null
    const elements = array && ownProp(value, 'elements')
    if (array && safeArrayLength(elements) !== keys.length) return null
    const repeated = map && wholeCalls && hasRepeatedRangeSignal(resolved, binding, wholeCalls, written)
    const next = object ? Object.create(null) : []
    let changed = false
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        if (!object && key !== String(i)) return null
        const input = object ? ownProp(written, key) : ownArrayItem(written, i)
        const scalar = object ? ownProp(resolved, key) : ownArrayItem(resolved, i)
        if (wholeCalls && (map ? i > 0 : i < 2) && ownProp(input, 'type') === 'Ident') {
            const name = ownProp(input, 'name')
            const childBinding = safeMapGet(wholeCalls, name)
            const target = ownProp(childBinding, 'declaration')
            const expectedName = map ? 'vec2' : 'rgb'
            const expectedCount = map ? 2 : 3
            if (typeof name !== 'string' || ownProp(input, '_varRef') || ownProp(target, 'name') !== name || ownProp(scalar, '_varRef') !== name
                || ownProp(scalar, 'name') !== expectedName || safeArrayLength(ownProp(scalar, 'args')) !== expectedCount) return null
            const opposite = map && ownArrayItem(written, 3 - i)
            const sibling = ownProp(opposite, 'type') === 'Ident' && safeMapGet(wholeCalls, ownProp(opposite, 'name'))
            const rangeExpr = sibling ? ownProp(ownProp(sibling, 'declaration'), 'expr') : opposite
            const oppositeRange = map && ownArrayItem(resolved, 3 - i)
            const scalarFed = map && scalarFedMapRange(resolved) === scalar
                && matchesRangeScalar(ownArrayItem(resolved, 0), binding)
                && arrayEvery(ownArrayEntries(ownProp(oppositeRange, 'args')), arg => matchesRangeScalar(arg, sibling || binding))
                && !!sharedRangeSignalKey(scalar, ownProp(target.expr, 'args'), childBinding, null, childBinding,
                    hasNumericMapArguments(rangeExpr, false) || hasSharedRangeScalar(scalar, oppositeRange))
            const dependentRange = repeated || scalarFed || map && ownProp(ownArrayItem(resolved, 0), 'type') === 'Number'
                && ownProp(oppositeRange, 'type') === 'Call' && hasNumericMapArguments(oppositeRange, false)
                && arraySome(ownArrayEntries(ownProp(rangeExpr, 'args')), arg => ownProp(arg, 'type') === 'Number')
                && !!sharedRangeSignalKey(scalar, ownProp(target.expr, 'args'), childBinding,
                    !hasNumericMapArguments(rangeExpr, false) && {
                        range: oppositeRange, binding: sibling || binding, amount: ownArrayItem(resolved, 0), mapBinding: binding
                    })
            const nested = returnedLetInputs(target.expr, scalar, childBinding, visibleLets, visibleDeclarations, !childBinding.inputs, !dependentRange, dependentRange)
            if (!nested) return null
            if (visibleReturnDependency(name, target, visibleLets, visibleDeclarations)) {
                appendOwnArrayItem(next, input)
            } else {
                appendOwnArrayItem(next, { ...nested, commentsBefore: commentsBefore(input), commentsAtEnd: commentsAtEnd(nested) })
                changed = true
            }
            continue
        }
        const signalInput = type === 'Call' && (!map || i === 0) && (!colorMix || i === 2)
        const inline = !literal && signalInput && (topLevel || nestedRangeOrRgb) && ownProp(input, 'type') === 'Call'
        if (inline || (map && i > 0) || (colorMix && i < 2)) {
            const signalCall = !inline && ownProp(ownArrayItem(resolved, map ? 0 : 2), 'type') === 'Call'
            const allowed = inline
                ? !ownProp(scalar, '_varRef') && (map || colorMix || nestedRangeOrRgb
                    ? isNumericReturnSignal(input, safeArrayLength(ownProp(input, 'args')), SIGNAL_PARAMETERS, MATH_ARITY)
                    : isNestedReturnSignal(expr, keys.length, input, safeArrayLength(ownProp(input, 'args')), SIGNAL_PARAMETERS, MATH_ARITY))
                : map ? ownProp(input, 'name') === 'vec2'
                : signalCall ? isReturnColorCall(input, safeArrayLength(ownProp(input, 'args'))) : ownProp(input, 'name') === 'rgb'
            if (!allowed || ownProp(input, '_varRef')) return null
            const oppositeIndex = map ? 3 - i : 1 - i
            const oppositeNode = ownArrayItem(written, oppositeIndex)
            const opposite = wholeCalls && !inline && safeMapGet(wholeCalls, ownProp(oppositeNode, 'name'))
            const inlinePair = !wholeCalls && !inline && signalCall
                && ownProp(input, 'type') === 'Call' && ownProp(oppositeNode, 'type') === 'Call'
                && (map || (ownProp(input, 'name') === 'rgb' && safeArrayLength(ownProp(input, 'args')) === 3
                    && ownProp(oppositeNode, 'name') === 'rgb' && safeArrayLength(ownProp(oppositeNode, 'args')) === 3))
            let signalSibling = false
            if ((opposite || inlinePair) && !hasNumericMapArguments(scalar, false)) {
                const scalarArgs = ownArrayEntries(ownProp(scalar, 'args'))
                if (scalarArgs.length === safeArrayLength(ownProp(scalar, 'args'))) {
                    signalSibling = arrayEvery(scalarArgs, arg => {
                        if (retainedNumericSignal(arg) || (inlinePair && (retainedInlineSignalWithAliases(arg)
                            || resolvedSignalAlias(arg, null, null, true)))) return true
                        const ref = ownProp(arg, '_varRef')
                        return ownProp(arg, 'type') === 'Number' && Number.isFinite(ownProp(arg, 'value'))
                            && (ref === undefined || typeof ref === 'string')
                    })
                }
            }
            const allowRefs = (!!wholeCalls && (inline || (opposite && (hasNumericMapArguments(scalar, false) || signalSibling))))
                || (inlinePair && (hasNumericMapArguments(scalar, false) || signalSibling))
            const scalarFed = map && opposite && scalarFedMapRange(resolved) === scalar
                && matchesRangeScalar(ownArrayItem(resolved, 0), binding)
                && arrayEvery(ownArrayEntries(ownProp(ownArrayItem(resolved, oppositeIndex), 'args')), arg => matchesRangeScalar(arg, opposite))
                && !!sharedRangeSignalKey(scalar, ownProp(input, 'args'), binding, null, binding,
                    hasNumericMapArguments(ownProp(ownProp(opposite, 'declaration'), 'expr'), false)
                        || hasSharedRangeScalar(scalar, ownArrayItem(resolved, oppositeIndex)))
            const dependentRange = repeated || scalarFed || map && opposite && ownProp(ownArrayItem(resolved, 0), 'type') === 'Number'
                && hasNumericMapArguments(ownArrayItem(resolved, oppositeIndex), false)
                && arraySome(ownArrayEntries(ownProp(ownProp(ownProp(opposite, 'declaration'), 'expr'), 'args')), arg => ownProp(arg, 'type') === 'Number')
                && !!sharedRangeSignalKey(scalar, ownProp(input, 'args'), binding,
                    ownProp(opposite, 'inputs') && {
                        range: ownArrayItem(resolved, oppositeIndex), binding: opposite, amount: ownArrayItem(resolved, 0), mapBinding: binding
                    })
            const nested = returnedLetInputs(input, scalar, binding, visibleLets, visibleDeclarations,
                (signalCall || !!wholeCalls) && !allowRefs && !dependentRange, whole || allowRefs, strictRange || dependentRange)
            if (!nested) return null
            if (nested !== input) changed = true
            appendOwnArrayItem(next, nested)
            continue
        }
        if (!literal && signalInput && (topLevel || nestedRangeOrRgb || inlineAmount
            || (!whole && (declName === 'vec2' || declName === 'rgb'))
            || ((declName === 'map' || declName === 'colorMix') && (!whole || !ownProp(binding, 'wholeCalls'))))
            && ownProp(input, 'type') === 'Ident' && ownProp(scalar, 'type') === 'Call') {
            const name = ownProp(input, 'name')
            const signal = safeMapGet(ownProp(binding, 'signals'), name)
            const declaration = ownProp(signal, 'declaration')
            const component = (nestedRangeOrRgb && (!whole || !ownProp(binding, 'wholeCalls')))
                || (!whole && topLevel && (declName === 'vec2' || declName === 'rgb'))
            if (typeof name !== 'string' || ownProp(declaration, 'name') !== name
                || ownProp(scalar, '_varRef') !== name || !resolvedSignalAlias(scalar, null, null, map || colorMix || component)) return null
            if ((map || colorMix) && !wholeCalls && ownProp(signal, 'signals')
                && (!matchesRangeScalar(scalar, binding)
                    || !returnedLetInputs(declaration.expr, scalar, signal, null, null, !signal.inputs, false, true))) return null
            if (nestedRangeOrRgb && component && ownProp(signal, 'signals')) {
                const amount = ownArrayItem(binding.declaration.expr.args, declName === 'map' ? 0 : 2)
                if (ownProp(amount, 'type') === 'Call' && arraySome(ownArrayEntries(ownProp(amount, 'args')), arg => {
                    if (ownProp(arg, 'type') !== 'Ident') return false
                    const ref = ownProp(arg, 'name')
                    const current = safeMapGet(ownProp(binding, 'signals'), ref)
                    const captured = safeMapGet(ownProp(signal, 'signals'), ref)
                    return current && ownProp(current, 'declaration') !== ownProp(captured, 'declaration')
                })) return null
            }
            if (visibleReturnDependency(name, declaration, visibleLets, visibleDeclarations)) {
                appendOwnArrayItem(next, input)
                continue
            }
            const nested = returnedLetInputs(declaration.expr, scalar, signal, visibleLets, visibleDeclarations, !signal.inputs, whole, strictRange)
            if (!nested) return null
            appendOwnArrayItem(next, { ...nested, commentsBefore: commentsBefore(input), commentsAtEnd: commentsAtEnd(nested) })
            changed = true
            continue
        }
        if (ownProp(scalar, 'type') !== 'Number' || !Number.isFinite(ownProp(scalar, 'value'))) return null
        if ((literal || ((wholeCalls || whole || strictRange) && ownProp(input, 'type') !== 'Ident')) && (ownProp(input, '_varRef') || ownProp(scalar, '_varRef')
            || ownProp(input, 'type') !== 'Number' || !Object.is(ownProp(input, 'value'), scalar.value))) return null
        let item = input
        if (ownProp(input, 'type') === 'Ident') {
            const name = ownProp(input, 'name')
            if (typeof name !== 'string' || ownProp(scalar, '_varRef') !== name) return null
            if (array) {
                const element = ownArrayItem(elements, i)
                if (ownProp(element, 'type') !== 'Ident' || ownProp(element, 'name') !== name) return null
            }
            const dependency = safeMapGet(ownProp(binding, 'inputs'), name)
            if (!dependency) return null
            if (!visibleReturnDependency(name, dependency, visibleLets, visibleDeclarations)) {
                item = { type: 'Number', value: scalar.value, commentsBefore: commentsBefore(input) }
                changed = true
            }
        } else if (ownProp(input, 'type') !== 'Number') return null
        if (object) next[key] = item
        else appendOwnArrayItem(next, item)
    }
    return changed ? { ...expr, [field]: next, commentsBefore: commentsBefore(expr), commentsAtEnd: commentsAtEnd(expr) } : expr
}

function formatLetBinding(expr, options, indent = '', formatPlain) {
    const snapped = new WeakMap()
    if (hasSceneComments(expr, new Set(), snapped)) {
        return formatSceneAst(expr, indent, ownProp(options, 'searchNamespaces'), new Set(), snapped)
    }
    if (formatPlain) return formatPlain(expr)
    const exprType = ownProp(expr, 'type')
    const calls = exprType === 'Chain' ? getSnappedArray(expr, 'chain', snapped) : [expr]
    const hasExpression = arraySome(calls, call => callHasLetAstExpression(call, snapped))
    const letOptions = { ...options, snapped }
    return formatLetExpr(expr, hasExpression ? { ...letOptions, letArguments: true } : letOptions)
}

// Whether a compiled program draws: the validator saw a random call, a maybe
// decision or an inherited seed, or the program has a seed directive.
function programDraws(compiled) {
    // The validator's record, and a seed directive a host set afterwards.
    return ownProp(compiled, 'draws') === true || ownProp(compiled, 'seed') !== undefined
}

// Device selectors require quoted identity fields even for host-supplied identifiers.
const DEVICE_IDENTITY_KEYS = ['name', 'id']
function appendDeviceIdentity(parts, expr) {
    for (let i = 0; i < DEVICE_IDENTITY_KEYS.length; i++) {
        const key = DEVICE_IDENTITY_KEYS[i]
        const node = ownProp(expr, key)
        const type = ownProp(node, 'type')
        if (type !== 'String' && type !== 'Ident') continue
        const text = type === 'String' ? decodeJsonStringLiteralContent(ownProp(node, 'value')) : ownProp(node, 'name')
        if (typeof text === 'string') appendOwnArrayItem(parts, `${key}: ${JSON.stringify(text)}`)
    }
}

/**
 * Format a let expression AST node back to DSL source
 * @param {object} expr - Expression AST node from a VarAssign
 * @param {object} options - Unparse options
 * @returns {string} DSL source for the expression
 */
function formatLetExpr(expr, options = {}, spec, formatChild = node => formatLetExpr(node, options), preReadType = UNREAD) {
    if (!expr) return 'null'
    const rawDsl = trustedRawDslText(expr)
    if (typeof rawDsl === 'string') return rawDsl
    const ownVarRef = ownProp(expr, '_varRef')
    if (ownVarRef) return ownVarRef

    // Helper: extract numeric value from an AST Number node
    const numVal = (node) => (ownProp(node, 'type') === 'Number') ? ownProp(node, 'value') : undefined
    const exprType = preReadType === UNREAD ? ownProp(expr, 'type') : preReadType
    const snapped = ownProp(options, 'snapped')

    switch (exprType) {
        case 'Random': {
            const fn = ownProp(expr, 'fn')
            const args = getSnappedArray(expr, 'args', snapped)
            const kwEntries = snapped ? getSnappedRecord(expr, 'kwargs', snapped).entries : ownEntries(ownRecord(ownProp(expr, 'kwargs')))
            const entries = []
            for (let i = 0; i < args.length; i++) {
                const node = args[i]
                appendOwnArrayItem(entries, { node, text: formatLetExpr(node, options, fn === 'pick' ? spec : undefined) })
            }
            for (let i = 0; i < kwEntries.length; i++) {
                const k = kwEntries[i][0]
                const node = kwEntries[i][1]
                appendOwnArrayItem(entries, { node, text: `${k}: ${formatLetExpr(node, options)}` })
            }
            if (commentsAtEnd(expr).length || arraySome(entries, e => commentsBefore(e.node).length > 0)) {
                return `${fn}(\n${blockLines(entries, expr, '    ')}\n)`
            }
            const texts = []
            for (let i = 0; i < entries.length; i++) appendOwnArrayItem(texts, entries[i].text)
            return `${fn}(${joinOwnStrings(texts, ', ')})`
        }
        case 'Binary': {
            const precedence = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 }
            const outerOp = ownProp(expr, 'op')
            const side = (node, right) => {
                const text = formatChild(node)
                if (ownProp(node, '_varRef')) return text
                const nodeType = ownProp(node, 'type')
                // Non-finite Number nodes serialize as a `/` or `%` binary
                // (`0 / 0`, `1 / 0`, `-1 / 0`, or preserved `%` source), so
                // they carry multiplicative precedence.
                const sourceExpr = nodeType === 'Number' ? ownProp(node, '_sourceExpr') : undefined
                const nodeVal = nodeType === 'Number' ? ownProp(node, 'value') : undefined
                const innerOp = nodeType === 'Binary'
                    ? ownProp(node, 'op')
                    : (sourceExpr && ownProp(sourceExpr, 'type') === 'Binary'
                        ? ownProp(sourceExpr, 'op')
                        : (typeof nodeVal === 'number' && !Number.isFinite(nodeVal) ? '/' : null))
                if (!innerOp) return text
                const inner = precedence[innerOp]
                const outer = precedence[outerOp]
                // Parenthesize a lower-precedence operand, and a right operand
                // of equal precedence, which the parser would otherwise
                // regroup to the left.
                return inner < outer || (right && inner === outer) ? `(${text})` : text
            }
            return `${side(ownProp(expr, 'left'), false)} ${outerOp} ${side(ownProp(expr, 'right'), true)}`
        }
        case 'Unary': {
            const arg = ownProp(expr, 'arg')
            const text = formatChild(arg)
            const op = ownProp(expr, 'op') === '+' ? '+' : '-'
            const argType = ownProp(arg, 'type')
            const sourceExpr = argType === 'Number' ? ownProp(arg, '_sourceExpr') : undefined
            const argVal = argType === 'Number' ? ownProp(arg, 'value') : undefined
            const isSyntheticBinary = (sourceExpr && ownProp(sourceExpr, 'type') === 'Binary') ||
                (typeof argVal === 'number' && !Number.isFinite(argVal))
            return (argType === 'Binary' || isSyntheticBinary) && !ownProp(arg, '_varRef') ? `${op}(${text})` : `${op}${text}`
        }
        case 'Color': {
            const value = ownProp(expr, 'value')
            return Array.isArray(value) ? formatColorLiteral(value, expr) : formatValue(expr, null, options)
        }
        case 'Number': {
            const sourceExpr = ownProp(expr, '_sourceExpr')
            if (isRecord(sourceExpr)) {
                return formatChild(sourceExpr)
            }
            const value = ownProp(expr, 'value')
            return typeof value === 'number' ? formatLosslessNumber(value) : undefined
        }
        case 'String': {
            const value = ownProp(expr, 'value')
            return typeof value === 'string' ? formatStringLiteral(value) : undefined
        }
        case 'Boolean':
            return ownProp(expr, 'value') ? 'true' : 'false'
        case 'Ident':
            return ownProp(expr, 'name')
        case 'Member': {
            const path = ownProp(expr, 'path')
            return bareMemberName(expr, spec) ?? (Array.isArray(path) ? joinOwnStrings(denseArray(path), '.') : undefined)
        }
        case 'ArrayLiteral': {
            // Without a case here an array binding fell to formatValue and
            // stringified as `let p = [object Object]`. Format each element
            // with formatLetExpr so Random, Binary, Unary, and nested values
            // round-trip without failing in the scene-only AST emitter.
            const elements = getSnappedArray(expr, 'elements', snapped)
            const texts = []
            for (let i = 0; i < elements.length; i++) appendOwnArrayItem(texts, formatLetExpr(elements[i], options))
            return `[${joinOwnStrings(texts, ', ')}]`
        }
        case 'Object': {
            // Object literals were added to serve scene(), but they are a
            // general expression form and can appear in a let binding, where
            // property values may be deferred or general DSL expressions
            // (Random, Binary, Unary, Func, Read, Read3D, etc.) that the
            // scene-only AST emitter does not handle.
            const propEntries = snapped ? getSnappedRecord(expr, 'properties', snapped).entries : ownEntries(ownRecord(ownProp(expr, 'properties')))
            const entries = []
            for (let i = 0; i < propEntries.length; i++) {
                appendOwnArrayItem(entries, `${propEntries[i][0]}: ${formatLetExpr(propEntries[i][1], options)}`)
            }
            return `{${joinOwnStrings(entries, ', ')}}`
        }
        case 'OutputRef':
        case 'SourceRef':
        case 'VolRef':
        case 'GeoRef':
        case 'MeshRef':
        case 'RgbaRef':
        case 'VelRef':
        case 'XyzRef':
            return ownProp(expr, 'name')
        case 'Oscillator': {
            // Raw AST Oscillator: sub-fields are AST nodes
            const oscType = ownProp(expr, 'oscType')
            const oscTypeValue = ownProp(oscType, 'value')
            const typeStr = ownProp(oscType, 'type') === 'Number' && !ownProp(oscType, '_varRef')
                ? indexedName(oscKindNames, oscTypeValue, safeSceneToken(oscTypeValue))
                : oscType ? formatLetExpr(oscType, options, { enum: 'oscKind' }) : 'sine'
            const parts = [`type: ${typeStr}`]
            const pushIfNonDefault = (name, node, def) => {
                if (!node) return
                const v = numVal(node)
                if (v !== undefined && v === def) return
                appendOwnArrayItem(parts, `${name}: ${formatLetExpr(node, options)}`)
            }
            pushIfNonDefault('min', ownProp(expr, 'min'), 0)
            pushIfNonDefault('max', ownProp(expr, 'max'), 1)
            pushIfNonDefault('speed', ownProp(expr, 'speed'), 1)
            pushIfNonDefault('offset', ownProp(expr, 'offset'), 0)
            pushIfNonDefault('seed', ownProp(expr, 'seed'), 1)
            return `osc(${joinOwnStrings(parts, ', ')})`
        }
        case 'Midi': {
            // Raw AST Midi: sub-fields are AST nodes
            const parts = []
            const channel = ownProp(expr, 'channel')
            const modeNode = ownProp(expr, 'mode')
            const zone = ownProp(expr, 'zone')
            if (channel) appendOwnArrayItem(parts, `channel: ${formatLetExpr(channel, options)}`)
            if (modeNode) {
                const mode = formatLetExpr(modeNode, options, { enum: 'midiMode' })
                if (mode !== 'velocity' && mode !== '4') appendOwnArrayItem(parts, `mode: ${mode}`)
            }
            const pushMidiField = (name, node, def) => {
                if (!node) return
                const v = numVal(node)
                if (v !== undefined && v === def) return
                appendOwnArrayItem(parts, `${name}: ${formatLetExpr(node, options)}`)
            }
            pushMidiField('min', ownProp(expr, 'min'), 0)
            pushMidiField('max', ownProp(expr, 'max'), 1)
            pushMidiField('sensitivity', ownProp(expr, 'sensitivity'), 1)
            pushMidiField('cc', ownProp(expr, 'cc'), undefined)
            pushMidiField('nrpn', ownProp(expr, 'nrpn'), undefined)
            if (zone) appendOwnArrayItem(parts, `zone: ${formatLetExpr(zone, options, { enum: 'midiZone' })}`)
            pushMidiField('members', ownProp(expr, 'members'), undefined)
            appendDeviceIdentity(parts, expr)
            return `midi(${joinOwnStrings(parts, ', ')})`
        }
        case 'Audio': {
            // Raw AST Audio: sub-fields are AST nodes
            const formatAudioField = (node) => ownProp(node, 'type') === 'String'
                ? JSON.stringify(decodeJsonStringLiteralContent(ownProp(node, 'value')))
                : formatLetExpr(node, options)
            const band = ownProp(expr, 'band')
            const bandStr = band ? formatLetExpr(band, options, { enum: 'audioBand' }) : 'low'
            const parts = [`band: ${bandStr}`]
            const pushAudioField = (name, node, defaultValue) => {
                if (!node) return
                const numeric = numVal(node)
                if (numeric !== undefined && numeric === defaultValue) return
                appendOwnArrayItem(parts, `${name}: ${formatAudioField(node)}`)
            }
            pushAudioField('min', ownProp(expr, 'min'), 0)
            pushAudioField('max', ownProp(expr, 'max'), 1)
            pushAudioField('channel', ownProp(expr, 'channel'), undefined)
            appendDeviceIdentity(parts, expr)
            return `audio(${joinOwnStrings(parts, ', ')})`
        }
        case 'Call': {
            const name = ownProp(expr, 'name')
            const kwargs = snapped ? getSnappedRecord(expr, 'kwargs', snapped).record : ownProp(expr, 'kwargs')
            if (name === 'scene') {
                return formatSceneAst(expr, null, ownProp(options, 'searchNamespaces'))
            }
            // Bound vector and color components need the expression writer
            // to preserve automation nodes and their detached arguments.
            const denseArgs = getSnappedArray(expr, 'args', snapped)
            const vector = !kwargs && (name === 'vec2' || name === 'vec3' || name === 'vec4')
            if ((vector || isReturnColorCall({ name, kwargs }, denseArgs.length)) &&
                arraySome(denseArgs, arg => {
                    const argType = ownProp(arg, 'type')
                    return argType === 'Oscillator' || argType === 'Midi' || argType === 'Audio' || trustedRawDslText(arg) !== null
                })) {
                const formattedArgs = []
                for (let i = 0; i < denseArgs.length; i++) appendOwnArrayItem(formattedArgs, formatLetExpr(denseArgs[i], options))
                return `${name}(${joinOwnStrings(formattedArgs, ', ')})`
            }
            const rendered = unparseCall(expr, callHasLetAstExpression(expr, snapped) ? { ...options, letArguments: true } : options)
            const nsObj = ownProp(expr, 'namespace')
            const ns = ownProp(nsObj, 'fromOverride') ? (ownProp(nsObj, 'resolved') || ownProp(nsObj, 'name')) : null
            return ns ? `from(${ns}, ${rendered})` : rendered
        }
        case 'Chain':
            return unparseChain(getSnappedArray(expr, 'chain', snapped), options)
        case 'Func':
            // The parser keeps the arrow-function body as source text.
            return `() => ${ownProp(expr, 'src')}`
        default:
            return formatValue(expr, null, options)
    }
}

/**
 * Write a statement from its parser node. Statements with a part, a use or a
 * maybe are written this way, so the source keeps them and never their
 * expansion.
 * @param {object} node - Parser statement, part declaration or chain element
 * @param {object} options - Unparse options
 * @param {string} indent - Indentation of the statement's first line
 * @returns {string} DSL source
 */
function formatSourceStatement(node, options = {}, indent = '') {
    const inner = indent + '    '
    const leadingList = denseArray(ownProp(node, 'leadingComments'))
    let comments = ''
    for (let i = 0; i < leadingList.length; i++) comments += `${indent}${leadingList[i]}\n`
    // A value is a parser node. An effect or chain passed as a value is
    // written here, as authored; unparseCall() formats compiled values.
    const wrapFrom = (call, text) => {
        const ns = call?.namespace?.fromOverride ? (call.namespace.resolved || call.namespace.name) : null
        return ns ? `from(${ns}, ${text})` : text
    }
    const idPart = el => {
        const id = elementIdValue(el._id)
        if (id !== undefined) return `_id: ${formatStringLiteral(id)}`
        if (el._id !== undefined) return `_id: ${expr(el._id)}`
        return null
    }
    const expr = (value, spec) => {
        if (value?.type === '_RawDsl') return value.text
        const rawDsl = trustedRawDslText(value)
        if (typeof rawDsl === 'string') return rawDsl
        if (value?.type === 'Call' && value.name === 'scene' && !value._varRef) return formatSceneAst(value, indent, ownProp(options, 'searchNamespaces'))
        if (value?.type === 'Call' && !value._varRef) return wrapFrom(value, callText(value))
        if (value?.type === 'Chain' && !value._varRef) {
            const chainEls = denseArray(value.chain)
            const chainParts = []
            for (let i = 0; i < chainEls.length; i++) appendOwnArrayItem(chainParts, element(chainEls[i], indent))
            return joinOwnStrings(chainParts, '.')
        }
        return formatLetExpr(value, options, spec)
    }
    const maybeProbabilityExpr = (maybeNode) => {
        const prob = ownProp(maybeNode, 'probability')
        const fallback = safeMapGet(ownProp(options, 'maybeProbabilities'), maybeNode)
        if (typeof fallback === 'number' && prob?.type === 'Ident'
            && !safeSetHas(ownProp(options, 'visibleLets'), prob.name)) {
            return formatNumber(fallback)
        }
        return expr(prob)
    }
    const callText = (source, lineIndent = indent, edit) => {
        const call = edit?.kwargs ? { ...source, args: edit.args, kwargs: edit.kwargs } : source
        const slots = enumArguments(call, ownProp(options, 'searchNamespaces'))
        const args = denseArray(call.args)
        const entries = []
        const snapped = new WeakMap()
        const add = (value, prefix, before) => {
            const fallback = safeMapGet(edit?.argumentFallbacks, value)
            let text
            if (fallback?.kind === 'vector') {
                text = wrapFrom(value, callText(value, indent, fallback))
            } else if (fallback?.kind === 'oscAst') {
                text = formatOscillatorAst(fallback.ast, options)
            } else if (fallback?.kind === 'midiAst') {
                const visibleLets = ownProp(options, 'visibleLets')
                const hasVisibleLets = isNativeSet(visibleLets)
                const detachedMidi = hasVisibleLets && (
                    value?.type === 'Ident'
                        ? !safeSetHas(visibleLets, value.name)
                        : hasDetachedSceneLet(fallback.ast, visibleLets, snapped)
                )
                text = detachedMidi
                    ? formatStructuredMidi(value?.type === 'Midi' ? value : null, fallback.ast, options, snapped)
                    : expr(value, safeMapGet(slots, value))
            } else if (fallback?.kind === 'audioAst') {
                text = safeSetHas(ownProp(options, 'visibleLets'), value.name)
                    ? expr(value, safeMapGet(slots, value))
                    : formatAudioAst(fallback.ast, options, true)
            } else {
                const detached = fallback !== undefined && !safeSetHas(ownProp(options, 'visibleLets'), value.name)
                let rendered = value
                if (value?.type === 'Audio' && edit?.argumentFallbacks) {
                    for (const field of VALUE_NODE_FIELDS.Audio.keys) {
                        const ref = ownProp(value, field)
                        const resolved = safeMapGet(edit.argumentFallbacks, ref)
                        if (!resolved || safeSetHas(ownProp(options, 'visibleLets'), ref.name)) continue
                        if (rendered === value) rendered = { ...value }
                        rendered[field] = resolved
                    }
                    if (rendered !== value) rendered = { type: '_RawDsl', text: formatAudioAst(rendered, options) }
                }
                if (value?.type === 'Oscillator' && edit?.argumentFallbacks) {
                    for (let i = 0; i < OSCILLATOR_FILTER_FIELDS.length; i++) {
                        const field = OSCILLATOR_FILTER_FIELDS[i]
                        const ref = ownProp(value, field)
                        const resolved = safeMapGet(edit.argumentFallbacks, ref)
                        if (typeof resolved !== 'number' || safeSetHas(ownProp(options, 'visibleLets'), ref.name)) continue
                        if (rendered === value) rendered = { ...value }
                        rendered[field] = { type: 'Number', value: resolved }
                    }
                }
                text = detached ? fallback : expr(rendered, safeMapGet(slots, value))
            }
            appendOwnArrayItem(entries, {
                node: before ? { commentsBefore: [...before, ...commentsBefore(value, snapped)] } : value,
                text: prefix + text
            })
        }
        for (let i = 0; i < args.length; i++) add(args[i], '')
        const kwEntries = ownEntries(ownRecord(call.kwargs))
        for (let i = 0; i < kwEntries.length; i++) {
            const key = kwEntries[i][0]
            let value = kwEntries[i][1]
            // Visibility is known here, after the preceding declarations have been emitted.
            if (key === '_skip' && typeof edit?.skipFallback === 'boolean' && value?.type === 'Ident'
                && !safeSetHas(ownProp(options, 'visibleLets'), value.name)) {
                value = { type: '_RawDsl', text: String(edit.skipFallback), commentsBefore: commentsBefore(value, snapped) }
            }
            add(value, `${key}: `, ownProp(edit?.carriedComments, key))
        }
        const container = edit?.removedComments?.length
            ? { commentsAtEnd: [...edit.removedComments, ...commentsAtEnd(source, snapped)] }
            : source
        if (commentsAtEnd(container, snapped).length || arraySome(entries, entry => commentsBefore(entry.node, snapped).length)) {
            return `${call.name}(\n${blockLines(entries, container, lineIndent + '  ', snapped)}\n${lineIndent})`
        }
        const parts = []
        for (let i = 0; i < entries.length; i++) appendOwnArrayItem(parts, entries[i].text)
        return `${call.name}(${joinOwnStrings(parts, ', ')})`
    }
    const element = (el, lineIndent) => {
        const edit = safeMapGet(ownProp(options, 'sourceCallEdits'), el)
        if (ownProp(edit, 'surfaceNode')) el = edit.surfaceNode
        if (ownProp(edit, 'sceneAst')) {
            const visible = ownProp(options, 'visibleLets')
            const snapped = new WeakMap()
            if (el.name === 'scene' ? hasDetachedSceneLet(edit.sceneAst, visible, snapped) : !safeSetHas(visible, el.name)) {
                return formatSceneAst(edit.sceneAst, lineIndent, ownProp(options, 'searchNamespaces'), new Set(), snapped, visible)
            }
        }
        if (el.type === 'Use') {
            const snapped = new WeakMap()
            if (hasSceneComments(el, new Set(), snapped)) {
                return formatSceneAst(el, lineIndent, ownProp(options, 'searchNamespaces'), new Set(), snapped)
            }
        }
        switch (el.type) {
            case 'Use':
                return callText({ name: 'use', args: [el.target], kwargs: el.kwargs })
            case 'Write':
            case 'Write3D': {
                const is3d = el.type === 'Write3D'
                const name = is3d ? 'write3d' : 'write'
                const first = is3d ? el.tex3d : el.surface
                const second = is3d ? el.geo : undefined
                const target = first?.name ?? first
                const geo = second?.name ?? second
                const id = idPart(el)
                const snapped = new WeakMap()
                if (commentsBefore(first, snapped).length || commentsBefore(second, snapped).length ||
                    commentsBefore(el._id, snapped).length || commentsAtEnd(el, snapped).length) {
                    const entries = [{ node: first, text: target }]
                    if (is3d) appendOwnArrayItem(entries, { node: second, text: geo })
                    if (id) appendOwnArrayItem(entries, { node: el._id, text: id })
                    return `${name}(\n${blockLines(entries, el, lineIndent + '  ', snapped)}\n${lineIndent})`
                }
                return `${name}(${target}${is3d ? `, ${geo}` : ''}${id ? `, ${id}` : ''})`
            }
            case 'Read':
            case 'Read3D':
                if (edit?.readerEntries) el = readerTargets(el, edit.readerEntries, ownProp(options, 'visibleLets'))
                if (edit?.readerSkip !== undefined && el._skip?.type === 'Ident'
                    && !safeSetHas(ownProp(options, 'visibleLets'), el._skip.name)) {
                    el = editedSurfaceNode(el, { _skip: edit.readerSkip })
                }
                return formatSceneAst(el, lineIndent, ownProp(options, 'searchNamespaces'))
            case 'MaybeTail':
                return `maybe(${maybeProbabilityExpr(el)}) {\n${tail(el.body, lineIndent + '    ')}\n${lineIndent}}`
            case 'Subchain': {
                const meta = []
                if (el.name != null) appendOwnArrayItem(meta, `name: ${formatStringLiteral(el.name)}`)
                if (el.id != null) appendOwnArrayItem(meta, `id: ${formatStringLiteral(el.id)}`)
                const bodyIndent = `${lineIndent}    `
                const bodyItems = denseArray(el.body)
                const bodyLines = []
                for (let i = 0; i < bodyItems.length; i++) {
                    const c = bodyItems[i]
                    const leads = denseArray(ownProp(c, 'leadingComments'))
                    let lead = ''
                    for (let j = 0; j < leads.length; j++) lead += `${bodyIndent}${leads[j]}\n`
                    appendOwnArrayItem(bodyLines, `${lead}${bodyIndent}.${element(c, bodyIndent)}`)
                }
                if (Array.isArray(el.body) && Object.hasOwn(el.body, 'trailingComments')) {
                    const trailing = denseArray(el.body.trailingComments)
                    for (let i = 0; i < trailing.length; i++) {
                        appendOwnArrayItem(bodyLines, `${bodyIndent}${trailing[i]}`)
                    }
                }
                return `subchain(${joinOwnStrings(meta, ', ')}) {\n${joinOwnStrings(bodyLines, '\n')}\n${lineIndent}}`
            }
            default: {
                // A scene is written as the scene step is, one argument per
                // line with the comments inside it.
                if (el.name === 'scene') return formatSceneAst(el, lineIndent, ownProp(options, 'searchNamespaces'))
                const alias = edit?.filterAlias
                if (alias && !safeSetHas(ownProp(options, 'visibleLets'), el.name)) {
                    // Let the compiled call formatter recover inherited arguments and apply edits.
                    const program = { searchNamespaces: options.searchNamespaces, plans: [{ chain: [alias.step] }] }
                    const nested = { ...options, omitSearchDirective: true, multilineKwargs: false, keepLetNames: false }
                    const code = unparsePlans(program, { 0: alias.override }, nested, { index: 0, detachedFilter: alias.step })
                    return code.replaceAll('\n', '\n' + lineIndent)
                }
                return wrapFrom(el, callText(el, lineIndent, edit))
            }
        }
    }
    // A chain fragment that continues another chain: one element per line.
    const tail = (els, lineIndent) => {
        const denseEls = denseArray(els)
        const lines = []
        for (let i = 0; i < denseEls.length; i++) {
            const el = denseEls[i]
            const leads = denseArray(ownProp(el, 'leadingComments'))
            let lead = ''
            for (let j = 0; j < leads.length; j++) lead += `${lineIndent}${leads[j]}\n`
            appendOwnArrayItem(lines, el.type === 'MaybeTail'
                ? `${lead}${lineIndent}${element(el, lineIndent)}`
                : `${lead}${lineIndent}.${element(el, lineIndent)}`)
        }
        if (Array.isArray(els) && Object.hasOwn(els, 'trailingComments')) {
            const trailing = denseArray(els.trailingComments)
            for (let i = 0; i < trailing.length; i++) appendOwnArrayItem(lines, `${lineIndent}${trailing[i]}`)
        }
        return joinOwnStrings(lines, '\n')
    }
    const chain = (els) => {
        const denseEls = denseArray(els)
        const head = denseEls[0]
        if (denseEls.length === 1 && head?.type === 'Call' && head.name === 'camera' && !node.write && !node.write3d) {
            const snapped = new WeakMap()
            if (hasSceneComments(head, new Set(), snapped)) {
                return indent + formatSceneAst(head, indent, ownProp(options, 'searchNamespaces'), new Set(), snapped)
            }
        }
        const text = `${indent}${element(head, indent)}`
        if (denseEls.length <= 1) return text
        const rest = []
        for (let i = 1; i < denseEls.length; i++) appendOwnArrayItem(rest, denseEls[i])
        return `${text}\n${tail(rest, indent + '  ')}`
    }
    const block = (body) => {
        const denseBody = denseArray(body)
        const lines = []
        let scoped = options
        for (let i = 0; i < denseBody.length; i++) {
            const statement = denseBody[i]
            appendOwnArrayItem(lines, formatSourceStatement(statement, scoped, inner))
            if (statement.type === 'VarAssign') {
                // Local names become visible after their declaration and stay inside this block.
                if (scoped === options) {
                    const visibleLets = new Set()
                    SET_FOR_EACH.call(options.visibleLets, name => SET_ADD.call(visibleLets, name))
                    const localLets = new Set()
                    if (isNativeSet(options.localLets)) SET_FOR_EACH.call(options.localLets, name => SET_ADD.call(localLets, name))
                    scoped = { ...options, visibleLets, localLets }
                }
                SET_ADD.call(scoped.visibleLets, statement.name)
                SET_ADD.call(scoped.localLets, statement.name)
            }
        }
        if (Array.isArray(body) && Object.hasOwn(body, 'trailingComments')) {
            const trailing = denseArray(body.trailingComments)
            for (let i = 0; i < trailing.length; i++) appendOwnArrayItem(lines, `${inner}${trailing[i]}`)
        }
        return joinOwnStrings(lines, '\n')
    }
    switch (node.type) {
        case 'PartDecl':
            return `${comments}${indent}part ${node.name} {\n${block(node.body)}\n${indent}}`
        case 'MaybeStmt':
            return `${comments}${indent}maybe(${maybeProbabilityExpr(node)}) {\n${block(node.body)}\n${indent}}`
        case 'IfStmt': {
            const condition = arm => {
                const fallback = safeMapGet(ownProp(options, 'sourceCallEdits'), arm)?.condition
                const test = typeof fallback === 'boolean' && !safeSetHas(ownProp(options, 'visibleLets'), arm.condition.name)
                    ? { ...arm.condition, type: 'Boolean', value: fallback } : arm.condition
                return formatLetBinding(test, options, indent, expr)
            }
            let text = `${comments}${indent}if (${condition(node)}) {\n${block(node.then)}\n${indent}}`
            const elifs = denseArray(node.elif)
            for (let i = 0; i < elifs.length; i++) {
                const e = elifs[i]
                text += ` elif (${condition(e)}) {\n${block(e.then)}\n${indent}}`
            }
            if (node.else) text += ` else {\n${block(node.else)}\n${indent}}`
            return text
        }
        case 'VarAssign':
            return `${comments}${indent}let ${node.name} = ${formatLetBinding(node.expr, options, indent, expr)}`
        case 'Break':
            return `${comments}${indent}break`
        case 'Continue':
            return `${comments}${indent}continue`
        case 'Return': {
            if (node.value === undefined) return `${comments}${indent}return`
            const edit = safeMapGet(ownProp(options, 'sourceCallEdits'), node)
            const fallback = edit?.returnValue
            if (fallback && !safeSetHas(ownProp(options, 'visibleLets'), node.value.name)) {
                const fallbackType = ownProp(fallback, 'type')
                if (fallbackType === 'Call' || fallbackType === 'Object') {
                    const value = fallbackType === 'Call' ? visibleReturnCall(fallback, ownProp(options, 'visibleLets'), options) : fallback
                    const text = formatSceneAst(value, null, ownProp(options, 'searchNamespaces'), new Set(), new WeakMap(), ownProp(options, 'visibleLets'))
                    return `${comments}${indent}return ${text}`
                }
                if (fallbackType === 'Audio') return `${comments}${indent}return ${formatAudioAst(fallback, options, true)}`
                if (fallbackType === 'Oscillator') return `${comments}${indent}return ${formatOscillatorAst(fallback, options, true)}`
                if (fallbackType === 'Midi') return `${comments}${indent}return ${formatStructuredMidi(null, fallback, options, new WeakMap())}`
                return `${comments}${indent}return ${formatLetBinding(fallback, options, indent, expr)}`
            }
            const nextValue = edit?.returnObject
                ? returnObjectExpression(node.value, edit.returnObject, ownProp(options, 'visibleLets'), options)
                : returnExpression(node, options)
            const renderedValue = nextValue === node.value ? structuredAutomationReturnExpression(node, options) : nextValue
            return `${comments}${indent}return ${formatLetBinding(renderedValue, options, indent, expr)}`
        }
        case 'ChainTail':
            return `${comments}${tail(node.chain, indent)}`
        default:
            return `${comments}${chain(node.chain)}`
    }
}

const hasStructureCalls = calls => {
    const denseCalls = denseArray(calls)
    for (let i = 0; i < denseCalls.length; i++) {
        const el = denseCalls[i]
        if (el && (el.type === 'Use' || el.type === 'MaybeTail' || (el.type === 'Subchain' && hasStructureCalls(el.body)))) {
            return true
        }
    }
    return false
}
const hasStructure = node => ownProp(node, 'type') === 'MaybeStmt' || hasStructureCalls(ownProp(node, 'chain'))

function formatStructuredMidi(sourceNode, astNode, options, snapped) {
    const visibleLets = ownProp(options, 'visibleLets')
    const hasVisibleLets = isNativeSet(visibleLets)
    const isVisibleVarRef = (node) => {
        const ref = ownProp(node, '_varRef')
        return typeof ref === 'string' && (!hasVisibleLets || safeSetHas(visibleLets, ref)) ? ref : null
    }
    const formatDetachedField = (node, spec) => {
        const ref = isVisibleVarRef(node)
        if (ref !== null) return ref
        const nodeType = ownProp(node, 'type')
        if (nodeType === 'Oscillator') return formatOscillatorAst(node, options, true)
        if (nodeType === 'Audio') return formatAudioAst(node, options, true)
        if (nodeType === 'Midi') return formatStructuredMidi(null, node, options, snapped)
        const plain = typeof ownProp(node, '_varRef') === 'string' ? { ...node, _varRef: undefined } : node
        return formatLetExpr(plain, options, spec, child => formatDetachedField(child))
    }
    const formatFieldValue = (sourceField, resolvedField, spec) => {
        if (sourceField && resolvedField && (!hasVisibleLets || !hasDetachedSceneLet(resolvedField, visibleLets, snapped))) {
            return formatLetExpr(sourceField, options, spec)
        }
        if (sourceField && !resolvedField) return formatLetExpr(sourceField, options, spec)
        return formatDetachedField(resolvedField, spec)
    }
    const numVal = (node) => (ownProp(node, 'type') === 'Number') ? ownProp(node, 'value') : undefined
    const parts = []
    const srcChannel = sourceNode ? ownProp(sourceNode, 'channel') : undefined
    const astChannel = ownProp(astNode, 'channel')
    if (srcChannel || astChannel) {
        appendOwnArrayItem(parts, `channel: ${formatFieldValue(srcChannel, astChannel)}`)
    }
    const srcMode = sourceNode ? ownProp(sourceNode, 'mode') : undefined
    const astMode = ownProp(astNode, 'mode')
    if (srcMode || astMode) {
        const visibleModeRef = (srcMode && ownProp(srcMode, 'type') === 'Ident' && (!hasVisibleLets || safeSetHas(visibleLets, ownProp(srcMode, 'name'))))
            ? ownProp(srcMode, 'name')
            : isVisibleVarRef(astMode)
        if (visibleModeRef !== null) {
            appendOwnArrayItem(parts, `mode: ${visibleModeRef}`)
        } else {
            const mode = ownProp(astMode, 'type') === 'Number'
                ? indexedName(midiModeNames, ownProp(astMode, 'value'), safeSceneToken(ownProp(astMode, 'value')))
                : formatFieldValue(srcMode, astMode, { enum: 'midiMode' })
            if (mode !== 'velocity' && mode !== '4') appendOwnArrayItem(parts, `mode: ${mode}`)
        }
    }
    const pushMidiField = (name, def) => {
        const srcField = sourceNode ? ownProp(sourceNode, name) : undefined
        const astField = ownProp(astNode, name)
        if (!srcField && !astField) return
        const visibleRef = (srcField && ownProp(srcField, 'type') === 'Ident' && (!hasVisibleLets || safeSetHas(visibleLets, ownProp(srcField, 'name'))))
            ? ownProp(srcField, 'name')
            : isVisibleVarRef(astField)
        if (visibleRef !== null) {
            appendOwnArrayItem(parts, `${name}: ${visibleRef}`)
            return
        }
        const checkNode = srcField && astField && (!hasVisibleLets || !hasDetachedSceneLet(astField, visibleLets, snapped))
            ? srcField
            : (astField ?? srcField)
        const v = numVal(checkNode)
        if (v !== undefined && v === def) return
        appendOwnArrayItem(parts, `${name}: ${formatFieldValue(srcField, astField)}`)
    }
    pushMidiField('min', 0)
    pushMidiField('max', 1)
    pushMidiField('sensitivity', 1)
    pushMidiField('cc', undefined)
    pushMidiField('nrpn', undefined)
    const srcZone = sourceNode ? ownProp(sourceNode, 'zone') : undefined
    const astZone = ownProp(astNode, 'zone')
    if (srcZone || astZone) {
        const visibleZoneRef = (srcZone && ownProp(srcZone, 'type') === 'Ident' && (!hasVisibleLets || safeSetHas(visibleLets, ownProp(srcZone, 'name'))))
            ? ownProp(srcZone, 'name')
            : isVisibleVarRef(astZone)
        if (visibleZoneRef !== null) {
            appendOwnArrayItem(parts, `zone: ${visibleZoneRef}`)
        } else {
            const zoneVal = ownProp(astZone, 'value')
            const zoneStr = ownProp(astZone, 'type') === 'Number'
                ? (zoneVal === 0 ? 'lower' : zoneVal === 1 ? 'upper' : formatDetachedField(astZone, { enum: 'midiZone' }))
                : formatFieldValue(srcZone, astZone, { enum: 'midiZone' })
            appendOwnArrayItem(parts, `zone: ${zoneStr}`)
        }
    }
    pushMidiField('members', undefined)
    appendDeviceIdentity(parts, astNode)
    return `midi(${joinOwnStrings(parts, ', ')})`
}

// Keep the source node as the key so an explicit edit takes precedence even
// when a positional argument is promoted to a keyword.
function filterArgumentFallbacks(entries, source, options) {
    const step = entries[0].step
    if (step.builtin || step.letCall || !isRecord(step.args)) return
    const keys = Object.keys(step.args)
    const opArgs = denseArray(ownProp(ops, step.op)?.args)
    const getEffectDef = ownProp(options, 'getEffectDef') || null
    let effectDef = null
    if (getEffectDef && isRecord(step.sourceArgValues)) {
        const namespace = step.namespace?.namespace || step.namespace?.resolved || null
        effectDef = getEffectDef(step.op, namespace)
    }
    const effectGlobals = ownProp(effectDef, 'globals')
    let fallbacks
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const value = ownProp(step.args, key)
        const bound = ownProp(step.sourceArgValues, key) !== undefined
        const control = ownProp(value, 'type')
        if (!bound && control !== 'Oscillator' && control !== 'Audio' && control !== 'Midi') continue
        const arg = ownProp(source.kwargs, key) ?? positionalSourceArg(step, key)
        if (bound && step.from != null && Array.isArray(value) && arg?.type === 'Call'
            && arg.name === `vec${value.length}` && !arg._varRef && !key.startsWith('_')) {
            const parts = denseArray(arg.args)
            if (parts.length !== value.length) continue
            const original = ownProp(step.sourceArgValues, key)
            if (!arrayEvery(entries, e => ownProp(e.step.sourceArgValues, key) === original
                && argValueKey(ownProp(e.step.args, key)) === original)) continue
            let components
            for (let j = 0; j < parts.length; j++) {
                const ref = parts[j]
                if (ref?.type !== 'Ident') continue
                const resolved = ownArrayItem(value, j)
                if (!Number.isFinite(resolved)) continue
                components ??= new Map()
                MAP_SET.call(components, ref, formatNumber(resolved))
            }
            if (components) {
                fallbacks ??= new Map()
                MAP_SET.call(fallbacks, arg, { kind: 'vector', argumentFallbacks: components })
            }
            continue
        }
        if (control === 'Midi' && !key.startsWith('_')) {
            const ast = ownRecord(ownProp(value, '_ast'))
            if (ownProp(ast, 'type') === 'Midi' && (arg?.type === 'Midi' || arg?.type === 'Ident')) {
                const consensus = argValueKey(value)
                if (arrayEvery(entries, entry => argValueKey(ownProp(entry.step.args, key)) === consensus)) {
                    fallbacks ??= new Map()
                    MAP_SET.call(fallbacks, arg, { kind: 'midiAst', ast })
                }
                continue
            }
        }
        if (step.from != null && bound && arg?.type === 'Ident' && control === 'Audio' && !key.startsWith('_')) {
            const ast = ownProp(value, '_ast')
            const original = ownProp(step.sourceArgValues, key)
            if (ownProp(ast, 'type') === 'Audio' && ownProp(ast, '_varRef') === arg.name
                && arrayEvery(entries, entry => argValueKey(ownProp(entry.step.args, key)) === original)) {
                fallbacks ??= new Map()
                MAP_SET.call(fallbacks, arg, { kind: 'audioAst', ast })
            }
            continue
        }
        if (step.from != null && arg?.type === 'Audio' && control === 'Audio') {
            const ast = ownProp(value, '_ast')
            for (const field of VALUE_NODE_FIELDS.Audio.keys) {
                if (field === 'name' || field === 'id') continue
                const ref = ownProp(arg, field)
                const resolved = ownProp(ast, field)
                if (ref?.type !== 'Ident' || ownProp(resolved, '_varRef') !== ref.name) continue
                const original = argValueKey(ownProp(value, field))
                if (!arrayEvery(entries, entry => argValueKey(ownProp(ownProp(entry.step.args, key), field)) === original)) continue
                fallbacks ??= new Map()
                MAP_SET.call(fallbacks, ref, resolved)
            }
            continue
        }
        if (step.from != null && arg?.type === 'Oscillator' && control === 'Oscillator') {
            for (let i = 0; i < OSCILLATOR_FILTER_FIELDS.length; i++) {
                const field = OSCILLATOR_FILTER_FIELDS[i]
                const ref = ownProp(arg, field)
                if (ref?.type !== 'Ident') continue
                const resolved = ownProp(value, field)
                if (!Number.isFinite(resolved)) continue
                if (!arrayEvery(entries, entry => ownProp(ownProp(entry.step.args, key), field) === resolved)) continue
                fallbacks ??= new Map()
                MAP_SET.call(fallbacks, ref, resolved)
            }
            continue
        }
        if (!bound || arg?.type !== 'Ident') continue
        let text
        if (control === 'Oscillator' && step.from != null && !key.startsWith('_')) {
            const ast = ownProp(value, '_ast')
            if (ownProp(ast, 'type') !== 'Oscillator' || ownProp(ast, '_varRef') !== arg.name) continue
            const original = ownProp(step.sourceArgValues, key)
            if (!arrayEvery(entries, e => argValueKey(ownProp(e.step.args, key)) === original)) continue
            text = { kind: 'oscAst', ast }
        } else if (isRecord(value) && value.kind && value.kind !== 'temp' && typeof value.name === 'string') {
            if (!arrayEvery(entries, entry => {
                const target = ownProp(entry.step.args, key)
                return target?.kind === value.kind && target.name === value.name
            })) continue
            text = value.name
        } else {
            if (key.startsWith('_')) continue
            let opArgSpec = null
            for (let j = 0; j < opArgs.length; j++) {
                if (opArgs[j]?.name === key) {
                    opArgSpec = opArgs[j]
                    break
                }
            }
            const spec = ownProp(effectGlobals, key) ?? opArgSpec
            const scalar = ownProp(value, '_varRef') === arg.name && Number.isFinite(ownProp(value, 'value'))
            const vector = Array.isArray(value) && value.length >= 2 && value.length <= 4
                && ((opArgSpec?.type === 'color' && value.length > 2) || opArgSpec?.type === `vec${value.length}`)
            const isEnumSpec = Boolean(spec && (ownProp(spec, 'type') === 'member' || ownProp(spec, 'enum') || ownProp(spec, 'choices')))
            const enumMember = isEnumSpec && (typeof value === 'number' || typeof value === 'string' || ownProp(value, 'type') === 'Member')
            if (!scalar && typeof value !== 'boolean' && !vector && !enumMember) continue
            const original = ownProp(step.sourceArgValues, key)
            if (!arrayEvery(entries, entry => argValueKey(ownProp(entry.step.args, key)) === original)) continue
            // A vector retains the channel count and values that hex would round.
            if (vector && value.length !== 2) {
                text = extendedColorLiteral(ownArrayEntries(value), true)
            } else if (enumMember || (scalar && isEnumSpec)) {
                text = formatValue(scalar ? value.value : value, spec, options)
            } else {
                text = formatValue(scalar ? value.value : value)
            }
            if (text === null || text === undefined) continue
        }
        fallbacks ??= new Map()
        MAP_SET.call(fallbacks, arg, text)
    }
    return fallbacks
}

// In a shared part only a target common to all instances can replace a binding.
function readerTargets(source, entries, visibleLets) {
    const first = entries[0].step
    let node = source
    const resolve = (field, key) => {
        const ref = ownProp(source, field)
        const original = ownProp(first.sourceArgValues, key)
        if (ref?.type !== 'Ident' || original === undefined) return
        const target = ownProp(first.args, key)
        if (safeSetHas(visibleLets, ref.name) && argValueKey(target) === original) return
        const name = target?.name ?? target
        if (typeof name !== 'string' || !arrayEvery(entries, entry => {
            const value = ownProp(entry.step.args, key)
            return (value?.name ?? value) === name
        })) return
        if (node === source) node = { ...source, commentsAtEnd: commentsAtEnd(source) }
        node[field] = { type: 'Ident', name, commentsBefore: commentsBefore(ref) }
    }
    if (source.type === 'Read') resolve('surface', 'tex')
    else {
        resolve('tex3d', 'tex3d')
        resolve('geo', 'geo')
    }
    return node
}

// Keep the authored surface references and their annotations. A host edit
// changes only the requested metadata, never the original part definition.
function editedSurfaceNode(source, override) {
    const hasId = Object.hasOwn(override, '_id')
    const read = source.type === 'Read' || source.type === 'Read3D'
    const skip = read ? ownProp(override, '_skip') : undefined
    if (!hasId && skip === undefined) return null
    const node = { ...source, commentsAtEnd: commentsAtEnd(source) }
    if (skip !== undefined) {
        node.commentsAtEnd = [...commentsBefore(source._skip), ...node.commentsAtEnd]
        if (skip === true) node._skip = true
        else delete node._skip
    }
    if (hasId) {
        const id = override._id
        const before = commentsBefore(source._id)
        if (typeof id === 'string') node._id = { type: 'String', value: id, commentsBefore: before }
        else {
            delete node._id
            node.commentsAtEnd = [...before, ...node.commentsAtEnd]
        }
    }
    return node
}

/**
 * Collect per-Call edits for steps serialized via `formatSourceStatement`
 * (structured chains with `use`/`maybe`, and single-instance `part` bodies).
 * Multi-use part bodies are never mutated from a single step's overrides.
 * Maps parser nodes to edited call arguments or surface nodes without
 * mutating the parser AST.
 */
function buildSourceCallEdits(compiled, overrides, options, stepIndex, snappedPlans = null, planChains = null) {
    const entriesByCall = new Map()
    const recordStep = (step, stepIndex, inStructured) => {
        const boundReader = (step.op === '_read' || step.op === '_read3d') && step.sourceArgValues
        const source = step.sourceCall ?? ((boundReader || Object.hasOwn(overrides, stepIndex)) && isSurfaceStep(step) ? step.source : null)
        if (!source) return
        let list = MAP_GET.call(entriesByCall, source)
        if (!list) {
            list = []
            MAP_SET.call(entriesByCall, source, list)
        }
        appendOwnArrayItem(list, { step, stepIndex, inStructured })
    }
    const rawPlans = snappedPlans ?? ownProp(compiled, 'plans')
    const plans = Array.isArray(rawPlans) ? (snappedPlans ?? ownArrayEntries(rawPlans)) : []
    let visitPlans = plans
    if (planChains) {
        visitPlans = []
        for (let i = 0; i < plans.length; i++) {
            const plan = plans[i]
            appendOwnArrayItem(visitPlans, MAP_HAS.call(planChains, plan) ? { chain: MAP_GET.call(planChains, plan) } : plan)
        }
    }
    const editsByCall = new Map()
    const recordArm = (source, plan) => {
        if (source?.condition?.type !== 'Ident') return
        // A shared part can only use a condition common to all its instances.
        const prior = MAP_GET.call(editsByCall, source)
        const condition = ownProp(plan, 'cond')
        MAP_SET.call(editsByCall, source, { condition: prior && prior.condition !== condition ? undefined : condition })
    }
    const recordCondition = plan => {
        const source = ownProp(plan, 'source')
        if (source?.type !== 'IfStmt') return
        recordArm(source, plan)
        const arms = ownProp(source, 'elif')
        const branches = ownProp(plan, 'elif')
        for (let i = 0, n = safeArrayLength(arms); i < n; i++) {
            recordArm(ownArrayItem(arms, i), ownArrayItem(branches, i))
        }
    }
    const recordReturnBinding = (binding, value, written) => {
        const declaration = ownProp(binding, 'declaration')
        if (declaration) {
            const prior = MAP_GET.call(editsByCall, declaration)
            const key = node => argValueKey(ownProp(node, 'type') === 'Call'
                ? resolvedRetainedSignalCall(node, ownProp(declaration, 'name')) : node)
            const matches = (!written || (ownProp(written, 'type') === 'Ident' && ownProp(written, 'name') === ownProp(declaration, 'name')))
                && ownProp(value, '_varRef') === ownProp(declaration, 'name')
                && (!prior || (prior.value && key(prior.value) === key(value)))
            MAP_SET.call(editsByCall, declaration, { value: matches ? value : undefined, binding })
        }
    }
    const recordAliasReturn = plan => {
        const source = ownProp(plan, 'source')
        recordReturnBinding(ownProp(plan, 'returnBinding'), ownProp(plan, 'value'), source?.value)
        if (source?.value?.type !== 'Ident') return
        const resolved = ownProp(plan, 'value')
        const type = ownProp(resolved, 'type')
        const scalar = type === 'Number' || type === 'Boolean' || type === 'String'
        const automation = type === 'Audio' || type === 'Oscillator' || type === 'Midi'
        // A shared part has only one return expression for all its uses.
        const prior = MAP_GET.call(editsByCall, source)
        if (type === 'Color') {
            const value = ownProp(resolved, 'value')
            const components = returnColorComponents(value)
            if (components) {
                const color = { type, value: components }
                const common = !prior || (prior.returnValue && argValueKey(prior.returnValue) === argValueKey(color))
                MAP_SET.call(editsByCall, source, { returnValue: common ? color : undefined })
                return
            }
        }
        const call = resolvedReturnNumericCall(resolved, true, source.value.name)
        if (call) {
            const common = !prior || (prior.returnValue && argValueKey(prior.returnValue) === argValueKey(call))
            MAP_SET.call(editsByCall, source, { returnValue: common ? call : undefined })
            return
        }
        const literal = resolvedReturnArray(resolved) || resolvedReturnObject(resolved, null)
        if (literal) {
            const common = !prior || (prior.returnValue && argValueKey(prior.returnValue) === argValueKey(literal))
            MAP_SET.call(editsByCall, source, { returnValue: common ? literal : undefined })
            return
        }
        if (scalar) {
            const value = ownProp(resolved, 'value')
            const common = !prior || (prior.returnValue && prior.returnValue.type === type && Object.is(prior.returnValue.value, value))
            MAP_SET.call(editsByCall, source, { returnValue: common ? { type, value } : undefined })
            return
        }
        if (automation) {
            const key = automationReturnKey(resolved, type)
            const common = !prior || (prior.returnValue && prior.returnValue.type === type && prior.returnKey === key)
            MAP_SET.call(editsByCall, source, common ? { returnValue: resolved, returnKey: key } : { returnValue: undefined })
            return
        }
        MAP_SET.call(editsByCall, source, { returnValue: undefined })
    }
    const mergeAutomationReturnControls = (expr, resolved, prior, direct = false) => {
        const exprType = ownProp(expr, 'type')
        if (typeof exprType !== 'string' || !Object.hasOwn(AUTOMATION_NUMERIC_CONTROL_FIELDS, exprType)) return null
        const sameNode = ownProp(resolved, 'type') === exprType
        const fields = AUTOMATION_NUMERIC_CONTROL_FIELDS[exprType]
        const controls = Object.create(null)
        for (let i = 0; i < fields.length; i++) {
            const field = fields[i]
            const srcField = ownProp(expr, field)
            const resField = ownProp(resolved, field)
            const resFieldType = ownProp(resField, 'type')
            const priorVal = prior ? ownProp(prior, field) : undefined
            if (sameNode && ownProp(srcField, 'type') === 'Ident' && ownProp(resField, '_varRef') === ownProp(srcField, 'name')) {
                if (resFieldType === 'Number') {
                    const num = ownProp(resField, 'value')
                    const matches = Number.isFinite(num) && (!prior || Object.is(priorVal, num))
                    controls[field] = matches ? num : undefined
                } else if (isAutomationNodeType(resFieldType)) {
                    const key = automationReturnKey(resField, resFieldType)
                    const matches = key !== null && (!prior || (priorVal && priorVal.kind === 'automation' && priorVal.key === key))
                    controls[field] = matches ? { kind: 'automation', node: resField, key } : undefined
                } else {
                    controls[field] = undefined
                }
            } else if (direct && sameNode && resFieldType === 'Call' && (!prior || Array.isArray(priorVal))) {
                controls[field] = automationMathComponents(exprType, field, srcField, resField, priorVal)
            } else if (sameNode && isAutomationNodeType(resFieldType) && ownProp(srcField, 'type') === resFieldType) {
                const nestedPrior = priorVal && priorVal.kind === 'nested' ? priorVal.controls : undefined
                const nestedControls = (!prior || nestedPrior)
                    ? mergeAutomationReturnControls(srcField, resField, nestedPrior) : null
                controls[field] = nestedControls ? { kind: 'nested', controls: nestedControls } : undefined
            } else {
                controls[field] = undefined
            }
        }
        const enumSpecs = AUTOMATION_ENUM_CONTROL_FIELDS[exprType]
        const enumFields = Object.keys(enumSpecs)
        for (let i = 0; i < enumFields.length; i++) {
            const field = enumFields[i]
            const srcField = ownProp(expr, field)
            const resField = ownProp(resolved, field)
            const candidate = sameNode && ownProp(srcField, 'type') === 'Ident'
                && ownProp(resField, '_varRef') === ownProp(srcField, 'name')
                ? resolvedAutomationEnumValue(resField, enumSpecs[field]) : null
            const priorVal = prior ? ownProp(prior, field) : undefined
            const matches = candidate !== null && (!prior || (priorVal && argValueKey(priorVal) === argValueKey(candidate)))
            controls[field] = matches ? candidate : undefined
        }
        return controls
    }
    const recordAutomationReturnControls = plan => {
        const source = ownProp(plan, 'source')
        const expr = source?.value
        const prior = MAP_GET.call(editsByCall, source)?.returnControls
        const controls = mergeAutomationReturnControls(expr, ownProp(plan, 'value'), prior, true)
        if (!controls) return false
        MAP_SET.call(editsByCall, source, { returnControls: controls })
        return true
    }
    const recordReturn = plan => {
        if (recordAutomationReturnControls(plan)) return
        const source = ownProp(plan, 'source')
        const call = source?.value
        if (call?.type === 'Object') {
            const bindings = ownProp(plan, 'returnPropertyBindings')
            if (bindings) {
                const properties = ownProp(ownProp(plan, 'value'), 'properties')
                for (const [key, binding] of ownEntries(bindings)) {
                    const written = ownProp(call.properties, key)
                    if (written) recordReturnBinding(binding, ownProp(properties, key), written)
                }
            }
            const object = resolvedReturnObject(ownProp(plan, 'value'), null, true)
            const prior = MAP_GET.call(editsByCall, source)
            if (object && prior) {
                // A shared part may agree on only some of its returned properties.
                const propertyKey = prop => {
                    const propType = ownProp(prop, 'type')
                    return isAutomationNodeType(propType) ? automationReturnKey(prop, propType) : argValueKey(prop)
                }
                const retainShared = (current, earlier, direct) => {
                    const keys = Object.keys(current.properties)
                    for (let i = 0; i < keys.length; i++) {
                        const key = keys[i]
                        const previous = ownProp(earlier?.properties, key)
                        const field = current.properties[key]
                        if (direct && isReturnObjectLiteral(field) && isReturnObjectLiteral(previous)) {
                            retainShared(field, previous, false)
                        } else if (direct && isAutomationNodeType(ownProp(field, 'type')) && !ownProp(field, '_varRef')
                            && ownProp(previous, 'type') === ownProp(field, 'type') && !ownProp(previous, '_varRef')) {
                            const fieldType = ownProp(field, 'type')
                            const fields = AUTOMATION_NUMERIC_CONTROL_FIELDS[fieldType]
                            const merged = { ...field }
                            for (let j = 0; j < fields.length; j++) {
                                const control = fields[j]
                                const fVal = ownProp(field, control)
                                const pVal = ownProp(previous, control)
                                const count = safeArrayLength(ownProp(fVal, 'args'))
                                if (isInlineAutomationMath(fieldType, control, fVal, count, SIGNAL_PARAMETERS, MATH_ARITY)
                                    && !ownProp(fVal, '_varRef') && !ownProp(pVal, '_varRef')
                                    && ownProp(pVal, 'type') === 'Call' && pVal.name === fVal.name
                                    && !ownProp(pVal, 'kwargs') && safeArrayLength(ownProp(pVal, 'args')) === count) {
                                    const args = inlineReturnArguments(fVal, null, false)
                                    retainSharedArguments(args, inlineReturnArguments(pVal, null, false))
                                    merged[control] = { ...fVal, args }
                                    continue
                                }
                                if (isInlineAutomationAlias(fieldType, control, fVal)
                                    && ownProp(pVal, 'type') === ownProp(fVal, 'type')
                                    && isInlineAutomationAlias(fieldType, control, pVal)) {
                                    const aliasType = ownProp(fVal, 'type')
                                    if (automationReturnKey(fVal, aliasType) !== automationReturnKey(pVal, aliasType)
                                        || ownProp(fVal, '_varRef') !== ownProp(pVal, '_varRef')) {
                                        merged[control] = undefined
                                    }
                                    continue
                                }
                                const fNum = ownProp(fVal, 'value')
                                const pNum = ownProp(pVal, 'value')
                                if (ownProp(fVal, 'type') !== 'Number' || !Number.isFinite(fNum)
                                    || ownProp(pVal, 'type') !== 'Number' || !Number.isFinite(pNum)
                                    || !Object.is(fNum, pNum)
                                    || ownProp(fVal, '_varRef') !== ownProp(pVal, '_varRef')) {
                                    merged[control] = undefined
                                }
                            }
                            const enumSpecs = AUTOMATION_ENUM_CONTROL_FIELDS[fieldType]
                            const enumFields = Object.keys(enumSpecs)
                            for (let j = 0; j < enumFields.length; j++) {
                                const control = enumFields[j]
                                const fVal = ownProp(field, control)
                                const pVal = ownProp(previous, control)
                                const fEnum = resolvedAutomationEnumValue(fVal, enumSpecs[control])
                                const pEnum = resolvedAutomationEnumValue(pVal, enumSpecs[control])
                                if (!fEnum || !pEnum
                                    || argValueKey(fEnum) !== argValueKey(pEnum)
                                    || ownProp(fVal, '_varRef') !== ownProp(pVal, '_varRef')) {
                                    merged[control] = undefined
                                }
                            }
                            current.properties[key] = merged
                        } else if (direct && ownProp(field, 'type') === 'Call' && !ownProp(field, '_varRef')
                            && ownProp(previous, 'type') === 'Call' && !ownProp(previous, '_varRef')
                            && (ownProp(field, 'name') !== 'colorMix' || field.args[0]?.type === 'Call' || field.args[1]?.type === 'Call'
                                || (typeof ownProp(field.args[2], '_varRef') === 'string' && (field.args[0]?.type === 'Color' || field.args[1]?.type === 'Color'))
                                || (field.args[2]?.type === 'Call' && (ownProp(field.args[2], '_varRef')
                                    || arraySome(field.args[2].args, item => item?.type === 'Call' && ownProp(item, '_varRef')))))
                            && ownProp(field, 'name') === ownProp(previous, 'name')) {
                            const args = denseArray(ownProp(field, 'args'))
                            const prevArgs = denseArray(ownProp(previous, 'args'))
                            if (args.length !== prevArgs.length) {
                                delete current.properties[key]
                            } else if (ownProp(field, 'name') === 'map') {
                                const scalarInput = ownProp(args[0], 'type') === 'Number' && typeof ownProp(args[0], '_varRef') === 'string'
                                    && (prevArgs[0] === null || (ownProp(prevArgs[0], 'type') === 'Number'
                                        && ownProp(prevArgs[0], '_varRef') === ownProp(args[0], '_varRef')))
                                const inlineRange = (cur, prev) => cur?.type === 'Call' && !ownProp(cur, '_varRef')
                                    && prev?.type === 'Call' && !ownProp(prev, '_varRef')
                                const wholeRange = (cur, prev) => cur?.type === 'Call' && typeof ownProp(cur, '_varRef') === 'string'
                                    && (prev === null || (prev?.type === 'Call' && ownProp(prev, '_varRef') === ownProp(cur, '_varRef')))
                                const signalInput = args.length === 3 && args[0]?.type === 'Call' && !ownProp(args[0], '_varRef')
                                    && prevArgs[0]?.type === 'Call' && !ownProp(prevArgs[0], '_varRef')
                                    && args[0].name === prevArgs[0].name
                                    && isNumericReturnSignal(args[0], safeArrayLength(args[0].args), SIGNAL_PARAMETERS, MATH_ARITY)
                                    && safeArrayLength(args[0].args) === safeArrayLength(prevArgs[0].args)
                                const inlineRanges = args.length === 3
                                    && ((ownProp(args[0], 'type') === 'Number'
                                            && (ownProp(args[0], '_varRef')
                                                ? prevArgs[0] === null || ownProp(prevArgs[0], 'type') === 'Number'
                                                : ownProp(prevArgs[0], 'type') === 'Number' && !ownProp(prevArgs[0], '_varRef')
                                                    && Object.is(ownProp(args[0], 'value'), ownProp(prevArgs[0], 'value'))))
                                        || signalInput || wholeRange(args[0], prevArgs[0]))
                                    && inlineRange(args[1], prevArgs[1]) && inlineRange(args[2], prevArgs[2])
                                const literalSharedInput = args[0]?.type === 'Number' && !ownProp(args[0], '_varRef')
                                    && prevArgs[0]?.type === 'Number' && !ownProp(prevArgs[0], '_varRef')
                                    && Object.is(args[0].value, prevArgs[0].value)
                                const opposite = ownProp(args[1], '_varRef') ? args[2] : ownProp(args[2], '_varRef') ? args[1] : null
                                const signalAlias = wholeRange(args[0], prevArgs[0])
                                const mixedRanges = args.length === 3
                                    && (((literalSharedInput || scalarInput || signalInput || signalAlias)
                                            && wholeRange(args[1], prevArgs[1]) && wholeRange(args[2], prevArgs[2]))
                                        || (literalSharedInput && opposite?.type === 'Call' && !ownProp(opposite, '_varRef')
                                            && arraySome(opposite.args, component => ownProp(component, '_varRef')
                                                || (component?.type === 'Call' && arraySome(component.args, arg => ownProp(arg, '_varRef')))))
                                        || ((scalarInput || signalInput || signalAlias)
                                            && ((wholeRange(args[1], prevArgs[1]) && inlineRange(args[2], prevArgs[2]))
                                                || (inlineRange(args[1], prevArgs[1]) && wholeRange(args[2], prevArgs[2])))))
                                if (!inlineRanges && !mixedRanges && (args.length !== 3 || !args[1] || !prevArgs[1] || !args[2] || !prevArgs[2]
                                    || argValueKey(args[1]) !== argValueKey(prevArgs[1])
                                    || argValueKey(args[2]) !== argValueKey(prevArgs[2]))) {
                                    delete current.properties[key]
                                } else {
                                    retainSharedArguments(args, prevArgs)
                                    current.properties[key] = { ...field, args }
                                }
                            } else {
                                retainSharedArguments(args, prevArgs)
                                current.properties[key] = { ...field, args }
                            }
                        } else if (!previous || propertyKey(previous) !== propertyKey(field)) {
                            delete current.properties[key]
                        }
                    }
                }
                retainShared(object, prior.returnObject, true)
            }
            MAP_SET.call(editsByCall, source, { returnObject: object })
            return
        }
        if (call?.type !== 'Call') return recordAliasReturn(plan)
        if (call.name === 'colorMix') {
            const existing = MAP_GET.call(editsByCall, source)
            const returnColorMixOperands = colorMixReturnOperands(call, ownProp(plan, 'value'), existing?.returnColorMixOperands)
            const returnKeywords = call.kwargs
                ? numericReturnKeywords(call, ownProp(plan, 'value'), existing?.returnKeywords) : null
            const next = { ...existing }
            if (returnColorMixOperands) next.returnColorMixOperands = returnColorMixOperands
            if (returnKeywords) next.returnKeywords = returnKeywords
            if (returnColorMixOperands || returnKeywords) MAP_SET.call(editsByCall, source, next)
            return
        }
        const count = safeArrayLength(call.args)
        const mapInput = isReturnMapInput(call, count, SIGNAL_PARAMETERS.map)
        if (call.kwargs && !mapInput) {
            const existing = MAP_GET.call(editsByCall, source)
            const returnKeywords = numericReturnKeywords(call, ownProp(plan, 'value'), existing?.returnKeywords)
            const returnComponents = isMixedReturnHslCall(call, count, SIGNAL_PARAMETERS.hsl)
                ? numericReturnComponents(call, ownProp(plan, 'value'), count, existing?.returnComponents, true) : null
            const next = { ...existing }
            if (returnKeywords) next.returnKeywords = returnKeywords
            if (returnComponents) next.returnComponents = returnComponents
            if (returnKeywords || returnComponents) MAP_SET.call(editsByCall, source, next)
            return
        }
        if (!mapInput && !isReturnVectorCall(call, count) && !isReturnColorCall(call, count)
            && !isNumericReturnSignal(call, count, SIGNAL_PARAMETERS, MATH_ARITY)) return
        const prior = MAP_GET.call(editsByCall, source)?.returnComponents
        const components = numericReturnComponents(call, ownProp(plan, 'value'), count, prior, !!call.kwargs)
        MAP_SET.call(editsByCall, source, { returnComponents: components })
    }
    for (let i = 0; i < plans.length; i++) {
        const skipped = ownProp(plans[i], 'skippedAliases')
        if (!Array.isArray(skipped)) continue
        const aliases = ownArrayEntries(skipped)
        for (let j = 0; j < aliases.length; j++) {
            const entry = aliases[j]
            if (!isRecord(entry)) continue
            const entryType = ownProp(entry, 'type')
            if (entryType === 'Return') recordReturn(entry)
            else if (entryType === 'Branch') recordCondition(entry)
            else recordStep(entry, null, true)
        }
    }
    visitPlanSteps(visitPlans, null, (step, topIndex) => {
        const plan = plans[topIndex]
        const hasChain = planChains ? MAP_HAS.call(planChains, plan) : Array.isArray(ownProp(plan, 'chain'))
        recordStep(step, stepIndex++, (!hasChain && !step.builtin) || hasStructure(ownProp(plan, 'source')))
    }, new Set(), recordCondition, recordReturn)

    const getEffectDef = ownProp(options, 'getEffectDef') || null
    const normalizeSurface = v => (isRecord(v) && v.kind && v.kind !== 'temp') ? v.name : v

    MAP_FOR_EACH.call(entriesByCall, (entries, sourceCall) => {
        if (entries[0].step.scene) {
            // The same source alias may be used in several part instances.
            const sceneAst = ownProp(entries[0].step.args, '_ast')
            if (sceneAst && (entries.length === 1 || arrayEvery(entries, e =>
                e.step.scene && argValueKey(ownProp(e.step.args, '_ast')) === argValueKey(sceneAst)))) {
                MAP_SET.call(editsByCall, sourceCall, { sceneAst })
            }
            return
        }
        // A shared part may use the common resolved flag, never an override
        // from just one of its instances.
        const readerEntries = sourceCall.type === 'Read' || sourceCall.type === 'Read3D' ? entries : undefined
        const flag = readerEntries ? sourceCall._skip : ownProp(sourceCall.kwargs, '_skip')
        let readerSkip
        let skipFallback
        if (flag?.type === 'Ident' && (readerEntries || !entries[0].step.letCall)) {
            const value = ownProp(entries[0].step.args, '_skip') === true
            if (arrayEvery(entries, e => (ownProp(e.step.args, '_skip') === true) === value)) {
                if (readerEntries) readerSkip = value
                else skipFallback = value
            }
        }
        const argumentFallbacks = filterArgumentFallbacks(entries, sourceCall, options)
        const first = entries[0].step
        const filterAlias = first.letCall && first.letCall === sourceCall.name && first.from != null
            && arrayEvery(entries, e => e.step.op === first.op && e.step.letCallOp === first.op
                && (e.step === first || argValueKey(e.step.args) === argValueKey(first.args)))
            ? { step: first } : undefined
        if (readerEntries) MAP_SET.call(editsByCall, sourceCall, { readerSkip, readerEntries })
        else if (skipFallback !== undefined || argumentFallbacks || filterAlias) {
            MAP_SET.call(editsByCall, sourceCall, { skipFallback, argumentFallbacks, filterAlias })
        }
        if (entries.length !== 1 || entries[0].stepIndex === null) return
        const { step, stepIndex: idx, inStructured } = entries[0]
        const part = owningPart(compiled, sourceCall)
        if (!inStructured && !part) return
        if (part && partInstanceCount(compiled, part.name) > 1) return

        if (isSurfaceStep(step)) {
            // The enclosing program already emitted this part before its branch.
            if (safeMapGet(ownProp(options, 'sourceCallEdits'), sourceCall)?.surfaceNode) return
            const override = snapshotStepOverride(ownProp(overrides, idx))
            const surfaceNode = override && editedSurfaceNode(sourceCall, override)
            if (surfaceNode) MAP_SET.call(editsByCall, sourceCall, { surfaceNode, readerSkip, readerEntries })
            return
        }

        let effectDef = null
        if (getEffectDef) {
            const namespace = step.namespace?.namespace || step.namespace?.resolved || null
            effectDef = getEffectDef(step.op, namespace)
        }
        const specs = effectDef?.globals || {}
        const opSpec = ownProp(ops, step.op)
        const schemaSpecs = Object.create(null)
        if (!effectDef && opSpec?.args) {
            const opArgs = denseArray(opSpec.args)
            for (let i = 0; i < opArgs.length; i++) {
                const arg = opArgs[i]
                if (arg?.name && ownProp(specs, arg.name) === undefined) schemaSpecs[arg.name] = arg
            }
        }

        const stepOverrides = ownProp(overrides, idx) || {}
        if (filterAlias) filterAlias.override = stepOverrides
        const changed = new Map()
        const boundVec4 = key => {
            if (step.letCall || (ownProp(schemaSpecs, key) ?? ownProp(specs, key))?.type !== 'vec4') return false
            const arg = ownProp(sourceCall.kwargs, key) ?? positionalSourceArg(step, key)
            return arg?.type === 'Ident' || safeMapGet(argumentFallbacks, arg)?.kind === 'vector'
        }

        // In-place host edits/deletions on let-call steps (e.g. deleting _skip).
        if (step.letCall && isRecord(step.letCallArgs)) {
            const letKeys = Object.keys(step.letCallArgs)
            for (let i = 0; i < letKeys.length; i++) {
                const key = letKeys[i]
                const compiledKey = step.letCallArgs[key]
                if (!isRecord(step.args) || !Object.hasOwn(step.args, key)) {
                    if (key === '_skip') {
                        if (step.letSkips) MAP_SET.call(changed, '_skip', false)
                    } else {
                        const defSpec = ownProp(specs, key) ?? ownProp(schemaSpecs, key)
                        if (defSpec?.default !== undefined) MAP_SET.call(changed, key, defSpec.default)
                    }
                } else if (argValueKey(step.args[key]) !== compiledKey) {
                    MAP_SET.call(changed, key, normalizeSurface(step.args[key]))
                }
            }
        }

        if (isRecord(stepOverrides)) {
            const overrideKeys = Object.keys(stepOverrides)
            for (let i = 0; i < overrideKeys.length; i++) {
                const key = overrideKeys[i]
                const rawOverride = stepOverrides[key]
                if (key === 'from' || key === 'temp') continue
                if (key.startsWith('_') && key !== '_skip' && key !== '_id') continue
                if (key === 'volumeSize' && specs.volumeSize?.ui?.control === false) continue
                if (key === 'stateSize' && specs.stateSize?.ui?.control === false) continue
                if (!key.startsWith('_') && effectDef && ownProp(specs, key) === undefined) continue
                const stepArg = ownProp(step.args, key)
                if (stepArg?.kind === 'temp') continue

                const compiledVal = normalizeSurface(stepArg)
                const nextVal = normalizeSurface(rawOverride)

                if (key === '_skip') {
                    const compiledSkip = compiledVal === true
                    const nextSkip = nextVal === true
                    if (compiledSkip === nextSkip) continue
                    MAP_SET.call(changed, '_skip', nextSkip)
                    continue
                }

                if (isRecord(nextVal) && nextVal._varRef) {
                    if (compiledVal?._varRef === nextVal._varRef) continue
                    const sourceKwarg = ownProp(sourceCall.kwargs, key)
                    if (sourceKwarg?.type === 'Ident' && sourceKwarg.name === nextVal._varRef) continue
                }

                // A host echo carries the resolved number, while the source keeps its let.
                if (!step.letCall && typeof nextVal === 'number' && ownProp(compiledVal, '_varRef')
                    && ownProp(compiledVal, 'value') === nextVal) continue
                if (boundVec4(key)) {
                    if (argValueKey(nextVal) === argValueKey(compiledVal)) continue
                } else if (formatValue(nextVal) === formatValue(compiledVal)) continue
                MAP_SET.call(changed, key, nextVal)
            }
        }

        const pinnedSeeds = denseArray(step.pinnedSeeds)
        for (let i = 0; i < pinnedSeeds.length; i++) {
            const key = pinnedSeeds[i]
            if (!MAP_HAS.call(changed, key) && ownProp(sourceCall.kwargs, key) === undefined && ownProp(step.args, key) !== undefined) {
                MAP_SET.call(changed, key, step.args[key])
            }
        }

        if (changed.size === 0) return

        let nextArgs = denseArray(ownProp(sourceCall, 'args'))
        let nextKwargs = Object.assign(Object.create(null), sourceCall.kwargs)
        let promoted

        // If an edited key was bound by a positional argument, promote existing
        // positional arguments to named kwargs so we never emit duplicate bindings.
        if (nextArgs.length > 0) {
            const positionalMap = step.sourcePositionalParams
            let collidesPositional = false
            if (positionalMap) {
                MAP_FOR_EACH.call(positionalMap, (names) => {
                    if (collidesPositional) return
                    const denseNames = denseArray(names)
                    for (let i = 0; i < denseNames.length; i++) {
                        if (MAP_HAS.call(changed, denseNames[i])) {
                            collidesPositional = true
                            break
                        }
                    }
                })
            } else if (opSpec?.args) {
                const opArgs = denseArray(opSpec.args)
                const positionalNames = []
                const lim = Math.min(opArgs.length, nextArgs.length)
                for (let i = 0; i < lim; i++) appendOwnArrayItem(positionalNames, opArgs[i]?.name)
                MAP_FOR_EACH.call(changed, (_v, k) => {
                    if (arrayIncludes(positionalNames, k)) collidesPositional = true
                })
            }
            if (collidesPositional) {
                promoted = Object.create(null)
                for (let i = 0; i < nextArgs.length; i++) {
                    const bound = safeMapGet(positionalMap, i)
                    const name = bound ? null : ownArrayItem(opSpec?.args, i)?.name
                    const names = denseArray(bound || (name ? [name] : []))
                    if (names.length === 1) {
                        const paramName = names[0]
                        if (paramName && !Object.hasOwn(nextKwargs, paramName)) {
                            nextKwargs[paramName] = nextArgs[i]
                            promoted[paramName] = true
                        }
                    } else if (names.length > 1) {
                        for (let n = 0; n < names.length; n++) {
                            const paramName = names[n]
                            const paramVal = ownProp(step.args, paramName)
                            if (!Object.hasOwn(nextKwargs, paramName) && !MAP_HAS.call(changed, paramName) && paramVal !== undefined) {
                                const spec = formatSpecFor(specs, schemaSpecs, paramName, ownProp(step.rawKwargs, paramName))
                                nextKwargs[paramName] = { type: '_RawDsl', text: formatValue(paramVal, spec, options, ownProp(step.argSources, paramName)) }
                                promoted[paramName] = true
                            }
                        }
                    }
                }
                nextArgs = []
            }
        }

        // Read annotations after positional promotion, before replacing a value.
        let omitted
        const replace = (key, text) => {
            const before = commentsBefore(nextKwargs[key])
            if (text === undefined) {
                if (before.length) {
                    omitted ??= Object.create(null)
                    omitted[key] = before
                } else {
                    delete nextKwargs[key]
                    if (promoted) delete promoted[key]
                }
            } else {
                nextKwargs[key] = { type: '_RawDsl', text, commentsBefore: before }
            }
        }
        MAP_FOR_EACH.call(changed, (val, key) => {
            if (key === '_skip') {
                replace(key, val === true ? 'true' : step.letSkips ? 'false' : undefined)
                return
            }
            if (key === '_id') {
                replace(key, val == null ? undefined : formatStringLiteral(safeSceneToken(val)))
                return
            }

            const spec = formatSpecFor(specs, schemaSpecs, key, ownProp(step.rawKwargs, key))
            const defaultSpec = spec || ownProp(schemaSpecs, key) || null
            const vector = boundVec4(key)
            const sourceForm = vector ? 'colorVector' : ownProp(step.argSources, key)
            const formatted = formatValue(val, spec, options, sourceForm)
            const keepExplicit = step.letCall ||
                arrayIncludes(step.authoredSeeds, key) ||
                arrayIncludes(step.pinnedSeeds, key) ||
                ownProp(step.inheritedSeeds, key)

            if (defaultSpec && defaultSpec.default !== undefined && !keepExplicit) {
                const formattedDefault = formatValue(defaultSpec.default, spec, options, vector ? sourceForm : undefined)
                if (formatted === formattedDefault && !keepSurfaceNone(step, key, defaultSpec, formatted, effectDef)) {
                    replace(key, undefined)
                    return
                }
            }
            replace(key, formatted)
        })

        // Walk the authored keywords in order, independent of the host's edit order.
        // Promoted positionals precede the keywords that followed them in source.
        if (omitted && promoted) nextKwargs = Object.assign(promoted, nextKwargs)
        const carriedComments = omitted && Object.create(null)
        let removedComments = []
        const keys = omitted ? Object.keys(nextKwargs) : []
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            if (omitted[key]) {
                const before = omitted[key]
                for (let j = 0; j < before.length; j++) appendOwnArrayItem(removedComments, before[j])
                delete nextKwargs[key]
            } else if (removedComments.length) {
                carriedComments[key] = removedComments
                removedComments = []
            }
        }
        MAP_SET.call(editsByCall, sourceCall, { args: nextArgs, kwargs: nextKwargs, carriedComments, removedComments, skipFallback, argumentFallbacks, filterAlias })
    })

    return editsByCall
}

/**
 * Unparse a compiled control-flow plan (Branch, Break, Continue or Return),
 * or a `let` (VarAssign) inside a block body.
 * Conditions and return values come from the parser statement that the
 * validator keeps as `plan.source`. Block bodies are unparsed as programs.
 * Their lines are not indented, so string literals in them keep their content.
 * @param {object} plan - Compiled plan without a chain
 * @param {string[]} searchNamespaces - Program search order
 * @param {object} options - Unparse options
 * @returns {string|null} DSL source, or null for an unknown plan type
 */
function unparseControlFlow(plan, searchNamespaces, options, overrides, cursor, topLevel) {
    const source = plan.source
    // `body` is the parser block, which keeps the comments before its '}'
    const block = (plans, body) => {
        const text = unparsePlans({ searchNamespaces, plans, trailingComments: body?.trailingComments }, overrides,
            { ...options, omitSearchDirective: true }, cursor, topLevel)
        return text ? `${text}\n` : ''
    }
    let text
    if (plan.type === 'Branch') {
        const condition = (node, value) => {
            if (topLevel && node?.type === 'Ident' && typeof value === 'boolean'
                && !safeSetHas(ownProp(options, 'visibleLets'), node.name)) {
                return formatValue(value, null, options)
            }
            return node ? formatLetBinding(node, options) : formatValue(value, null, options)
        }
        text = `if (${condition(source?.condition, plan.cond)}) {\n${block(plan.then || [], source?.then)}}`
        const elif = denseArray(ownProp(plan, 'elif'))
        for (let index = 0; index < elif.length; index++) {
            const elifSource = ownArrayItem(source?.elif, index)
            const elifCondition = condition(elifSource?.condition, elif[index].cond)
            text += ` elif (${elifCondition}) {\n${block(elif[index].then || [], elifSource?.then)}}`
        }
        if (source ? source.else : safeArrayLength(plan.else) > 0) {
            text += ` else {\n${block(plan.else || [], source?.else)}}`
        }
    } else if (plan.type === 'Break') {
        text = 'break'
    } else if (plan.type === 'Continue') {
        text = 'continue'
    } else if (plan.type === 'Return') {
        const resolved = ownProp(plan, 'value')
        let value = returnExpression(source ?? plan, options, resolved)
        const resolvedType = ownProp(resolved, 'type')
        const isResolvedScalar = resolvedType === 'Number' || resolvedType === 'Boolean' || resolvedType === 'String'
        const isResolvedAutomation = resolvedType === 'Audio' || resolvedType === 'Oscillator' || resolvedType === 'Midi'
        const visibleLets = ownProp(options, 'visibleLets')
        const detachedRef = isNativeSet(visibleLets) && (
            (source && value?.type === 'Ident' && !safeSetHas(visibleLets, value.name))
            || (!source && isRecord(value) && typeof ownProp(value, '_varRef') === 'string' && !safeSetHas(visibleLets, ownProp(value, '_varRef')))
        )
        const ref = source ? (value?.type === 'Ident' ? value.name : null) : ownProp(resolved, '_varRef')
        const call = typeof ref === 'string' && !safeSetHas(visibleLets, ref) && resolvedReturnNumericCall(resolved, true, ref)
        if (detachedRef && (isResolvedScalar || resolvedType === 'Color')) {
            value = { type: resolvedType, value: ownProp(resolved, 'value') }
            text = `return ${formatLetBinding(value, options)}`
        } else if (detachedRef && resolvedType === 'Object') {
            text = `return ${formatLetBinding(resolvedReturnObject(resolved, visibleLets) ?? value, options)}`
        } else if (resolvedType === 'Object' && value?.type === 'Object' && !ref && isNativeSet(visibleLets)) {
            text = `return ${formatLetBinding(returnObjectExpression(value, resolved, visibleLets, options, true, Boolean(source)), options)}`
        } else if (detachedRef && resolvedType === 'ArrayLiteral') {
            text = `return ${formatLetBinding(resolvedReturnArray(resolved, visibleLets) ?? value, options)}`
        } else if (detachedRef && isResolvedAutomation) {
            text = `return ${formatResolvedAutomation(resolved, options)}`
        } else if (call) {
            text = `return ${formatSceneAst(visibleReturnCall(call, visibleLets, options), null, searchNamespaces, new Set(), new WeakMap(), visibleLets)}`
        } else {
            if (!detachedRef && isResolvedAutomation && value) {
                value = directAutomationReturnExpression(value, resolved, visibleLets, Boolean(source), options, undefined, true, true)
            }
            text = value ? `return ${formatLetBinding(value, options)}` : 'return'
        }
    } else if (plan.type === 'VarAssign') {
        // A `let` inside a block body
        text = `let ${plan.name} = ${formatLetBinding(plan.expr, options)}`
    } else {
        return null
    }
    // A block-level VarAssign is the parser node itself
    const leading = denseArray(ownProp(source || plan, 'leadingComments'))
    const out = []
    for (let i = 0; i < leading.length; i++) appendOwnArrayItem(out, leading[i])
    appendOwnArrayItem(out, text)
    return joinOwnStrings(out, '\n')
}

/**
 * Unparse an entire program
 * @param {object} compiled - Compiled result from compile()
 * @param {object} overrides - Map of stepIndex -> parameter overrides
 * @param {object} options - Unparse options
 *   - customFormatter: function(value, spec) => string|null
 *   - getEffectDef: function(effectName, namespace) => effectDef|null
 * @returns {string} Complete DSL source
 */
export function unparse(compiled, overrides = {}, options = {}) {
    return unparsePlans(compiled, overrides, options, { index: 0 }, true)
}

const SPECIAL_OVERRIDE_KEYS = ['_skip', '_id']
const DIRECTIVE_KEYWORDS = ['shaders', 'migration', 'gamut', 'seed']

function snapshotStepOverride(raw) {
    if (!raw || typeof raw !== 'object' || ArrayBuffer.isView(raw)) return null
    const snap = Object.create(null)
    const keys = Object.keys(raw)
    for (let i = 0; i < keys.length; i++) snap[keys[i]] = raw[keys[i]]
    for (let i = 0; i < SPECIAL_OVERRIDE_KEYS.length; i++) {
        const special = SPECIAL_OVERRIDE_KEYS[i]
        if (!(special in snap) && Object.hasOwn(raw, special)) snap[special] = raw[special]
    }
    return snap
}

// Collect resolved probabilities for MaybeStmt and MaybeTail nodes across
// plans; a shared part that evaluates to different probabilities keeps no
// single fallback constant.
function buildMaybeProbabilities(plans, inherited) {
    const conflict = Symbol('conflict')
    const map = new Map()
    if (isNativeMap(inherited)) {
        MAP_FOR_EACH.call(inherited, (val, key) => MAP_SET.call(map, key, val))
    }
    for (let i = 0; i < plans.length; i++) {
        const entries = ownProp(plans[i], 'maybeProbabilities')
        if (!Array.isArray(entries)) continue
        for (let j = 0; j < entries.length; j++) {
            const pair = ownArrayItem(entries, j)
            if (!Array.isArray(pair)) continue
            const node = ownArrayItem(pair, 0)
            const value = ownArrayItem(pair, 1)
            if (!isRecord(node) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) continue
            const normalized = Object.is(value, -0) ? 0 : value
            if (!MAP_HAS.call(map, node)) {
                MAP_SET.call(map, node, normalized)
            } else if (MAP_GET.call(map, node) !== normalized) {
                MAP_SET.call(map, node, conflict)
            }
        }
    }
    if (map.size === 0) return null
    const resolved = new Map()
    MAP_FOR_EACH.call(map, (val, key) => {
        if (val !== conflict) MAP_SET.call(resolved, key, val)
    })
    return resolved.size > 0 ? resolved : null
}

// Branch arms share one step sequence. Standalone and inline programs start at zero.
function unparsePlans(compiled, overrides, options, cursor, topLevel = false) {
    if (!isRecord(compiled)) return ''
    const safeOverrides = isRecord(overrides) ? overrides : {}
    const rawOptions = isRecord(options) ? options : {}
    overrides = safeOverrides
    // Ensure enum definitions are available for formatting
    const visibleLets = new Set()
    const rawVisibleLets = ownProp(rawOptions, 'visibleLets')
    if (isNativeSet(rawVisibleLets)) {
        SET_FOR_EACH.call(rawVisibleLets, (name) => SET_ADD.call(visibleLets, name))
    } else if (Array.isArray(rawVisibleLets)) {
        const vList = denseArray(rawVisibleLets)
        for (let i = 0; i < vList.length; i++) SET_ADD.call(visibleLets, vList[i])
    } else if (rawVisibleLets != null) {
        throw new TypeError('visibleLets must be an array or a Set')
    }
    // In a program that draws, an element from a let draws under the let's
    // key, so a save writes each use of a let by name: written inline, it
    // would draw as an element of the body.
    const localLets = new Set()
    const rawLocalLets = ownProp(rawOptions, 'localLets')
    if (isNativeSet(rawLocalLets)) {
        SET_FOR_EACH.call(rawLocalLets, (name) => SET_ADD.call(localLets, name))
    }
    const keepLetNames = ownProp(rawOptions, 'keepLetNames') ?? programDraws(compiled)
    const rawSearchNamespaces = ownProp(compiled, 'searchNamespaces')
    const searchNamespaces = Array.isArray(rawSearchNamespaces) ? denseArray(rawSearchNamespaces) : []
    options = { ...rawOptions, enums: ownProp(rawOptions, 'enums') || stdEnums, visibleLets, localLets, keepLetNames, searchNamespaces }
    const rawPlans = ownProp(compiled, 'plans')
    const plans = Array.isArray(rawPlans) ? ownArrayEntries(rawPlans) : []
    const planChains = new Map()
    for (let i = 0; i < plans.length; i++) {
        const plan = plans[i]
        if (isRecord(plan) && !MAP_HAS.call(planChains, plan)) {
            const rawChain = ownProp(plan, 'chain')
            if (Array.isArray(rawChain)) MAP_SET.call(planChains, plan, ownArrayEntries(rawChain))
        }
    }
    const sourceCallEdits = buildSourceCallEdits(compiled, overrides, options, cursor.index, plans, planChains)
    if (sourceCallEdits.size > 0) {
        options = { ...options, sourceCallEdits }
    }
    const maybeProbabilities = buildMaybeProbabilities(plans, ownProp(options, 'maybeProbabilities'))
    if (maybeProbabilities) {
        options = { ...options, maybeProbabilities }
    }
    const lines = []
    const getEffectDef = ownProp(options, 'getEffectDef') || null

    // Each directive is written after the comments that were written before
    // it, so a program's header comments stay above its `search`.
    const directiveComments = ownProp(compiled, 'directiveComments')
    const directive = (keyword, text) => {
        const comments = denseArray(ownProp(directiveComments, keyword))
        for (let i = 0; i < comments.length; i++) appendOwnArrayItem(lines, comments[i])
        appendOwnArrayItem(lines, text)
    }

    if (searchNamespaces.length > 0 && !ownProp(options, 'omitSearchDirective')) {
        directive('search', `search ${joinOwnStrings(searchNamespaces, ', ')}`)
    }
    // Keep the shader pragma after search and the seed last, even in nested programs.
    for (let i = 0; i < DIRECTIVE_KEYWORDS.length; i++) {
        const keyword = DIRECTIVE_KEYWORDS[i]
        const value = ownProp(compiled, keyword)
        if (value !== undefined) directive(keyword, `${keyword} ${value}`)
    }
    if (lines.length > 0) appendOwnArrayItem(lines, '')

    // Keep statement order: each let is written before the first remaining
    // plan that followed it in the source. A let's `planIndex` points into
    // `compiled.planOrder`, the plans in source order. Without them, every
    // let comes before the plans.
    const rawPlanOrder = ownProp(compiled, 'planOrder')
    const planOrder = Array.isArray(rawPlanOrder) ? ownArrayEntries(rawPlanOrder) : plans
    const rawVars = ownProp(compiled, 'vars')
    const vars = Array.isArray(rawVars) ? ownArrayEntries(rawVars) : []
    const rawParts = ownProp(compiled, 'parts')
    const parts = Array.isArray(rawParts) ? ownArrayEntries(rawParts) : []
    const remaining = new Set()
    for (let i = 0; i < plans.length; i++) SET_ADD.call(remaining, plans[i])
    const varsBefore = new Map()
    const rawDeclarations = []
    for (let i = 0; i < vars.length; i++) {
        if (isRecord(vars[i])) appendOwnArrayItem(rawDeclarations, vars[i])
    }
    for (let i = 0; i < parts.length; i++) {
        if (isRecord(parts[i])) appendOwnArrayItem(rawDeclarations, parts[i])
    }
    const declarations = sortOwnArray(rawDeclarations, (a, b) => (a.planIndex ?? 0) - (b.planIndex ?? 0))
    const placeAt = (planIndex) => {
        if (plans.length === 0) return 0
        for (let k = planIndex ?? 0; k < planOrder.length; k++) {
            if (SET_HAS.call(remaining, planOrder[k])) return arrayIndexOf(plans, planOrder[k])
        }
        return plans.length
    }
    for (let i = 0; i < declarations.length; i++) {
        const v = declarations[i]
        const at = placeAt(v.planIndex)
        let group = MAP_GET.call(varsBefore, at)
        if (!group) {
            group = []
            MAP_SET.call(varsBefore, at, group)
        }
        appendOwnArrayItem(group, v)
    }

    // The program's camera statement, written as authored
    // where it was written: before the plan that followed it, and among that
    // plan's lets and parts, before the first one written after it.
    const cameraStatement = ownProp(compiled, 'cameraStatement')
    const cameraAt = cameraStatement ? placeAt(cameraStatement.planIndex) : null
    const writtenAfterCamera = (v) => v.type === 'PartDecl'
        ? arrayIndexOf(parts, v) >= (cameraStatement.partsBefore ?? 0)
        : arrayIndexOf(vars, v) >= (cameraStatement.varsBefore ?? 0)

    const letBindings = new Map()
    const visibleDeclarations = new Map()
    const emitVars = (at) => {
        const group = MAP_GET.call(varsBefore, at) || []
        let cameraPending = cameraStatement !== undefined && cameraAt === at
        if (group.length === 0 && !cameraPending) return
        if (lines.length > 0 && lines[lines.length - 1] !== '') appendOwnArrayItem(lines, '')
        for (let i = 0; i < group.length; i++) {
            const v = group[i]
            if (cameraPending && writtenAfterCamera(v)) {
                appendOwnArrayItem(lines, formatSourceStatement(cameraStatement.source, options))
                cameraPending = false
            }
            const leading = denseArray(ownProp(v, 'leadingComments'))
            for (let c = 0; c < leading.length; c++) {
                appendOwnArrayItem(lines, leading[c])
            }
            if (v.type === 'PartDecl') {
                appendOwnArrayItem(lines, formatSourceStatement({ ...v, leadingComments: [] }, options))
                continue
            }
            const exprStr = formatLetBinding(returnedLetExpression(v, MAP_GET.call(sourceCallEdits, v), visibleLets, visibleDeclarations), options)
            SET_ADD.call(visibleLets, v.name)
            const parent = MAP_GET.call(letBindings, v.expr?.name)
            if (v.expr?.type === 'Call' && Array.isArray(v.expr.args)) {
                // Capture a referenced vector now, before a later let can
                // rebind its name. Keep the declaration itself unchanged.
                let vectors
                const exprArgs = denseArray(v.expr.args)
                const checkArg = (argument) => {
                    if (argument?.type !== 'Ident') return
                    const vector = MAP_GET.call(letBindings, argument.name)?.expr
                    if (vector?.name === 'vec3' || vector?.name === 'vec4') {
                        vectors ??= new Map()
                        MAP_SET.call(vectors, argument, vector)
                    }
                }
                for (let a = 0; a < exprArgs.length; a++) checkArg(exprArgs[a])
                if (isRecord(v.expr.kwargs)) {
                    const kwKeys = Object.keys(v.expr.kwargs)
                    for (let k = 0; k < kwKeys.length; k++) checkArg(v.expr.kwargs[kwKeys[k]])
                }
                // A partial call inherits the skip flag unless it supplies its own.
                const skip = ownProp(v.expr.kwargs, '_skip')
                const skipLet = skip === undefined ? parent?.skipLet
                    : skip?.type === 'Ident' ? MAP_GET.call(visibleDeclarations, skip.name) : undefined
                MAP_SET.call(letBindings, v.name, { expr: v.expr, parent, vectors, skipLet, arity: (parent?.arity ?? 0) + exprArgs.length })
            } else {
                MAP_SET.call(letBindings, v.name, v.expr?.type === 'Ident' ? parent : undefined)
            }
            MAP_SET.call(visibleDeclarations, v.name, v)
            appendOwnArrayItem(lines, `let ${v.name} = ${exprStr}`)
        }
        if (cameraPending) appendOwnArrayItem(lines, formatSourceStatement(cameraStatement.source, options))
        // Blank line separator after a let block that comes before a plan
        if (at < plans.length || plans.length === 0) appendOwnArrayItem(lines, '')
    }

    // Emit the let declarations written before the first plan
    emitVars(0)

    // Process each plan
    for (let planIndex = 0; planIndex < plans.length; planIndex++) {
        const plan = plans[planIndex]
        if (planIndex > 0) emitVars(planIndex)
        if (!isRecord(plan)) continue
        if (hasStructure(plan.source)) {
            appendOwnArrayItem(lines, formatSourceStatement(plan.source, options))
            if (planIndex < plans.length - 1) appendOwnArrayItem(lines, '')
            visitPlanSteps([MAP_HAS.call(planChains, plan) ? { chain: MAP_GET.call(planChains, plan) } : plan], null, () => { cursor.index++ })
            continue
        }
        if (!MAP_HAS.call(planChains, plan)) {
            if (plan.type === 'VarAssign') {
                SET_ADD.call(visibleLets, plan.name)
                SET_ADD.call(localLets, plan.name)
            }
            const statement = unparseControlFlow(plan, searchNamespaces, options, overrides, cursor, topLevel)
            if (statement !== null) {
                appendOwnArrayItem(lines, statement)
                if (planIndex < plans.length - 1) appendOwnArrayItem(lines, '')
            }
            continue
        }
        const planChain = MAP_GET.call(planChains, plan)
        if (planChain.length === 0) continue

        // The compiler flattens inline surface producers into the plan. Rebuild
        // those dependency chains as arguments, retaining each producer's edits.
        const stepsByTemp = new Map()
        const sceneAsts = new Map()
        const stepOverrideSnaps = []
        for (let index = 0; index < planChain.length; index++) {
            const step = planChain[index]
            if (!isRecord(step)) {
                appendOwnArrayItem(stepOverrideSnaps, null)
                continue
            }
            const snappedOverride = snapshotStepOverride(ownProp(overrides, cursor.index + index))
            appendOwnArrayItem(stepOverrideSnaps, snappedOverride)
            // A scene carries its preserved AST, not inline surface arguments.
            if (step.scene) MAP_SET.call(sceneAsts, step, ownProp(step.args, '_ast'))
            MAP_SET.call(stepsByTemp, step.temp, {
                step, override: snappedOverride || {}
            })
        }
        const collectDependencies = (index, collected) => {
            if (SET_HAS.call(collected, index)) return
            const entry = MAP_GET.call(stepsByTemp, index)
            if (!entry) return
            SET_ADD.call(collected, index)
            if (entry.step.from !== null && entry.step.from !== undefined) {
                collectDependencies(entry.step.from, collected)
            }
            const merged = Object.assign(Object.create(null), MAP_HAS.call(sceneAsts, entry.step) ? null : entry.step.args, entry.override)
            const keys = Object.keys(merged)
            for (let k = 0; k < keys.length; k++) {
                const value = merged[keys[k]]
                if (value?.kind === 'temp') collectDependencies(value.index, collected)
            }
        }
        const inlineTemps = new Set()
        const tempLetNames = new Map()
        MAP_FOR_EACH.call(stepsByTemp, ({ step, override }) => {
            if (!MAP_HAS.call(sceneAsts, step) && isRecord(step.args)) {
                const argKeys = Object.keys(step.args)
                for (let k = 0; k < argKeys.length; k++) {
                    const value = step.args[argKeys[k]]
                    if (value?.kind === 'temp') {
                        if (SET_HAS.call(visibleLets, value.sourceLet) && (!value.sourceLetPlain || ownProp(options, 'keepLetNames'))) {
                            MAP_SET.call(tempLetNames, value.index, value.sourceLet)
                        }
                        collectDependencies(value.index, inlineTemps)
                    }
                }
            }
            const overrideKeys = Object.keys(override)
            for (let k = 0; k < overrideKeys.length; k++) {
                const value = override[overrideKeys[k]]
                if (value?.kind === 'temp') collectDependencies(value.index, inlineTemps)
            }
        })
        const inlineCode = new Map()
        const planOptions = { ...options, formatTemp: index => {
            if (!MAP_HAS.call(inlineCode, index)) {
                const dependencies = new Set()
                collectDependencies(index, dependencies)
                const chain = []
                const nestedOverrides = {}
                MAP_FOR_EACH.call(stepsByTemp, (entry, temp) => {
                    if (!SET_HAS.call(dependencies, temp)) return
                    nestedOverrides[chain.length] = entry.override
                    appendOwnArrayItem(chain, entry.step)
                })
                const letName = MAP_GET.call(tempLetNames, index)
                const nestedProgram = { searchNamespaces, plans: [{ chain }] }
                const nestedOptions = { ...options, multilineKwargs: false, omitSearchDirective: true }
                let hasOverrides = false
                for (let i = 0; i < chain.length; i++) {
                    if (Object.keys(nestedOverrides[i]).length > 0) {
                        hasOverrides = true
                        break
                    }
                }
                if (letName && !hasOverrides) {
                    MAP_SET.call(inlineCode, index, letName)
                } else {
                    const text = unparse(nestedProgram, nestedOverrides, nestedOptions)
                    // ProgramState supplies every parameter. Keep an unchanged use
                    // named, and inline only when edits change this producer.
                    const unchanged = letName && text === unparse(nestedProgram, {}, nestedOptions)
                    MAP_SET.call(inlineCode, index, unchanged ? letName : text)
                }
            }
            return MAP_GET.call(inlineCode, index)
        } }

        // Emit plan-level leading comments
        const planLeading = denseArray(ownProp(plan, 'leadingComments'))
        for (let c = 0; c < planLeading.length; c++) {
            appendOwnArrayItem(lines, planLeading[c])
        }

        // Build chains from steps, tracking comments
        // read() is a starter node unless marked as chained
        const chains = []  // Array of chain arrays (each element has { code, leadingComments? })
        let currentChain = []
        let inSubchain = false  // Track subchain context for proper indentation

        for (let stepIdx = 0; stepIdx < planChain.length; stepIdx++) {
            const step = planChain[stepIdx]
            if (!isRecord(step)) {
                cursor.index++
                continue
            }
            if (SET_HAS.call(inlineTemps, step.temp)) {
                cursor.index++
                continue
            }
            // Helper to build a chain element with optional comments
            const makeChainElement = (code) => {
                const elem = { code }
                const stepLeading = denseArray(ownProp(step, 'leadingComments'))
                if (stepLeading.length > 0 && cursor.detachedFilter !== step) {
                    elem.leadingComments = stepLeading
                }
                return elem
            }
            const curOverride = stepOverrideSnaps[stepIdx]

            // Reads start a chain. Writes stay inline and can pass their input on.
            if (isSurfaceStep(step)) {
                const read = step.op === '_read' || step.op === '_read3d'
                if (read && currentChain.length > 0) {
                    appendOwnArrayItem(chains, currentChain)
                    currentChain = []
                }
                const indent = currentChain.length ? (inSubchain ? '    ' : '  ') : ''
                appendOwnArrayItem(currentChain, makeChainElement(formatSurfaceStep(step, curOverride, read, indent, visibleLets)))
                cursor.index++
                continue
            }
            // Scene steps carry their original AST rather than validated args.
            const sceneAst = MAP_GET.call(sceneAsts, step)
            if (sceneAst) {
                appendOwnArrayItem(currentChain, makeChainElement(formatSceneAst(sceneAst, '', ownProp(options, 'searchNamespaces'), new Set(), new WeakMap(), ownProp(options, 'visibleLets'))))
                cursor.index++
                continue
            }
            // Handle subchain begin marker - starts a subchain block
            if (step.builtin && step.op === '_subchain_begin') {
                const name = step.args?.name
                const id = step.args?.id
                const parts = []
                if (name != null) appendOwnArrayItem(parts, `name: ${formatStringLiteral(name)}`)
                if (id != null) appendOwnArrayItem(parts, `id: ${formatStringLiteral(id)}`)
                const argsStr = parts.length > 0 ? joinOwnStrings(parts, ', ') : ''
                const elem = { code: `subchain(${argsStr}) {`, isSubchainBegin: true }
                const stepLeading = denseArray(ownProp(step, 'leadingComments'))
                if (stepLeading.length > 0) {
                    elem.leadingComments = stepLeading
                }
                appendOwnArrayItem(currentChain, elem)
                inSubchain = true
                cursor.index++
                continue
            }

            // Handle subchain end marker - ends a subchain block
            if (step.builtin && step.op === '_subchain_end') {
                appendOwnArrayItem(currentChain, {
                    code: '}',
                    isSubchainEnd: true,
                    leadingComments: denseArray(ownProp(step, 'leadingComments'))
                })
                inSubchain = false
                cursor.index++
                continue
            }

            // Check for parameter overrides for this step
            const stepOverrides = curOverride || {}

            // Get effect definition if callback provided
            let effectDef = null
            if (getEffectDef) {
                const namespace = step.namespace?.namespace || step.namespace?.resolved || null
                effectDef = getEffectDef(step.op, namespace)
            }

            // Determine the call name - strip namespace prefix if it's in search namespaces
            let callName = step.op
            const nsInfo = step.namespace?.call || step.namespace
            const isFromOverride = nsInfo?.fromOverride === true
            const fromNamespace = isFromOverride ? (nsInfo?.resolved || nsInfo?.name || step.namespace?.resolved) : null
            for (let n = 0; n < searchNamespaces.length; n++) {
                const prefix = `${searchNamespaces[n]}.`
                if (callName.startsWith(prefix)) {
                    callName = callName.slice(prefix.length)
                    break
                }
            }
            // For from() overrides, strip the override namespace prefix from the call name
            if (isFromOverride && fromNamespace) {
                const fromPrefix = `${fromNamespace}.`
                if (callName.startsWith(fromPrefix)) {
                    callName = callName.slice(fromPrefix.length)
                }
            }
            // A call of a let's name is written by that name. An `_id:` the
            // let holds stays in the let.
            const asLetCall = step.letCall && step.op === step.letCallOp && ownProp(options, 'keepLetNames') && safeSetHas(ownProp(options, 'visibleLets'), step.letCall)
            if (asLetCall) callName = step.letCall
            // What a call of a let's name writes: the parameters written where
            // it is called, and a seed pinned on it. A seed written in the let
            // stays in the let.
            const letCallKeys = new Set()
            if (asLetCall) {
                const baseKeys = denseArray(step.letCallKeys)
                for (let k = 0; k < baseKeys.length; k++) SET_ADD.call(letCallKeys, baseKeys[k])
                const pinned = denseArray(step.pinnedSeeds)
                for (let k = 0; k < pinned.length; k++) SET_ADD.call(letCallKeys, pinned[k])
            }
            // A value a host changed in place on the step is written at the
            // call, so the edit is kept and the let form with it.
            // A value the host deleted is written back as the default. A value
            // the host changed or deleted is no longer drawn or inherited.
            const letCallDeleted = []
            const letCallEdited = []
            if (asLetCall && isRecord(step.letCallArgs)) {
                const letKeys = Object.keys(step.letCallArgs)
                for (let k = 0; k < letKeys.length; k++) {
                    const key = letKeys[k]
                    const compiled = step.letCallArgs[key]
                    if (!isRecord(step.args) || !Object.hasOwn(step.args, key)) {
                        appendOwnArrayItem(letCallDeleted, key)
                        SET_ADD.call(letCallKeys, key)
                    } else if (argValueKey(step.args[key]) !== compiled) {
                        appendOwnArrayItem(letCallEdited, key)
                        SET_ADD.call(letCallKeys, key)
                    }
                }
            }

            const call = {
                name: callName,
                step,
                detachedFilter: cursor.detachedFilter === step,
                effectDef,
                kwargs: Object.create(null),
                args: []
            }
            if (!asLetCall) call.sourceCall = ownProp(step, 'sourceCall')
            // Carry the validator's source-form sidecar through so the
            // kwarg formatter can round-trip array literals back to
            // `[…]`. Absent for steps that didn't use any source-tagged
            // input form, so existing programs see no behavior change.
            if (step.argSources) call.argSources = step.argSources
            if (step.letCall && !asLetCall && step.op === step.letCallOp) {
                call.letBinding = MAP_GET.call(letBindings, step.letCall)
            }
            if (step.randomSources) call.randomSources = { ...step.randomSources }
            if (step.inheritedSeeds) call.inheritedSeeds = step.inheritedSeeds
            if (step.authoredSeeds) call.authoredSeeds = step.authoredSeeds
            const clearSeedMeta = (key) => {
                if (ownProp(call.randomSources, key)) delete call.randomSources[key]
                if (ownProp(call.inheritedSeeds, key)) {
                    call.inheritedSeeds = { ...call.inheritedSeeds }
                    delete call.inheritedSeeds[key]
                }
            }
            for (let k = 0; k < letCallDeleted.length; k++) clearSeedMeta(letCallDeleted[k])
            for (let k = 0; k < letCallEdited.length; k++) clearSeedMeta(letCallEdited[k])

            // Start with original args (already keyed by param names)
            if (isRecord(step.args)) {
                const argKeys = Object.keys(step.args)
                for (let k = 0; k < argKeys.length; k++) {
                    const key = argKeys[k]
                    const value = step.args[key]
                    // Skip internal properties
                    if (key === 'from' || key === 'temp') continue

                    if (key === '_id' && asLetCall && step.letCallIdFromLet) continue
                    if (key === '_drawOp' && asLetCall && step.letCallDrawOpFromLet) continue
                    // The let supplies what is not written where it is called.
                    if (asLetCall && !key.startsWith('_') && !SET_HAS.call(letCallKeys, key)) continue

                    // Preserve live let references (including direct and saved-call
                    // value and resource bindings) before falling back to compiled literals.
                    const sourceArg = ownProp(step.sourceCall?.kwargs, key) ?? positionalSourceArg(step, key)
                    // A false literal can be omitted, but a named flag can change on reopen.
                    if (key === '_skip' && value !== true && !(value === false && !asLetCall && sourceArg?.type === 'Ident')) continue
                    const sourceLetName = sourceArg?.type === 'Ident'
                        ? sourceArg.name
                        : (!asLetCall ? ownProp(step.savedArgRefs, key) : undefined)
                    const scalarVarRef = isRecord(value) ? ownProp(value, '_varRef') : undefined
                    if (value?.kind !== 'temp'
                        && typeof sourceLetName === 'string'
                        && safeSetHas(ownProp(options, 'visibleLets'), sourceLetName)
                        && ownProp(step.sourceArgValues, key) === argValueKey(value)) {
                        call.kwargs[key] = { _varRef: sourceLetName }
                    } else if (isRecord(value) && value.kind && value.kind !== 'temp') {
                        call.kwargs[key] = value.name
                    } else if (typeof scalarVarRef === 'string' && Object.hasOwn(value, 'value')
                        && (!safeSetHas(ownProp(options, 'visibleLets'), scalarVarRef)
                            || (step.letCall && !asLetCall && !arrayIncludes(step.letCallKeys, key)))) {
                        call.kwargs[key] = value.value
                    } else {
                        call.kwargs[key] = value
                    }
                }
            }

            // Build specs map from effect definition
            const specs = effectDef?.globals || {}
            // Without an effect definition, recover the op schema the
            // validator used to fill default values into step args, so the
            // unparser can still suppress kwargs that merely repeat a
            // default (including the consumer's inherited volumeSize).
            const schemaSpecs = Object.create(null)
            if (!effectDef) {
                const opSpec = ownProp(ops, step.op)
                const opArgs = denseArray(ownProp(opSpec, 'args'))
                for (let a = 0; a < opArgs.length; a++) {
                    const arg = opArgs[a]
                    if (arg?.name && ownProp(specs, arg.name) === undefined) {
                        schemaSpecs[arg.name] = arg
                    }
                }
            }
            for (let k = 0; k < letCallDeleted.length; k++) {
                const key = letCallDeleted[k]
                const spec = ownProp(specs, key) ?? ownProp(schemaSpecs, key)
                if (spec?.default !== undefined) call.kwargs[key] = spec.default
            }

            // Apply overrides - filter to only include valid DSL parameters
            // When we have an effect definition, only include keys defined in globals
            // This prevents internal tracking values or stale values from leaking to DSL
            // Exception: internal _ prefixed args like _skip are always allowed
            if (asLetCall) call.keepKeys = letCallKeys
            const normalizeRef = v => (isRecord(v) && v.kind && v.kind !== 'temp') ? v.name : v
            const overrideKeys = Object.keys(stepOverrides)
            for (let k = 0; k < overrideKeys.length; k++) {
                const key = overrideKeys[k]
                const value = stepOverrides[key]
                const stepArg = ownProp(step.args, key)
                // ProgramState supplies the current value of every visible
                // parameter as an override. Do not let an unchanged copy
                // erase an authored literal-let reference recovered above.
                // A real in-place edit has already failed the source-value
                // comparison, so call.kwargs[key] is no longer a _varRef.
                if (ownProp(call.kwargs, key)?._varRef
                    && formatValue(normalizeRef(value)) === formatValue(normalizeRef(stepArg))) continue
                // A call of a let's name writes an override only where it
                // changes the value, and keeps it even at the default.
                if (asLetCall && !key.startsWith('_') && !SET_HAS.call(letCallKeys, key)) {
                    if (formatValue(normalizeRef(value)) === formatValue(normalizeRef(stepArg))) continue
                    SET_ADD.call(call.keepKeys, key)
                }
                // An override that changes a drawn value replaces its random
                // call; one that repeats the drawn value keeps the call.
                if (ownProp(call.randomSources, key) && formatValue(value) !== formatValue(stepArg)) {
                    delete call.randomSources[key]
                }
                // An edited inherited seed becomes the effect's own seed.
                if (ownProp(call.inheritedSeeds, key) && formatValue(value) !== formatValue(stepArg)) {
                    call.inheritedSeeds = { ...call.inheritedSeeds }
                    delete call.inheritedSeeds[key]
                }
                // Always allow internal _ prefixed args (e.g., _skip)
                if (key.startsWith('_')) {
                    call.kwargs[key] = value
                } else if (effectDef) {
                    // Effect definition exists - only include keys that are defined in globals
                    // This handles effects with empty globals (like loopEnd) correctly
                    if (ownProp(specs, key) !== undefined) {
                        call.kwargs[key] = normalizeRef(value)
                    }
                } else {
                    // No effect definition available - include all overrides (fallback for unknown effects)
                    // This should rarely happen since getEffectDef is usually provided
                    call.kwargs[key] = normalizeRef(value)
                }
            }

            // A positional hex colour may splat across r, g and b at a let
            // call. The compiler records those bindings by source position;
            // keep the single authored colour when every claimed component
            // is still unchanged, while leaving an edited component to the
            // named-argument path above.
            if (asLetCall && step.sourcePositionalParams && step.sourceCall?.args) {
                const rawPositionals = []
                MAP_FOR_EACH.call(step.sourcePositionalParams, (names, index) => {
                    appendOwnArrayItem(rawPositionals, [index, names])
                })
                const positionals = sortOwnArray(rawPositionals, (a, b) => a[0] - b[0])
                for (let p = 0; p < positionals.length; p++) {
                    const index = positionals[p][0]
                    const names = denseArray(positionals[p][1])
                    const source = ownArrayItem(step.sourceCall.args, index)
                    const leadingArgs = call.leadingArgs || []
                    if (index !== leadingArgs.length || source?.type !== 'Color') continue
                    const unchanged = arrayEvery(names, key =>
                        !arrayIncludes(letCallDeleted, key)
                        && !arrayIncludes(letCallEdited, key)
                        && Object.hasOwn(call.kwargs, key)
                        && formatValue(call.kwargs[key]) === formatValue(ownProp(step.args, key)))
                    if (!unchanged) continue
                    const nextLeading = []
                    for (let l = 0; l < leadingArgs.length; l++) appendOwnArrayItem(nextLeading, leadingArgs[l])
                    appendOwnArrayItem(nextLeading, source)
                    call.leadingArgs = nextLeading
                    for (let n = 0; n < names.length; n++) delete call.kwargs[names[n]]
                }
            }

            // volumeSize on render*3d consumers and stateSize on downstream
            // particle effects are inherited from the upstream producer/emitter
            // and the runtime ignores an explicit value there. Writing the
            // consumer's own copy misstates the effective size, so never emit it.
            if (call.kwargs.volumeSize !== undefined &&
                specs.volumeSize?.ui?.control === false) {
                delete call.kwargs.volumeSize
            }
            if (call.kwargs.stateSize !== undefined &&
                specs.stateSize?.ui?.control === false) {
                delete call.kwargs.stateSize
            }

            const skipLet = step.letCall && step.letCallOp === step.op && MAP_GET.call(letBindings, step.letCall)?.skipLet
            const localSkip = skipLet && ownProp(step.sourceCall?.kwargs, '_skip')
            if (skipLet && localSkip === undefined
                && ownProp(step.letCallArgs, '_skip') === argValueKey(call.kwargs._skip === true)) {
                // A named call already inherits the flag. Expand its name only
                // if the same declaration is still visible at the call site.
                if (asLetCall) delete call.kwargs._skip
                else if (MAP_GET.call(visibleDeclarations, skipLet.name) === skipLet) {
                    call.kwargs._skip = { _varRef: skipLet.name }
                }
            } else if (asLetCall && (step.letSkips || localSkip?.type === 'Boolean') && call.kwargs._skip !== true) {
                // Keep an explicit false even if the inherited flag is also
                // false today. Omitting it would let a later change mute the call.
                call.kwargs._skip = false
                call.writeSkipFalse = true
            }

            // Calculate indent: 4 spaces inside subchain, 2 outside; 0 for first element
            const callIndent = currentChain.length === 0 ? 0 : (inSubchain ? 4 : 2)
            let callCode = unparseCall(call, { ...planOptions, specs, schemaSpecs, indent: callIndent })
            // Wrap in from(namespace, call) for cross-namespace references.
            // A call of a let's name resolves the variable, not a namespace;
            // any from() override belongs on the let's declaration.
            if (!asLetCall && isFromOverride && fromNamespace) {
                callCode = `from(${fromNamespace}, ${callCode})`
            }
            appendOwnArrayItem(currentChain, makeChainElement(callCode))
            cursor.index++
        }

        // Flush final chain
        if (currentChain.length > 0) {
            appendOwnArrayItem(chains, currentChain)
        }

        // Join each chain's parts with line break and 2-space indent, including comments
        // Then join chains with blank line (read() starts new chain)
        // Handle subchain blocks with proper indentation
        function joinChainWithComments(chain) {
            const parts = []
            let inSubchain = false
            for (let i = 0; i < chain.length; i++) {
                const elem = chain[i]
                const isFirst = i === 0
                const baseIndent = inSubchain ? '    ' : '  '  // 4 spaces inside subchain, 2 outside

                // Emit leading comments for this element
                if (elem.leadingComments && elem.leadingComments.length > 0) {
                    for (let c = 0; c < elem.leadingComments.length; c++) {
                        const comment = elem.leadingComments[c]
                        if (isFirst) {
                            // Comments before first element go on their own line
                            appendOwnArrayItem(parts, comment)
                        } else {
                            // Comments before chained elements get indented
                            appendOwnArrayItem(parts, `${baseIndent}${comment}`)
                        }
                    }
                }

                // Handle subchain begin
                if (elem.isSubchainBegin) {
                    if (isFirst) {
                        appendOwnArrayItem(parts, elem.code)
                    } else {
                        appendOwnArrayItem(parts, `  .${elem.code}`)
                    }
                    inSubchain = true
                    continue
                }

                // Handle subchain end
                if (elem.isSubchainEnd) {
                    appendOwnArrayItem(parts, `  ${elem.code}`)
                    inSubchain = false
                    continue
                }

                // Emit the code
                if (isFirst) {
                    appendOwnArrayItem(parts, elem.code)
                } else if (inSubchain) {
                    // Inside subchain: 4-space indent with dot
                    appendOwnArrayItem(parts, `    .${elem.code}`)
                } else {
                    appendOwnArrayItem(parts, `  .${elem.code}`)
                }
            }
            return joinOwnStrings(parts, '\n')
        }
        const joinedChains = []
        for (let c = 0; c < chains.length; c++) appendOwnArrayItem(joinedChains, joinChainWithComments(chains[c]))
        let line = joinOwnStrings(joinedChains, '\n\n')

        // Check if chain already ends with a _write step (chainable writes are now inline)
        const lastStep = planChain[planChain.length - 1]
        const chainEndsWithWrite = lastStep && lastStep.builtin && lastStep.op === '_write'
        const chainEndsWithWrite3d = lastStep && lastStep.builtin && lastStep.op === '_write3d'

        // Add write directive only if chain doesn't already end with _write
        if (plan.write && !chainEndsWithWrite) {
            const writeName = typeof plan.write === 'string' ? plan.write : plan.write.name
            line += `\n  .write(${writeName})`
        }
        // Add write3d directive only if chain doesn't already end with _write3d
        if (plan.write3d && !chainEndsWithWrite3d) {
            const tex3d = plan.write3d.tex3d?.name || plan.write3d.tex3d
            const geo = plan.write3d.geo?.name || plan.write3d.geo
            line += `\n  .write3d(${tex3d}, ${geo})`
        }

        appendOwnArrayItem(lines, line)

        // Add blank line after chain statement (two line breaks between chains)
        // Don't add after the last plan
        if (planIndex < plans.length - 1) {
            appendOwnArrayItem(lines, '')
        }
    }

    // Emit the let declarations written after the last plan
    if (plans.length > 0) emitVars(plans.length)

    // Add render directive if present (surface name: o0-o7)
    const render = ownProp(compiled, 'render')
    if (render) {
        appendOwnArrayItem(lines, '')
        const renderComments = denseArray(ownProp(compiled, 'renderComments'))
        for (let i = 0; i < renderComments.length; i++) appendOwnArrayItem(lines, renderComments[i])
        appendOwnArrayItem(lines, `render(${render})`)
    }

    // Add trailing comments if present
    const trailingComments = denseArray(ownProp(compiled, 'trailingComments'))
    for (let i = 0; i < trailingComments.length; i++) {
        appendOwnArrayItem(lines, trailingComments[i])
    }

    return joinOwnStrings(lines, '\n')
}

/**
 * Apply parameter updates to a compiled DSL and regenerate source
 * @param {string} originalDsl - Original DSL source
 * @param {object} compile - The compile function
 * @param {object} parameterUpdates - Map of stepIndex -> {paramName: value}
 * @returns {string} Updated DSL source
 */
export function applyParameterUpdates(originalDsl, compileFn, parameterUpdates) {
    // Parse the original DSL
    const compiled = compileFn(originalDsl)
    if (!compiled || !compiled.plans) {
        return originalDsl
    }

    // Generate new source with overrides using the parser-supplied searchNamespaces
    return unparse(compiled, parameterUpdates, {})
}

export { formatValue, unparseCall, unparseChain }
