/**
 * Capability descriptors, and the check of a package's capability
 * declarations against them.
 *
 * A descriptor is the data part of a capability: the options and bindings it
 * accepts, the bound parameters and resources whose values start a
 * regeneration, how its canvas uploads to a texture, and the methods it adds
 * to the effect. A host registers a descriptor with its provider code. A
 * package may also carry descriptors as files, and a tool may be given them,
 * so that a package's declarations can be checked where no provider exists.
 *
 * A descriptor is JSON data. It is read through its own data properties: a
 * function, function source, an accessor, a symbol, an array with a hole or
 * a key that is not an index, and any value that is not a plain object, an
 * array, a string, a finite number, a boolean or null is refused, so no
 * function or accessor it holds is called. A descriptor file is JSON, so this
 * covers it entirely. A Proxy that a caller gives has its traps called, as any
 * read of it does. Whether a host can run a capability is a separate check,
 * made when it registers the effect.
 *
 * A descriptor:
 *
 *   {
 *     "id": "<owner>/<name>", "version": 1, "description": "...",
 *     "options": { "<name>": <option schema>, ... },
 *     "bindings": {
 *       "parameters": { "<role>": { "types": ["float", "int"], "required": true } },
 *       "textures": { "<role>": { "required": true } }
 *     },
 *     "dependencies": { "parameters": ["<role>", ...], "resources": ["<role>", ...] },
 *     "uploadOrientation": "flipY",
 *     "methods": ["<name>", ...]
 *   }
 *
 * An option schema is modelled on JSON Schema, with `required` as a flag on
 * the option itself: type (number, integer, string, boolean, object or
 * array), enum, minimum and maximum for a number or an integer, required,
 * description, properties for an object and items for an array. An object
 * option accepts only the properties it lists. A descriptor that binds a
 * texture states its uploadOrientation. A texture role binds a texture that
 * the package declares in textures or in textures3d.
 */

import {
    CAPABILITY_ID_PATTERN, DESCRIPTOR_KEYS, OPTION_SCHEMA_KEYS, OPTION_TYPES, BINDING_KINDS,
    BINDING_SLOT_KEYS, DEPENDENCY_KINDS, UPLOAD_ORIENTATIONS, GLOBAL_TYPES, IDENTIFIER_PATTERN,
    LIFECYCLE_KEYS, TOP_LEVEL_KEYS, PACKAGE_ONLY_KEYS, RESERVED_KEYS,
} from './grammar.js'
import { arrayIncludes, joinOwnStrings, ownArrayItems, sortOwnArray } from './includes.js'

const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_HAS = Map.prototype.has
const MAP_DELETE = Map.prototype.delete
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const SET_DELETE = Set.prototype.delete
const CAPABILITY_ID = new RegExp(CAPABILITY_ID_PATTERN)
const IDENTIFIER = new RegExp(IDENTIFIER_PATTERN)
// A method a capability adds must not stand in for a lifecycle hook or for a
// field of the effect.
// starter is a field registration sets on the effect.
const RESERVED_METHODS = new Set()
SET_ADD.call(RESERVED_METHODS, 'starter')
for (const keys of ownArrayItems([LIFECYCLE_KEYS, TOP_LEVEL_KEYS, PACKAGE_ONLY_KEYS, RESERVED_KEYS])) {
    for (const key of ownArrayItems(keys)) SET_ADD.call(RESERVED_METHODS, key)
}
// Source text of a function, which data must not carry.
const FUNCTION_SOURCE = /^\s*(async\s+)?function\b|^\s*(async\s*)?\([^)]*\)\s*=>|^\s*(async\s+)?[A-Za-z_$][\w$]*\s*=>/
const NUMERIC = new Set()
SET_ADD.call(NUMERIC, 'number')
SET_ADD.call(NUMERIC, 'integer')

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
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

function isPlainRecord(value) {
    if (!isRecord(value)) return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function diagnostic(code, path, message) {
    return { code, path, message }
}

function formatError(error) {
    try {
        const message = error !== null && (typeof error === 'object' || typeof error === 'function')
            ? error.message
            : undefined
        if (typeof message === 'string' && message.length > 0) return message
        if (message !== undefined && message !== null) return String(message)
    } catch {
        // Fall through to formatting the thrown value directly.
    }
    try {
        return String(error)
    } catch {
        try {
            return Object.prototype.toString.call(error)
        } catch {
            return 'unformattable error'
        }
    }
}

function formatValue(value) {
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
            return '[unformattable]'
        }
    }
}

function join(path, key) {
    const base = path ? formatValue(path) : ''
    const segment = formatValue(key)
    return base ? `${base}.${segment}` : segment
}

// The deepest nesting a descriptor may have. A descriptor nests a few levels;
// a limit keeps a deep file from exhausting the stack.
const MAX_DEPTH = 64

/**
 * A copy of a value that must be JSON data, read through its own data
 * properties only, or undefined when it is not data. Each problem is a
 * diagnostic: a function or an accessor, function source, a symbol, a key
 * that reaches an object prototype, an array with a hole or a key that is
 * not an index, nesting deeper than MAX_DEPTH, and a value of another kind.
 * An object used in two places is read once; one that contains itself is
 * refused.
 */
function readData(value, path, diagnostics, state = { copies: new Map(), heights: new Map(), open: new Set() }, depth = 0) {
    if (value === null || typeof value === 'boolean') return value
    if (typeof value === 'string') {
        if (FUNCTION_SOURCE.test(value)) {
            appendOwnArrayItem(diagnostics, diagnostic('function-string', path, `${path || 'the descriptor'} holds function source; a descriptor holds data only`))
            return undefined
        }
        return value
    }
    if (typeof value === 'number') {
        if (Number.isFinite(value)) return value
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the descriptor'} is not a finite number`))
        return undefined
    }
    if (typeof value === 'function') {
        appendOwnArrayItem(diagnostics, diagnostic('function-value', path, `${path || 'the descriptor'} is a function; a descriptor holds data only`))
        return undefined
    }
    if (typeof value !== 'object') {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the descriptor'} is a ${typeof value}, which is not JSON data`))
        return undefined
    }
    // A caller's Proxy runs its traps here; an error from one is a diagnostic
    // at the path where it was read.
    try {
        return readObject(value, path, diagnostics, state, depth)
    } catch (error) {
        SET_DELETE.call(state.open, value)
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the descriptor'} could not be read: ${formatError(error)}`))
        return undefined
    }
}

// The levels an object's copy nests, below it.
function heightOf(value, state) {
    return value !== null && typeof value === 'object' ? (MAP_GET.call(state.heights, value) ?? 0) : 0
}

function readObject(value, path, diagnostics, state, depth) {
    const array = Array.isArray(value)
    if (!array && !isPlainRecord(value)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the descriptor'} is not a plain object`))
        return undefined
    }
    if (SET_HAS.call(state.open, value)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the descriptor'} refers to itself`))
        return undefined
    }
    // An object already read is used again, here as deep as its copy nests.
    const height = MAP_HAS.call(state.copies, value) ? MAP_GET.call(state.heights, value) : 0
    if (depth + height >= MAX_DEPTH) {
        appendOwnArrayItem(diagnostics, diagnostic('too-deep', path, `${path || 'the descriptor'} nests deeper than ${MAX_DEPTH} levels`))
        return undefined
    }
    if (MAP_HAS.call(state.copies, value)) return MAP_GET.call(state.copies, value)
    SET_ADD.call(state.open, value)
    const copy = array ? [] : {}
    const keys = Reflect.ownKeys(value)
    if (array) {
        const count = safeArrayLength(value)
        let index = 0
        for (const key of ownArrayItems(keys)) {
            if (key === 'length') continue
            if (key !== String(index)) {
                index = -1
                break
            }
            index++
        }
        if (count < 0 || index !== count) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the descriptor'} is an array with a hole or a key that is not an index`))
            SET_DELETE.call(state.open, value)
            return undefined
        }
    }
    for (const key of ownArrayItems(keys)) {
        if (typeof key === 'symbol') {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path || 'the descriptor'} has a symbol key, which is not JSON data`))
            continue
        }
        if (array && key === 'length') continue
        const childPath = join(path, key)
        if (arrayIncludes(RESERVED_KEYS, key)) {
            appendOwnArrayItem(diagnostics, diagnostic('reserved-key', childPath, `${childPath} uses the reserved key ${key}`))
            continue
        }
        const property = Object.getOwnPropertyDescriptor(value, key)
        if (!property || !Object.hasOwn(property, 'value')) {
            appendOwnArrayItem(diagnostics, diagnostic('accessor-value', childPath, `${childPath} is an accessor; a descriptor holds data only`))
            continue
        }
        const child = readData(property.value, childPath, diagnostics, state, depth + 1)
        if (child !== undefined) {
            Object.defineProperty(copy, key, { __proto__: null, value: child, enumerable: true, configurable: true, writable: true })
        }
    }
    SET_DELETE.call(state.open, value)
    let below = 0
    for (const child of ownArrayItems(Object.values(copy))) {
        if (child !== null && typeof child === 'object') below = Math.max(below, 1 + heightOf(child, state))
    }
    MAP_SET.call(state.copies, value, copy)
    // Heights are kept for the copies, which are what a later read returns.
    MAP_SET.call(state.heights, value, below)
    MAP_SET.call(state.heights, copy, below)
    return copy
}

// A value's JSON form with object keys in sorted order, so that two values
// compare equal whatever order their keys were written in.
function canonical(value, active = new Map(), identities = new Map()) {
    if (MAP_HAS.call(active, value)) return `<Circular:${MAP_GET.call(active, value)}>`
    const count = safeArrayLength(value)
    if (count >= 0) {
        MAP_SET.call(active, value, MAP_SIZE.call(active))
        try {
            const parts = []
            for (let i = 0; i < count; i++) {
                appendOwnArrayItem(parts, Object.hasOwn(value, i) ? canonical(value[i], active, identities) : '<hole>')
            }
            return `[${joinOwnStrings(parts, ',')}]`
        } finally {
            MAP_DELETE.call(active, value)
        }
    }
    if (isPlainRecord(value)) {
        MAP_SET.call(active, value, MAP_SIZE.call(active))
        try {
            const parts = []
            const keys = sortOwnArray(Object.keys(value), (a, b) => a < b ? -1 : a > b ? 1 : 0)
            for (const key of ownArrayItems(keys)) {
                if (Object.hasOwn(value, key)) appendOwnArrayItem(parts, `${JSON.stringify(key)}:${canonical(value[key], active, identities)}`)
            }
            return `{${joinOwnStrings(parts, ',')}}`
        } finally {
            MAP_DELETE.call(active, value)
        }
    }
    if (typeof value === 'bigint') return `<BigInt:${value.toString()}>`
    if (typeof value === 'number' && !Number.isFinite(value)) return `<Number:${value}>`
    if (typeof value === 'symbol' || (value !== null && typeof value === 'object')) {
        // Collections have no JSON representation. Only the same object matches.
        if (!MAP_HAS.call(identities, value)) MAP_SET.call(identities, value, MAP_SIZE.call(identities))
        return `<Identity:${MAP_GET.call(identities, value)}>`
    }
    try {
        const json = JSON.stringify(value)
        return json !== undefined ? json : `<${typeof value}>`
    } catch {
        return `<Unserializable:${formatValue(value)}>`
    }
}

function unknownFields(value, known, path, diagnostics, of) {
    for (const key of ownArrayItems(Object.keys(value))) {
        if (!arrayIncludes(known, key)) {
            appendOwnArrayItem(diagnostics, diagnostic('unknown-field', join(path, key), `${join(path, key)} is not a field of ${of}`))
        }
    }
}

function typeMatches(value, type) {
    switch (type) {
    case 'integer': return Number.isSafeInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'string': return typeof value === 'string'
    case 'boolean': return typeof value === 'boolean'
    case 'object': return isPlainRecord(value)
    case 'array': return Array.isArray(value)
    default: return false
    }
}

function checkOptionSchema(schema, path, diagnostics) {
    if (!isRecord(schema)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be an option schema object`))
        return
    }
    unknownFields(schema, OPTION_SCHEMA_KEYS, path, diagnostics, 'an option schema')
    const type = ownProp(schema, 'type')
    const typed = arrayIncludes(OPTION_TYPES, type)
    if (!typed) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.type`, `${path}.type must be one of ${joinOwnStrings(OPTION_TYPES, ', ')}`))
    }
    const minimum = ownProp(schema, 'minimum')
    const maximum = ownProp(schema, 'maximum')
    for (const { 0: key, 1: bound } of ownArrayItems([['minimum', minimum], ['maximum', maximum]])) {
        if (bound === undefined) continue
        if (!SET_HAS.call(NUMERIC, type)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.${key}`, `${path}.${key} belongs to a number or integer option`))
        } else if (typeof bound !== 'number') {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.${key}`, `${path}.${key} must be a number`))
        }
    }
    if (typeof minimum === 'number' && typeof maximum === 'number' && minimum > maximum) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.minimum`, `${path}.minimum is greater than its maximum`))
    }
    const required = ownProp(schema, 'required')
    if (required !== undefined && typeof required !== 'boolean') {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.required`, `${path}.required must be true or false`))
    }
    const description = ownProp(schema, 'description')
    if (description !== undefined && typeof description !== 'string') {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.description`, `${path}.description must be a string`))
    }
    const enumValues = ownProp(schema, 'enum')
    if (enumValues !== undefined) {
        const count = safeArrayLength(enumValues)
        if (count <= 0) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.enum`, `${path}.enum must be a non-empty list of values`))
        } else if (typed) {
            for (let index = 0; index < count; index++) {
                const option = Object.hasOwn(enumValues, index) ? enumValues[index] : undefined
                if (!typeMatches(option, type)) {
                    appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.enum.${index}`, `${path}.enum.${index} is not a ${type}`))
                }
            }
        }
    }
    const properties = ownProp(schema, 'properties')
    if (properties !== undefined) {
        if (type !== 'object' || !isRecord(properties)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.properties`, `${path}.properties belongs to an object option, as an object of option schemas`))
        } else {
            for (const { 0: name, 1: child } of ownArrayItems(Object.entries(properties))) {
                if (!IDENTIFIER.test(name)) appendOwnArrayItem(diagnostics, diagnostic('invalid-name', `${path}.properties.${name}`, `${path}.properties.${name}: an option name is an identifier`))
                checkOptionSchema(child, `${path}.properties.${name}`, diagnostics)
            }
        }
    }
    const items = ownProp(schema, 'items')
    if (items !== undefined) {
        if (type !== 'array') {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.items`, `${path}.items belongs to an array option`))
        } else {
            checkOptionSchema(items, `${path}.items`, diagnostics)
        }
    }
}

function checkIdentity(raw, diagnostics) {
    const id = ownProp(raw, 'id')
    const version = ownProp(raw, 'version')
    if (typeof id !== 'string' || !CAPABILITY_ID.test(id)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'id', 'id must be <owner>/<name>, in lower case letters, digits and hyphens'))
    }
    if (!Number.isSafeInteger(version) || version < 1) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'version', 'version must be a positive integer, the contract version'))
    }
}

function checkBindingSlots(bindings, diagnostics) {
    if (bindings === undefined) return
    if (!isRecord(bindings)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'bindings', 'bindings must be an object of binding kinds'))
        return
    }
    unknownFields(bindings, BINDING_KINDS, 'bindings', diagnostics, 'descriptor bindings')
    for (const kind of ownArrayItems(BINDING_KINDS)) {
        const slots = ownProp(bindings, kind)
        if (slots === undefined) continue
        if (!isRecord(slots)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `bindings.${kind}`, `bindings.${kind} must map role names to slots`))
            continue
        }
        for (const { 0: role, 1: slot } of ownArrayItems(Object.entries(slots))) {
            const path = `bindings.${kind}.${role}`
            if (!IDENTIFIER.test(role)) appendOwnArrayItem(diagnostics, diagnostic('invalid-name', path, `${path}: a role name is an identifier`))
            if (!isRecord(slot)) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a slot object`))
                continue
            }
            unknownFields(slot, BINDING_SLOT_KEYS, path, diagnostics, 'a binding slot')
            const types = ownProp(slot, 'types')
            if (types !== undefined) {
                const count = safeArrayLength(types)
                let valid = kind === 'parameters' && count > 0
                for (let i = 0; valid && i < count; i++) {
                    valid = Object.hasOwn(types, i) && arrayIncludes(GLOBAL_TYPES, types[i])
                }
                if (!valid) {
                    appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.types`,
                        `${path}.types is a non-empty list of global types (${joinOwnStrings(GLOBAL_TYPES, ', ')}), for a parameter role`))
                }
            }
            const required = ownProp(slot, 'required')
            if (required !== undefined && typeof required !== 'boolean') {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.required`, `${path}.required must be true or false`))
            }
            const description = ownProp(slot, 'description')
            if (description !== undefined && typeof description !== 'string') {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `${path}.description`, `${path}.description must be a string`))
            }
        }
    }
}

function checkNameList(list, path, diagnostics, check) {
    const count = safeArrayLength(list)
    if (count < 0) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a list of names`))
        return
    }
    const seen = new Set()
    for (let index = 0; index < count; index++) {
        const name = Object.hasOwn(list, index) ? list[index] : undefined
        if (SET_HAS.call(seen, name)) {
            appendOwnArrayItem(diagnostics, diagnostic('duplicate-name', `${path}.${index}`, `${path}.${index}: ${JSON.stringify(name)} is listed twice`))
            continue
        }
        SET_ADD.call(seen, name)
        check(name, `${path}.${index}`)
    }
}

function checkDependencies(raw, diagnostics) {
    const dependencies = ownProp(raw, 'dependencies')
    if (dependencies === undefined) return
    if (!isRecord(dependencies)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'dependencies', 'dependencies must be an object of dependency kinds'))
        return
    }
    unknownFields(dependencies, DEPENDENCY_KINDS, 'dependencies', diagnostics, 'descriptor dependencies')
    const rawBindings = ownProp(raw, 'bindings')
    const rawParams = ownProp(rawBindings, 'parameters')
    const rawTextures = ownProp(rawBindings, 'textures')
    const roles = {
        parameters: isRecord(rawParams) ? Object.keys(rawParams) : [],
        resources: isRecord(rawTextures) ? Object.keys(rawTextures) : [],
    }
    for (const kind of ownArrayItems(DEPENDENCY_KINDS)) {
        const depKind = ownProp(dependencies, kind)
        if (depKind === undefined) continue
        checkNameList(depKind, `dependencies.${kind}`, diagnostics, (role, path) => {
            if (!arrayIncludes(roles[kind], role)) {
                appendOwnArrayItem(diagnostics, diagnostic('unknown-binding', path,
                    `${path}: ${JSON.stringify(role)} is not a ${kind === 'parameters' ? 'parameter' : 'texture'} role of bindings`))
            }
        })
    }
}

/**
 * Read a capability descriptor. Never throws, and calls no function or
 * accessor the input holds. A caller's Proxy has its traps called, as any
 * read of it does, and an error from one is a diagnostic.
 * @param {object} raw - The descriptor, as data
 * @returns {{descriptor: object|null, diagnostics: Array<{code: string, path: string, message: string}>}}
 */
export function normalizeCapabilityDescriptor(raw) {
    const diagnostics = []
    let data
    try {
        data = readData(raw, '', diagnostics)
    } catch (error) {
        return { descriptor: null, diagnostics: [diagnostic('invalid-value', '', `the descriptor could not be read: ${formatError(error)}`)] }
    }
    if (diagnostics.length > 0) return { descriptor: null, diagnostics }
    if (!isRecord(data)) return { descriptor: null, diagnostics: [diagnostic('invalid-value', '', 'a capability descriptor is an object')] }
    unknownFields(data, DESCRIPTOR_KEYS, '', diagnostics, 'a capability descriptor')
    checkIdentity(data, diagnostics)
    const description = ownProp(data, 'description')
    if (description !== undefined && typeof description !== 'string') {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'description', 'description must be a string'))
    }
    const options = ownProp(data, 'options')
    if (options !== undefined) {
        if (!isRecord(options)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'options', 'options must be an object of option schemas'))
        } else {
            for (const { 0: name, 1: schema } of ownArrayItems(Object.entries(options))) {
                if (!IDENTIFIER.test(name)) appendOwnArrayItem(diagnostics, diagnostic('invalid-name', `options.${name}`, `options.${name}: an option name is an identifier`))
                checkOptionSchema(schema, `options.${name}`, diagnostics)
            }
        }
    }
    const bindings = ownProp(data, 'bindings')
    checkBindingSlots(bindings, diagnostics)
    checkDependencies(data, diagnostics)
    const bindingTextures = ownProp(bindings, 'textures')
    const bindsTextures = isRecord(bindingTextures) && Object.keys(bindingTextures).length > 0
    const uploadOrientation = ownProp(data, 'uploadOrientation')
    if (uploadOrientation !== undefined || bindsTextures) {
        if (!arrayIncludes(UPLOAD_ORIENTATIONS, uploadOrientation)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'uploadOrientation',
                `uploadOrientation must be ${joinOwnStrings(UPLOAD_ORIENTATIONS, ' or ')}; a descriptor that binds a texture states it`))
        }
    }
    const methods = ownProp(data, 'methods')
    if (methods !== undefined) {
        checkNameList(methods, 'methods', diagnostics, (name, path) => {
            if (typeof name !== 'string' || !IDENTIFIER.test(name) || SET_HAS.call(RESERVED_METHODS, name) || name.startsWith('_')) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-name', path,
                    `${path}: a method name is an identifier that is not private (no leading underscore), a lifecycle hook or a field of an effect`))
            }
        })
    }
    if (diagnostics.length > 0) return { descriptor: null, diagnostics }
    return { descriptor: data, diagnostics }
}

/**
 * Two descriptors that state the same data, whatever their key order.
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function sameDescriptor(a, b) {
    const identities = new Map()
    return canonical(a, new Map(), identities) === canonical(b, new Map(), identities)
}

/**
 * Read a list of descriptors, as normalizeCapabilityDescriptor() does. The
 * same ID and version twice is accepted when the two state the same data, and
 * refused when they differ.
 * @param {Array<object>|undefined|null} list
 * @param {string|Function} [pathOf] - The path of the list, or a function from
 *   an entry's index to its path, for the diagnostics
 * @returns {{descriptors: Array<object>, diagnostics: Array}}
 */
export function normalizeCapabilityDescriptors(list, pathOf = 'capabilityDescriptors') {
    const descriptors = []
    const diagnostics = []
    const basePath = typeof pathOf === 'function' ? null : formatValue(pathOf)
    const at = typeof pathOf === 'function'
        ? index => formatValue(pathOf(index))
        : index => `${basePath}.${index}`
    if (list === undefined || list === null) return { descriptors, diagnostics }
    const count = safeArrayLength(list)
    if (count < 0) {
        return { descriptors, diagnostics: [diagnostic('invalid-value', typeof pathOf === 'string' ? pathOf : '', 'capability descriptors are a list')] }
    }
    const sources = []
    for (let index = 0; index < count; index++) {
        const path = at(index)
        let property
        try {
            property = Object.getOwnPropertyDescriptor(list, index)
        } catch (error) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} could not be read: ${formatError(error)}`))
            continue
        }
        if (!property) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path}: a capability descriptor is an object`))
            continue
        }
        if (!Object.hasOwn(property, 'value')) {
            appendOwnArrayItem(diagnostics, diagnostic('accessor-value', path, `${path} is an accessor; a descriptor holds data only`))
            continue
        }
        const result = normalizeCapabilityDescriptor(property.value)
        const entries = result.diagnostics
        for (let i = 0, length = safeArrayLength(entries); i < length; i++) {
            if (!Object.hasOwn(entries, i)) continue
            const entry = entries[i]
            appendOwnArrayItem(diagnostics, { ...entry, path: entry.path ? join(path, entry.path) : path })
        }
        if (!result.descriptor) continue
        let other = -1
        for (let j = 0; j < descriptors.length; j++) {
            if (descriptors[j].id === result.descriptor.id && descriptors[j].version === result.descriptor.version) {
                other = j
                break
            }
        }
        if (other >= 0) {
            if (!sameDescriptor(descriptors[other], result.descriptor)) {
                appendOwnArrayItem(diagnostics, diagnostic('conflicting-descriptor', path,
                    `${path}: ${result.descriptor.id} version ${result.descriptor.version} differs from its descriptor at ${sources[other]}`))
            }
            continue
        }
        appendOwnArrayItem(descriptors, result.descriptor)
        appendOwnArrayItem(sources, path)
    }
    return { descriptors, diagnostics }
}

function checkOptionValue(value, schema, path, diagnostics, active = new Set()) {
    const type = ownProp(schema, 'type')
    if (!typeMatches(value, type)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-option', path, `${path} must be ${type === 'integer' || type === 'object' || type === 'array' ? 'an' : 'a'} ${type}`))
        return
    }
    const enumValues = ownProp(schema, 'enum')
    if (Array.isArray(enumValues)) {
        let matched = false
        for (const option of ownArrayItems(enumValues)) {
            if (sameDescriptor(option, value)) {
                matched = true
                break
            }
        }
        if (!matched) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-option', path, `${path} must be one of ${joinOwnStrings(enumValues, ', ', JSON.stringify)}`))
        }
    }
    const minimum = ownProp(schema, 'minimum')
    if (minimum !== undefined && value < minimum) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-option', path, `${path} must be at least ${minimum}`))
    }
    const maximum = ownProp(schema, 'maximum')
    if (maximum !== undefined && value > maximum) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-option', path, `${path} must be at most ${maximum}`))
    }
    const properties = ownProp(schema, 'properties')
    if (type === 'object') checkOptionObject(value, isRecord(properties) ? properties : {}, path, diagnostics, active)
    const items = ownProp(schema, 'items')
    if (type === 'array' && items) {
        if (SET_HAS.call(active, value)) {
            appendOwnArrayItem(diagnostics, diagnostic('circular-value', path, `${path} references itself`))
            return
        }
        const count = safeArrayLength(value)
        if (count < 0) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-option', path, `${path} has an invalid array length`))
            return
        }
        SET_ADD.call(active, value)
        try {
            for (let index = 0; index < count; index++) {
                const item = Object.hasOwn(value, index) ? value[index] : undefined
                checkOptionValue(item, items, `${path}.${index}`, diagnostics, active)
            }
        } finally {
            SET_DELETE.call(active, value)
        }
    }
}

function checkOptionObject(value, properties, path, diagnostics, active = new Set()) {
    if (SET_HAS.call(active, value)) {
        appendOwnArrayItem(diagnostics, diagnostic('circular-value', path, `${path} references itself`))
        return
    }
    SET_ADD.call(active, value)
    try {
        for (const key of ownArrayItems(Object.keys(value))) {
            if (!Object.hasOwn(properties, key)) {
                appendOwnArrayItem(diagnostics, diagnostic('unknown-option', `${path}.${key}`, `${path}.${key} is not an option of this capability`))
            }
        }
        for (const { 0: key, 1: schema } of ownArrayItems(Object.entries(properties))) {
            if (Object.hasOwn(value, key)) {
                checkOptionValue(value[key], schema, `${path}.${key}`, diagnostics, active)
            } else if (ownProp(schema, 'required')) {
                appendOwnArrayItem(diagnostics, diagnostic('missing-option', `${path}.${key}`, `${path}.${key} is required by this capability`))
            }
        }
    } finally {
        SET_DELETE.call(active, value)
    }
}

function declarationRecord(value, path, diagnostics) {
    if (isPlainRecord(value)) return value
    if (value !== undefined) appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be an object`))
    return {}
}

function checkBindings(declaration, descriptor, globals, path, diagnostics) {
    const declBindings = declarationRecord(ownProp(declaration, 'bindings'), `${path}.bindings`, diagnostics)
    const descBindings = ownProp(descriptor, 'bindings')
    for (const kind of ownArrayItems(BINDING_KINDS)) {
        const rawSlots = ownProp(descBindings, kind)
        const slots = isRecord(rawSlots) ? rawSlots : {}
        const bound = declarationRecord(ownProp(declBindings, kind), `${path}.bindings.${kind}`, diagnostics)
        for (const { 0: role, 1: name } of ownArrayItems(Object.entries(bound))) {
            const rolePath = `${path}.bindings.${kind}.${role}`
            if (!Object.hasOwn(slots, role)) {
                appendOwnArrayItem(diagnostics, diagnostic('unknown-binding', rolePath, `${rolePath}: ${descriptor.id} version ${descriptor.version} has no ${kind} role ${role}`))
                continue
            }
            const types = ownProp(slots[role], 'types')
            const globalEntry = isRecord(globals) && typeof name === 'string' && Object.hasOwn(globals, name) ? globals[name] : undefined
            const type = isRecord(globalEntry) && Object.hasOwn(globalEntry, 'type') ? globalEntry.type : undefined
            if (kind === 'parameters' && Array.isArray(types) && !arrayIncludes(types, type)) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-binding', rolePath, `${rolePath}: the role takes a ${joinOwnStrings(types, ' or ')} global, and ${formatValue(name)} is ${formatValue(type)}`))
            }
        }
        for (const { 0: role, 1: slot } of ownArrayItems(Object.entries(slots))) {
            if (ownProp(slot, 'required') && !Object.hasOwn(bound, role)) {
                appendOwnArrayItem(diagnostics, diagnostic('missing-binding', `${path}.bindings.${kind}.${role}`,
                    `${path}.bindings.${kind}.${role}: ${descriptor.id} version ${descriptor.version} needs this role bound`))
            }
        }
    }
}

/**
 * Check a definition's capability declarations against descriptors. A
 * declaration whose capability has no descriptor here passes the structural
 * check only: the result is then incomplete, and names it in `unresolved`.
 * A declaration of a version that no descriptor of its ID describes is refused.
 * Runs no provider code.
 * @param {object} definition - A normalized definition (normalizePortableDefinition)
 * @param {Array<object>} [descriptors] - Descriptors, as data
 * @param {string|Function} [pathOf] - The descriptors' paths, as normalizeCapabilityDescriptors() takes them
 * @returns {{diagnostics: Array, complete: boolean, unresolved: Array<{id: string, version: number}>, descriptors: Array<object>}}
 */
export function checkCapabilityDeclarations(definition, descriptors = [], pathOf = 'capabilityDescriptors') {
    const read = normalizeCapabilityDescriptors(descriptors, pathOf)
    const diagnostics = read.diagnostics
    const unresolved = []
    const rawCapabilities = isRecord(definition) && Object.hasOwn(definition, 'capabilities')
        ? definition.capabilities
        : null
    const declarations = Array.isArray(rawCapabilities) ? rawCapabilities : []
    const declarationCount = safeArrayLength(declarations)
    if (declarationCount < 0) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'capabilities', 'capabilities has an invalid array length'))
    }
    const ownGlobals = isRecord(definition) && Object.hasOwn(definition, 'globals')
        ? definition.globals
        : undefined
    for (let index = 0; index < declarationCount; index++) {
        const path = `capabilities.${index}`
        if (!Object.hasOwn(declarations, index)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a capability declaration object`))
            continue
        }
        const declaration = declarations[index]
        if (!isRecord(declaration)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', path, `${path} must be a capability declaration object`))
            continue
        }
        const declId = Object.hasOwn(declaration, 'id') ? declaration.id : undefined
        const declVersion = Object.hasOwn(declaration, 'version') ? declaration.version : undefined
        const versions = []
        let match
        for (const entry of ownArrayItems(read.descriptors)) {
            if (entry.id !== declId) continue
            if (entry.version === declVersion) {
                match = entry
                break
            }
            appendOwnArrayItem(versions, entry.version)
        }
        if (!match) {
            if (versions.length > 0) {
                appendOwnArrayItem(diagnostics, diagnostic('unsupported-capability-version', `${path}.version`,
                    `${path}.version: ${formatValue(declId)} is described for version ${joinOwnStrings(versions, ', ')}, not ${formatValue(declVersion)}`))
            } else {
                appendOwnArrayItem(unresolved, { id: declId, version: declVersion })
            }
            continue
        }
        // As in instantiatePortableEffect, null selects the provider's default options.
        const declOptions = declarationRecord(ownProp(declaration, 'options') ?? {}, `${path}.options`, diagnostics)
        const matchOptions = ownProp(match, 'options')
        checkOptionObject(declOptions, isRecord(matchOptions) ? matchOptions : {}, `${path}.options`, diagnostics)
        checkBindings(declaration, match, ownGlobals, path, diagnostics)
    }
    return { diagnostics, complete: diagnostics.length === 0 && unresolved.length === 0, unresolved, descriptors: read.descriptors }
}
