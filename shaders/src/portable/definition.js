/**
 * Portable effect packages: the format marker, the version 2 authoring profile
 * and the legacy path.
 *
 * A package that carries `format: "noisemaker-portable-effect"` is a version 2
 * package. It must state `version: 2`. Its passes are an object keyed by DSL
 * identifier, in declaration order. Every field is checked against the shared
 * grammar (./grammar.js), and an unknown field is a diagnostic with its path.
 * Older cores reject a version 2 package outright, because they read passes
 * only as an array.
 *
 * A package with no `format` takes the legacy path: it is returned unchanged,
 * with no diagnostics. So every package that registered before keeps
 * registering, through the checks of registerPortableEffect itself. A legacy
 * `version` field is the package's own metadata, and the normalizer does not
 * read it.
 *
 * normalizePortableDefinition() never throws, never mutates its input and runs
 * no code from a package. It returns the definition in the form the runtime
 * reads (passes as an array, each with its name) with the diagnostics.
 */

import {
    PORTABLE_FORMAT, PORTABLE_VERSION, MARKER_KEYS, DECLARATIVE_TOP_LEVEL_KEYS,
    LIFECYCLE_KEYS, RUNTIME_STATE_KEYS, GLOBAL_SPEC_KEYS, GLOBAL_TYPES, INPUT_TEXTURE_TYPES, UNSET_BEHAVIORS, UI_KEYS,
    UI_CONTROLS, PASS_KEYS, PASS_TYPES, DRAW_MODES, TEXTURE_SPEC_KEYS, FORMATS,
    TEXTURE_FILTERS, RESERVED_KEYS, IDENTIFIER_PATTERN, INERT_PASS_KEYS, INERT_DIM_SPEC_KEYS, INERT_PIPELINE_INPUTS,
    CAPABILITY_ID_PATTERN, CAPABILITY_KEYS, BINDING_KINDS, PACKAGE_ONLY_KEYS,
    COOPERATING_GROUP_KEYS, COOPERATING_GROUP_ROLES, COOPERATING_RESOURCE_ROLES,
    PIPELINE_INPUTS, PIPELINE_OUTPUTS, FEEDBACK_PREFIX, LOOP_LEVELS, DEFAULT_LOOP_LEVEL,
} from './grammar.js'
import { arrayIncludes, joinOwnStrings, ownArrayItems, validateDeclaredIncludes } from './includes.js'
import { normalizePointAttributeLayout } from './point-attribute-layout.js'
import { validateEffectDefinition } from '../runtime/effect-validator.js'
import { validateTilingDeclaration } from './tiling-spec.js'

const IDENTIFIER = new RegExp(IDENTIFIER_PATTERN)
const CAPABILITY_ID = new RegExp(CAPABILITY_ID_PATTERN)
const SET_ADD = Set.prototype.add
const SET_DELETE = Set.prototype.delete
const SET_HAS = Set.prototype.has

function createStringSet(values) {
    const set = new Set()
    for (const value of ownArrayItems(values)) SET_ADD.call(set, value)
    return set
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

function concatOwnArrays(...sources) {
    const out = []
    for (let i = 0; i < sources.length; i++) {
        const src = sources[i]
        const len = safeArrayLength(src)
        for (let j = 0; j < len; j++) {
            if (Object.hasOwn(src, j)) appendOwnArrayItem(out, src[j])
        }
    }
    return out
}

/** The top-level fields of a version 2 package, in the order the schema lists them. */
export const PACKAGE_KEYS = Object.freeze(concatOwnArrays(MARKER_KEYS, DECLARATIVE_TOP_LEVEL_KEYS, ['starter']))

// Source text of a function, which a declarative package must not carry.
const FUNCTION_SOURCE = /^\s*(async\s+)?function\b|^\s*(async\s*)?\([^)]*\)\s*=>|^\s*(async\s+)?[A-Za-z_$][\w$]*\s*=>/

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

// A copy of a record without the given keys, in the record's key order.
function omit(record, keys) {
    const out = {}
    for (const key of ownArrayItems(Object.keys(record))) {
        if (!arrayIncludes(keys, key) && Object.hasOwn(record, key)) {
            Object.defineProperty(out, key, {
                __proto__: null,
                value: record[key],
                enumerable: true,
                writable: true,
                configurable: true,
            })
        }
    }
    return out
}

function diagnostic(code, path, message) {
    return { code, path, message }
}

function join(path, key) {
    return path ? `${path}.${key}` : String(key)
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

function formatDiagnosticError(error) {
    if (error !== null && typeof error === 'object') {
        try {
            const message = error.message
            if (message !== undefined) return formatDiagnosticValue(message)
        } catch {
            // Fall through to safe error formatting.
        }
    }
    return formatDiagnosticValue(error)
}

function formatDiagnosticJsonValue(value) {
    // Serializing an unvalidated value can invoke its getters or toJSON hook.
    if (value !== null && typeof value === 'object') return '[object]'
    if (typeof value === 'function') return '[function]'
    if (typeof value === 'bigint') return `${value}n`
    if (typeof value === 'symbol') return value.toString()
    try {
        const json = JSON.stringify(value)
        if (json !== undefined) return json
    } catch {
        // Fall through to safe string representation for cyclic or non-JSON values.
    }
    return formatDiagnosticValue(value)
}

// The deepest nesting a package may have. A declaration nests a few levels;
// a limit keeps a deep file from exhausting the stack.
const MAX_DEPTH = 64

function readOwnDataProperty(obj, key) {
    const desc = Object.getOwnPropertyDescriptor(obj, key)
    if (!desc) return { kind: 'missing', value: undefined }
    if (!Object.hasOwn(desc, 'value')) return { kind: 'accessor', value: undefined }
    return { kind: 'data', value: desc.value }
}

// Read package data strictly through own data property descriptors so getters
// never execute, reserved keys are diagnosed, cycles are diagnosed, and depth
// is bounded by MAX_DEPTH.
function readPackageValue(value, path, diagnostics, state, depth = 0, { skipTopLevelKeys = null } = {}) {
    if (typeof value === 'function') {
        appendOwnArrayItem(diagnostics, diagnostic('function-value', path, `${path || 'the package'} is a function; a package holds data only`))
        return undefined
    }
    if (typeof value === 'string') {
        if (FUNCTION_SOURCE.test(value)) {
            appendOwnArrayItem(diagnostics, diagnostic('function-string', path, `${path} holds function source; a package holds data only`))
        }
        return value
    }
    if (!value || typeof value !== 'object') return value
    if (SET_HAS.call(state.open, value)) {
        appendOwnArrayItem(diagnostics, diagnostic('cyclic-value', path, `${path || 'the package'} refers to itself`))
        return undefined
    }
    if (depth >= MAX_DEPTH) {
        appendOwnArrayItem(diagnostics, diagnostic('too-deep', path, `${path || 'the package'} nests deeper than ${MAX_DEPTH} levels`))
        return undefined
    }
    SET_ADD.call(state.open, value)
    try {
        if (ArrayBuffer.isView(value)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} cannot contain a buffer view`))
            return undefined
        }
        if (Array.isArray(value)) {
            const count = safeArrayLength(value)
            if (count < 0) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} has an invalid array length`))
                return undefined
            }
            const copy = []
            for (let i = 0; i < count; i++) {
                const childPath = join(path, i)
                const prop = Object.getOwnPropertyDescriptor(value, i)
                if (!prop) {
                    appendOwnArrayItem(copy, undefined)
                    continue
                }
                if (!Object.hasOwn(prop, 'value')) {
                    appendOwnArrayItem(diagnostics, diagnostic('accessor-value', childPath, `${childPath} is an accessor; a package holds data only`))
                    continue
                }
                appendOwnArrayItem(copy, readPackageValue(prop.value, childPath, diagnostics, state, depth + 1))
            }
            return copy
        }
        const copy = {}
        for (const key of ownArrayItems(Object.keys(value))) {
            if (depth === 0 && skipTopLevelKeys && SET_HAS.call(skipTopLevelKeys, key)) continue
            const childPath = join(path, key)
            if (arrayIncludes(RESERVED_KEYS, key)) {
                appendOwnArrayItem(diagnostics, diagnostic('reserved-key', childPath, `${childPath} uses the reserved key ${key}`))
                continue
            }
            const prop = Object.getOwnPropertyDescriptor(value, key)
            if (!prop || !Object.hasOwn(prop, 'value')) {
                appendOwnArrayItem(diagnostics, diagnostic('accessor-value', childPath, `${childPath} is an accessor; a package holds data only`))
                continue
            }
            if (depth === 0 && arrayIncludes(LIFECYCLE_KEYS, key)) {
                copy[key] = undefined
                continue
            }
            copy[key] = readPackageValue(prop.value, childPath, diagnostics, state, depth + 1)
        }
        return copy
    } catch (error) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the package'} could not be read: ${formatDiagnosticError(error)}`))
        return undefined
    } finally {
        SET_DELETE.call(state.open, value)
    }
}

// The number of single-character edits between two names.
function editDistance(a, b) {
    const row = new Int32Array(b.length + 1)
    for (let j = 0; j <= b.length; j++) row[j] = j
    for (let i = 1; i <= a.length; i++) {
        let previous = row[0]
        row[0] = i
        for (let j = 1; j <= b.length; j++) {
            const current = row[j]
            row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
            previous = current
        }
    }
    return row[b.length]
}

// "is not a field", with the nearest known field when one is close.
function unknownFieldMessage(path, key, known, of = 'a version 2 package') {
    const lowerKey = key.toLowerCase()
    let nearest
    let bestDistance = Infinity
    for (let i = 0, count = safeArrayLength(known); i < count; i++) {
        if (!Object.hasOwn(known, i)) continue
        const candidate = known[i]
        const distance = editDistance(lowerKey, candidate.toLowerCase())
        if (distance <= 2 && distance < bestDistance) {
            nearest = candidate
            bestDistance = distance
        }
    }
    return `${path} is not a field of ${of}${nearest ? `; did you mean ${nearest}?` : ''}`
}

function unknownFields(value, known, path, diagnostics, of) {
    for (const key of ownArrayItems(Object.keys(value))) {
        if (!arrayIncludes(known, key) && !arrayIncludes(RESERVED_KEYS, key)) {
            appendOwnArrayItem(diagnostics, diagnostic('unknown-field', join(path, key), unknownFieldMessage(join(path, key), key, known, of)))
        }
    }
}

const IDENTIFIER_RULE = 'letters, digits and underscores, not starting with a digit'

function checkEnum(value, allowed, path, diagnostics) {
    if (value !== undefined && !arrayIncludes(allowed, value)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be one of ${joinOwnStrings(allowed, ', ')}`))
    }
}

function checkGlobals(globals, diagnostics) {
    if (globals === undefined) return
    if (!isRecord(globals)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'globals', 'globals must be an object of parameters'))
        return
    }
    for (const { 0: name, 1: spec } of ownArrayItems(Object.entries(globals))) {
        const path = `globals.${name}`
        if (!IDENTIFIER.test(name)) appendOwnArrayItem(diagnostics, diagnostic('invalid-name', path, `${path}: a parameter name is a DSL identifier (${IDENTIFIER_RULE})`))
        if (!isRecord(spec)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a parameter object`))
            continue
        }
        unknownFields(spec, GLOBAL_SPEC_KEYS, path, diagnostics)
        const type = ownProp(spec, 'type')
        const unset = ownProp(spec, 'unset')
        const ui = ownProp(spec, 'ui')
        if (type === undefined) appendOwnArrayItem(diagnostics, diagnostic('missing-field', `${path}.type`, `${path}.type is required`))
        checkEnum(type, GLOBAL_TYPES, `${path}.type`, diagnostics)
        if (unset !== undefined) {
            if (type !== undefined && arrayIncludes(GLOBAL_TYPES, type) && !arrayIncludes(INPUT_TEXTURE_TYPES, type)) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.unset`, `${path}.unset is only valid for surface, volume, or geometry parameters`))
            } else {
                checkEnum(unset, UNSET_BEHAVIORS, `${path}.unset`, diagnostics)
            }
        }
        if (ui !== undefined) {
            if (!isRecord(ui)) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.ui`, `${path}.ui must be an object`))
            } else {
                unknownFields(ui, UI_KEYS, `${path}.ui`, diagnostics)
                // false hides the parameter's control.
                const control = ownProp(ui, 'control')
                if (control !== false) checkEnum(control, UI_CONTROLS, `${path}.ui.control`, diagnostics)
            }
        }
    }
}

function checkSizeFields(spec, dimensions, path, diagnostics) {
    for (const dimension of ownArrayItems(dimensions)) {
        const size = ownProp(spec, dimension)
        if (!isRecord(size)) continue
        for (const key of ownArrayItems(INERT_DIM_SPEC_KEYS)) {
            if (!Object.hasOwn(size, key)) continue
            const field = `${path}.${dimension}.${key}`
            appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', field, `${field} has no effect on the resolved size. Remove this field.`))
        }
    }
}

function checkTextures(textures, field, diagnostics) {
    if (textures === undefined) return
    if (!isRecord(textures)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', field, `${field} must be an object of texture descriptors`))
        return
    }
    for (const { 0: name, 1: spec } of ownArrayItems(Object.entries(textures))) {
        const path = `${field}.${name}`
        if (!isRecord(spec)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a texture descriptor`))
            continue
        }
        unknownFields(spec, TEXTURE_SPEC_KEYS, path, diagnostics)
        checkSizeFields(spec, ['width', 'height', 'depth'], path, diagnostics)
        checkEnum(ownProp(spec, 'format'), FORMATS, `${path}.format`, diagnostics)
        checkEnum(ownProp(spec, 'filter'), TEXTURE_FILTERS, `${path}.filter`, diagnostics)
    }
}

// The structure of the capability declarations, and that each binding names a
// global or a texture of the package. Whether a capability accepts the
// options and bindings is the descriptor's to say (./descriptor.js).
function checkCooperatingGroups(groups, diagnostics) {
    if (groups === undefined) return
    const count = safeArrayLength(groups)
    if (count <= 0) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'cooperatingGroups', 'cooperatingGroups must be a non-empty array of group declarations'))
        return
    }
    const seenGroups = new Set()
    for (let index = 0; index < count; index++) {
        const entry = Object.hasOwn(groups, index) ? groups[index] : undefined
        const path = `cooperatingGroups.${index}`
        if (!isRecord(entry)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be an object`))
            continue
        }
        unknownFields(entry, COOPERATING_GROUP_KEYS, path, diagnostics, 'a cooperating group declaration')
        const group = ownProp(entry, 'group')
        const role = ownProp(entry, 'role')
        const resources = ownProp(entry, 'resources')
        if (typeof group !== 'string' || !IDENTIFIER.test(group)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.group`, `${path}.group must be a DSL identifier`))
        } else if (SET_HAS.call(seenGroups, group)) {
            appendOwnArrayItem(diagnostics, diagnostic('duplicate-group', `${path}.group`, `${path}.group declares '${group}' more than once`))
        } else {
            SET_ADD.call(seenGroups, group)
        }
        if (!arrayIncludes(COOPERATING_GROUP_ROLES, role)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.role`, `${path}.role must be one of ${joinOwnStrings(COOPERATING_GROUP_ROLES, ', ')}`))
        }
        if (!isRecord(resources) || Object.keys(resources).length === 0) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.resources`, `${path}.resources must be a non-empty object mapping global_* texture names to roles`))
            continue
        }
        for (const { 0: texName, 1: access } of ownArrayItems(Object.entries(resources))) {
            if (!texName.startsWith('global_') || texName.length <= 'global_'.length) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-name', `${path}.resources.${texName}`, `${path}.resources.${texName} must be a global_* texture name`))
            }
            if (!arrayIncludes(COOPERATING_RESOURCE_ROLES, access)) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.resources.${texName}`, `${path}.resources.${texName} must be one of ${joinOwnStrings(COOPERATING_RESOURCE_ROLES, ', ')}`))
            }
        }
    }
}

function checkCapabilities(capabilities, declared, diagnostics) {
    if (capabilities === undefined) return
    const count = safeArrayLength(capabilities)
    if (count < 0) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'capabilities',
            'capabilities must be a list of declarations: [{ "id": "<owner>/<name>", "version": 1 }]'))
        return
    }
    const ids = new Set()
    const declaredTextures = ownProp(declared, 'textures')
    const declaredTextures3d = ownProp(declared, 'textures3d')
    const declaredGlobals = ownProp(declared, 'globals')
    const textureNames = new Set()
    if (isRecord(declaredTextures)) {
        for (const key of ownArrayItems(Object.keys(declaredTextures))) SET_ADD.call(textureNames, key)
    }
    if (isRecord(declaredTextures3d)) {
        for (const key of ownArrayItems(Object.keys(declaredTextures3d))) SET_ADD.call(textureNames, key)
    }
    const globalNames = createStringSet(isRecord(declaredGlobals) ? Object.keys(declaredGlobals) : [])
    for (let index = 0; index < count; index++) {
        const entry = Object.hasOwn(capabilities, index) ? capabilities[index] : undefined
        const path = `capabilities.${index}`
        if (!isRecord(entry)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a capability declaration object`))
            continue
        }
        unknownFields(entry, CAPABILITY_KEYS, path, diagnostics, 'a capability declaration')
        const id = ownProp(entry, 'id')
        const version = ownProp(entry, 'version')
        const options = ownProp(entry, 'options')
        const bindings = ownProp(entry, 'bindings')
        if (id === undefined) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-field', `${path}.id`, `${path}.id is required: the capability's <owner>/<name>`))
        } else if (typeof id !== 'string' || !CAPABILITY_ID.test(id)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.id`,
                `${path}.id must be <owner>/<name>, in lower case letters, digits and hyphens`))
        } else if (SET_HAS.call(ids, id)) {
            appendOwnArrayItem(diagnostics, diagnostic('duplicate-capability', `${path}.id`, `${path}.id: ${id} is declared more than once`))
        } else {
            SET_ADD.call(ids, id)
        }
        if (version === undefined) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-field', `${path}.version`, `${path}.version is required: the capability's contract version`))
        } else if (!Number.isSafeInteger(version) || version < 1) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.version`, `${path}.version must be a positive integer`))
        }
        if (options !== undefined && !isRecord(options)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.options`, `${path}.options must be an object`))
        }
        if (bindings === undefined) continue
        if (!isRecord(bindings)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.bindings`, `${path}.bindings must be an object`))
            continue
        }
        unknownFields(bindings, BINDING_KINDS, `${path}.bindings`, diagnostics, 'capability bindings')
        for (const kind of ownArrayItems(BINDING_KINDS)) {
            const roles = ownProp(bindings, kind)
            if (roles === undefined) continue
            const kindPath = `${path}.bindings.${kind}`
            if (!isRecord(roles)) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', kindPath, `${kindPath} must map role names to names`))
                continue
            }
            const names = kind === 'parameters' ? globalNames : textureNames
            for (const { 0: role, 1: name } of ownArrayItems(Object.entries(roles))) {
                const rolePath = `${kindPath}.${role}`
                if (!IDENTIFIER.test(role)) appendOwnArrayItem(diagnostics, diagnostic('invalid-name', rolePath, `${rolePath}: a role name is an identifier (${IDENTIFIER_RULE})`))
                if (typeof name !== 'string' || name.length === 0) {
                    appendOwnArrayItem(diagnostics, diagnostic('invalid-value', rolePath, `${rolePath} must name a ${kind === 'parameters' ? 'global' : 'texture'} of the package`))
                } else if (!SET_HAS.call(names, name)) {
                    appendOwnArrayItem(diagnostics, diagnostic('unknown-binding', rolePath,
                        `${rolePath}: the package declares no ${kind === 'parameters' ? 'global' : 'texture'} named ${name}`))
                }
            }
        }
    }
}

// The chain input each handed-on field may pass through unchanged.
const PASSTHROUGH = Object.freeze({ outputTex3d: 'inputTex3d', outputGeo: 'inputGeo' })

/**
 * In version 2, outputTex3d and outputGeo name a 2D texture the expander can
 * hand on (shaders/src/runtime/expander.js), and any other name is refused:
 * - the field's own chain input, which passes through;
 * - a texture the effect declares in textures, handed on as its contents
 *   (blank when no pass writes it). The declaration sets its size. The chain
 *   carries volumes and geometry as 2D atlases, so a name declared in
 *   textures3d is not one, and neither is an undeclared storageTextures
 *   target, which the compiler sizes to the screen;
 * - for outputTex3d only, a global_ texture that the effect does not declare
 *   in textures3d. It is scoped to the chain and not checked here: the next
 *   effect reads it blank unless an effect in the chain provides it. outputGeo
 *   is always node-local, so it takes no global_ name.
 * A pipeline name or a feedback_ name is never one. The expander ignores
 * outputTex3d, the passthrough included, when a pass writes the pipeline
 * output outputTex3d, so a field beside that pass output is refused too. The legacy profile accepts any name, as it did before
 * version 2.
 */
function checkHandedOn(declared, passes, diagnostics) {
    const names = table => {
        const value = ownProp(declared, table)
        return isRecord(value) ? Object.keys(value) : []
    }
    const textures3d = createStringSet(names('textures3d'))
    const pipeline = createStringSet(PIPELINE_INPUTS)
    for (const name of ownArrayItems(PIPELINE_OUTPUTS)) SET_ADD.call(pipeline, name)
    const declared2d = new Set()
    for (const name of ownArrayItems(names('textures'))) {
        if (!SET_HAS.call(textures3d, name) && !SET_HAS.call(pipeline, name) && !name.startsWith(FEEDBACK_PREFIX)) {
            SET_ADD.call(declared2d, name)
        }
    }
    let writesOut3d = false
    for (const pass of ownArrayItems(passes)) {
        const outputs = ownProp(pass, 'outputs')
        if (isRecord(outputs) && arrayIncludes(Object.values(outputs), 'outputTex3d')) {
            writesOut3d = true
            break
        }
    }
    for (const { 0: field, 1: passthrough } of ownArrayItems(Object.entries(PASSTHROUGH))) {
        const value = ownProp(declared, field)
        if (typeof value !== 'string' || value.trim() === '') continue
        // The expander ignores outputTex3d, passthrough or not, when a pass writes outputTex3d.
        if (field === 'outputTex3d' && writesOut3d) {
            appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', field,
                'outputTex3d has no effect when a pass writes outputTex3d; remove the field or that pass output'))
            continue
        }
        if (value === passthrough) continue
        const global = value.startsWith('global_')
        if (field === 'outputTex3d' && global && value.length > 'global_'.length && !SET_HAS.call(textures3d, value)) continue
        if (!global && SET_HAS.call(declared2d, value)) continue
        const reason = SET_HAS.call(pipeline, value) ? 'a pipeline name'
            : value.startsWith(FEEDBACK_PREFIX) ? 'a feedback_ texture'
                : SET_HAS.call(textures3d, value) ? 'declared in textures3d, a 3D texture'
                    : global && field === 'outputGeo' ? 'a global_ texture, and outputGeo is node-local'
                        : global ? 'the global_ prefix alone'
                            : 'not a texture the effect declares in textures'
        const remedy = field === 'outputTex3d'
            ? 'name a 2D texture declared in textures, a global_ texture of the chain, or inputTex3d to pass the input through'
            : 'name a 2D texture declared in textures, or inputGeo to pass the input through'
        appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', field, `${field} names ${JSON.stringify(value)}, which is ${reason}; ${remedy}`))
    }
}

// Version 2 passes: an object keyed by DSL identifier, in declaration order.
function normalizePasses(passes, diagnostics) {
    if (!isRecord(passes) || Object.keys(passes).length === 0) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-passes', 'passes',
            Array.isArray(passes)
                ? 'passes is an array, the legacy form; in version 2 it is an object keyed by pass name: { "main": { "program": "..." } }'
                : 'passes must be a non-empty object keyed by pass name: { "main": { "program": "..." } }'))
        return []
    }
    const list = []
    for (const { 0: name, 1: pass } of ownArrayItems(Object.entries(passes))) {
        const path = `passes.${name}`
        if (!IDENTIFIER.test(name)) appendOwnArrayItem(diagnostics, diagnostic('invalid-name', path, `${path}: a pass name is a DSL identifier (${IDENTIFIER_RULE})`))
        if (!isRecord(pass)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a pass object`))
            continue
        }
        unknownFields(pass, PASS_KEYS, path, diagnostics)
        const viewport = ownProp(pass, 'viewport')
        if (isRecord(viewport)) checkSizeFields(viewport, ['width', 'height'], `${path}.viewport`, diagnostics)
        for (const key of ownArrayItems(INERT_PASS_KEYS)) {
            if (ownProp(pass, key) !== undefined) {
                appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', `${path}.${key}`,
                    `${path}.${key} has no effect: the backends allocate storage buffers from the shader bindings; remove it`))
            }
        }
        const inputs = ownProp(pass, 'inputs')
        if (isRecord(inputs)) {
            for (const { 0: binding, 1: texture } of ownArrayItems(Object.entries(inputs))) {
                if (arrayIncludes(INERT_PIPELINE_INPUTS, texture)) {
                    appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', `${path}.inputs.${binding}`,
                        `${path}.inputs.${binding}: the ${texture} input has no effect, because nothing writes it and it always reads blank`))
                }
            }
        }
        const workgroups = ownProp(pass, 'workgroups')
        const workgroupCount = safeArrayLength(workgroups)
        for (let index = 0; index < workgroupCount; index++) {
            if (!Object.hasOwn(workgroups, index) || typeof workgroups[index] !== 'string') continue
            appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', `${path}.workgroups`,
                `${path}.workgroups: a uniform name has no effect, because the dispatch size is never resolved from one; give positive integers`))
            break
        }
        const passName = ownProp(pass, 'name')
        if (passName !== undefined && passName !== name) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.name`, `${path}.name must equal its key, or be left out`))
        }
        const program = ownProp(pass, 'program')
        if (typeof program !== 'string' || program.length === 0) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-field', `${path}.program`, `${path}.program must name a shader program`))
        }
        checkEnum(ownProp(pass, 'type'), PASS_TYPES, `${path}.type`, diagnostics)
        checkEnum(ownProp(pass, 'drawMode'), DRAW_MODES, `${path}.drawMode`, diagnostics)
        appendOwnArrayItem(list, { name, ...omit(pass, ['name']) })
    }
    return list
}

/**
 * Read a Portable package.
 * @param {object} pkg - The package, as parsed JSON
 * @param {object} [options]
 * @param {boolean} [options.loadedShaders=false] - The package carries the
 *   shader sources a host loaded beside it (registerPortableEffect's input)
 * @returns {{profile: 'legacy'|'v2'|null, definition: object|null, diagnostics: Array<{code: string, path: string, message: string}>}}
 */
export function normalizePortableDefinition(pkg, options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawLoadedShaders = Object.hasOwn(opts, 'loadedShaders') ? opts.loadedShaders : undefined
    const loadedShaders = rawLoadedShaders === undefined ? false : rawLoadedShaders
    try {
        if (!isRecord(pkg)) {
            return { profile: null, definition: null, diagnostics: [diagnostic('not-an-object', '', 'a package is a JSON object')] }
        }
    } catch (error) {
        return {
            profile: null,
            definition: null,
            diagnostics: [diagnostic('invalid-value', '', `the package could not be read: ${formatDiagnosticError(error)}`)],
        }
    }

    let formatProp
    try {
        formatProp = readOwnDataProperty(pkg, 'format')
    } catch (error) {
        return {
            profile: null,
            definition: null,
            diagnostics: [diagnostic('invalid-value', 'format', `format could not be read: ${formatDiagnosticError(error)}`)],
        }
    }
    if (formatProp.kind === 'accessor') {
        return {
            profile: null,
            definition: null,
            diagnostics: [diagnostic('accessor-value', 'format', 'format is an accessor; a package holds data only')],
        }
    }

    if (formatProp.kind === 'missing' || formatProp.value === undefined) {
        let passesProp
        let keyedPasses
        try {
            passesProp = readOwnDataProperty(pkg, 'passes')
            keyedPasses = passesProp.kind === 'data' && isRecord(passesProp.value)
        } catch (error) {
            return {
                profile: 'legacy',
                definition: null,
                diagnostics: [diagnostic('invalid-value', 'passes', `passes could not be read: ${formatDiagnosticError(error)}`)],
            }
        }
        if (passesProp.kind === 'accessor') {
            return {
                profile: 'legacy',
                definition: null,
                diagnostics: [diagnostic('accessor-value', 'passes', 'passes is an accessor; a package holds data only')],
            }
        }
        // Passes keyed by name are the version 2 form, which no core ever
        // registered without its marker: say so here, instead of leaving the
        // author with the legacy path's "passes must be a nonempty array".
        if (keyedPasses) {
            return {
                profile: 'legacy',
                definition: null,
                diagnostics: [diagnostic('missing-format', 'format',
                    `passes is keyed by name, the version 2 form, but the package has no format marker; add "format": "${PORTABLE_FORMAT}" and "version": ${PORTABLE_VERSION}`)],
            }
        }
        return { profile: 'legacy', definition: pkg, diagnostics: [] }
    }

    const diagnostics = []
    if (formatProp.value !== PORTABLE_FORMAT) {
        appendOwnArrayItem(diagnostics, diagnostic('unsupported-format', 'format', `format must be "${PORTABLE_FORMAT}"`))
        return { profile: null, definition: null, diagnostics }
    }

    let versionProp
    try {
        versionProp = readOwnDataProperty(pkg, 'version')
    } catch (error) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'version', `version could not be read: ${formatDiagnosticError(error)}`))
        return { profile: null, definition: null, diagnostics }
    }
    if (versionProp.kind === 'accessor') {
        appendOwnArrayItem(diagnostics, diagnostic('accessor-value', 'version', 'version is an accessor; a package holds data only'))
        return { profile: null, definition: null, diagnostics }
    }
    if (versionProp.value !== PORTABLE_VERSION) {
        appendOwnArrayItem(diagnostics, diagnostic('unsupported-version', 'version',
            versionProp.kind === 'missing' || versionProp.value === undefined
                ? `a package with a format marker states version ${PORTABLE_VERSION}`
                : `version ${formatDiagnosticJsonValue(versionProp.value)} is not supported; this core reads version ${PORTABLE_VERSION}. ` +
                    'A legacy package carries neither format nor version'))
        return { profile: null, definition: null, diagnostics }
    }

    let shaders
    try {
        const shadersProp = readOwnDataProperty(pkg, 'shaders')
        if (shadersProp.kind === 'accessor') {
            appendOwnArrayItem(diagnostics, diagnostic('accessor-value', 'shaders', 'shaders is an accessor; a package holds data only'))
        } else {
            shaders = shadersProp.value
        }
    } catch (error) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'shaders', `shaders could not be read: ${formatDiagnosticError(error)}`))
    }

    const skipTopLevelKeys = new Set()
    SET_ADD.call(skipTopLevelKeys, 'shaders')
    const declared = readPackageValue(pkg, '', diagnostics, { open: new Set() }, 0, {
        skipTopLevelKeys,
    }) || {}
    for (const key of ownArrayItems(Object.keys(declared))) {
        if (arrayIncludes(PACKAGE_KEYS, key) || arrayIncludes(RESERVED_KEYS, key)) continue
        if (key === 'paramAliases') {
            appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', 'paramAliases', 'paramAliases is not supported in a Portable package; rename the parameter instead'))
        } else if (arrayIncludes(LIFECYCLE_KEYS, key) || arrayIncludes(RUNTIME_STATE_KEYS, key)) {
            appendOwnArrayItem(diagnostics, diagnostic('unsupported-field', key, `${key} belongs to JS definitions; a package holds data only`))
        } else {
            appendOwnArrayItem(diagnostics, diagnostic('unknown-field', key, unknownFieldMessage(key, key, PACKAGE_KEYS)))
        }
    }
    if (shaders !== undefined && !loadedShaders) {
        appendOwnArrayItem(diagnostics, diagnostic('unknown-field', 'shaders', 'shaders is not a field of a version 2 package: shader sources are files beside it'))
    }
    const declaredFunc = ownProp(declared, 'func')
    const declaredName = ownProp(declared, 'name')
    const func = declaredFunc ?? declaredName
    if (typeof func !== 'string' || !IDENTIFIER.test(func)) {
        appendOwnArrayItem(diagnostics, diagnostic('missing-field', declaredFunc === undefined ? 'name' : 'func', 'func, or name when func is left out, must be a DSL identifier'))
    }
    const starter = ownProp(declared, 'starter')
    if (starter !== undefined && typeof starter !== 'boolean') {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'starter', 'starter must be true or false'))
    }
    checkGlobals(ownProp(declared, 'globals'), diagnostics)
    checkTextures(ownProp(declared, 'textures'), 'textures', diagnostics)
    checkTextures(ownProp(declared, 'textures3d'), 'textures3d', diagnostics)
    checkCooperatingGroups(ownProp(declared, 'cooperatingGroups'), diagnostics)
    checkCapabilities(ownProp(declared, 'capabilities'), declared, diagnostics)
    validateDeclaredIncludes(ownProp(declared, 'includes'), diagnostics)
    const pointAttributeLayout = ownProp(declared, 'pointAttributeLayout')
    if (pointAttributeLayout !== undefined) {
        const layoutResult = normalizePointAttributeLayout(pointAttributeLayout)
        const items = layoutResult.diagnostics
        const count = safeArrayLength(items)
        for (let i = 0; i < count; i++) {
            if (Object.hasOwn(items, i)) appendOwnArrayItem(diagnostics, items[i])
        }
    }
    const passes = normalizePasses(ownProp(declared, 'passes'), diagnostics)
    checkHandedOn(declared, passes, diagnostics)
    for (const d of ownArrayItems(validateTilingDeclaration({ ...declared, passes }))) {
        appendOwnArrayItem(diagnostics, diagnostic(d.code, d.path, d.message))
    }
    if (diagnostics.length > 0) return { profile: 'v2', definition: null, diagnostics }

    const definition = { ...omit(declared, MARKER_KEYS), passes }
    // starter and capabilities are package fields that registration reads; an
    // effect definition has neither.
    const declaredTextures3d = ownProp(declared, 'textures3d')
    for (const message of ownArrayItems(validateEffectDefinition(omit(definition, concatOwnArrays(['starter'], PACKAGE_ONLY_KEYS))))) {
        const pass = /^Pass (\d+)((?:\.[A-Za-z]+)*)(?:: | )(.*)$/s.exec(message)
        const passIndex = pass ? Number(pass[1]) : -1
        const name = passIndex >= 0 && Object.hasOwn(passes, passIndex) ? passes[passIndex]?.name : undefined
        const global = /^Global '([^']+)': (.*)$/s.exec(message)
        const texture = /^Texture '([^']+)'((?:\.[A-Za-z]+)*): (.*)$/s.exec(message)
        const field = /^"([A-Za-z0-9_]+)" (.*)$/s.exec(message)
        if (name) {
            const path = `passes.${name}${pass[2] ?? ''}`
            appendOwnArrayItem(diagnostics, diagnostic('invalid-declaration', path, `${path}: ${pass[3]}`))
        } else if (texture) {
            const table = isRecord(declaredTextures3d) && Object.hasOwn(declaredTextures3d, texture[1]) ? 'textures3d' : 'textures'
            const path = `${table}.${texture[1]}${texture[2]}`
            appendOwnArrayItem(diagnostics, diagnostic('invalid-declaration', path, `${path}: ${texture[3]}`))
        } else if (field && arrayIncludes(DECLARATIVE_TOP_LEVEL_KEYS, field[1])) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-declaration', field[1], `${field[1]} ${field[2]}`))
        } else if (global) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-declaration', `globals.${global[1]}`, `globals.${global[1]}: ${global[2]}`))
        } else if (/^Unknown tag /.test(message)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-declaration', 'tags', message))
        } else {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-declaration', '', message))
        }
    }
    if (diagnostics.length > 0) return { profile: 'v2', definition: null, diagnostics }
    if (shaders !== undefined) definition.shaders = shaders
    return { profile: 'v2', definition, diagnostics }
}

/**
 * Write a declaration in the version 2 form: the marker first, then its
 * declarative fields in their order, with passes keyed by name. The
 * declaration's passes must each have a unique DSL identifier name.
 * @param {object} declaration - A definition in the runtime form
 * @returns {object}
 */
export function toPortablePackage(declaration) {
    if (!isRecord(declaration)) {
        throw new TypeError('toPortablePackage requires a declaration object')
    }
    const pkg = { format: PORTABLE_FORMAT, version: PORTABLE_VERSION }
    for (const key of ownArrayItems(Object.keys(declaration))) {
        if (!arrayIncludes(PACKAGE_KEYS, key) || arrayIncludes(MARKER_KEYS, key)) continue
        if (key === 'passes') {
            const passes = ownProp(declaration, 'passes')
            const count = safeArrayLength(passes)
            if (count < 0) {
                throw new TypeError('toPortablePackage requires declaration.passes to be an array')
            }
            pkg.passes = {}
            for (let index = 0; index < count; index++) {
                const entry = Object.hasOwn(passes, index) ? passes[index] : undefined
                if (!isRecord(entry)) {
                    throw new TypeError(`toPortablePackage pass at index ${index} must be an object`)
                }
                const name = Object.hasOwn(entry, 'name') ? entry.name : undefined
                const pass = omit(entry, ['name'])
                if (typeof name !== 'string' || !IDENTIFIER.test(name)) {
                    throw new RangeError(`toPortablePackage pass at index ${index} must have a DSL identifier name, got ${formatDiagnosticJsonValue(name)}`)
                }
                if (arrayIncludes(RESERVED_KEYS, name)) {
                    throw new RangeError(`toPortablePackage pass at index ${index} uses reserved pass name ${JSON.stringify(name)}`)
                }
                if (Object.hasOwn(pkg.passes, name)) {
                    throw new RangeError(`toPortablePackage duplicate pass name ${JSON.stringify(name)}`)
                }
                Object.defineProperty(pkg.passes, name, {
                    __proto__: null,
                    value: pass,
                    writable: true,
                    enumerable: true,
                    configurable: true,
                })
            }
        } else if (Object.hasOwn(declaration, key)) {
            pkg[key] = declaration[key]
        }
    }
    return pkg
}

/**
 * Resolve a definition's loop level. A definition without an explicit loopLevel
 * defaults to `noise`.
 * @param {object} [definition]
 * @returns {'noise'|'exact'}
 */
export function effectiveLoopLevel(definition) {
    const level = isRecord(definition) && Object.hasOwn(definition, 'loopLevel') ? definition.loopLevel : undefined
    return arrayIncludes(LOOP_LEVELS, level) ? level : DEFAULT_LOOP_LEVEL
}
