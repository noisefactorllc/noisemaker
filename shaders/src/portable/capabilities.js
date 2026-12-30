/**
 * Capability providers: the host code that runs a capability a package
 * declares (./descriptor.js describes declarations and descriptors).
 *
 * A host registers a provider with registerPortableCapability({ id, version,
 * descriptor, create }). The descriptor is data, and states what a
 * declaration may give. create({ options, bindings, uniforms, host, signal })
 * runs once for each effect registered with the capability, and returns its
 * lifecycle: any of onInit, onUpdate, asyncInit and onDestroy, and `methods`,
 * one function for each method the descriptor names. Each runs with the
 * registered effect as its receiver, under the one lifecycle contract every
 * effect has (docs/shaders/effects.rst, Section 5):
 *
 *   onInit()        once per effect per pipeline
 *   onUpdate(ctx)   once per effect per frame; returned uniforms bind where a
 *                   pass does not resolve them
 *   asyncInit(ctx)  once per node, again on resize and recompile, when a
 *                   parameter dependency changes value, and when a resource
 *                   dependency's texture is allocated again; ctx carries
 *                   updateTexture, width, height, params, isCancelled, signal
 *                   (this regeneration) and lifetimeSignal (the node)
 *   onDestroy()     when a pipeline is disposed
 *
 * A package's providers compose in the order the package declares them:
 * onInit, onUpdate and asyncInit run in that order, and onDestroy in the
 * reverse order. When two providers return the same uniform from onUpdate,
 * the later one's value binds. Per-node state belongs in a cache keyed by the
 * asyncInit context's lifetimeSignal, which is the same object until the node
 * ends, never on the shared receiver: the context itself is new for each
 * regeneration.
 *
 * Duplicate registration of an ID and version is an error, and a package can
 * never install a provider: its descriptor files are data only.
 */

import { checkCapabilityDeclarations, normalizeCapabilityDescriptor } from './descriptor.js'

const MAX_SAFE_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (proto === null || typeof proto !== 'object') return false
    if (Object.getPrototypeOf(proto) !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    if (!ctorDesc || !Object.hasOwn(ctorDesc, 'value') || typeof ctorDesc.value !== 'function') return false
    return Object.hasOwn(proto, 'hasOwnProperty') && Object.hasOwn(proto, 'isPrototypeOf')
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function readObjectProperty(obj, key) {
    if (!isRecord(obj)) return undefined
    if (Object.hasOwn(obj, key)) return obj[key]
    let proto = Object.getPrototypeOf(obj)
    let depth = 0
    const seen = new Set()
    SET_ADD.call(seen, obj)
    while (proto !== null && !isObjectPrototype(proto) && depth < MAX_PROTO_DEPTH) {
        if (SET_HAS.call(seen, proto)) return undefined
        SET_ADD.call(seen, proto)
        if (Object.hasOwn(proto, key)) return obj[key]
        proto = Object.getPrototypeOf(proto)
        depth += 1
    }
    return undefined
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const len = value.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_SAFE_ARRAY_LENGTH ? len : -1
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
        out += formatValue(items[i])
    }
    return out
}

function diagnostic(code, path, message) {
    return { code, path, message }
}

function refuse(diagnostics) {
    const parts = []
    const len = safeArrayLength(diagnostics)
    for (let i = 0; i < len; i++) {
        if (!Object.hasOwn(diagnostics, i)) continue
        const entry = diagnostics[i]
        appendOwnArrayItem(parts, entry.path ? `${entry.message} (${entry.path})` : entry.message)
    }
    const error = new Error(`Portable capability: ${joinOwnStrings(parts, '; ')}`)
    error.diagnostics = diagnostics
    return error
}

function formatValue(value) {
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

function keyOf(id, version) {
    if (typeof id !== 'string' || typeof version !== 'number' || !Number.isSafeInteger(version)) return null
    return `${id}@${version}`
}

/**
 * A registry of providers. The engine has one, which the registration
 * functions below use by default; a host may make its own.
 * @returns {{register: Function, get: Function, versions: Function, list: Function}}
 */
export function createCapabilityRegistry() {
    const providers = new Map()
    return Object.freeze({
        register(providerRecord = {}) {
            const rec = isRecord(providerRecord) ? providerRecord : {}
            const id = Object.hasOwn(rec, 'id') ? rec.id : undefined
            const version = Object.hasOwn(rec, 'version') ? rec.version : undefined
            const descriptor = Object.hasOwn(rec, 'descriptor') ? rec.descriptor : undefined
            const create = readObjectProperty(rec, 'create')
            const read = normalizeCapabilityDescriptor(descriptor)
            if (!read.descriptor) {
                const prefixed = []
                const diagCount = safeArrayLength(read.diagnostics)
                for (let i = 0; i < diagCount; i++) {
                    if (!Object.hasOwn(read.diagnostics, i)) continue
                    const entry = read.diagnostics[i]
                    appendOwnArrayItem(prefixed, {
                        ...entry,
                        path: entry.path ? `descriptor.${entry.path}` : 'descriptor',
                    })
                }
                throw refuse(prefixed)
            }
            const diagnostics = []
            if (read.descriptor.id !== id || read.descriptor.version !== version) {
                appendOwnArrayItem(diagnostics, diagnostic('invalid-descriptor', 'descriptor',
                    `the descriptor describes ${read.descriptor.id} version ${read.descriptor.version}, not ${formatValue(id)} version ${formatValue(version)}`))
            }
            if (typeof create !== 'function') appendOwnArrayItem(diagnostics, diagnostic('invalid-provider', 'create', 'create must be a function'))
            const key = keyOf(id, version)
            if (key !== null && MAP_HAS.call(providers, key)) {
                appendOwnArrayItem(diagnostics, diagnostic('duplicate-provider', 'id', `a provider of ${formatValue(id)} version ${formatValue(version)} is already registered`))
            }
            if (diagnostics.length > 0) throw refuse(diagnostics)
            const provider = Object.freeze({ id, version, descriptor: Object.freeze(read.descriptor), create })
            MAP_SET.call(providers, key, provider)
            return provider
        },
        get(id, version) {
            const key = keyOf(id, version)
            return key === null ? null : (MAP_GET.call(providers, key) ?? null)
        },
        versions(id) {
            if (typeof id !== 'string') return []
            const out = []
            MAP_FOR_EACH.call(providers, provider => {
                if (provider.id === id) appendOwnArrayItem(out, provider.version)
            })
            return out
        },
        list() {
            const out = []
            MAP_FOR_EACH.call(providers, ({ id, version, descriptor }) => {
                appendOwnArrayItem(out, { id, version, descriptor })
            })
            return out
        },
    })
}

/** The engine's registry. */
export const defaultCapabilityRegistry = createCapabilityRegistry()

/**
 * Register a provider in the engine's registry.
 * @param {{id: string, version: number, descriptor: object, create: Function}} registration
 * @returns {object} The registered provider
 */
export function registerPortableCapability(registration) {
    return defaultCapabilityRegistry.register(registration)
}

/** The provider of a capability ID and version in the engine's registry, or null. */
export function getPortableCapability(id, version) {
    return defaultCapabilityRegistry.get(id, version)
}

/**
 * Find the provider of each capability a normalized definition declares, and
 * check each declaration against its provider's descriptor. Changes nothing.
 * @param {object} definition - A normalized definition
 * @param {object} [registry] - The registry to read; the engine's by default
 * @returns {{resolved: Array<{declaration: object, provider: object}>, diagnostics: Array}}
 */
export function resolvePortableCapabilities(definition, registry = defaultCapabilityRegistry) {
    const activeRegistry = registry == null ? defaultCapabilityRegistry : registry
    const get = isRecord(activeRegistry) ? readObjectProperty(activeRegistry, 'get') : undefined
    if (typeof get !== 'function') {
        throw new TypeError('resolvePortableCapabilities requires a capability registry')
    }
    const rawCapabilities = isRecord(definition) && Object.hasOwn(definition, 'capabilities')
        ? definition.capabilities
        : null
    const declCount = safeArrayLength(rawCapabilities)
    const resolved = []
    const diagnostics = []
    for (let index = 0; index < declCount; index++) {
        const declaration = Object.hasOwn(rawCapabilities, index) ? rawCapabilities[index] : undefined
        if (!isRecord(declaration)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-capability', `capabilities.${index}`, 'capability declaration must be an object'))
            continue
        }
        const declId = Object.hasOwn(declaration, 'id') ? declaration.id : undefined
        const declVersion = Object.hasOwn(declaration, 'version') ? declaration.version : undefined
        const provider = Reflect.apply(get, activeRegistry, [declId, declVersion])
        if (provider) {
            const snapshot = { id: declId, version: declVersion }
            if (Object.hasOwn(declaration, 'options')) {
                Object.defineProperty(snapshot, 'options', {
                    __proto__: null,
                    value: declaration.options, writable: true, enumerable: true, configurable: true,
                })
            }
            if (Object.hasOwn(declaration, 'bindings')) {
                Object.defineProperty(snapshot, 'bindings', {
                    __proto__: null,
                    value: declaration.bindings, writable: true, enumerable: true, configurable: true,
                })
            }
            appendOwnArrayItem(resolved, { declaration: snapshot, provider })
            continue
        }
        const versionsOf = readObjectProperty(activeRegistry, 'versions')
        const rawVersions = typeof versionsOf === 'function' ? Reflect.apply(versionsOf, activeRegistry, [declId]) : []
        const versions = []
        const versionCount = safeArrayLength(rawVersions)
        for (let i = 0; i < versionCount; i++) {
            if (Object.hasOwn(rawVersions, i)) appendOwnArrayItem(versions, rawVersions[i])
        }
        appendOwnArrayItem(diagnostics, versions.length > 0
            ? diagnostic('incompatible-provider', `capabilities.${index}.version`,
                `${formatValue(declId)} is provided for version ${joinOwnStrings(versions, ', ')}, not ${formatValue(declVersion)}`)
            : diagnostic('missing-provider', `capabilities.${index}`,
                `no provider is registered for capability ${formatValue(declId)} version ${formatValue(declVersion)}`))
    }
    if (diagnostics.length === 0) {
        const checkedCapabilities = []
        const descriptors = []
        for (let i = 0, len = resolved.length; i < len; i++) {
            const entry = resolved[i]
            appendOwnArrayItem(checkedCapabilities, entry.declaration)
            appendOwnArrayItem(descriptors, entry.provider.descriptor)
        }
        const checked = {
            capabilities: checkedCapabilities,
            globals: ownRecordProp(definition, 'globals'),
        }
        const checkDiags = checkCapabilityDeclarations(checked, descriptors).diagnostics
        const checkCount = safeArrayLength(checkDiags)
        for (let i = 0; i < checkCount; i++) {
            if (Object.hasOwn(checkDiags, i)) appendOwnArrayItem(diagnostics, checkDiags[i])
        }
    }
    return { resolved: diagnostics.length === 0 ? resolved : [], diagnostics }
}

// What the pipeline reads about an effect's capabilities, kept off the
// effect itself, so that the registered object keeps the own properties it
// had: the global names whose values start a regeneration.
const capabilityUse = new WeakMap()

/**
 * Record how an effect uses its capabilities.
 * @param {object} effect - The registered effect
 * @param {{dependencies: string[], resources?: string[]}} use - The global
 *   names whose values start a regeneration, and the texture names whose
 *   allocation does
 */
export function setCapabilityUse(effect, use) {
    if (!isRecord(effect)) {
        throw new TypeError('setCapabilityUse requires an effect object')
    }
    if (!isRecord(use)) {
        throw new TypeError('setCapabilityUse requires a usage object')
    }
    const dependencies = Object.hasOwn(use, 'dependencies') ? use.dependencies : undefined
    const resources = Object.hasOwn(use, 'resources') ? use.resources : undefined
    const copyIterable = (items, name) => {
        if (Array.isArray(items)) {
            const count = safeArrayLength(items)
            if (count < 0) {
                throw new TypeError(`setCapabilityUse requires iterable ${name}`)
            }
            const out = []
            for (let i = 0; i < count; i++) {
                if (Object.hasOwn(items, i)) appendOwnArrayItem(out, items[i])
            }
            return Object.freeze(out)
        }
        const iterator = items?.[Symbol.iterator]
        if (typeof items === 'string' || typeof iterator !== 'function') {
            throw new TypeError(`setCapabilityUse requires iterable ${name}`)
        }
        const out = []
        const iter = Reflect.apply(iterator, items, [])
        for (let step = iter.next(); !step.done; step = iter.next()) {
            appendOwnArrayItem(out, step.value)
        }
        return Object.freeze(out)
    }
    capabilityUse.set(effect, Object.freeze({
        dependencies: copyIterable(dependencies, 'dependencies'),
        resources: copyIterable(resources === undefined ? [] : resources, 'resources'),
    }))
}

/**
 * How an effect uses its capabilities, or null for an effect that declares
 * none: the pipeline then compares every scalar parameter but alpha, as
 * before capabilities existed.
 * @param {object} effect
 * @returns {{dependencies: string[], resources: string[]}|null}
 */
export function capabilityUseOf(effect) {
    return (isRecord(effect) ? capabilityUse.get(effect) : null) ?? null
}

// Cross-realm marker stamped on effects that declare noisemaker/program-camera@1.
// Non-enumerable Symbol.for keeps Object.keys(), Object.getOwnPropertyNames(),
// and definitionSchema() unchanged while working across bundled effect modules.
const PROGRAM_CAMERA_SYMBOL = Symbol.for('noisemaker.portable.programCamera')

/**
 * Mark an effect instance as declaring the noisemaker/program-camera capability.
 * @param {object} effect
 */
export function markProgramCamera(effect) {
    if (!effect || (typeof effect !== 'object' && typeof effect !== 'function') || Array.isArray(effect) || ArrayBuffer.isView(effect)) {
        throw new TypeError('markProgramCamera requires an effect object')
    }
    Object.defineProperty(effect, PROGRAM_CAMERA_SYMBOL, {
        __proto__: null,
        value: true,
        enumerable: false,
        writable: false,
        configurable: true,
    })
}

/**
 * Whether an effect declares the shared noisemaker/program-camera capability.
 * Checks only the effect's own non-enumerable symbol marker so inherited
 * prototype properties cannot spoof capability membership.
 * @param {unknown} effect
 * @returns {boolean}
 */
export function usesProgramCamera(effect) {
    if (!isRecord(effect)) return false
    const marker = Object.getOwnPropertyDescriptor(effect, PROGRAM_CAMERA_SYMBOL)
    return marker?.enumerable === false && Object.hasOwn(marker, 'value') && marker.value === true
}

/**
 * A provider's view of an asyncInit context: the same context, with an
 * updateTexture that uploads in the provider's declared orientation.
 * Per-node state belongs in a cache keyed by context.lifetimeSignal, which
 * is the same object for a node until the node ends.
 * @param {object} context - The pipeline's asyncInit context
 * @param {{uploadOrientation?: 'flipY'|'none'}} descriptor
 * @returns {object}
 */
export function providerContext(context, descriptor) {
    if (!isRecord(context)) {
        throw new TypeError('providerContext requires an asyncInit context object')
    }
    const orientation = isRecord(descriptor) &&
        Object.hasOwn(descriptor, 'uploadOrientation')
        ? (descriptor.uploadOrientation ?? 'flipY')
        : 'flipY'
    return {
        ...context,
        updateTexture: (name, source) => context.updateTexture(name, source, { orientation }),
    }
}

function ownRecordProp(obj, key) {
    if (!isRecord(obj) || !Object.hasOwn(obj, key)) return null
    const value = obj[key]
    return isRecord(value) ? value : null
}

/**
 * The parameter globals a declaration's dependencies name, through its bindings.
 * @param {object} declaration
 * @param {object} descriptor
 * @returns {string[]}
 */
export function dependencyGlobals(declaration, descriptor) {
    const deps = ownRecordProp(descriptor, 'dependencies')
    const roles = deps && Object.hasOwn(deps, 'parameters') ? deps.parameters : null
    const count = safeArrayLength(roles)
    const bindings = ownRecordProp(declaration, 'bindings')
    const bound = ownRecordProp(bindings, 'parameters') ?? {}
    const out = []
    for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(roles, i)) continue
        const role = roles[i]
        if (typeof role === 'string' && Object.hasOwn(bound, role)) appendOwnArrayItem(out, bound[role])
    }
    return out
}

/**
 * The texture names a declaration's resource dependencies name, through its bindings.
 * @param {object} declaration
 * @param {object} descriptor
 * @returns {string[]}
 */
export function dependencyTextures(declaration, descriptor) {
    const deps = ownRecordProp(descriptor, 'dependencies')
    const roles = deps && Object.hasOwn(deps, 'resources') ? deps.resources : null
    const count = safeArrayLength(roles)
    const bindings = ownRecordProp(declaration, 'bindings')
    const bound = ownRecordProp(bindings, 'textures') ?? {}
    const out = []
    for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(roles, i)) continue
        const role = roles[i]
        if (typeof role === 'string' && Object.hasOwn(bound, role)) appendOwnArrayItem(out, bound[role])
    }
    return out
}
