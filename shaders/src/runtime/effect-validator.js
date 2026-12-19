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

const COOPERATING_GROUP_KEYS = new Set(COOPERATING_GROUP_KEY_LIST)
const IDENTIFIER_RE = new RegExp(IDENTIFIER_PATTERN)

// The declaration grammar is shared with the Portable normalizer, the
// generated schema and the documentation tests (shaders/src/portable/grammar.js).
const LAYOUT_ENTRY_KEYS = new Set(LAYOUT_ENTRY_KEY_LIST)

const BYTE_LAYOUT_KEYS = new Set(BYTE_LAYOUT_KEY_LIST)

const DIM_SPEC_KEYS = new Set(DIM_SPEC_KEY_LIST)

const TOP_LEVEL_KEYS = new Set(TOP_LEVEL_KEY_LIST)

const PIPELINE_INPUTS = new Set(PIPELINE_INPUT_LIST)

const PIPELINE_OUTPUTS = new Set(PIPELINE_OUTPUT_LIST)

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function isObj(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isObj(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value)
}

function isDenseFiniteArray(value, expectedLength = null) {
    if (!Array.isArray(value)) return false
    if (expectedLength !== null && value.length !== expectedLength) return false
    for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i) || !isFiniteNumber(value[i])) return false
    }
    return true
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
    for (const part of pathStr.split('.')) {
        if (node && typeof node === 'object' && Object.hasOwn(node, part) && node[part] !== undefined) {
            node = node[part]
        } else {
            return null
        }
    }
    if (node && typeof node === 'object' && Object.hasOwn(node, 'value') && node.value !== undefined) {
        return { kind: 'leaf', value: node.value }
    }
    if (node && typeof node === 'object') {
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
        if (DIM_KEYWORDS.includes(spec)) return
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
        for (const key of Object.keys(spec)) {
            if (!DIM_SPEC_KEYS.has(key)) {
                errors.push(`${label}: unknown dimension field '${key}'`)
            }
        }
        const specParam = ownProp(spec, 'param')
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
        const specScreenDivide = ownProp(spec, 'screenDivide')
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
        const specScale = ownProp(spec, 'scale')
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
                    for (const key of Object.keys(specClamp)) {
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
        for (let i = 0; i < layout.length; i++) {
            const entry = Object.hasOwn(layout, i) ? layout[i] : undefined
            if (isObj(entry)) entries.push(entry)
            validateLayoutEntry(entry, errors, `${label}[${i}]`)
        }
        checkLayoutConflicts(entries, errors, label)
        return
    }
    if (!isObj(layout)) {
        errors.push(`${label}: must be an object or array layout`)
        return
    }
    if (layout.type === 'byte') {
        if (!Array.isArray(layout.layout)) {
            errors.push(`${label}: byte layout requires a "layout" array`)
            return
        }
        for (const key of Object.keys(layout)) {
            if (key !== 'type' && key !== 'layout') {
                errors.push(`${label}: unknown byte-layout field '${key}'`)
            }
        }
        const byteEntries = []
        for (let i = 0; i < layout.layout.length; i++) {
            const entry = Object.hasOwn(layout.layout, i) ? layout.layout[i] : undefined
            const entryLabel = `${label}.layout[${i}]`
            if (!isObj(entry)) {
                errors.push(`${entryLabel}: entry must be an object`)
                continue
            }
            for (const key of Object.keys(entry)) {
                if (!BYTE_LAYOUT_KEYS.has(key) && key !== 'components') {
                    errors.push(`${entryLabel}: unknown field '${key}'`)
                }
            }
            if (typeof entry.name !== 'string' || !entry.name) {
                errors.push(`${entryLabel}: missing "name" string`)
            }
            if (!Number.isSafeInteger(entry.offset) || entry.offset < 0) {
                errors.push(`${entryLabel}: "offset" must be a non-negative integer`)
            }
            if (!Number.isSafeInteger(entry.size) || entry.size <= 0) {
                errors.push(`${entryLabel}: "size" must be a positive integer`)
            }
            if (typeof entry.type !== 'string' || !entry.type) {
                errors.push(`${entryLabel}: missing "type" string`)
            }
            if (typeof entry.name === 'string' && entry.name &&
                Number.isSafeInteger(entry.offset) && entry.offset >= 0 &&
                Number.isSafeInteger(entry.size) && entry.size > 0) {
                byteEntries.push(entry)
            }
        }
        checkByteLayoutConflicts(byteEntries, errors, label)
        return
    }
    const entries = []
    for (const [name, spec] of Object.entries(layout)) {
        const entryLabel = `${label}['${name}']`
        if (!isObj(spec)) {
            errors.push(`${entryLabel}: layout entry must be an object`)
            continue
        }
        validateLayoutEntry({ name, ...spec }, errors, entryLabel)
        if (Number.isSafeInteger(spec.slot)) {
            entries.push({ name, slot: spec.slot, components: spec.components })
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
        return
    }
    for (const key of Object.keys(entry)) {
        if (!LAYOUT_ENTRY_KEYS.has(key)) {
            errors.push(`${label}: unknown field '${key}'`)
        }
    }
    if (typeof entry.name !== 'string' || !entry.name) {
        errors.push(`${label}: missing "name" string`)
    }
    if (!Number.isSafeInteger(entry.slot) || entry.slot < 0) {
        errors.push(`${label}: "slot" must be a non-negative integer`)
    }
    if (typeof entry.components !== 'string' || !/^[xyzw]{1,4}$/.test(entry.components)) {
        errors.push(`${label}: "components" must be 1-4 characters from xyzw`)
        return
    }
    for (let i = 1; i < entry.components.length; i++) {
        if (COMPONENT_ORDER[entry.components[i]] <= COMPONENT_ORDER[entry.components[i - 1]]) {
            errors.push(`${label}: "components" '${entry.components}' must be in ascending xyzw order`)
            break
        }
    }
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
        if (!isObj(a) || !Number.isSafeInteger(a.slot) || typeof a.components !== 'string') continue
        for (let j = i + 1; j < entries.length; j++) {
            const b = entries[j]
            if (!isObj(b) || !Number.isSafeInteger(b.slot) || typeof b.components !== 'string') continue
            if (typeof a.name === 'string' && a.name && a.name === b.name) {
                errors.push(`${label}: duplicate layout entries '${formatDiagnosticValue(a.name)}' (slot ${a.slot} '${a.components}' and slot ${b.slot} '${b.components}')`)
                continue
            }
            if (a.slot !== b.slot) continue
            const overlap = [...a.components].some(c => b.components.includes(c))
            if (a.components === b.components) {
                errors.push(`${label}: duplicate layout entries '${formatDiagnosticValue(a.name)}' and '${formatDiagnosticValue(b.name)}' claim slot ${a.slot} components '${a.components}'`)
            } else if (overlap) {
                errors.push(`${label}: layout conflict at slot ${a.slot}: '${formatDiagnosticValue(a.name)}' (${a.components}) overlaps '${formatDiagnosticValue(b.name)}' (${b.components})`)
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
        if (!context.globalKeys.has(cond)) {
            errors.push(`${label}: enabledBy references unknown global '${cond}'`)
        }
        return
    }
    if (!isObj(cond)) {
        errors.push(`${label}: "enabledBy" must be a global name or condition object`)
        return
    }
    if (visited.has(cond)) {
        errors.push(`${label}: "enabledBy" contains a cycle`)
        return
    }
    visited.add(cond)
    try {
        if (cond.not !== undefined) {
            for (const key of Object.keys(cond)) {
                if (key !== 'not') errors.push(`${label}: unknown enabledBy field '${key}'`)
            }
            validateEnabledBy(cond.not, errors, label, context, visited)
            return
        }
        if (cond.and !== undefined || cond.or !== undefined) {
            for (const key of Object.keys(cond)) {
                if (key !== 'and' && key !== 'or') {
                    errors.push(`${label}: unknown enabledBy field '${key}'`)
                }
            }
            for (const branch of ['and', 'or']) {
                if (cond[branch] !== undefined) {
                    if (!Array.isArray(cond[branch])) {
                        errors.push(`${label}: "enabledBy.${branch}" must be an array`)
                    } else {
                        for (let i = 0; i < cond[branch].length; i++) {
                            const sub = Object.hasOwn(cond[branch], i) ? cond[branch][i] : undefined
                            validateEnabledBy(sub, errors, label, context, visited)
                        }
                    }
                }
            }
            return
        }
        for (const key of Object.keys(cond)) {
            if (key !== 'param' && !ENABLED_BY_OPS.includes(key)) {
                errors.push(`${label}: unknown enabledBy field '${key}'`)
            }
        }
        if (typeof cond.param !== 'string' || !cond.param) {
            errors.push(`${label}: "enabledBy" requires a "param" string`)
            return
        }
        if (!context.globalKeys.has(cond.param)) {
            errors.push(`${label}: enabledBy references unknown global '${cond.param}'`)
        }
        if (!ENABLED_BY_OPS.some(op => cond[op] !== undefined)) {
            errors.push(`${label}: "enabledBy" requires one of eq/neq/lt/gt/in/notIn`)
        }
        if (cond.in !== undefined && !Array.isArray(cond.in)) {
            errors.push(`${label}: "enabledBy.in" must be an array`)
        }
        if (cond.notIn !== undefined && !Array.isArray(cond.notIn)) {
            errors.push(`${label}: "enabledBy.notIn" must be an array`)
        }
    } finally {
        visited.delete(cond)
    }
}

function validateUi(ui, errors, label, context) {
    if (!isObj(ui)) {
        errors.push(`${label}: must be an object`)
        return
    }
    for (const key of Object.keys(ui)) {
        if (!UI_KEYS.includes(key)) {
            errors.push(`${label}: unknown field '${key}'`)
        }
    }
    if (ui.label !== undefined && (typeof ui.label !== 'string' || !ui.label)) {
        errors.push(`${label}: "label" must be a non-empty string`)
    }
    if (ui.control !== undefined && ui.control !== false && !UI_CONTROLS.includes(ui.control)) {
        errors.push(`${label}: unknown control '${formatDiagnosticValue(ui.control)}'`)
    }
    if (ui.category !== undefined && (typeof ui.category !== 'string' || !ui.category)) {
        errors.push(`${label}: "category" must be a non-empty string`)
    }
    if (ui.hidden !== undefined && typeof ui.hidden !== 'boolean') {
        errors.push(`${label}: "hidden" must be a boolean`)
    }
    if (ui.multiline !== undefined && typeof ui.multiline !== 'boolean') {
        errors.push(`${label}: "multiline" must be a boolean`)
    }
    if (ui.resetOnChange !== undefined && typeof ui.resetOnChange !== 'boolean') {
        errors.push(`${label}: "resetOnChange" must be a boolean`)
    }
    for (const key of ['hint', 'format', 'buttonLabel']) {
        if (ui[key] !== undefined && (typeof ui[key] !== 'string' || !ui[key])) {
            errors.push(`${label}: "${key}" must be a non-empty string`)
        }
    }
    if (ui.enabledBy !== undefined) {
        validateEnabledBy(ui.enabledBy, errors, label, context)
    }
}

function validateDefault(spec, errors, label) {
    const type = typeof spec.type === 'string' ? spec.type : null
    const value = spec.default

    switch (type) {
        case 'float':
        case 'palette':
        case 'button':
            if (!isFiniteNumber(value)) errors.push(`${label}: "default" must be a finite number`)
            break
        case 'int':
            if (!isValidDiscreteIntBound(value)) {
                errors.push(`${label}: "default" must be a finite integer with |value| < ${DISCRETE_INT_LIMIT}`)
            }
            break
        case 'boolean':
            if (typeof value !== 'boolean') errors.push(`${label}: "default" must be a boolean`)
            break
        case 'vec2':
        case 'vec3':
        case 'vec4':
        case 'mat3': {
            const dims = type === 'vec2' ? 2 : type === 'vec3' ? 3 : type === 'vec4' ? 4 : 9
            if (!isDenseFiniteArray(value, dims)) {
                errors.push(`${label}: "default" must be an array of ${dims} finite numbers`)
            }
            break
        }
        case 'color':
            if (Array.isArray(value)) {
                if (!isDenseFiniteArray(value, 3)) {
                    errors.push(`${label}: "default" must be a 3-component color array`)
                }
            } else if (typeof value !== 'string' || !HEX_COLOR.test(value)) {
                errors.push(`${label}: "default" must be a 3-component color array or '#rrggbb' string`)
            }
            break
        case 'string':
            if (typeof value !== 'string') {
                errors.push(`${label}: "default" must be a string`)
            }
            break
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
            break
        default:
            // Unknown type already reported separately.
            break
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
function validateRangeBounds(spec, errors, label) {
    const type = typeof spec.type === 'string' ? spec.type : null
    const dims = rangeDims(type)

    const boundValues = {}
    for (const field of ['min', 'max']) {
        const value = spec[field]
        if (value === undefined) continue
        if (isFiniteNumber(value)) {
            if (type === 'int' && !isValidDiscreteIntBound(value)) {
                errors.push(`${label}: "${field}" must be a finite integer with |value| < ${DISCRETE_INT_LIMIT} for type 'int'`)
            }
            boundValues[field] = [value]
        } else if (dims > 1 && isDenseFiniteArray(value, dims)) {
            boundValues[field] = value
        } else if (dims === 1 && Array.isArray(value)) {
            errors.push(`${label}: "${field}" must be a finite number for scalar type '${type ?? 'unknown'}'`)
        } else if (Array.isArray(value)) {
            errors.push(`${label}: "${field}" must be an array of ${dims} finite numbers for type '${type ?? 'unknown'}'`)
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
    const dflt = spec.default
    const hasMin = boundValues.min !== undefined
    const hasMax = boundValues.max !== undefined
    if (isDenseFiniteArray(dflt) && (hasMin || hasMax)) {
        for (let i = 0; i < dflt.length; i++) {
            const min = hasMin ? (boundValues.min.length === 1 ? boundValues.min[0] : boundValues.min[i]) : undefined
            const max = hasMax ? (boundValues.max.length === 1 ? boundValues.max[0] : boundValues.max[i]) : undefined
            if ((min !== undefined && dflt[i] < min) || (max !== undefined && dflt[i] > max)) {
                errors.push(`${label}: default [${dflt.join(', ')}] is outside the declared range`)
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

function validateDisplayOrder(spec, errors, label) {
    const order = spec.displayOrder
    if (!Array.isArray(order) || order.length === 0) {
        errors.push(`${label}: "displayOrder" must be a non-empty array of strings`)
        return
    }
    let hasInvalidItem = false
    for (let i = 0; i < order.length; i++) {
        const entry = Object.hasOwn(order, i) ? order[i] : undefined
        if (typeof entry !== 'string' || entry.length === 0) {
            hasInvalidItem = true
            break
        }
    }
    if (hasInvalidItem) {
        errors.push(`${label}: "displayOrder" entries must be non-empty strings`)
        return
    }

    let selectableKeys = null
    if (isObj(spec.choices)) {
        selectableKeys = Object.entries(spec.choices)
            .filter(([, value]) => value !== null)
            .map(([choiceName]) => choiceName)
    } else if (typeof spec.enum === 'string' && spec.enum) {
        const resolved = resolveStdEnum(spec.enum)
        if (resolved && resolved.kind === 'table') {
            selectableKeys = Object.keys(resolved.node)
        }
    } else {
        errors.push(`${label}: "displayOrder" requires "choices" or "enum"`)
        return
    }

    if (!selectableKeys) return

    const selectableSet = new Set(selectableKeys)
    const seenChoices = new Set()
    const seenHeaders = new Set()
    let openHeader = null
    let itemsUnderHeader = 0

    for (const entry of order) {
        if (entry.endsWith(':')) {
            if (entry.slice(0, -1).trim().length === 0) {
                errors.push(`${label}: "displayOrder" header '${entry}' must have a non-empty label`)
                continue
            }
            if (seenHeaders.has(entry)) {
                errors.push(`${label}: "displayOrder" contains duplicate header '${entry}'`)
                continue
            }
            if (openHeader !== null && itemsUnderHeader === 0) {
                errors.push(`${label}: "displayOrder" section '${openHeader}' has no choices`)
            }
            seenHeaders.add(entry)
            openHeader = entry
            itemsUnderHeader = 0
            continue
        }
        if (!selectableSet.has(entry)) {
            errors.push(`${label}: "displayOrder" references unknown choice '${entry}'`)
            continue
        }
        if (seenChoices.has(entry)) {
            errors.push(`${label}: "displayOrder" contains duplicate choice '${entry}'`)
            continue
        }
        seenChoices.add(entry)
        if (openHeader !== null) itemsUnderHeader += 1
    }

    if (openHeader !== null && itemsUnderHeader === 0) {
        errors.push(`${label}: "displayOrder" section '${openHeader}' has no choices`)
    }

    for (const choiceName of selectableKeys) {
        if (!seenChoices.has(choiceName)) {
            errors.push(`${label}: "displayOrder" is missing choice '${choiceName}'`)
        }
    }
}

function validateGlobals(globals, errors, context) {
    if (globals === undefined || globals === null) {
        return
    }
    if (!isObj(globals)) {
        errors.push('"globals" must be an object')
        return
    }

    const uniformOwners = new Map()
    for (const [key, spec] of Object.entries(globals)) {
        const label = `Global '${key}'`
        if (!isObj(spec)) {
            errors.push(`${label}: must be an object`)
            continue
        }

        for (const field of Object.keys(spec)) {
            if (!GLOBAL_SPEC_KEYS.includes(field)) {
                errors.push(`${label}: unknown field '${field}'`)
            }
        }

        if (!spec.type) {
            errors.push(`${label}: Missing "type"`)
        } else if (typeof spec.type !== 'string' || !GLOBAL_TYPES.includes(spec.type)) {
            errors.push(`${label}: Unknown type '${formatDiagnosticValue(spec.type)}'`)
        }

        if (spec.default !== undefined) {
            validateDefault(spec, errors, label)
        }

        if (spec.min !== undefined || spec.max !== undefined) {
            validateRangeBounds(spec, errors, label)
        }

        for (const field of ['step', 'zero', 'randMin', 'randMax', 'randChance']) {
            if (spec[field] !== undefined && !isFiniteNumber(spec[field])) {
                errors.push(`${label}: "${field}" must be a finite number`)
            }
        }
        if (spec.type === 'int' && spec.step !== undefined && isFiniteNumber(spec.step)) {
            if (!isValidDiscreteIntBound(spec.step) || spec.step <= 0) {
                errors.push(`${label}: "step" must be a positive integer with value < ${DISCRETE_INT_LIMIT} for type 'int'`)
            }
        }
        if (spec.inheritsSeed !== undefined && spec.inheritsSeed !== true) {
            errors.push(`${label}: "inheritsSeed" must be true when present`)
        }
        if (spec.randChoices !== undefined) {
            if (!isDenseFiniteArray(spec.randChoices)) {
                errors.push(`${label}: "randChoices" must be an array of finite numbers`)
            }
        }

        if (spec.uniform !== undefined && (typeof spec.uniform !== 'string' || !spec.uniform)) {
            errors.push(`${label}: "uniform" must be a non-empty string`)
        } else if (typeof spec.uniform === 'string' && spec.uniform) {
            const owner = uniformOwners.get(spec.uniform)
            if (owner) {
                errors.push(`${label}: uniform '${spec.uniform}' conflicts with global '${owner}'`)
            } else {
                uniformOwners.set(spec.uniform, key)
            }
        }

        if (spec.define !== undefined && (typeof spec.define !== 'string' || !spec.define)) {
            errors.push(`${label}: "define" must be a non-empty string`)
        }

        if (spec.colorModeUniform !== undefined && (typeof spec.colorModeUniform !== 'string' || !spec.colorModeUniform)) {
            errors.push(`${label}: "colorModeUniform" must be a non-empty string`)
        }

        if (spec.unset !== undefined) {
            if (!INPUT_TEXTURE_TYPES.includes(spec.type)) {
                errors.push(`${label}: "unset" is only valid for surface, volume, or geometry globals`)
            } else if (!UNSET_BEHAVIORS.includes(spec.unset)) {
                errors.push(`${label}: "unset" must be one of ${UNSET_BEHAVIORS.join(', ')}`)
            } else if (spec.unset === 'named') {
                if (typeof spec.default !== 'string' || !spec.default || spec.default === 'none' || spec.default === 'inputTex') {
                    errors.push(`${label}: unset "named" requires a named default resource (not "none" or "inputTex")`)
                }
            } else if (spec.unset === 'black' || spec.unset === 'own') {
                if (spec.default !== undefined && spec.default !== 'none') {
                    errors.push(`${label}: unset "${spec.unset}" requires default "none" (got '${formatDiagnosticValue(spec.default)}')`)
                }
            } else if (spec.unset === 'chain') {
                const directChain = spec.default === 'inputTex'
                const activeFlagChain = (spec.default === undefined || spec.default === 'none') && typeof spec.colorModeUniform === 'string' && spec.colorModeUniform.length > 0
                if (!directChain && !activeFlagChain) {
                    errors.push(`${label}: unset "chain" requires default "inputTex" or default "none" with colorModeUniform`)
                }
            }
        }

        if (spec.ui?.control === 'surface' && !INPUT_TEXTURE_TYPES.includes(spec.type)) {
            errors.push(`${label}: ui.control "surface" is only valid for surface, volume, or geometry globals`)
        }

        if (spec.choices !== undefined) {
            if (!isObj(spec.choices)) {
                errors.push(`${label}: "choices" must be an object mapping names to values`)
            } else {
                const numeric = []
                const stringType = spec.type === 'string'
                for (const [choiceName, value] of Object.entries(spec.choices)) {
                    if (value === null) continue // Section headers in dropdown menus.
                    if (stringType) {
                        // String-typed globals carry string-valued choices
                        // (e.g. font families); consumed by the UI control layer.
                        if (typeof value !== 'string') {
                            errors.push(`${label}: choices['${choiceName}'] must be a string for type 'string'`)
                        }
                        continue
                    }
                    if (!isFiniteNumber(value)) {
                        errors.push(`${label}: choices['${choiceName}'] must be a number or null`)
                    } else {
                        numeric.push(value)
                    }
                }
                if (numeric.length > 0 && isFiniteNumber(spec.default) && !numeric.includes(spec.default)) {
                    errors.push(`${label}: default ${spec.default} is not among the declared choice values`)
                }
            }
        }

        if (spec.enum !== undefined) {
            if (typeof spec.enum !== 'string' || !spec.enum) {
                errors.push(`${label}: "enum" must be a non-empty string`)
            } else {
                const resolved = resolveStdEnum(spec.enum)
                if (!resolved || resolved.kind !== 'table') {
                    errors.push(`${label}: enum '${spec.enum}' does not resolve to a std enum table`)
                }
            }
        }

        if (spec.displayOrder !== undefined) {
            validateDisplayOrder(spec, errors, label)
        }

        if (spec.ui !== undefined) {
            validateUi(spec.ui, errors, `${label}.ui`, context)
        }
    }
}

function validateTextureMap(textures, errors, containerName) {
    if (textures === undefined) {
        return
    }
    if (!isObj(textures)) {
        errors.push(`"${containerName}" must be an object`)
        return
    }
    for (const [name, spec] of Object.entries(textures)) {
        const label = `Texture '${name}'`
        if (!isObj(spec)) {
            errors.push(`${label}: must be an object`)
            continue
        }
        for (const key of Object.keys(spec)) {
            if (!TEXTURE_SPEC_KEYS.includes(key)) {
                errors.push(`${label}: unknown field '${key}'`)
            }
        }
        for (const dim of ['width', 'height']) {
            if (spec[dim] !== undefined) {
                validateDimSpec(spec[dim], errors, `${label}.${dim}`)
            }
        }
        if (spec.depth !== undefined && (!isFiniteNumber(spec.depth) || spec.depth <= 0)) {
            errors.push(`${label}: "depth" must be a positive finite number`)
        }
        if (spec.format !== undefined) {
            if (typeof spec.format !== 'string' || !FORMATS.includes(spec.format)) {
                errors.push(`${label}: unknown format '${formatDiagnosticValue(spec.format)}'`)
            }
        }
        if (spec.is3D !== undefined && typeof spec.is3D !== 'boolean') {
            errors.push(`${label}: "is3D" must be a boolean`)
        }
        if (spec.filter !== undefined) {
            if (containerName !== 'textures3d') {
                errors.push(`${label}: "filter" is only supported on 3D texture specs ("textures3d")`)
            } else if (!TEXTURE_FILTERS.includes(spec.filter)) {
                errors.push(`${label}: unknown filter '${formatDiagnosticValue(spec.filter)}' (expected 'nearest' or 'linear')`)
            }
        }
        if (spec.mipmaps !== undefined) {
            if (containerName === 'textures3d') {
                errors.push(`${label}: "mipmaps" is only supported on 2D texture specs ("textures")`)
            } else if (typeof spec.mipmaps !== 'boolean') {
                errors.push(`${label}: "mipmaps" must be a boolean`)
            }
        }
        if (spec.persistent !== undefined) {
            if (containerName === 'textures3d') {
                errors.push(`${label}: "persistent" is only supported on 2D texture specs ("textures")`)
            } else if (typeof spec.persistent !== 'boolean') {
                errors.push(`${label}: "persistent" must be a boolean`)
            }
        }
    }
}

function referencesGlobal(name, context) {
    return context.globalKeys.has(name) || context.globalUniformNames.has(name)
}

function validatePass(source, pass, index, errors, context) {
    const label = `Pass ${index}`
    if (!isObj(pass)) {
        errors.push(`${label}: must be an object`)
        return
    }

    if (!pass.program || typeof pass.program !== 'string') {
        errors.push(`${label}: Missing "program" string`)
    }

    for (const key of Object.keys(pass)) {
        if (!PASS_KEYS.includes(key)) {
            errors.push(`${label}: unknown field '${key}'`)
        }
    }

    if (pass.name !== undefined && (typeof pass.name !== 'string' || !pass.name)) {
        errors.push(`${label}: "name" must be a non-empty string`)
    }
    if (pass.entryPoint !== undefined && (typeof pass.entryPoint !== 'string' || !pass.entryPoint)) {
        errors.push(`${label}: "entryPoint" must be a non-empty string`)
    }
    if (pass.type !== undefined && !PASS_TYPES.includes(pass.type)) {
        errors.push(`${label}: unknown pass type '${formatDiagnosticValue(pass.type)}'`)
    }
    if (pass.drawMode !== undefined && !DRAW_MODES.includes(pass.drawMode)) {
        errors.push(`${label}: unknown drawMode '${formatDiagnosticValue(pass.drawMode)}'`)
    }
    if (pass.drawBuffers !== undefined &&
        (!Number.isSafeInteger(pass.drawBuffers) || pass.drawBuffers < 1)) {
        errors.push(`${label}: "drawBuffers" must be a positive integer`)
    }
    if (pass.count !== undefined) {
        if (typeof pass.count === 'string') {
            if (!['auto', 'screen', 'input'].includes(pass.count)) {
                errors.push(`${label}: unknown count '${pass.count}'`)
            }
        } else if (!Number.isSafeInteger(pass.count) || pass.count < 1) {
            errors.push(`${label}: "count" must be a positive integer, 'auto', 'screen', or 'input'`)
        }
    }
    if (pass.countUniform !== undefined) {
        if (typeof pass.countUniform !== 'string' || !pass.countUniform) {
            errors.push(`${label}: "countUniform" must be a non-empty string`)
        } else if (!referencesGlobal(pass.countUniform, context)) {
            errors.push(`${label}: countUniform '${pass.countUniform}' does not reference a declared global`)
        }
    }
    if (pass.repeat !== undefined) {
        if (typeof pass.repeat === 'string') {
            if (!pass.repeat) {
                errors.push(`${label}: "repeat" string must name a uniform`)
            }
        } else if (!Number.isSafeInteger(pass.repeat) || pass.repeat < 1) {
            errors.push(`${label}: "repeat" must be a positive integer or a uniform name string`)
        }
    }
    if (pass.blend !== undefined) {
        const validBlendArray = Array.isArray(pass.blend) &&
            pass.blend.length === 2 &&
            Object.hasOwn(pass.blend, 0) &&
            Object.hasOwn(pass.blend, 1) &&
            typeof pass.blend[0] === 'string' && Boolean(pass.blend[0]) &&
            typeof pass.blend[1] === 'string' && Boolean(pass.blend[1])
        if (typeof pass.blend !== 'boolean' && !validBlendArray) {
            errors.push(`${label}: "blend" must be a boolean or [src, dst] factor strings`)
        }
    }
    if (pass.clear !== undefined && typeof pass.clear !== 'boolean') {
        errors.push(`${label}: "clear" must be a boolean`)
    }
    if (pass.samplerTypes !== undefined) {
        if (!isObj(pass.samplerTypes)) {
            errors.push(`${label}: "samplerTypes" must be an object mapping sampler names to sampler types`)
        } else {
            for (const [name, type] of Object.entries(pass.samplerTypes)) {
                if (!SAMPLER_TYPES.includes(type)) {
                    errors.push(`${label}: samplerTypes '${name}' must be one of ${SAMPLER_TYPES.join(', ')}`)
                }
            }
        }
    }
    if (pass.workgroups !== undefined) {
        let validWorkgroups = Array.isArray(pass.workgroups) && pass.workgroups.length >= 1 && pass.workgroups.length <= 3
        if (validWorkgroups) {
            for (let i = 0; i < pass.workgroups.length; i++) {
                if (!Object.hasOwn(pass.workgroups, i)) {
                    validWorkgroups = false
                    break
                }
                const v = pass.workgroups[i]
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
    if (pass.storageBuffers !== undefined && !isObj(pass.storageBuffers)) {
        errors.push(`${label}: "storageBuffers" must be an object`)
    }
    if (pass.storageTextures !== undefined) {
        if (!isObj(pass.storageTextures)) {
            errors.push(`${label}: "storageTextures" must be an object`)
        } else {
            for (const [binding, texRef] of Object.entries(pass.storageTextures)) {
                if (typeof texRef !== 'string' || !texRef) {
                    errors.push(`${label}: storageTextures['${binding}'] must be a non-empty texture reference string`)
                }
            }
        }
    }
    if (pass.viewport !== undefined) {
        if (!isObj(pass.viewport)) {
            errors.push(`${label}: "viewport" must be an object`)
        } else {
            for (const key of Object.keys(pass.viewport)) {
                if (key === 'width' || key === 'height') {
                    validateDimSpec(pass.viewport[key], errors, `${label}.viewport.${key}`)
                } else if (['x', 'y', 'w', 'h'].includes(key)) {
                    if (!isFiniteNumber(pass.viewport[key])) {
                        errors.push(`${label}.viewport.${key} must be a finite number`)
                    }
                } else {
                    errors.push(`${label}.viewport: unknown field '${key}'`)
                }
            }
        }
    }
    if (pass.conditions !== undefined) {
        if (!isObj(pass.conditions)) {
            errors.push(`${label}: "conditions" must be an object`)
        } else {
            for (const key of Object.keys(pass.conditions)) {
                if (!CONDITION_CONTAINER_KEYS.includes(key)) {
                    errors.push(`${label}.conditions: unknown field '${key}'`)
                }
            }
            for (const listKey of CONDITION_CONTAINER_KEYS) {
                const list = pass.conditions[listKey]
                if (list === undefined) continue
                if (!Array.isArray(list)) {
                    errors.push(`${label}.conditions.${listKey} must be an array`)
                    continue
                }
                for (let i = 0; i < list.length; i++) {
                    const condition = Object.hasOwn(list, i) ? list[i] : undefined
                    if (!isObj(condition)) {
                        errors.push(`${label}.conditions.${listKey}: condition must be an object`)
                        continue
                    }
                    for (const key of Object.keys(condition)) {
                        if (key !== 'uniform' && key !== 'equals') {
                            errors.push(`${label}.conditions.${listKey}: unknown condition field '${key}'`)
                        }
                    }
                    if (typeof condition.uniform !== 'string' || !condition.uniform) {
                        errors.push(`${label}.conditions.${listKey}: "uniform" must be a non-empty string`)
                    } else if (!referencesGlobal(condition.uniform, context)) {
                        errors.push(`${label}.conditions.${listKey}: uniform '${condition.uniform}' does not reference a declared global`)
                    }
                    if (condition.equals === undefined) {
                        errors.push(`${label}.conditions.${listKey}: condition requires an "equals" value`)
                    }
                }
            }
        }
    }

    if (pass.uniforms !== undefined) {
        if (!isObj(pass.uniforms)) {
            errors.push(`${label}: "uniforms" must be an object`)
        } else {
            for (const [uniformName, value] of Object.entries(pass.uniforms)) {
                // Numeric literals are preserved; strings name runtime uniforms.
                if (!isFiniteNumber(value) && (typeof value !== 'string' || !value)) {
                    errors.push(`${label}: uniforms['${uniformName}'] must be a finite number or a non-empty string`)
                }
            }
        }
    }

    if (pass.defines !== undefined) {
        if (!isObj(pass.defines)) {
            errors.push(`${label}: "defines" must be an object`)
        } else {
            for (const [key, value] of Object.entries(pass.defines)) {
                if (typeof value !== 'string' && !isFiniteNumber(value)) {
                    errors.push(`${label}: defines['${key}'] must be a string or finite number`)
                }
            }
        }
    }

    const declaredTextures = new Set([
        ...(isObj(source.textures) ? Object.keys(source.textures) : []),
        ...(isObj(source.textures3d) ? Object.keys(source.textures3d) : [])
    ])

    if (pass.inputs !== undefined) {
        if (!isObj(pass.inputs)) {
            errors.push(`${label}: "inputs" must be an object`)
        } else {
            for (const [uniformName, texRef] of Object.entries(pass.inputs)) {
                if (typeof texRef !== 'string' || !texRef) {
                    errors.push(`${label}: inputs['${uniformName}'] must be a non-empty texture reference string`)
                    continue
                }
                if (PIPELINE_INPUTS.has(texRef)) continue
                if (/^o[0-7]$/.test(texRef)) continue
                if (texRef.startsWith(FEEDBACK_PREFIX) && texRef.length > FEEDBACK_PREFIX.length) continue
                if (texRef.startsWith('global_') && texRef.length > 'global_'.length) continue
                if (declaredTextures.has(texRef)) continue
                if (context.globalKeys.has(texRef)) continue
                if (typeof source.externalTexture === 'string' && texRef === source.externalTexture) continue
                errors.push(`${label}: inputs['${uniformName}'] references unsupported texture '${texRef}'`)
            }
        }
    }

    if (pass.outputs !== undefined) {
        if (!isObj(pass.outputs)) {
            errors.push(`${label}: "outputs" must be an object`)
        } else {
            for (const [attachment, texRef] of Object.entries(pass.outputs)) {
                if (typeof texRef !== 'string' || !texRef) {
                    errors.push(`${label}: outputs['${attachment}'] must be a non-empty texture reference string`)
                    continue
                }
                if (PIPELINE_OUTPUTS.has(texRef)) continue
                if (texRef.startsWith(FEEDBACK_PREFIX) && texRef.length > FEEDBACK_PREFIX.length) continue
                if (texRef.startsWith('global_') && texRef.length > 'global_'.length) continue
                if (declaredTextures.has(texRef)) continue
                errors.push(`${label}: outputs['${attachment}'] references unsupported output '${texRef}'`)
            }
        }
    }
}

function formatThrownError(error) {
    if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
        try {
            const message = error.message
            if (message !== undefined && message !== null) return formatDiagnosticValue(message)
        } catch {
            // Fall through to formatting the thrown value directly.
        }
    }
    return formatDiagnosticValue(error)
}

export function validateEffectDefinition(def) {
    const errors = []

    if (!def) {
        return ['Effect definition is null or undefined']
    }

    if (Array.isArray(def)) {
        errors.push('Effect definition must be a plain object or Effect instance, not an array')
        return errors
    }

    if (!isObj(def) && typeof def !== 'function') {
        errors.push(`Effect definition must be a plain object or Effect instance, not ${typeof def}`)
        return errors
    }

    try {
        return validateEffectDefinitionBody(def, errors)
    } catch (error) {
        errors.push(`Effect definition could not be read: ${formatThrownError(error)}`)
        return errors
    }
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
        for (const key of Object.getOwnPropertyNames(def.prototype)) {
            if (key === 'constructor') continue
            const desc = Object.getOwnPropertyDescriptor(def.prototype, key)
            if (desc && 'value' in desc) merged[key] = desc.value
        }
        for (const key of Object.getOwnPropertyNames(def)) {
            const desc = Object.getOwnPropertyDescriptor(def, key)
            if (desc && 'value' in desc) merged[key] = desc.value
        }
        source = merged
    } else if (def instanceof Effect) {
        diagnoseTopLevelUnknowns = false
        source = def
    }

    const context = {
        globalKeys: new Set(isObj(source.globals) ? Object.keys(source.globals) : []),
        globalUniformNames: new Set()
    }
    if (isObj(source.globals)) {
        for (const spec of Object.values(source.globals)) {
            if (isObj(spec) && typeof spec.uniform === 'string' && spec.uniform) {
                context.globalUniformNames.add(spec.uniform)
            }
        }
    }

    // --- name (existing message preserved) ---
    if (typeof source.name !== 'string' || !source.name) {
        errors.push('Missing or invalid "name" property')
    }

    // --- simple typed metadata ---
    if (source.namespace !== undefined && (typeof source.namespace !== 'string' || !source.namespace)) {
        errors.push('"namespace" must be a non-empty string')
    }
    if (source.func !== undefined && (typeof source.func !== 'string' || !source.func)) {
        errors.push('"func" must be a non-empty string')
    }
    if (source.description !== undefined && typeof source.description !== 'string') {
        errors.push('"description" must be a string')
    }
    if (source.feature !== undefined && !(typeof source.feature === 'string' && Object.hasOwn(FEATURES, source.feature))) {
        errors.push(`"feature" must be a feature ID of the stability registry, got ${formatFeatureValue(source.feature)}`)
    }
    if (source.tags !== undefined) {
        if (!Array.isArray(source.tags)) {
            errors.push('"tags" must be an array of tag strings')
        } else {
            for (let i = 0; i < source.tags.length; i++) {
                const tag = Object.hasOwn(source.tags, i) ? source.tags[i] : undefined
                if (typeof tag !== 'string' || !tag) {
                    errors.push('"tags" must contain non-empty strings')
                } else if (!VALID_TAGS.includes(tag)) {
                    errors.push(`Unknown tag '${tag}'`)
                }
            }
        }
    }
    if (source.openCategories !== undefined) {
        let validOpenCategories = Array.isArray(source.openCategories)
        if (validOpenCategories) {
            for (let i = 0; i < source.openCategories.length; i++) {
                if (!Object.hasOwn(source.openCategories, i) || typeof source.openCategories[i] !== 'string') {
                    validOpenCategories = false
                    break
                }
            }
        }
        if (!validOpenCategories) {
            errors.push('"openCategories" must be an array of strings')
        }
    }
    if (source.defaultProgram !== undefined && typeof source.defaultProgram !== 'string') {
        errors.push('"defaultProgram" must be a string')
    }
    if (source.loopLevel !== undefined && !LOOP_LEVELS.includes(source.loopLevel)) {
        errors.push(`"loopLevel" must be one of: ${LOOP_LEVELS.join(', ')}`)
    }
    if (source.hidden !== undefined && typeof source.hidden !== 'boolean') {
        errors.push('"hidden" must be a boolean')
    }
    if (source.deprecatedBy !== undefined && (typeof source.deprecatedBy !== 'string' || !source.deprecatedBy)) {
        errors.push('"deprecatedBy" must be a non-empty string')
    }
    if (source.externalTexture !== undefined && (typeof source.externalTexture !== 'string' || !source.externalTexture)) {
        errors.push('"externalTexture" must be a non-empty string')
    }
    if (source.externalMesh !== undefined && (typeof source.externalMesh !== 'string' || !source.externalMesh)) {
        errors.push('"externalMesh" must be a non-empty string')
    }
    if (source.builtinMeshes !== undefined) {
        if (!isObj(source.builtinMeshes)) {
            errors.push('"builtinMeshes" must be an object')
        } else {
            for (const [key, value] of Object.entries(source.builtinMeshes)) {
                if (typeof value !== 'string' || !value) {
                    errors.push(`builtinMeshes['${key}'] must be a non-empty string`)
                }
            }
        }
    }
    for (const field of ['outputTex', 'outputTex3d', 'outputGeo', 'outputXyz', 'outputVel', 'outputRgba']) {
        if (source[field] !== undefined && (typeof source[field] !== 'string' || !source[field].trim())) {
            errors.push(`"${field}" must be a non-empty string`)
        }
    }

    // --- lifecycle hooks must be functions ---
    for (const hook of ['onInit', 'onUpdate', 'onDestroy', 'asyncInit']) {
        const value = source[hook]
        if (value !== undefined && typeof value !== 'function') {
            errors.push(`"${hook}" must be a function`)
        }
    }

    // --- globals ---
    validateGlobals(source.globals, errors, context)

    // --- passes ---
    if (!source.passes || !Array.isArray(source.passes) || source.passes.length === 0) {
        errors.push('Missing or empty "passes" array')
    } else {
        for (let index = 0; index < source.passes.length; index++) {
            const pass = Object.hasOwn(source.passes, index) ? source.passes[index] : undefined
            validatePass(source, pass, index, errors, context)
        }
    }

    // --- textures ---
    validateTextureMap(source.textures, errors, 'textures')
    validateTextureMap(source.textures3d, errors, 'textures3d')

    // --- cooperating groups ---
    if (source.cooperatingGroups !== undefined) {
        if (!Array.isArray(source.cooperatingGroups) || source.cooperatingGroups.length === 0) {
            errors.push('"cooperatingGroups" must be a non-empty array')
        } else {
            const seenGroups = new Set()
            for (let i = 0; i < source.cooperatingGroups.length; i++) {
                const entry = Object.hasOwn(source.cooperatingGroups, i) ? source.cooperatingGroups[i] : undefined
                const label = `cooperatingGroups[${i}]`
                if (!isObj(entry)) {
                    errors.push(`${label}: must be an object`)
                    continue
                }
                for (const key of Object.keys(entry)) {
                    if (!COOPERATING_GROUP_KEYS.has(key)) {
                        errors.push(`${label}: unknown field '${key}'`)
                    }
                }
                if (typeof entry.group !== 'string' || !IDENTIFIER_RE.test(entry.group)) {
                    errors.push(`${label}: "group" must be a DSL identifier`)
                } else if (seenGroups.has(entry.group)) {
                    errors.push(`${label}: duplicate group '${entry.group}'`)
                } else {
                    seenGroups.add(entry.group)
                }
                if (!COOPERATING_GROUP_ROLES.includes(entry.role)) {
                    errors.push(`${label}: "role" must be one of ${COOPERATING_GROUP_ROLES.join(', ')}`)
                }
                if (!isObj(entry.resources) || Object.keys(entry.resources).length === 0) {
                    errors.push(`${label}: "resources" must be a non-empty object`)
                } else {
                    for (const [texName, access] of Object.entries(entry.resources)) {
                        if (!texName.startsWith('global_') || texName.length <= 'global_'.length) {
                            errors.push(`${label}: resource '${texName}' must be a global_* texture name`)
                        }
                        if (!COOPERATING_RESOURCE_ROLES.includes(access)) {
                            errors.push(`${label}: resource '${texName}' role '${formatDiagnosticValue(access)}' must be one of ${COOPERATING_RESOURCE_ROLES.join(', ')}`)
                        }
                    }
                }
            }
        }
    }

    // --- shaders ---
    if (source.shaders !== undefined) {
        if (!isObj(source.shaders)) {
            errors.push('"shaders" must be an object mapping program names to shader maps')
        } else {
            for (const [prog, shaders] of Object.entries(source.shaders)) {
                if (!isObj(shaders)) {
                    errors.push(`shaders['${prog}'] must be an object`)
                }
            }
        }
    }

    // --- uniform layouts ---
    if (source.uniformLayout !== undefined) {
        validateUniformLayout(source.uniformLayout, errors, 'uniformLayout')
    }
    if (source.uniformLayouts !== undefined) {
        if (!isObj(source.uniformLayouts)) {
            errors.push('"uniformLayouts" must be an object mapping program names to layouts')
        } else {
            for (const [prog, layout] of Object.entries(source.uniformLayouts)) {
                validateUniformLayout(layout, errors, `uniformLayouts['${prog}']`)
            }
        }
    }

    // --- param aliases ---
    if (source.paramAliases !== undefined) {
        if (!isObj(source.paramAliases)) {
            errors.push('"paramAliases" must be an object mapping aliases to global names')
        } else {
            for (const [alias, target] of Object.entries(source.paramAliases)) {
                if (typeof target !== 'string' || !target) {
                    errors.push(`paramAliases['${alias}'] must be a non-empty string`)
                } else if (!context.globalKeys.has(target)) {
                    errors.push(`paramAliases['${alias}'] references unknown global '${target}'`)
                }
            }
        }
    }

    // --- tiling declaration & state/history consistency ---
    for (const d of validateTilingDeclaration(source)) {
        errors.push(d.message)
    }

    // --- top-level unknown-field diagnosis (plain definition objects only) ---
    if (diagnoseTopLevelUnknowns) {
        for (const key of Object.keys(def)) {
            if (!TOP_LEVEL_KEYS.has(key)) {
                errors.push(`Unknown definition field '${key}'`)
            }
        }
    }

    return errors
}
