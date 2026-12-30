/**
 * A normalized Portable definition, as an Effect.
 *
 * instantiatePortableEffect() resolves every capability the definition
 * declares, before it creates anything, and refuses the definition when a
 * provider is missing or incompatible, or a declaration does not fit its
 * provider's descriptor. Then it calls each provider's create() once, in
 * declaration order, and composes their lifecycles onto one Effect
 * (./capabilities.js states the order). It registers nothing: the caller
 * registers the Effect it returns.
 *
 * A public registration is in the user namespace. Another namespace needs the
 * engine's catalog context, which this module keeps out of the public API.
 */

import { Effect } from '../runtime/effect.js'
import {
    capabilityUseOf, defaultCapabilityRegistry, dependencyGlobals, dependencyTextures, providerContext, resolvePortableCapabilities,
    markProgramCamera,
    setCapabilityUse
} from './capabilities.js'

// The create() signals of each instantiated effect, which abort when its
// registration fails after create() ran.
const creations = new WeakMap()
const applyMethod = Reflect.apply
const MAX_SAFE_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const MAP_ENTRIES = Map.prototype.entries
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_KEYS = Map.prototype.keys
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

/**
 * Abort the create() signals of an effect whose registration failed after
 * instantiatePortableEffect() returned it. Registration calls it; nothing else needs to.
 * @param {object} effect
 */
export function abortPortableEffect(effect) {
    const list = creations.get(effect)
    const count = safeArrayLength(list)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(list, i)) list[i].abort()
    }
    creations.delete(effect)
}

// The engine's own catalog registers in its namespaces with this context.
// It is not exported through the package's public entry point.
export const CATALOG_CONTEXT = Object.freeze({ catalog: true })

const LIFECYCLE = ['onInit', 'onUpdate', 'asyncInit', 'onDestroy']

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            const serialized = JSON.stringify(value)
            if (typeof serialized === 'string') return serialized
        } catch {
            // Fall through to toStringTag / fallback
        }
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function formatProviderError(error) {
    let raw = error
    try {
        const message = error?.message
        if (message !== undefined) raw = message
    } catch {
        raw = error
    }
    return formatValue(raw)
}

function refuse(diagnostics) {
    const parts = []
    const len = safeArrayLength(diagnostics)
    for (let i = 0; i < len; i++) {
        if (!Object.hasOwn(diagnostics, i)) continue
        const entry = diagnostics[i]
        appendOwnArrayItem(parts, entry.path ? `${entry.message} (${entry.path})` : entry.message)
    }
    const error = new Error(`Portable effect: ${joinOwnStrings(parts, '; ')}`)
    error.diagnostics = diagnostics
    return error
}

// The lifecycle a provider's create() returned, checked against its descriptor.
function checkLifecycle(lifecycle, provider, index) {
    const path = `capabilities.${index}`
    const name = `${provider.id} version ${provider.version}`
    if (!isRecord(lifecycle)) {
        return {
            diagnostics: [{ code: 'invalid-provider', path, message: `the provider of ${name} returned no lifecycle object` }],
            hooks: {},
            methods: new Map(),
        }
    }
    const diagnostics = []
    const hooks = {}
    for (let i = 0; i < LIFECYCLE.length; i++) {
        const hook = LIFECYCLE[i]
        const fn = readObjectProperty(lifecycle, hook)
        if (fn !== undefined) {
            if (typeof fn !== 'function') {
                appendOwnArrayItem(diagnostics, { code: 'invalid-provider', path, message: `the provider of ${name} gave a ${hook} that is not a function` })
            } else {
                Object.defineProperty(hooks, hook, {
                    __proto__: null,
                    value: fn,
                    writable: true,
                    enumerable: true,
                    configurable: true,
                })
            }
        }
    }
    const rawDeclared = ownProp(ownProp(provider, 'descriptor'), 'methods')
    const declared = []
    const declaredLen = safeArrayLength(rawDeclared)
    for (let i = 0; i < declaredLen; i++) {
        if (!Object.hasOwn(rawDeclared, i)) continue
        const methodName = rawDeclared[i]
        if (typeof methodName === 'string') appendOwnArrayItem(declared, methodName)
    }
    const declaredSet = new Set()
    for (let i = 0; i < declared.length; i++) SET_ADD.call(declaredSet, declared[i])
    const rawMethods = ownProp(lifecycle, 'methods')
    const hasMethods = rawMethods !== undefined
    const methodsObj = hasMethods && isRecord(rawMethods)
        ? rawMethods
        : null
    if (hasMethods && !methodsObj) {
        appendOwnArrayItem(diagnostics, { code: 'invalid-provider', path, message: `the provider of ${name} gave methods that is not an object` })
    }
    const methodsMap = new Map()
    if (methodsObj) {
        const methodKeys = Object.keys(methodsObj)
        for (let i = 0; i < methodKeys.length; i++) {
            const method = methodKeys[i]
            MAP_SET.call(methodsMap, method, ownProp(methodsObj, method))
        }
    }
    for (let i = 0; i < declared.length; i++) {
        const method = declared[i]
        if (!MAP_HAS.call(methodsMap, method) || typeof MAP_GET.call(methodsMap, method) !== 'function') {
            appendOwnArrayItem(diagnostics, { code: 'invalid-provider', path, message: `the provider of ${name} does not give the method ${method} that its descriptor names` })
        }
    }
    const keyIter = MAP_KEYS.call(methodsMap)
    for (let step = keyIter.next(); !step.done; step = keyIter.next()) {
        const method = step.value
        if (!SET_HAS.call(declaredSet, method)) {
            appendOwnArrayItem(diagnostics, { code: 'invalid-provider', path, message: `the provider of ${name} gives a method ${method} that its descriptor does not name` })
        }
    }
    return { diagnostics, hooks, methods: methodsMap }
}

/**
 * Instantiate a Portable definition.
 * @param {{definition: object, shaders: object}} packageData - A normalized
 *   definition (normalizePortableDefinition) and its loaded shaders
 * @param {object} [options]
 * @param {object} [options.registrationContext] - CATALOG_CONTEXT for the engine's catalog; absent for every other caller
 * @param {object} [options.capabilities] - The provider registry; the engine's by default
 * @param {object} [options.host] - Host services that providers may use, such as createCanvas(width, height)
 * @returns {Effect}
 */
export function instantiatePortableEffect(packageData, options = {}) {
    const registrationContext = ownProp(options, 'registrationContext')
    const capabilities = ownProp(options, 'capabilities') ?? defaultCapabilityRegistry
    const host = ownProp(options, 'host') ?? {}
    const definition = ownProp(packageData, 'definition')
    const shaders = ownProp(packageData, 'shaders')
    if (!isRecord(definition)) {
        throw refuse([{ code: 'not-an-object', path: '', message: 'a package definition is an object' }])
    }
    const declaredNamespace = ownProp(definition, 'namespace')
    const namespace = declaredNamespace ?? 'user'
    if (namespace !== 'user' && registrationContext !== CATALOG_CONTEXT) {
        throw refuse([{ code: 'reserved-namespace', path: 'namespace', message: `namespace ${formatValue(namespace)} is the engine's; a package registers in user` }])
    }
    const composed = composeCapabilities(definition, { capabilities, host, recordEmptyUse: true, declaredNamespace })
    const config = { ...composed.fields, shaders, ...composed.hooks }
    let effect
    try {
        effect = new Effect(config)
        composed.attach(effect)
    } catch (error) {
        const ctrs = composed.controllers
        const cLen = safeArrayLength(ctrs)
        for (let i = 0; i < cLen; i++) {
            if (Object.hasOwn(ctrs, i)) ctrs[i].abort()
        }
        throw error
    }
    return effect
}

/**
 * The capabilities a catalog definition declares, composed as its generated
 * module uses them: { fields, hooks, methods, attach(effect) }. `fields` is the
 * definition without its capability declarations, `hooks` the composed
 * lifecycle functions that its providers give, `methods` the methods they add,
 * and attach() adds the methods to an effect that does not define them and
 * records its capability use. The providers come from the engine's registry.
 * A catalog effect whose providers depend on no parameter or resource records
 * no use, as its legacy module recorded none. A package always records its
 * use, empty when it depends on nothing (instantiatePortableEffect).
 * @param {object} definition - A catalog definition in the runtime form
 */
export function composeCatalogCapabilities(definition) {
    if (!isRecord(definition)) {
        throw refuse([{ code: 'not-an-object', path: '', message: 'a package definition is an object' }])
    }
    const { fields, hooks, methods, attach } = composeCapabilities(definition, { capabilities: defaultCapabilityRegistry, host: {}, recordEmptyUse: false })
    return { fields, hooks, methods, attach }
}

function composeCapabilities(definition, options) {
    const { capabilities, host, recordEmptyUse } = options
    const { resolved, diagnostics } = resolvePortableCapabilities(definition, capabilities)
    if (diagnostics.length > 0) throw refuse(diagnostics)

    // create() runs once for this effect, for each declared capability, in
    // order. A failure aborts the signals of the providers created before it.
    const controllers = []
    const lifecycles = []
    let hasCachedGlobals = false
    let cachedGlobalsValue
    let ownGlobals = null
    try {
        for (let index = 0, len = resolved.length; index < len; index++) {
            const { declaration, provider } = resolved[index]
            const controller = new AbortController()
            appendOwnArrayItem(controllers, controller)
            const rawBindings = ownProp(declaration, 'bindings')
            const ownBindings = isRecord(rawBindings) ? rawBindings : {}
            const rawParamBindings = ownProp(ownBindings, 'parameters')
            const paramBindings = isRecord(rawParamBindings) ? rawParamBindings : {}
            if (!hasCachedGlobals) {
                hasCachedGlobals = true
                if (Object.hasOwn(definition, 'globals')) {
                    cachedGlobalsValue = definition.globals
                    ownGlobals = isRecord(cachedGlobalsValue) ? cachedGlobalsValue : null
                }
            }
            const uniforms = {}
            const paramRoles = Object.keys(paramBindings)
            for (let i = 0; i < paramRoles.length; i++) {
                const role = paramRoles[i]
                const name = paramBindings[role]
                const rawSpec = ownGlobals && typeof name === 'string' ? ownProp(ownGlobals, name) : undefined
                const globalSpec = isRecord(rawSpec) ? rawSpec : null
                const rawUniform = globalSpec ? ownProp(globalSpec, 'uniform') : undefined
                const uniformName = rawUniform != null ? rawUniform : name
                Object.defineProperty(uniforms, role, {
                    __proto__: null,
                    value: uniformName,
                    writable: true,
                    enumerable: true,
                    configurable: true,
                })
            }
            const rawOptions = ownProp(declaration, 'options')
            const ownOptions = rawOptions != null ? rawOptions : {}
            const lifecycle = provider.create({
                options: structuredClone(ownOptions),
                bindings: structuredClone(ownBindings),
                uniforms,
                host,
                signal: controller.signal,
            })
            const checked = checkLifecycle(lifecycle, provider, index)
            if (checked.diagnostics.length > 0) throw refuse(checked.diagnostics)
            appendOwnArrayItem(lifecycles, { lifecycle, hooks: checked.hooks, methods: checked.methods })
        }
    } catch (error) {
        for (let i = 0; i < controllers.length; i++) controllers[i].abort()
        let hasDiagnostics = false
        try {
            const entries = ownProp(error, 'diagnostics')
            const count = safeArrayLength(entries)
            hasDiagnostics = count > 0
            for (let i = 0; hasDiagnostics && i < count; i++) {
                const entry = Object.hasOwn(entries, i) ? entries[i] : null
                hasDiagnostics = typeof ownProp(entry, 'code') === 'string' &&
                    typeof ownProp(entry, 'path') === 'string' &&
                    typeof ownProp(entry, 'message') === 'string'
            }
        } catch {
            hasDiagnostics = false
        }
        if (hasDiagnostics) throw error
        const detail = formatProviderError(error)
        throw refuse([{ code: 'failed-provider', path: `capabilities.${lifecycles.length}`, message: `a provider failed to create its lifecycle: ${detail}` }])
    }

    let fields, config
    // A method a provider adds is a new name on the effect: never one the
    // effect already has, a private one, or one another provider adds.
    const methods = {}
    const added = new Map()
    const problems = []
    let use
    let hasProgramCamera = false
    try {
        // Keep the package namespace checked before provider creation. Copy
        // the other enumerable fields here so a failed read still aborts creation.
        fields = {}
        const defKeys = Reflect.ownKeys(definition)
        for (let i = 0; i < defKeys.length; i++) {
            const key = defKeys[i]
            if (!Object.getOwnPropertyDescriptor(definition, key)?.enumerable) continue
            let value
            if (key === 'namespace' && Object.hasOwn(options, 'declaredNamespace')) {
                value = options.declaredNamespace
            } else if (key === 'globals' && hasCachedGlobals) {
                value = cachedGlobalsValue
            } else {
                value = definition[key]
            }
            Object.defineProperty(fields, key, { __proto__: null, value, enumerable: true, writable: true, configurable: true })
        }
        delete fields.capabilities
        delete fields.includes
        delete fields.pointAttributeLayout
        delete fields.starter
        config = composeHooks(lifecycles, resolved)
        const probe = new Effect({ ...fields, ...config })
        for (let index = 0; index < lifecycles.length; index++) {
            const lifecycle = lifecycles[index]
            const entryIter = MAP_ENTRIES.call(lifecycle.methods)
            for (let step = entryIter.next(); !step.done; step = entryIter.next()) {
                const name = step.value[0]
                const method = step.value[1]
                if (name.startsWith('_') || name in probe) {
                    appendOwnArrayItem(problems, { code: 'invalid-provider', path: `capabilities.${index}`, message: `the method ${name} would replace a member of the effect` })
                } else if (MAP_HAS.call(added, name)) {
                    appendOwnArrayItem(problems, { code: 'duplicate-method', path: `capabilities.${index}`, message: `the method ${name} is also added by capabilities.${MAP_GET.call(added, name)}` })
                } else {
                    MAP_SET.call(added, name, index)
                    Object.defineProperty(methods, name, {
                        __proto__: null,
                        value: function (...args) { return applyMethod(method, this, args) },
                        writable: true,
                        enumerable: true,
                        configurable: true,
                    })
                }
            }
        }
        if (problems.length > 0) {
            throw refuse(problems)
        }
        // The parameters and resources whose change draws the effect again. A
        // package records an empty use, which the pipeline reads as no dependency:
        // without one, a change of any parameter draws an asyncInit again. A
        // catalog effect records one only when it depends on something, as its
        // module did before it was generated.
        const depSet = new Set()
        const dependencies = []
        const resSet = new Set()
        const resources = []
        for (let i = 0; i < resolved.length; i++) {
            const entry = resolved[i]
            const decl = entry.declaration
            const desc = entry.provider.descriptor
            const depList = dependencyGlobals(decl, desc)
            for (let j = 0; j < depList.length; j++) {
                const item = depList[j]
                if (!SET_HAS.call(depSet, item)) {
                    SET_ADD.call(depSet, item)
                    appendOwnArrayItem(dependencies, item)
                }
            }
            const resList = dependencyTextures(decl, desc)
            for (let j = 0; j < resList.length; j++) {
                const item = resList[j]
                if (!SET_HAS.call(resSet, item)) {
                    SET_ADD.call(resSet, item)
                    appendOwnArrayItem(resources, item)
                }
            }
            if (!hasProgramCamera && ownProp(decl, 'id') === 'noisemaker/program-camera' && ownProp(decl, 'version') === 1) {
                hasProgramCamera = true
            }
        }
        use = resolved.length > 0 && (recordEmptyUse || dependencies.length || resources.length) ? { dependencies, resources } : null
    } catch (error) {
        for (let i = 0; i < controllers.length; i++) controllers[i].abort()
        throw error
    }
    return {
        fields,
        hooks: config,
        methods,
        controllers,
        attach(effect) {
            if (effect === null || (typeof effect !== 'object' && typeof effect !== 'function') || Array.isArray(effect) || ArrayBuffer.isView(effect)) {
                throw new TypeError('attach requires an effect object')
            }
            const methodNames = Object.keys(methods)
            for (let i = 0; i < methodNames.length; i++) {
                const name = methodNames[i]
                if (!(name in effect)) effect[name] = methods[name]
            }
            if (use) {
                const depsCopy = []
                for (let i = 0; i < use.dependencies.length; i++) appendOwnArrayItem(depsCopy, use.dependencies[i])
                const resCopy = []
                for (let i = 0; i < use.resources.length; i++) appendOwnArrayItem(resCopy, use.resources[i])
                setCapabilityUse(effect, { dependencies: depsCopy, resources: resCopy })
            }
            if (hasProgramCamera) markProgramCamera(effect)
            creations.set(effect, controllers)
        },
    }
}

function resolveHook(lifecycle, hooks, name) {
    if (Object.hasOwn(hooks, name)) return hooks[name]
    // Preserve compose-stage property access for abort-on-throw callers without
    // adopting a hook that was absent during checkLifecycle().
    if (readObjectProperty(lifecycle, name) !== undefined) return undefined
    return undefined
}

function composeHooks(lifecycles, resolved) {
    const config = {}
    const initHooks = []
    const updateHooks = []
    const asyncInitHooks = []
    const destroyHooks = []
    for (let index = 0; index < lifecycles.length; index++) {
        const { lifecycle, hooks } = lifecycles[index]
        const onInit = resolveHook(lifecycle, hooks, 'onInit')
        if (typeof onInit === 'function') appendOwnArrayItem(initHooks, onInit)
        const onUpdate = resolveHook(lifecycle, hooks, 'onUpdate')
        if (typeof onUpdate === 'function') appendOwnArrayItem(updateHooks, onUpdate)
        const asyncInit = resolveHook(lifecycle, hooks, 'asyncInit')
        if (typeof asyncInit === 'function') appendOwnArrayItem(asyncInitHooks, { index, fn: asyncInit })
        const onDestroy = resolveHook(lifecycle, hooks, 'onDestroy')
        if (typeof onDestroy === 'function') appendOwnArrayItem(destroyHooks, onDestroy)
    }
    if (initHooks.length > 0) {
        config.onInit = function onInit() {
            for (let i = 0; i < initHooks.length; i++) applyMethod(initHooks[i], this, [])
        }
    }
    if (updateHooks.length > 0) {
        config.onUpdate = function onUpdate(context) {
            const uniforms = {}
            for (let i = 0; i < updateHooks.length; i++) {
                const returned = applyMethod(updateHooks[i], this, [context])
                if (isRecord(returned)) {
                    const keys = Object.keys(returned)
                    for (let j = 0; j < keys.length; j++) {
                        const key = keys[j]
                        Object.defineProperty(uniforms, key, {
                            __proto__: null,
                            value: returned[key],
                            writable: true,
                            enumerable: true,
                            configurable: true,
                        })
                    }
                }
            }
            return uniforms
        }
    }
    if (asyncInitHooks.length > 0) {
        config.asyncInit = async function asyncInit(context) {
            for (let i = 0; i < asyncInitHooks.length; i++) {
                const { index, fn } = asyncInitHooks[i]
                // Between providers only: the first checks for itself, as an inline
                // implementation does, so a single provider makes its own checks alone.
                if (index > 0 && typeof context?.isCancelled === 'function' && context.isCancelled()) return
                await applyMethod(fn, this, [providerContext(context, resolved[index].provider.descriptor)])
            }
        }
    }
    if (destroyHooks.length > 0) {
        config.onDestroy = function onDestroy() {
            for (let i = destroyHooks.length - 1; i >= 0; i--) applyMethod(destroyHooks[i], this, [])
        }
    }
    return config
}

export { capabilityUseOf }
