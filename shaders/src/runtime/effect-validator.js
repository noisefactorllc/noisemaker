/**
 * Validates an Effect Definition against the definition grammar consumed by
 * the runtime: effect.js (metadata, globals, lifecycle hooks), expander.js
 * (passes, bindings, textures, uniform layouts, compile-time defines),
 * compiler.js (texture specs), pipeline.js/backends (uniform packing,
 * conditions, counts, workgroups), and the UI control layer.
 *
 * Contract: deterministic and side-effect-free. Returns an array of error
 * strings; [] for valid input. Never throws for malformed/null/array/
 * non-object containers, never mutates the input, never invokes lifecycle
 * hooks, and never sorts runtime globals. Declaration/schema validation is
 * distinct from shader compilation, GPU capability, and runtime behavior.
 * @param {object} def The effect definition object or class instance.
 * @returns {Array} List of error strings. Empty if valid.
 */
import { Effect } from './effect.js'
import { VALID_TAGS } from './tags.js'
import { stdEnums } from '../lang/std_enums.js'
import { FEATURES } from '../stability.js'
import { DISCRETE_INT_LIMIT, isValidDiscreteIntBound } from '../lang/discrete-int.js'
import { validateTilingDeclaration } from '../portable/tiling-spec.js'
import { PERCENT_PATTERN, parseDimensionPercent } from './dimension-percent.js'
import {
    GLOBAL_TYPES, INPUT_TEXTURE_TYPES, UNSET_BEHAVIORS, UI_CONTROLS, UI_KEYS, ENABLED_BY_OPS, GLOBAL_SPEC_KEYS, PASS_KEYS,
    SAMPLER_TYPES, TEXTURE_SPEC_KEYS, TEXTURE_FILTERS, CONDITION_CONTAINER_KEYS,
    DIM_KEYWORDS, FORMATS, DRAW_MODES, PASS_TYPES, LOOP_LEVELS, FEEDBACK_PREFIX,
    LAYOUT_ENTRY_KEYS as LAYOUT_ENTRY_KEY_LIST,
    BYTE_LAYOUT_KEYS as BYTE_LAYOUT_KEY_LIST,
    DIM_SPEC_KEYS as DIM_SPEC_KEY_LIST,
    TOP_LEVEL_KEYS as TOP_LEVEL_KEY_LIST,
    PIPELINE_INPUTS as PIPELINE_INPUT_LIST,
    PIPELINE_OUTPUTS as PIPELINE_OUTPUT_LIST,
    COOPERATING_GROUP_KEYS as COOPERATING_GROUP_KEY_LIST,
    COOPERATING_GROUP_ROLES,
    COOPERATING_RESOURCE_ROLES,
    IDENTIFIER_PATTERN,
} from '../portable/grammar.js'

const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_DELETE = Set.prototype.delete
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set

function safeArrayLength(value, errors, label) {
    const length = value.length
    if (Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff) return length
    if (!errors) return -1
    errors.push(label + ': invalid array length')
    return 0
}

function createOwnSet(items) {
    const out = new Set()
    const count = safeArrayLength(items)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(items, i)) SET_ADD.call(out, items[i])
    }
    return out
}

const COOPERATING_GROUP_KEYS = createOwnSet(COOPERATING_GROUP_KEY_LIST)
const IDENTIFIER_RE = new RegExp(IDENTIFIER_PATTERN)

// The declaration grammar is shared with the Portable normalizer, the
// generated schema and the documentation tests (shaders/src/portable/grammar.js).
const LAYOUT_ENTRY_KEYS = createOwnSet(LAYOUT_ENTRY_KEY_LIST)

const BYTE_LAYOUT_KEYS = createOwnSet(BYTE_LAYOUT_KEY_LIST)

const DIM_SPEC_KEYS = createOwnSet(DIM_SPEC_KEY_LIST)

const TOP_LEVEL_KEYS = createOwnSet(TOP_LEVEL_KEY_LIST)

const PIPELINE_INPUTS = createOwnSet(PIPELINE_INPUT_LIST)

const PIPELINE_OUTPUTS = createOwnSet(PIPELINE_OUTPUT_LIST)

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function isObj(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isObj(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function nonObjectProtoProp(obj, key) {
    if (!isObj(obj)) return undefined
    let current = obj
    while (current !== null && current !== Object.prototype) {
        const next = Object.getPrototypeOf(current)
        // A declaration may have a null prototype, but never inherit a realm's root fields.
        if (current !== obj && next === null) break
        if (Object.hasOwn(current, key)) return obj[key]
        current = next
    }
    return undefined
}

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value)
}

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null, value: item, writable: true, enumerable: true, configurable: true
    })
}

function* ownArrayItems(items) {
    const count = safeArrayLength(items)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(items, i)) yield items[i]
    }
}

function arrayIncludes(items, target) {
    for (const value of ownArrayItems(items)) {
        if (value === target || (Number.isNaN(value) && Number.isNaN(target))) return true
    }
    return false
}

function joinOwnStrings(items, separator) {
    let text = ''
    const count = safeArrayLength(items)
    for (let i = 0; i < count; i++) {
        if (i > 0) text += separator
        if (Object.hasOwn(items, i)) text += items[i]
    }
    return text
}

function snapshotDenseFiniteArray(value, expectedLength = null) {
    if (!Array.isArray(value)) return null
    const length = safeArrayLength(value)
    if (length < 0 || (expectedLength !== null && length !== expectedLength)) return null
    const out = []
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(value, i)) return null
        const item = value[i]
        if (!isFiniteNumber(item)) return null
        appendOwnArrayItem(out, item)
    }
    return out
}

function isDenseFiniteArray(value, expectedLength = null) {
    return snapshotDenseFiniteArray(value, expectedLength) !== null
}

function formatDiagnosticValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
        return String(value)
    }
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable object]'
        }
    }
}

function formatFeatureValue(value) {
    if (typeof value === 'bigint') return `${value}n`
    if (typeof value === 'symbol') return value.toString()
    try {
        const json = JSON.stringify(value)
        if (json !== undefined) return json
    } catch {
        // Fall through to safe string representation for circular or non-serializable objects.
    }
    return formatDiagnosticValue(value)
}

/**
 * Resolve a std enum path. Returns { kind: 'table' | 'leaf', ... } or null.
 */
function resolveStdEnum(pathStr) {
    if (typeof pathStr !== 'string' || pathStr.length === 0) return null
    let node = stdEnums
    for (const part of ownArrayItems(pathStr.split('.'))) {
        if (!isObj(node)) return null
        if (Object.hasOwn(node, 'type') && typeof node.type === 'string') return null
        if (Object.hasOwn(node, part) && node[part] !== undefined) {
            node = node[part]
        } else {
            return null
        }
    }
    if (isObj(node) && Object.hasOwn(node, 'type') && typeof node.type === 'string' &&
        Object.hasOwn(node, 'value') && node.value !== undefined) {
        return { kind: 'leaf', value: node.value }
    }
    if (isObj(node)) {
        return { kind: 'table', node }
    }
    return null
}

/**
 * Validate a dimension expression consumed by pipeline.resolveDimension():
 * positive number, dynamic keyword, percentage, {param...}, {screenDivide...},
 * or {scale, clamp} spec objects.
 */
function validateDimSpec(spec, errors, label) {
    if (typeof spec === 'number') {
        if (!isFiniteNumber(spec) || spec <= 0) {
            errors.push(`${label}: dimension must be a positive finite number, keyword, percentage, or dimension expression`)
        }
        return
    }
    if (typeof spec === 'string') {
        if (arrayIncludes(DIM_KEYWORDS, spec)) return
        if (spec.endsWith('%') && PERCENT_PATTERN.test(spec.slice(0, -1))) {
            if (parseDimensionPercent(spec) === null) {
                errors.push(`${label}: invalid percentage '${spec}'`)
            }
            return
        }
        errors.push(`${label}: invalid dimension '${spec}'`)
        return
    }
    if (isObj(spec)) {
        const specParam = ownProp(spec, 'param')
        const specScreenDivide = ownProp(spec, 'screenDivide')
        const specScale = ownProp(spec, 'scale')
        for (const key of ownArrayItems(Object.keys(spec))) {
            if (!DIM_SPEC_KEYS.has(key)) {
                errors.push(`${label}: unknown dimension field '${key}'`)
            } else if (specParam !== undefined
                ? arrayIncludes(['scale', 'clamp', 'screenDivide'], key)
                : specScreenDivide !== undefined
                    ? key !== 'screenDivide' && key !== 'default'
                    : specScale !== undefined && key !== 'scale' && key !== 'clamp') {
                errors.push(`${label}: incompatible dimension field '${key}'`)
            }
        }
        if (specParam !== undefined) {
            if (typeof specParam !== 'string' || !specParam) {
                errors.push(`${label}: "param" must be a non-empty string`)
            }
            const specPower = ownProp(spec, 'power')
            if (specPower !== undefined && !isFiniteNumber(specPower)) {
                errors.push(`${label}: "power" must be a finite number`)
            }
            const specMultiply = ownProp(spec, 'multiply')
            if (specMultiply !== undefined && !isFiniteNumber(specMultiply)) {
                errors.push(`${label}: "multiply" must be a finite number`)
            }
            const specDefault = ownProp(spec, 'default')
            if (specDefault !== undefined && !isFiniteNumber(specDefault)) {
                errors.push(`${label}: "default" must be a finite number`)
            }
            const specParamDefault = ownProp(spec, 'paramDefault')
            if (specParamDefault !== undefined && !isFiniteNumber(specParamDefault)) {
                errors.push(`${label}: "paramDefault" must be a finite number`)
            }
            const specInputOverride = ownProp(spec, 'inputOverride')
            if (specInputOverride !== undefined &&
                (typeof specInputOverride !== 'string' || !specInputOverride)) {
                errors.push(`${label}: "inputOverride" must be a non-empty string`)
            }
            const specInherit = ownProp(spec, 'inherit')
            if (specInherit !== undefined && typeof specInherit !== 'boolean') {
                errors.push(`${label}: "inherit" must be a boolean`)
            }
            return
        }
        if (specScreenDivide !== undefined) {
            if (typeof specScreenDivide !== 'string' || !specScreenDivide) {
                errors.push(`${label}: "screenDivide" must be a non-empty string`)
            }
            const specDefault = ownProp(spec, 'default')
            if (specDefault !== undefined && (!isFiniteNumber(specDefault) || specDefault <= 0)) {
                errors.push(`${label}: "default" must be a positive finite number`)
            }
            return
        }
        if (specScale !== undefined) {
            if (!isFiniteNumber(specScale) || specScale <= 0) {
                errors.push(`${label}: "scale" must be a positive finite number`)
            }
            const specClamp = ownProp(spec, 'clamp')
            if (specClamp !== undefined) {
                if (!isObj(specClamp)) {
                    errors.push(`${label}: "clamp" must be an object`)
                } else {
                    const clampMin = ownProp(specClamp, 'min')
                    const clampMax = ownProp(specClamp, 'max')
                    if (clampMin !== undefined && (!isFiniteNumber(clampMin) || clampMin <= 0)) {
                        errors.push(`${label}: "clamp.min" must be a positive finite number`)
                    }
                    if (clampMax !== undefined && (!isFiniteNumber(clampMax) || clampMax <= 0)) {
                        errors.push(`${label}: "clamp.max" must be a positive finite number`)
                    }
                    if (isFiniteNumber(clampMin) && isFiniteNumber(clampMax) && clampMin > clampMax) {
                        errors.push(`${label}: "clamp.min" must not exceed "clamp.max"`)
                    }
                    for (const key of ownArrayItems(Object.keys(specClamp))) {
                        if (key !== 'min' && key !== 'max') {
                            errors.push(`${label}: unknown clamp field '${key}'`)
                        }
                    }
                }
            }
            return
        }
        errors.push(`${label}: dimension object must reference "param", "screenDivide", or "scale"`)
        return
    }
    errors.push(`${label}: invalid dimension specification`)
}

/**
 * Validate a uniform layout in any consumed form: named-key map
 * ({name: {slot, components}}), array of {name, slot, components}, or the
 * byte form ({type: 'byte', layout: [{name, offset, size, type}]}).
 * Duplicate or overlapping slot/component claims are conflicts.
 */
function validateUniformLayout(layout, errors, label) {
    if (Array.isArray(layout)) {
        const entries = []
        const layoutCount = safeArrayLength(layout, errors, label)
        for (let i = 0; i < layoutCount; i++) {
            const entry = Object.hasOwn(layout, i) ? layout[i] : undefined
            const snap = validateLayoutEntry(entry, errors, `${label}[${i}]`)
            if (snap) appendOwnArrayItem(entries, snap)
        }
        checkLayoutConflicts(entries, errors, label)
        return
    }
    if (!isObj(layout)) {
        errors.push(`${label}: must be an object or array layout`)
        return
    }
    if (ownProp(layout, 'type') === 'byte') {
        const byteLayout = ownProp(layout, 'layout')
        if (!Array.isArray(byteLayout)) {
            errors.push(`${label}: byte layout requires a "layout" array`)
            return
        }
        for (const key of ownArrayItems(Object.keys(layout))) {
            if (key !== 'type' && key !== 'layout') {
                errors.push(`${label}: unknown byte-layout field '${key}'`)
            }
        }
        const byteEntries = []
        const byteCount = safeArrayLength(byteLayout, errors, label + '.layout')
        for (let i = 0; i < byteCount; i++) {
            const entry = Object.hasOwn(byteLayout, i) ? byteLayout[i] : undefined
            const entryLabel = `${label}.layout[${i}]`
            if (!isObj(entry)) {
                errors.push(`${entryLabel}: entry must be an object`)
                continue
            }
            for (const key of ownArrayItems(Object.keys(entry))) {
                if (!BYTE_LAYOUT_KEYS.has(key) && key !== 'components') {
                    errors.push(`${entryLabel}: unknown field '${key}'`)
                }
            }
            const entryName = ownProp(entry, 'name')
            const entryOffset = ownProp(entry, 'offset')
            const entrySize = ownProp(entry, 'size')
            const entryType = ownProp(entry, 'type')
            if (typeof entryName !== 'string' || !entryName) {
                errors.push(`${entryLabel}: missing "name" string`)
            }
            if (!Number.isSafeInteger(entryOffset) || entryOffset < 0) {
                errors.push(`${entryLabel}: "offset" must be a non-negative integer`)
            }
            if (!Number.isSafeInteger(entrySize) || entrySize <= 0) {
                errors.push(`${entryLabel}: "size" must be a positive integer`)
            }
            if (typeof entryType !== 'string' || !entryType) {
                errors.push(`${entryLabel}: missing "type" string`)
            }
            if (typeof entryName === 'string' && entryName &&
                Number.isSafeInteger(entryOffset) && entryOffset >= 0 &&
                Number.isSafeInteger(entrySize) && entrySize > 0) {
                if (entryOffset > Number.MAX_SAFE_INTEGER - entrySize) {
                    errors.push(`${entryLabel}: byte range exceeds the safe integer limit`)
                    continue
                }
                appendOwnArrayItem(byteEntries, { name: entryName, offset: entryOffset, size: entrySize })
            }
        }
        checkByteLayoutConflicts(byteEntries, errors, label)
        return
    }
    const entries = []
    for (const { 0: name, 1: spec } of ownArrayItems(Object.entries(layout))) {
        const entryLabel = `${label}['${name}']`
        if (!isObj(spec)) {
            errors.push(`${entryLabel}: layout entry must be an object`)
            continue
        }
        const specHasName = Object.hasOwn(spec, 'name')
        const specName = specHasName ? spec.name : undefined
        if (specHasName && specName !== name) {
            errors.push(`${entryLabel}: "name" must match the layout key '${name}'`)
        }
        const slot = ownProp(spec, 'slot')
        const components = ownProp(spec, 'components')
        const entryCopy = {}
        for (const key of ownArrayItems(Object.keys(spec))) {
            if (key === 'name' || key === 'slot' || key === 'components') continue
            Object.defineProperty(entryCopy, key, {
                __proto__: null,
                value: undefined,
                writable: true,
                enumerable: true,
                configurable: true,
            })
        }
        Object.defineProperty(entryCopy, 'name', {
            __proto__: null,
            value: name,
            writable: true,
            enumerable: true,
            configurable: true,
        })
        if (slot !== undefined) {
            Object.defineProperty(entryCopy, 'slot', {
                __proto__: null,
                value: slot,
                writable: true,
                enumerable: true,
                configurable: true,
            })
        }
        if (components !== undefined) {
            Object.defineProperty(entryCopy, 'components', {
                __proto__: null,
                value: components,
                writable: true,
                enumerable: true,
                configurable: true,
            })
        }
        const snap = validateLayoutEntry(entryCopy, errors, entryLabel)
        if (snap && Number.isSafeInteger(snap.slot)) {
            appendOwnArrayItem(entries, snap)
        }
    }
    checkLayoutConflicts(entries, errors, label)
}

// Semantic component order consumed by the backends' uniform packing
// ({x: 0, y: 1, z: 2, w: 3}); ASCII codes do not follow xyzw order.
const COMPONENT_ORDER = { x: 0, y: 1, z: 2, w: 3 }

function validateLayoutEntry(entry, errors, label) {
    if (!isObj(entry)) {
        errors.push(`${label}: layout entry must be an object`)
        return null
    }
    for (const key of ownArrayItems(Object.keys(entry))) {
        if (!LAYOUT_ENTRY_KEYS.has(key)) {
            errors.push(`${label}: unknown field '${key}'`)
        }
    }
    const entryName = ownProp(entry, 'name')
    const entrySlot = ownProp(entry, 'slot')
    const entryComponents = ownProp(entry, 'components')
    const snap = { name: entryName, slot: entrySlot, components: entryComponents }
    if (typeof entryName !== 'string' || !entryName) {
        errors.push(`${label}: missing "name" string`)
    }
    if (!Number.isSafeInteger(entrySlot) || entrySlot < 0) {
        errors.push(`${label}: "slot" must be a non-negative integer`)
    }
    if (typeof entryComponents !== 'string' || !/^[xyzw]{1,4}$/.test(entryComponents)) {
        errors.push(`${label}: "components" must be 1-4 characters from xyzw`)
        return snap
    }
    for (let i = 1; i < entryComponents.length; i++) {
        if (COMPONENT_ORDER[entryComponents[i]] <= COMPONENT_ORDER[entryComponents[i - 1]]) {
            errors.push(`${label}: "components" '${entryComponents}' must be in ascending xyzw order`)
            return snap
        }
    }
    // Both backends pack successive values from the first component's offset.
    if (!'xyzw'.includes(entryComponents)) {
        errors.push(`${label}: "components" '${entryComponents}' must be contiguous`)
    }
    return snap
}

function checkByteLayoutConflicts(entries, errors, label) {
    for (let i = 0; i < entries.length; i++) {
        const a = entries[i]
        for (let j = i + 1; j < entries.length; j++) {
            const b = entries[j]
            if (a.name === b.name) {
                errors.push(`${label}: duplicate byte-layout entries '${a.name}' (offsets ${a.offset} and ${b.offset})`)
                continue
            }
            const aStart = a.offset
            const aEnd = a.offset + a.size
            const bStart = b.offset
            const bEnd = b.offset + b.size
            if (aStart < bEnd && bStart < aEnd) {
                errors.push(`${label}: byte layout conflict: '${a.name}' (offset ${a.offset}, size ${a.size}) overlaps '${b.name}' (offset ${b.offset}, size ${b.size})`)
            }
        }
    }
}

function checkLayoutConflicts(entries, errors, label) {
    for (let i = 0; i < entries.length; i++) {
        const a = entries[i]
        const aName = a.name
        const aSlot = a.slot
        const aComponents = a.components
        if (!Number.isSafeInteger(aSlot) || typeof aComponents !== 'string') continue
        for (let j = i + 1; j < entries.length; j++) {
            const b = entries[j]
            const bName = b.name
            const bSlot = b.slot
            const bComponents = b.components
            if (!Number.isSafeInteger(bSlot) || typeof bComponents !== 'string') continue
            if (typeof aName === 'string' && aName && aName === bName) {
                errors.push(`${label}: duplicate layout entries '${formatDiagnosticValue(aName)}' (slot ${aSlot} '${aComponents}' and slot ${bSlot} '${bComponents}')`)
                continue
            }
            if (aSlot !== bSlot) continue
            let overlap = false
            for (let k = 0; k < aComponents.length; k++) {
                if (bComponents.includes(aComponents[k])) {
                    overlap = true
                    break
                }
            }
            if (aComponents === bComponents) {
                errors.push(`${label}: duplicate layout entries '${formatDiagnosticValue(aName)}' and '${formatDiagnosticValue(bName)}' claim slot ${aSlot} components '${aComponents}'`)
            } else if (overlap) {
                errors.push(`${label}: layout conflict at slot ${aSlot}: '${formatDiagnosticValue(aName)}' (${aComponents}) overlaps '${formatDiagnosticValue(bName)}' (${bComponents})`)
            }
        }
    }
}

/**
 * Validate an enabledBy condition: global name string, {param, op} condition,
 * {and: [...]}/{or: [...]} groups, or {not: condition}. References must name
 * declared globals.
 */
function validateEnabledBy(cond, errors, label, context, visited = new Set()) {
    if (typeof cond === 'string') {
        if (!SET_HAS.call(context.globalKeys, cond)) {
            errors.push(`${label}: enabledBy references unknown global '${cond}'`)
        }
        return
    }
    if (!isObj(cond)) {
        errors.push(`${label}: "enabledBy" must be a global name or condition object`)
        return
    }
    if (SET_HAS.call(visited, cond)) {
        errors.push(`${label}: "enabledBy" contains a cycle`)
        return
    }
    SET_ADD.call(visited, cond)
    try {
        const condNot = ownProp(cond, 'not')
        if (condNot !== undefined) {
            for (const key of ownArrayItems(Object.keys(cond))) {
                if (key !== 'not') errors.push(`${label}: unknown enabledBy field '${key}'`)
            }
            validateEnabledBy(condNot, errors, label, context, visited)
            return
        }
        const condAnd = ownProp(cond, 'and')
        const condOr = ownProp(cond, 'or')
        if (condAnd !== undefined || condOr !== undefined) {
            for (const key of ownArrayItems(Object.keys(cond))) {
                if (key !== 'and' && key !== 'or') {
                    errors.push(`${label}: unknown enabledBy field '${key}'`)
                }
            }
            for (const { 0: branch, 1: list } of ownArrayItems([['and', condAnd], ['or', condOr]])) {
                if (list !== undefined) {
                    if (!Array.isArray(list)) {
                        errors.push(`${label}: "enabledBy.${branch}" must be an array`)
                    } else {
                        const listCount = safeArrayLength(list, errors, label)
                        for (let i = 0; i < listCount; i++) {
                            const sub = Object.hasOwn(list, i) ? list[i] : undefined
                            validateEnabledBy(sub, errors, label, context, visited)
                        }
                    }
                }
            }
            return
        }
        for (const key of ownArrayItems(Object.keys(cond))) {
            if (key !== 'param' && !arrayIncludes(ENABLED_BY_OPS, key)) {
                errors.push(`${label}: unknown enabledBy field '${key}'`)
            }
        }
        const condParam = ownProp(cond, 'param')
        if (typeof condParam !== 'string' || !condParam) {
            errors.push(`${label}: "enabledBy" requires a "param" string`)
            return
        }
        if (!SET_HAS.call(context.globalKeys, condParam)) {
            errors.push(`${label}: enabledBy references unknown global '${condParam}'`)
        }
        const opValues = Object.create(null)
        let hasOp = false
        for (const op of ownArrayItems(ENABLED_BY_OPS)) {
            const val = ownProp(cond, op)
            opValues[op] = val
            if (val !== undefined) hasOp = true
        }
        if (!hasOp) {
            errors.push(`${label}: "enabledBy" requires one of ${joinOwnStrings(ENABLED_BY_OPS, '/')}`)
        }
        if (opValues.in !== undefined && !Array.isArray(opValues.in)) {
            errors.push(`${label}: "enabledBy.in" must be an array`)
        }
        if (opValues.notIn !== undefined && !Array.isArray(opValues.notIn)) {
            errors.push(`${label}: "enabledBy.notIn" must be an array`)
        }
    } finally {
        SET_DELETE.call(visited, cond)
    }
}

function validateUi(ui, errors, label, context, preReadControl = undefined, hasPreReadControl = false) {
    if (!isObj(ui)) {
        errors.push(`${label}: must be an object`)
        return
    }
    for (const key of ownArrayItems(Object.keys(ui))) {
        if (!arrayIncludes(UI_KEYS, key)) {
            errors.push(`${label}: unknown field '${key}'`)
        }
    }
    const uiLabel = ownProp(ui, 'label')
    if (uiLabel !== undefined && (typeof uiLabel !== 'string' || !uiLabel)) {
        errors.push(`${label}: "label" must be a non-empty string`)
    }
    const uiControl = hasPreReadControl ? preReadControl : ownProp(ui, 'control')
    if (uiControl !== undefined && uiControl !== false && !arrayIncludes(UI_CONTROLS, uiControl)) {
        errors.push(`${label}: unknown control '${formatDiagnosticValue(uiControl)}'`)
    }
    const uiCategory = ownProp(ui, 'category')
    if (uiCategory !== undefined && (typeof uiCategory !== 'string' || !uiCategory)) {
        errors.push(`${label}: "category" must be a non-empty string`)
    }
    const uiHidden = ownProp(ui, 'hidden')
    if (uiHidden !== undefined && typeof uiHidden !== 'boolean') {
        errors.push(`${label}: "hidden" must be a boolean`)
    }
    const uiMultiline = ownProp(ui, 'multiline')
    if (uiMultiline !== undefined && typeof uiMultiline !== 'boolean') {
        errors.push(`${label}: "multiline" must be a boolean`)
    }
    const uiResetOnChange = ownProp(ui, 'resetOnChange')
    if (uiResetOnChange !== undefined && typeof uiResetOnChange !== 'boolean') {
        errors.push(`${label}: "resetOnChange" must be a boolean`)
    }
    for (const key of ownArrayItems(['hint', 'format', 'buttonLabel'])) {
        const val = ownProp(ui, key)
        if (val !== undefined && (typeof val !== 'string' || !val)) {
            errors.push(`${label}: "${key}" must be a non-empty string`)
        }
    }
    const uiEnabledBy = ownProp(ui, 'enabledBy')
    if (uiEnabledBy !== undefined) {
        validateEnabledBy(uiEnabledBy, errors, label, context)
    }
}

function validateDefault(rawType, value, errors, label) {
    const type = typeof rawType === 'string' ? rawType : null

    switch (type) {
        case 'float':
        case 'palette':
        case 'button':
            if (!isFiniteNumber(value)) errors.push(`${label}: "default" must be a finite number`)
            return { attempted: false, snap: null }
        case 'int':
            if (!isValidDiscreteIntBound(value)) {
                errors.push(`${label}: "default" must be a finite integer with |value| < ${DISCRETE_INT_LIMIT}`)
            }
            return { attempted: false, snap: null }
        case 'boolean':
            if (typeof value !== 'boolean') errors.push(`${label}: "default" must be a boolean`)
            return { attempted: false, snap: null }
        case 'vec2':
        case 'vec3':
        case 'vec4':
        case 'mat3': {
            const dims = type === 'vec2' ? 2 : type === 'vec3' ? 3 : type === 'vec4' ? 4 : 9
            const snap = snapshotDenseFiniteArray(value, dims)
            if (!snap) {
                errors.push(`${label}: "default" must be an array of ${dims} finite numbers`)
            }
            return { attempted: true, snap }
        }
        case 'color':
            if (Array.isArray(value)) {
                const snap = snapshotDenseFiniteArray(value, 3)
                if (!snap) {
                    errors.push(`${label}: "default" must be a 3-component color array`)
                }
                return { attempted: true, snap }
            } else if (typeof value !== 'string' || !HEX_COLOR.test(value)) {
                errors.push(`${label}: "default" must be a 3-component color array or '#rrggbb' string`)
            }
            return { attempted: false, snap: null }
        case 'string':
            if (typeof value !== 'string') {
                errors.push(`${label}: "default" must be a string`)
            }
            return { attempted: false, snap: null }
        case 'surface':
        case 'volume':
        case 'geometry':
        case 'member':
            if (typeof value !== 'string') {
                errors.push(`${label}: "default" must be a string`)
            } else if (type === 'member') {
                const resolved = resolveStdEnum(value)
                if (!resolved || resolved.kind !== 'leaf') {
                    errors.push(`${label}: "default" '${value}' does not resolve to a std enum value`)
                }
            }
            return { attempted: false, snap: null }
        default:
            // Unknown type already reported separately.
            return { attempted: false, snap: null }
    }
}

/**
 * Resolve the component count a min/max/default array must have for a global
 * type. Non-vector types are scalar (1); color behaves as a 3-component
 * vector; mat3 carries 9 components.
 */
function rangeDims(type) {
    if (type === 'vec2') return 2
    if (type === 'vec3' || type === 'color') return 3
    if (type === 'vec4') return 4
    if (type === 'mat3') return 9
    return 1
}

/**
 * Validate min/max range bounds: each bound must be a finite number (broadcast
 * across the type's components) or an array of exactly the type's component
 * count of finite numbers. min and max must agree on scalar-vs-array form,
 * min must not exceed max (componentwise for arrays), and a numeric default
 * must fall inside the declared range.
 */
function validateRangeBounds(rawType, rawMin, rawMax, dflt, defaultVecResult, errors, label) {
    const type = typeof rawType === 'string' ? rawType : null
    const dims = rangeDims(type)

    const boundValues = Object.create(null)
    for (const { 0: field, 1: value } of ownArrayItems([['min', rawMin], ['max', rawMax]])) {
        if (value === undefined) continue
        if (isFiniteNumber(value)) {
            if (type === 'int' && !isValidDiscreteIntBound(value)) {
                errors.push(`${label}: "${field}" must be a finite integer with |value| < ${DISCRETE_INT_LIMIT} for type 'int'`)
            }
            boundValues[field] = [value]
        } else if (dims > 1 && Array.isArray(value)) {
            const snap = snapshotDenseFiniteArray(value, dims)
            if (snap) {
                boundValues[field] = snap
            } else {
                errors.push(`${label}: "${field}" must be an array of ${dims} finite numbers for type '${type ?? 'unknown'}'`)
            }
        } else if (dims === 1 && Array.isArray(value)) {
            errors.push(`${label}: "${field}" must be a finite number for scalar type '${type ?? 'unknown'}'`)
        } else {
            errors.push(`${label}: "${field}" must be a finite number${dims > 1 ? ` or an array of ${dims} finite numbers` : ''}`)
        }
    }

    if (boundValues.min !== undefined && boundValues.max !== undefined) {
        const sameForm = (boundValues.min.length === 1) === (boundValues.max.length === 1)
        if (!sameForm) {
            errors.push(`${label}: "min" and "max" must both be scalars or both be arrays`)
        } else {
            const min = boundValues.min
            const max = boundValues.max
            for (let i = 0; i < min.length; i++) {
                if (min[i] > max[i]) {
                    errors.push(`${label}: "min" must not exceed "max"`)
                    break
                }
            }
        }
    }

    // Default containment: broadcast scalar bounds, compare componentwise.
    // Enforce one-sided bounds as well as closed [min, max] ranges.
    const hasMin = boundValues.min !== undefined
    const hasMax = boundValues.max !== undefined
    const dfltSnap = Array.isArray(dflt)
        ? (defaultVecResult && defaultVecResult.attempted ? defaultVecResult.snap : snapshotDenseFiniteArray(dflt))
        : null
    if (dfltSnap && (hasMin || hasMax)) {
        for (let i = 0; i < dfltSnap.length; i++) {
            const min = hasMin ? (boundValues.min.length === 1 ? boundValues.min[0] : boundValues.min[i]) : undefined
            const max = hasMax ? (boundValues.max.length === 1 ? boundValues.max[0] : boundValues.max[i]) : undefined
            if ((min !== undefined && dfltSnap[i] < min) || (max !== undefined && dfltSnap[i] > max)) {
                errors.push(`${label}: default [${joinOwnStrings(dfltSnap, ', ')}] is outside the declared range`)
                break
            }
        }
    } else if (isFiniteNumber(dflt) &&
        (!hasMin || boundValues.min.length === 1) &&
        (!hasMax || boundValues.max.length === 1) &&
        (hasMin || hasMax)) {
        const min = hasMin ? boundValues.min[0] : undefined
        const max = hasMax ? boundValues.max[0] : undefined
        if (min !== undefined && max !== undefined) {
            if (dflt < min || dflt > max) {
                errors.push(`${label}: default ${dflt} is outside the declared range [${min}, ${max}]`)
            }
        } else if (min !== undefined && dflt < min) {
            errors.push(`${label}: default ${dflt} is below the declared min ${min}`)
        } else if (max !== undefined && dflt > max) {
            errors.push(`${label}: default ${dflt} is above the declared max ${max}`)
        }
    }
}

function validateDisplayOrder(order, choiceSelectableKeys, specChoicesIsObj, specEnum, errors, label) {
    const orderCount = Array.isArray(order) ? Math.max(0, safeArrayLength(order)) : 0
    if (!Array.isArray(order) || orderCount === 0) {
        errors.push(`${label}: "displayOrder" must be a non-empty array of strings`)
        return
    }
    const orderEntries = []
    for (let i = 0; i < orderCount; i++) {
        const entry = Object.hasOwn(order, i) ? order[i] : undefined
        if (typeof entry !== 'string' || entry.length === 0) {
            errors.push(`${label}: "displayOrder" entries must be non-empty strings`)
            return
        }
        appendOwnArrayItem(orderEntries, entry)
    }

    let selectableKeys = null
    if (specChoicesIsObj) {
        selectableKeys = choiceSelectableKeys
    } else if (typeof specEnum === 'string' && specEnum) {
        const resolved = resolveStdEnum(specEnum)
        if (resolved && resolved.kind === 'table') {
            selectableKeys = Object.keys(resolved.node)
        }
    } else {
        errors.push(`${label}: "displayOrder" requires "choices" or "enum"`)
        return
    }

    if (!selectableKeys) return

    const selectableSet = createOwnSet(selectableKeys)
    const seenChoices = new Set()
    const seenHeaders = new Set()
    let openHeader = null
    let itemsUnderHeader = 0

    for (const entry of ownArrayItems(orderEntries)) {
        if (entry.endsWith(':')) {
            if (entry.slice(0, -1).trim().length === 0) {
                errors.push(`${label}: "displayOrder" header '${entry}' must have a non-empty label`)
                continue
            }
            if (SET_HAS.call(seenHeaders, entry)) {
                errors.push(`${label}: "displayOrder" contains duplicate header '${entry}'`)
                continue
            }
            if (openHeader !== null && itemsUnderHeader === 0) {
                errors.push(`${label}: "displayOrder" section '${openHeader}' has no choices`)
            }
            SET_ADD.call(seenHeaders, entry)
            openHeader = entry
            itemsUnderHeader = 0
            continue
        }
        if (!SET_HAS.call(selectableSet, entry)) {
            errors.push(`${label}: "displayOrder" references unknown choice '${entry}'`)
            continue
        }
        if (SET_HAS.call(seenChoices, entry)) {
            errors.push(`${label}: "displayOrder" contains duplicate choice '${entry}'`)
            continue
        }
        SET_ADD.call(seenChoices, entry)
        if (openHeader !== null) itemsUnderHeader += 1
    }

    if (openHeader !== null && itemsUnderHeader === 0) {
        errors.push(`${label}: "displayOrder" section '${openHeader}' has no choices`)
    }

    for (const choiceName of ownArrayItems(selectableKeys)) {
        if (!SET_HAS.call(seenChoices, choiceName)) {
            errors.push(`${label}: "displayOrder" is missing choice '${choiceName}'`)
        }
    }
}

function validateGlobals(globals, errors, context, preReadEntries) {
    if (globals === undefined || globals === null) {
        return
    }
    if (!isObj(globals)) {
        errors.push('"globals" must be an object')
        return
    }

    const uniformOwners = new Map()
    for (const { key, spec, specType, specUniform } of ownArrayItems(preReadEntries)) {
        const label = `Global '${key}'`
        if (!isObj(spec)) {
            errors.push(`${label}: must be an object`)
            continue
        }

        for (const field of ownArrayItems(Object.keys(spec))) {
            if (!arrayIncludes(GLOBAL_SPEC_KEYS, field)) {
                errors.push(`${label}: unknown field '${field}'`)
            }
        }

        const specDefault = ownProp(spec, 'default')
        const specMin = ownProp(spec, 'min')
        const specMax = ownProp(spec, 'max')
        const specStep = ownProp(spec, 'step')
        const specInheritsSeed = ownProp(spec, 'inheritsSeed')
        const specRandChoices = ownProp(spec, 'randChoices')
        const specDefine = ownProp(spec, 'define')
        const specColorModeUniform = ownProp(spec, 'colorModeUniform')
        const specUnset = ownProp(spec, 'unset')
        const specUi = ownProp(spec, 'ui')
        const specChoices = ownProp(spec, 'choices')
        const specEnum = ownProp(spec, 'enum')
        const specDisplayOrder = ownProp(spec, 'displayOrder')

        if (!specType) {
            errors.push(`${label}: Missing "type"`)
        } else if (typeof specType !== 'string' || !arrayIncludes(GLOBAL_TYPES, specType)) {
            errors.push(`${label}: Unknown type '${formatDiagnosticValue(specType)}'`)
        }

        let defaultVecResult = null
        if (specDefault !== undefined) {
            defaultVecResult = validateDefault(specType, specDefault, errors, label)
        }

        if (specMin !== undefined || specMax !== undefined) {
            validateRangeBounds(specType, specMin, specMax, specDefault, defaultVecResult, errors, label)
        }

        if (specStep !== undefined && !isFiniteNumber(specStep)) {
            errors.push(`${label}: "step" must be a finite number`)
        }
        for (const field of ownArrayItems(['zero', 'randMin', 'randMax', 'randChance'])) {
            const val = ownProp(spec, field)
            if (val !== undefined && !isFiniteNumber(val)) {
                errors.push(`${label}: "${field}" must be a finite number`)
            }
        }
        if (specType === 'int' && specStep !== undefined && isFiniteNumber(specStep)) {
            if (!isValidDiscreteIntBound(specStep) || specStep <= 0) {
                errors.push(`${label}: "step" must be a positive integer with value < ${DISCRETE_INT_LIMIT} for type 'int'`)
            }
        }
        if (specInheritsSeed !== undefined && specInheritsSeed !== true) {
            errors.push(`${label}: "inheritsSeed" must be true when present`)
        }
        if (specRandChoices !== undefined) {
            if (!isDenseFiniteArray(specRandChoices)) {
                errors.push(`${label}: "randChoices" must be an array of finite numbers`)
            }
        }

        if (specUniform !== undefined && (typeof specUniform !== 'string' || !specUniform)) {
            errors.push(`${label}: "uniform" must be a non-empty string`)
        } else if (typeof specUniform === 'string' && specUniform) {
            const owner = MAP_GET.call(uniformOwners, specUniform)
            if (owner) {
                errors.push(`${label}: uniform '${specUniform}' conflicts with global '${owner}'`)
            } else {
                MAP_SET.call(uniformOwners, specUniform, key)
            }
        }

        if (specDefine !== undefined && (typeof specDefine !== 'string' || !specDefine)) {
            errors.push(`${label}: "define" must be a non-empty string`)
        }

        if (specColorModeUniform !== undefined && (typeof specColorModeUniform !== 'string' || !specColorModeUniform)) {
            errors.push(`${label}: "colorModeUniform" must be a non-empty string`)
        }

        if (specUnset !== undefined) {
            if (!arrayIncludes(INPUT_TEXTURE_TYPES, specType)) {
                errors.push(`${label}: "unset" is only valid for surface, volume, or geometry globals`)
            } else if (!arrayIncludes(UNSET_BEHAVIORS, specUnset)) {
                errors.push(`${label}: "unset" must be one of ${joinOwnStrings(UNSET_BEHAVIORS, ', ')}`)
            } else if (specUnset === 'named') {
                if (typeof specDefault !== 'string' || !specDefault || specDefault === 'none' || specDefault === 'inputTex') {
                    errors.push(`${label}: unset "named" requires a named default resource (not "none" or "inputTex")`)
                }
            } else if (specUnset === 'black' || specUnset === 'own') {
                if (specDefault !== undefined && specDefault !== 'none') {
                    errors.push(`${label}: unset "${specUnset}" requires default "none" (got '${formatDiagnosticValue(specDefault)}')`)
                }
            } else if (specUnset === 'chain') {
                const directChain = specDefault === 'inputTex'
                const activeFlagChain = (specDefault === undefined || specDefault === 'none') && typeof specColorModeUniform === 'string' && specColorModeUniform.length > 0
                if (!directChain && !activeFlagChain) {
                    errors.push(`${label}: unset "chain" requires default "inputTex" or default "none" with colorModeUniform`)
                }
            }
        }

        const hasSpecUiObj = isObj(specUi)
        const specUiControl = hasSpecUiObj ? ownProp(specUi, 'control') : undefined
        if (specUiControl === 'surface' && !arrayIncludes(INPUT_TEXTURE_TYPES, specType)) {
            errors.push(`${label}: ui.control "surface" is only valid for surface, volume, or geometry globals`)
        }

        const specChoicesIsObj = isObj(specChoices)
        let choiceSelectableKeys = null
        if (specChoices !== undefined) {
            if (!specChoicesIsObj) {
                errors.push(`${label}: "choices" must be an object mapping names to values`)
            } else {
                const values = []
                choiceSelectableKeys = []
                const stringType = specType === 'string'
                for (const { 0: choiceName, 1: value } of ownArrayItems(Object.entries(specChoices))) {
                    if (value === null) continue // Section headers in dropdown menus.
                    appendOwnArrayItem(choiceSelectableKeys, choiceName)
                    if (stringType && typeof value !== 'string') {
                        errors.push(`${label}: choices['${choiceName}'] must be a string for type 'string'`)
                    } else if (!stringType && !isFiniteNumber(value)) {
                        errors.push(`${label}: choices['${choiceName}'] must be a number or null`)
                    } else if (specType === 'int' && !isValidDiscreteIntBound(value)) {
                        errors.push(`${label}: choices['${choiceName}'] must be an integer with magnitude < ${DISCRETE_INT_LIMIT}`)
                    } else {
                        appendOwnArrayItem(values, value)
                    }
                }
                const hasDefault = stringType ? typeof specDefault === 'string' : isFiniteNumber(specDefault)
                if (values.length > 0 && hasDefault && !arrayIncludes(values, specDefault)) {
                    errors.push(`${label}: default ${specDefault} is not among the declared choice values`)
                }
            }
        }

        if (specEnum !== undefined) {
            if (typeof specEnum !== 'string' || !specEnum) {
                errors.push(`${label}: "enum" must be a non-empty string`)
            } else {
                const resolved = resolveStdEnum(specEnum)
                if (!resolved || resolved.kind !== 'table') {
                    errors.push(`${label}: enum '${specEnum}' does not resolve to a std enum table`)
                }
            }
        }

        if (specDisplayOrder !== undefined) {
            validateDisplayOrder(specDisplayOrder, choiceSelectableKeys, specChoicesIsObj, specEnum, errors, label)
        }

        if (specUi !== undefined) {
            validateUi(specUi, errors, `${label}.ui`, context, specUiControl, hasSpecUiObj)
        }
    }
}

function validateTextureMap(textures, errors, containerName, entries = null) {
    if (textures === undefined) {
        return undefined
    }
    if (!isObj(textures)) {
        errors.push(`"${containerName}" must be an object`)
        return textures
    }
    const snapshot = Object.create(null)
    for (const { 0: name, 1: spec } of ownArrayItems(entries ?? Object.entries(textures))) {
        const label = `Texture '${name}'`
        if (!isObj(spec)) {
            errors.push(`${label}: must be an object`)
            continue
        }
        for (const key of ownArrayItems(Object.keys(spec))) {
            if (!arrayIncludes(TEXTURE_SPEC_KEYS, key)) {
                errors.push(`${label}: unknown field '${key}'`)
            }
        }
        const snapSpec = Object.create(null)
        for (const dim of ownArrayItems(['width', 'height'])) {
            const dimVal = ownProp(spec, dim)
            if (dimVal !== undefined) {
                snapSpec[dim] = dimVal
                validateDimSpec(dimVal, errors, `${label}.${dim}`)
            }
        }
        const depth = ownProp(spec, 'depth')
        if (depth !== undefined && (!isFiniteNumber(depth) || depth <= 0)) {
            errors.push(`${label}: "depth" must be a positive finite number`)
        }
        const format = ownProp(spec, 'format')
        if (format !== undefined) {
            if (typeof format !== 'string' || !arrayIncludes(FORMATS, format)) {
                errors.push(`${label}: unknown format '${formatDiagnosticValue(format)}'`)
            }
        }
        const is3D = ownProp(spec, 'is3D')
        if (is3D !== undefined && typeof is3D !== 'boolean') {
            errors.push(`${label}: "is3D" must be a boolean`)
        }
        const filter = ownProp(spec, 'filter')
        if (filter !== undefined) {
            if (containerName !== 'textures3d') {
                errors.push(`${label}: "filter" is only supported on 3D texture specs ("textures3d")`)
            } else if (!arrayIncludes(TEXTURE_FILTERS, filter)) {
                errors.push(`${label}: unknown filter '${formatDiagnosticValue(filter)}' (expected 'nearest' or 'linear')`)
            }
        }
        const mipmaps = ownProp(spec, 'mipmaps')
        if (mipmaps !== undefined) {
            if (containerName === 'textures3d') {
                errors.push(`${label}: "mipmaps" is only supported on 2D texture specs ("textures")`)
            } else if (typeof mipmaps !== 'boolean') {
                errors.push(`${label}: "mipmaps" must be a boolean`)
            }
        }
        const persistent = ownProp(spec, 'persistent')
        if (persistent !== undefined) {
            snapSpec.persistent = persistent
            if (containerName === 'textures3d') {
                errors.push(`${label}: "persistent" is only supported on 2D texture specs ("textures")`)
            } else if (typeof persistent !== 'boolean') {
                errors.push(`${label}: "persistent" must be a boolean`)
            }
        }
        snapshot[name] = snapSpec
    }
    return snapshot
}

function referencesGlobal(name, context) {
    return context.globalKeys.has(name) || context.globalUniformNames.has(name)
}

function validatePass(pass, index, errors, context) {
    const label = `Pass ${index}`
    if (!isObj(pass)) {
        errors.push(`${label}: must be an object`)
        return pass
    }
    const passSnap = Object.create(null)

    const passProgram = ownProp(pass, 'program')
    if (!passProgram || typeof passProgram !== 'string') {
        errors.push(`${label}: Missing "program" string`)
    }

    for (const key of ownArrayItems(Object.keys(pass))) {
        if (!arrayIncludes(PASS_KEYS, key)) {
            errors.push(`${label}: unknown field '${key}'`)
        }
    }

    const passName = ownProp(pass, 'name')
    if (passName !== undefined && (typeof passName !== 'string' || !passName)) {
        errors.push(`${label}: "name" must be a non-empty string`)
    }
    const passEntryPoint = ownProp(pass, 'entryPoint')
    if (passEntryPoint !== undefined && (typeof passEntryPoint !== 'string' || !passEntryPoint)) {
        errors.push(`${label}: "entryPoint" must be a non-empty string`)
    }
    const passType = ownProp(pass, 'type')
    if (passType !== undefined && !arrayIncludes(PASS_TYPES, passType)) {
        errors.push(`${label}: unknown pass type '${formatDiagnosticValue(passType)}'`)
    }
    const passDrawMode = ownProp(pass, 'drawMode')
    if (passDrawMode !== undefined) {
        passSnap.drawMode = passDrawMode
        if (!arrayIncludes(DRAW_MODES, passDrawMode)) {
            errors.push(`${label}: unknown drawMode '${formatDiagnosticValue(passDrawMode)}'`)
        }
    }
    const passDrawBuffers = ownProp(pass, 'drawBuffers')
    if (passDrawBuffers !== undefined &&
        (!Number.isSafeInteger(passDrawBuffers) || passDrawBuffers < 1)) {
        errors.push(`${label}: "drawBuffers" must be a positive integer`)
    }
    const passCount = ownProp(pass, 'count')
    if (passCount !== undefined) {
        if (typeof passCount === 'string') {
            if (!arrayIncludes(['auto', 'screen', 'input'], passCount)) {
                errors.push(`${label}: unknown count '${passCount}'`)
            }
        } else if (!Number.isSafeInteger(passCount) || passCount < 1) {
            errors.push(`${label}: "count" must be a positive integer, 'auto', 'screen', or 'input'`)
        }
    }
    const passCountUniform = ownProp(pass, 'countUniform')
    if (passCountUniform !== undefined) {
        if (typeof passCountUniform !== 'string' || !passCountUniform) {
            errors.push(`${label}: "countUniform" must be a non-empty string`)
        } else if (!referencesGlobal(passCountUniform, context)) {
            errors.push(`${label}: countUniform '${passCountUniform}' does not reference a declared global`)
        }
    }
    const passRepeat = ownProp(pass, 'repeat')
    if (passRepeat !== undefined) {
        if (typeof passRepeat === 'string') {
            if (!passRepeat) {
                errors.push(`${label}: "repeat" string must name a uniform`)
            }
        } else if (!Number.isSafeInteger(passRepeat) || passRepeat < 1) {
            errors.push(`${label}: "repeat" must be a positive integer or a uniform name string`)
        }
    }
    const passBlend = ownProp(pass, 'blend')
    if (passBlend !== undefined) {
        let validBlendArray = false
        let blendSnap = passBlend
        if (Array.isArray(passBlend) && passBlend.length === 2 && Object.hasOwn(passBlend, 0)) {
            const srcFactor = passBlend[0]
            if (typeof srcFactor === 'string' && Boolean(srcFactor) && Object.hasOwn(passBlend, 1)) {
                const dstFactor = passBlend[1]
                validBlendArray = typeof dstFactor === 'string' && Boolean(dstFactor)
                if (validBlendArray) blendSnap = [srcFactor, dstFactor]
            }
        }
        passSnap.blend = blendSnap
        if (typeof passBlend !== 'boolean' && !validBlendArray) {
            errors.push(`${label}: "blend" must be a boolean or [src, dst] factor strings`)
        }
    }
    const passClear = ownProp(pass, 'clear')
    if (passClear !== undefined) {
        passSnap.clear = passClear
        if (typeof passClear !== 'boolean') {
            errors.push(`${label}: "clear" must be a boolean`)
        }
    }
    const passSamplerTypes = ownProp(pass, 'samplerTypes')
    if (passSamplerTypes !== undefined) {
        if (!isObj(passSamplerTypes)) {
            errors.push(`${label}: "samplerTypes" must be an object mapping sampler names to sampler types`)
        } else {
            for (const { 0: name, 1: type } of ownArrayItems(Object.entries(passSamplerTypes))) {
                if (!arrayIncludes(SAMPLER_TYPES, type)) {
                    errors.push(`${label}: samplerTypes '${name}' must be one of ${joinOwnStrings(SAMPLER_TYPES, ', ')}`)
                }
            }
        }
    }
    const passWorkgroups = ownProp(pass, 'workgroups')
    if (passWorkgroups !== undefined) {
        const workgroupCount = Array.isArray(passWorkgroups) ? Math.max(0, safeArrayLength(passWorkgroups)) : 0
        let validWorkgroups = Array.isArray(passWorkgroups) && workgroupCount >= 1 && workgroupCount <= 3
        if (validWorkgroups) {
            for (let i = 0; i < workgroupCount; i++) {
                if (!Object.hasOwn(passWorkgroups, i)) {
                    validWorkgroups = false
                    break
                }
                const v = passWorkgroups[i]
                if (!((Number.isSafeInteger(v) && v >= 1) || (typeof v === 'string' && v))) {
                    validWorkgroups = false
                    break
                }
            }
        }
        if (!validWorkgroups) {
            // A dispatch of zero, negative or fractional workgroups runs nothing.
            errors.push(`${label}: "workgroups" must be an array of 1-3 positive integers or uniform names`)
        }
    }
    const passStorageBuffers = ownProp(pass, 'storageBuffers')
    if (passStorageBuffers !== undefined && !isObj(passStorageBuffers)) {
        errors.push(`${label}: "storageBuffers" must be an object`)
    }
    const { declaredTextures, externalTexture: sourceExternalTexture } = context
    const isTextureTarget = ref => declaredTextures.has(ref) ||
        (ref.startsWith(FEEDBACK_PREFIX) && ref.length > FEEDBACK_PREFIX.length) ||
        (ref.startsWith('global_') && ref.length > 'global_'.length)

    const passStorageTextures = ownProp(pass, 'storageTextures')
    if (passStorageTextures !== undefined) {
        if (!isObj(passStorageTextures)) {
            errors.push(`${label}: "storageTextures" must be an object`)
        } else {
            const storageTexSnap = Object.create(null)
            for (const { 0: binding, 1: texRef } of ownArrayItems(Object.entries(passStorageTextures))) {
                storageTexSnap[binding] = texRef
                if (typeof texRef !== 'string' || !texRef) {
                    errors.push(`${label}: storageTextures['${binding}'] must be a non-empty texture reference string`)
                } else if (texRef !== 'outputTex' && !isTextureTarget(texRef)) {
                    errors.push(`${label}: storageTextures['${binding}'] references unsupported output '${texRef}'`)
                }
            }
            passSnap.storageTextures = storageTexSnap
        }
    }
    const passViewport = ownProp(pass, 'viewport')
    if (passViewport !== undefined) {
        if (!isObj(passViewport)) {
            passSnap.viewport = passViewport
            errors.push(`${label}: "viewport" must be an object`)
        } else {
            const viewportSnap = Object.create(null)
            for (const key of ownArrayItems(Object.keys(passViewport))) {
                const isDimKey = key === 'width' || key === 'height' || key === 'w' || key === 'h'
                const isCoordKey = key === 'x' || key === 'y'
                if (!isDimKey && !isCoordKey) {
                    errors.push(`${label}.viewport: unknown field '${key}'`)
                    continue
                }
                if (!Object.prototype.propertyIsEnumerable.call(passViewport, key)) continue
                const val = passViewport[key]
                viewportSnap[key] = val
                if (isDimKey) {
                    validateDimSpec(val, errors, `${label}.viewport.${key}`)
                } else if (!isFiniteNumber(val)) {
                    errors.push(`${label}.viewport.${key} must be a finite number`)
                }
            }
            passSnap.viewport = viewportSnap
        }
    }
    const passConditions = ownProp(pass, 'conditions')
    if (passConditions !== undefined) {
        passSnap.conditions = passConditions
        if (!isObj(passConditions)) {
            errors.push(`${label}: "conditions" must be an object`)
        } else {
            for (const key of ownArrayItems(Object.keys(passConditions))) {
                if (!arrayIncludes(CONDITION_CONTAINER_KEYS, key)) {
                    errors.push(`${label}.conditions: unknown field '${key}'`)
                }
            }
            for (const listKey of ownArrayItems(CONDITION_CONTAINER_KEYS)) {
                const list = ownProp(passConditions, listKey)
                if (list === undefined) continue
                if (!Array.isArray(list)) {
                    errors.push(`${label}.conditions.${listKey} must be an array`)
                    continue
                }
                const listCount = safeArrayLength(list, errors, label)
                for (let i = 0; i < listCount; i++) {
                    const condition = Object.hasOwn(list, i) ? list[i] : undefined
                    if (!isObj(condition)) {
                        errors.push(`${label}.conditions.${listKey}: condition must be an object`)
                        continue
                    }
                    for (const key of ownArrayItems(Object.keys(condition))) {
                        if (key !== 'uniform' && key !== 'equals') {
                            errors.push(`${label}.conditions.${listKey}: unknown condition field '${key}'`)
                        }
                    }
                    const condUniform = ownProp(condition, 'uniform')
                    if (typeof condUniform !== 'string' || !condUniform) {
                        errors.push(`${label}.conditions.${listKey}: "uniform" must be a non-empty string`)
                    } else if (!referencesGlobal(condUniform, context)) {
                        errors.push(`${label}.conditions.${listKey}: uniform '${condUniform}' does not reference a declared global`)
                    }
                    if (ownProp(condition, 'equals') === undefined) {
                        errors.push(`${label}.conditions.${listKey}: condition requires an "equals" value`)
                    }
                }
            }
        }
    }

    const passUniforms = ownProp(pass, 'uniforms')
    if (passUniforms !== undefined) {
        if (!isObj(passUniforms)) {
            errors.push(`${label}: "uniforms" must be an object`)
        } else {
            for (const { 0: uniformName, 1: value } of ownArrayItems(Object.entries(passUniforms))) {
                // Numeric literals are preserved; strings name runtime uniforms.
                if (!isFiniteNumber(value) && (typeof value !== 'string' || !value)) {
                    errors.push(`${label}: uniforms['${uniformName}'] must be a finite number or a non-empty string`)
                }
            }
        }
    }

    const passDefines = ownProp(pass, 'defines')
    if (passDefines !== undefined) {
        if (!isObj(passDefines)) {
            errors.push(`${label}: "defines" must be an object`)
        } else {
            for (const { 0: key, 1: value } of ownArrayItems(Object.entries(passDefines))) {
                if (typeof value !== 'string' && !isFiniteNumber(value)) {
                    errors.push(`${label}: defines['${key}'] must be a string or finite number`)
                }
            }
        }
    }

    const passInputs = ownProp(pass, 'inputs')
    if (passInputs !== undefined) {
        if (!isObj(passInputs)) {
            errors.push(`${label}: "inputs" must be an object`)
        } else {
            const inputsSnap = Object.create(null)
            for (const { 0: uniformName, 1: texRef } of ownArrayItems(Object.entries(passInputs))) {
                inputsSnap[uniformName] = texRef
                if (typeof texRef !== 'string' || !texRef) {
                    errors.push(`${label}: inputs['${uniformName}'] must be a non-empty texture reference string`)
                    continue
                }
                if (PIPELINE_INPUTS.has(texRef)) continue
                if (/^o[0-7]$/.test(texRef)) continue
                if (isTextureTarget(texRef)) continue
                if (context.textureGlobalKeys.has(texRef)) continue
                if (typeof sourceExternalTexture === 'string' && texRef === sourceExternalTexture) continue
                errors.push(`${label}: inputs['${uniformName}'] references unsupported texture '${texRef}'`)
            }
            passSnap.inputs = inputsSnap
        }
    }

    const passOutputs = ownProp(pass, 'outputs')
    if (passOutputs !== undefined) {
        if (!isObj(passOutputs)) {
            errors.push(`${label}: "outputs" must be an object`)
        } else {
            const outputsSnap = Object.create(null)
            for (const { 0: attachment, 1: texRef } of ownArrayItems(Object.entries(passOutputs))) {
                outputsSnap[attachment] = texRef
                if (typeof texRef !== 'string' || !texRef) {
                    errors.push(`${label}: outputs['${attachment}'] must be a non-empty texture reference string`)
                    continue
                }
                if (PIPELINE_OUTPUTS.has(texRef) || isTextureTarget(texRef)) continue
                errors.push(`${label}: outputs['${attachment}'] references unsupported output '${texRef}'`)
            }
            passSnap.outputs = outputsSnap
        }
    }
    return passSnap
}

function formatThrownError(error) {
    if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
        try {
            const message = isObj(error)
                ? nonObjectProtoProp(error, 'message')
                : (Object.hasOwn(error, 'message') ? error.message : undefined)
            if (message !== undefined && message !== null) return formatDiagnosticValue(message)
        } catch {
            // Fall through to formatting the thrown value directly.
        }
    }
    return formatDiagnosticValue(error)
}

export function validateEffectDefinition(def) {
    const messages = []
    const errors = { push(message) { appendOwnArrayItem(messages, message) } }

    if (!def) {
        return ['Effect definition is null or undefined']
    }

    if (Array.isArray(def) || ArrayBuffer.isView(def)) {
        const kind = Array.isArray(def) ? 'an array' : 'a buffer view'
        errors.push(`Effect definition must be a plain object or Effect instance, not ${kind}`)
        return messages
    }

    if (!isObj(def) && typeof def !== 'function') {
        errors.push(`Effect definition must be a plain object or Effect instance, not ${typeof def}`)
        return messages
    }

    try {
        validateEffectDefinitionBody(def, errors)
    } catch (error) {
        errors.push(`Effect definition could not be read: ${formatThrownError(error)}`)
    }
    return messages
}

function validateEffectDefinitionBody(def, errors) {

    // Effect instances and subclass constructors carry legitimate extra state
    // (runtime caches, counters, prototype methods, loaded shaders), so
    // top-level unknown-field diagnosis runs on plain definition objects only.
    // Nested declarative containers (globals/passes/textures/ui) are fully
    // diagnosed on every input shape.
    let source = def
    let diagnoseTopLevelUnknowns = true
    if (typeof def === 'function' && def.prototype instanceof Effect) {
        diagnoseTopLevelUnknowns = false
        const merged = Object.create(null)
        for (const key of ownArrayItems(Object.getOwnPropertyNames(def.prototype))) {
            if (key === 'constructor') continue
            const desc = Object.getOwnPropertyDescriptor(def.prototype, key)
            if (desc && 'value' in desc) merged[key] = desc.value
        }
        for (const key of ownArrayItems(Object.getOwnPropertyNames(def))) {
            const desc = Object.getOwnPropertyDescriptor(def, key)
            if (desc && 'value' in desc) merged[key] = desc.value
        }
        source = merged
    } else if (def instanceof Effect) {
        diagnoseTopLevelUnknowns = false
        source = def
    }

    const sourceGlobals = nonObjectProtoProp(source, 'globals')
    const sourceExternalTexture = nonObjectProtoProp(source, 'externalTexture')
    const globalEntries = []
    const globalsTypeSnapshot = isObj(sourceGlobals) ? Object.create(null) : sourceGlobals
    const context = {
        globalKeys: new Set(),
        textureGlobalKeys: new Set(),
        globalUniformNames: new Set(),
        declaredTextures: new Set(),
        externalTexture: sourceExternalTexture
    }
    if (isObj(sourceGlobals)) {
        for (const { 0: key, 1: spec } of ownArrayItems(Object.entries(sourceGlobals))) {
            SET_ADD.call(context.globalKeys, key)
            const specType = isObj(spec) ? ownProp(spec, 'type') : undefined
            const specUniform = isObj(spec) ? ownProp(spec, 'uniform') : undefined
            appendOwnArrayItem(globalEntries, { key, spec, specType, specUniform })
            globalsTypeSnapshot[key] = isObj(spec) ? { type: specType } : spec
            if (arrayIncludes(INPUT_TEXTURE_TYPES, specType)) SET_ADD.call(context.textureGlobalKeys, key)
            if (typeof specUniform === 'string' && specUniform) {
                SET_ADD.call(context.globalUniformNames, specUniform)
            }
        }
    }

    // --- name (existing message preserved) ---
    const sourceName = nonObjectProtoProp(source, 'name')
    if (typeof sourceName !== 'string' || !sourceName) {
        errors.push('Missing or invalid "name" property')
    }

    // --- simple typed metadata ---
    const sourceNamespace = nonObjectProtoProp(source, 'namespace')
    if (sourceNamespace !== undefined && (typeof sourceNamespace !== 'string' || !sourceNamespace)) {
        errors.push('"namespace" must be a non-empty string')
    }
    const sourceFunc = nonObjectProtoProp(source, 'func')
    if (sourceFunc !== undefined && (typeof sourceFunc !== 'string' || !sourceFunc)) {
        errors.push('"func" must be a non-empty string')
    }
    const sourceDescription = nonObjectProtoProp(source, 'description')
    if (sourceDescription !== undefined && typeof sourceDescription !== 'string') {
        errors.push('"description" must be a string')
    }
    const sourceFeature = nonObjectProtoProp(source, 'feature')
    if (sourceFeature !== undefined && !(typeof sourceFeature === 'string' && Object.hasOwn(FEATURES, sourceFeature))) {
        errors.push(`"feature" must be a feature ID of the stability registry, got ${formatFeatureValue(sourceFeature)}`)
    }
    const sourceTags = nonObjectProtoProp(source, 'tags')
    if (sourceTags !== undefined) {
        if (!Array.isArray(sourceTags)) {
            errors.push('"tags" must be an array of tag strings')
        } else {
            const tagCount = safeArrayLength(sourceTags, errors, 'tags')
            for (let i = 0; i < tagCount; i++) {
                const tag = Object.hasOwn(sourceTags, i) ? sourceTags[i] : undefined
                if (typeof tag !== 'string' || !tag) {
                    errors.push('"tags" must contain non-empty strings')
                } else if (!arrayIncludes(VALID_TAGS, tag)) {
                    errors.push(`Unknown tag '${tag}'`)
                }
            }
        }
    }
    const sourceOpenCategories = nonObjectProtoProp(source, 'openCategories')
    if (sourceOpenCategories !== undefined) {
        let validOpenCategories = Array.isArray(sourceOpenCategories)
        if (validOpenCategories) {
            const openCount = safeArrayLength(sourceOpenCategories, errors, 'openCategories')
            for (let i = 0; i < openCount; i++) {
                if (!Object.hasOwn(sourceOpenCategories, i) || typeof sourceOpenCategories[i] !== 'string') {
                    validOpenCategories = false
                    break
                }
            }
        }
        if (!validOpenCategories) {
            errors.push('"openCategories" must be an array of strings')
        }
    }
    const sourceDefaultProgram = nonObjectProtoProp(source, 'defaultProgram')
    if (sourceDefaultProgram !== undefined && typeof sourceDefaultProgram !== 'string') {
        errors.push('"defaultProgram" must be a string')
    }
    const sourceLoopLevel = nonObjectProtoProp(source, 'loopLevel')
    if (sourceLoopLevel !== undefined && !arrayIncludes(LOOP_LEVELS, sourceLoopLevel)) {
        errors.push(`"loopLevel" must be one of: ${joinOwnStrings(LOOP_LEVELS, ', ')}`)
    }
    const sourceHidden = nonObjectProtoProp(source, 'hidden')
    if (sourceHidden !== undefined && typeof sourceHidden !== 'boolean') {
        errors.push('"hidden" must be a boolean')
    }
    const sourceDeprecatedBy = nonObjectProtoProp(source, 'deprecatedBy')
    if (sourceDeprecatedBy !== undefined && (typeof sourceDeprecatedBy !== 'string' || !sourceDeprecatedBy)) {
        errors.push('"deprecatedBy" must be a non-empty string')
    }
    if (sourceExternalTexture !== undefined && (typeof sourceExternalTexture !== 'string' || !sourceExternalTexture)) {
        errors.push('"externalTexture" must be a non-empty string')
    }
    const sourceExternalMesh = nonObjectProtoProp(source, 'externalMesh')
    if (sourceExternalMesh !== undefined && (typeof sourceExternalMesh !== 'string' || !sourceExternalMesh)) {
        errors.push('"externalMesh" must be a non-empty string')
    }
    const sourceBuiltinMeshes = nonObjectProtoProp(source, 'builtinMeshes')
    if (sourceBuiltinMeshes !== undefined) {
        if (!isObj(sourceBuiltinMeshes)) {
            errors.push('"builtinMeshes" must be an object')
        } else {
            for (const { 0: key, 1: value } of ownArrayItems(Object.entries(sourceBuiltinMeshes))) {
                if (typeof value !== 'string' || !value) {
                    errors.push(`builtinMeshes['${key}'] must be a non-empty string`)
                }
            }
        }
    }
    for (const field of ownArrayItems(['outputTex', 'outputTex3d', 'outputGeo', 'outputXyz', 'outputVel', 'outputRgba'])) {
        const val = nonObjectProtoProp(source, field)
        if (val !== undefined && (typeof val !== 'string' || !val.trim())) {
            errors.push(`"${field}" must be a non-empty string`)
        }
    }

    // --- lifecycle hooks must be functions ---
    for (const hook of ownArrayItems(['onInit', 'onUpdate', 'onDestroy', 'asyncInit'])) {
        const value = nonObjectProtoProp(source, hook)
        if (value !== undefined && typeof value !== 'function') {
            errors.push(`"${hook}" must be a function`)
        }
    }

    // --- globals ---
    validateGlobals(sourceGlobals, errors, context, globalEntries)

    // Snapshot texture maps once after globals validation so declaredTextures,
    // validateTextureMap, and tiling validation all observe the exact same entries.
    const sourceTextures = nonObjectProtoProp(source, 'textures')
    const sourceTextures3d = nonObjectProtoProp(source, 'textures3d')
    const textureEntries = isObj(sourceTextures) ? Object.entries(sourceTextures) : null
    const texture3dEntries = isObj(sourceTextures3d) ? Object.entries(sourceTextures3d) : null
    if (textureEntries) {
        for (const { 0: name } of ownArrayItems(textureEntries)) SET_ADD.call(context.declaredTextures, name)
    }
    if (texture3dEntries) {
        for (const { 0: name } of ownArrayItems(texture3dEntries)) SET_ADD.call(context.declaredTextures, name)
    }

    // --- passes ---
    const sourcePasses = nonObjectProtoProp(source, 'passes')
    const passCount = Array.isArray(sourcePasses) ? Math.max(0, safeArrayLength(sourcePasses)) : 0
    let passesSnapshot = sourcePasses
    if (!Array.isArray(sourcePasses) || passCount === 0) {
        errors.push('Missing or empty "passes" array')
    } else {
        passesSnapshot = []
        for (let index = 0; index < passCount; index++) {
            const pass = Object.hasOwn(sourcePasses, index) ? sourcePasses[index] : undefined
            appendOwnArrayItem(passesSnapshot, validatePass(pass, index, errors, context))
        }
    }

    // --- textures ---
    const texturesSnap = validateTextureMap(sourceTextures, errors, 'textures', textureEntries)
    const textures3dSnap = validateTextureMap(sourceTextures3d, errors, 'textures3d', texture3dEntries)

    // --- cooperating groups ---
    const sourceCooperatingGroups = nonObjectProtoProp(source, 'cooperatingGroups')
    if (sourceCooperatingGroups !== undefined) {
        const groupCount = Array.isArray(sourceCooperatingGroups) ? Math.max(0, safeArrayLength(sourceCooperatingGroups)) : 0
        if (!Array.isArray(sourceCooperatingGroups) || groupCount === 0) {
            errors.push('"cooperatingGroups" must be a non-empty array')
        } else {
            const seenGroups = new Set()
            for (let i = 0; i < groupCount; i++) {
                const entry = Object.hasOwn(sourceCooperatingGroups, i) ? sourceCooperatingGroups[i] : undefined
                const label = `cooperatingGroups[${i}]`
                if (!isObj(entry)) {
                    errors.push(`${label}: must be an object`)
                    continue
                }
                for (const key of ownArrayItems(Object.keys(entry))) {
                    if (!COOPERATING_GROUP_KEYS.has(key)) {
                        errors.push(`${label}: unknown field '${key}'`)
                    }
                }
                const entryGroup = ownProp(entry, 'group')
                const entryRole = ownProp(entry, 'role')
                const entryResources = ownProp(entry, 'resources')
                if (typeof entryGroup !== 'string' || !IDENTIFIER_RE.test(entryGroup)) {
                    errors.push(`${label}: "group" must be a DSL identifier`)
                } else if (SET_HAS.call(seenGroups, entryGroup)) {
                    errors.push(`${label}: duplicate group '${entryGroup}'`)
                } else {
                    SET_ADD.call(seenGroups, entryGroup)
                }
                if (!arrayIncludes(COOPERATING_GROUP_ROLES, entryRole)) {
                    errors.push(`${label}: "role" must be one of ${joinOwnStrings(COOPERATING_GROUP_ROLES, ', ')}`)
                }
                if (!isObj(entryResources) || Object.keys(entryResources).length === 0) {
                    errors.push(`${label}: "resources" must be a non-empty object`)
                } else {
                    for (const { 0: texName, 1: access } of ownArrayItems(Object.entries(entryResources))) {
                        if (!texName.startsWith('global_') || texName.length <= 'global_'.length) {
                            errors.push(`${label}: resource '${texName}' must be a global_* texture name`)
                        }
                        if (!arrayIncludes(COOPERATING_RESOURCE_ROLES, access)) {
                            errors.push(`${label}: resource '${texName}' role '${formatDiagnosticValue(access)}' must be one of ${joinOwnStrings(COOPERATING_RESOURCE_ROLES, ', ')}`)
                        }
                    }
                }
            }
        }
    }

    // --- shaders ---
    const sourceShaders = nonObjectProtoProp(source, 'shaders')
    if (sourceShaders !== undefined) {
        if (!isObj(sourceShaders)) {
            errors.push('"shaders" must be an object mapping program names to shader maps')
        } else {
            for (const { 0: prog, 1: shaders } of ownArrayItems(Object.entries(sourceShaders))) {
                if (!isObj(shaders)) {
                    errors.push(`shaders['${prog}'] must be an object`)
                }
            }
        }
    }

    // --- uniform layouts ---
    const sourceUniformLayout = nonObjectProtoProp(source, 'uniformLayout')
    if (sourceUniformLayout !== undefined) {
        validateUniformLayout(sourceUniformLayout, errors, 'uniformLayout')
    }
    const sourceUniformLayouts = nonObjectProtoProp(source, 'uniformLayouts')
    if (sourceUniformLayouts !== undefined) {
        if (!isObj(sourceUniformLayouts)) {
            errors.push('"uniformLayouts" must be an object mapping program names to layouts')
        } else {
            for (const { 0: prog, 1: layout } of ownArrayItems(Object.entries(sourceUniformLayouts))) {
                validateUniformLayout(layout, errors, `uniformLayouts['${prog}']`)
            }
        }
    }

    // --- param aliases ---
    const sourceParamAliases = nonObjectProtoProp(source, 'paramAliases')
    if (sourceParamAliases !== undefined) {
        if (!isObj(sourceParamAliases)) {
            errors.push('"paramAliases" must be an object mapping aliases to global names')
        } else {
            for (const { 0: alias, 1: target } of ownArrayItems(Object.entries(sourceParamAliases))) {
                if (!alias) {
                    errors.push('paramAliases key must be a non-empty string')
                } else if (typeof target !== 'string' || !target) {
                    errors.push(`paramAliases['${alias}'] must be a non-empty string`)
                } else if (alias === target) {
                    errors.push(`paramAliases['${alias}'] cannot alias itself (self-referential alias)`)
                } else if (!context.globalKeys.has(target)) {
                    errors.push(`paramAliases['${alias}'] references unknown global '${target}'`)
                }
            }
        }
    }

    // --- tiling declaration & state/history consistency ---
    const tilingSource = Object.create(null)
    const sourceTiling = nonObjectProtoProp(source, 'tiling')
    const sourceTilingReason = nonObjectProtoProp(source, 'tilingReason')
    const sourceSamplingRadius = nonObjectProtoProp(source, 'samplingRadius')
    if (sourceTiling !== undefined) tilingSource.tiling = sourceTiling
    if (sourceTilingReason !== undefined) tilingSource.tilingReason = sourceTilingReason
    if (sourceSamplingRadius !== undefined) tilingSource.samplingRadius = sourceSamplingRadius
    if (globalsTypeSnapshot !== undefined) tilingSource.globals = globalsTypeSnapshot
    if (texturesSnap !== undefined) tilingSource.textures = texturesSnap
    if (textures3dSnap !== undefined) tilingSource.textures3d = textures3dSnap
    if (passesSnapshot !== undefined) tilingSource.passes = passesSnapshot
    if (sourceExternalMesh !== undefined) tilingSource.externalMesh = sourceExternalMesh
    for (const d of ownArrayItems(validateTilingDeclaration(tilingSource))) {
        errors.push(d.message)
    }

    // --- top-level unknown-field diagnosis (plain definition objects only) ---
    if (diagnoseTopLevelUnknowns) {
        for (const key of ownArrayItems(Object.keys(def))) {
            if (!TOP_LEVEL_KEYS.has(key)) {
                errors.push(`Unknown definition field '${key}'`)
            }
        }
    }
}
