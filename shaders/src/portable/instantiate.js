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

/**
 * Abort the create() signals of an effect whose registration failed after
 * instantiatePortableEffect() returned it. Registration calls it; nothing else needs to.
 * @param {object} effect
 */
export function abortPortableEffect(effect) {
    for (const controller of creations.get(effect) ?? []) controller.abort()
    creations.delete(effect)
}

// The engine's own catalog registers in its namespaces with this context.
// It is not exported through the package's public entry point.
export const CATALOG_CONTEXT = Object.freeze({ catalog: true })

const LIFECYCLE = ['onInit', 'onUpdate', 'asyncInit', 'onDestroy']

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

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
    const error = new Error(`Portable effect: ${diagnostics.map(entry => entry.path ? `${entry.message} (${entry.path})` : entry.message).join('; ')}`)
    error.diagnostics = diagnostics
    return error
}

// The lifecycle a provider's create() returned, checked against its descriptor.
function checkLifecycle(lifecycle, provider, index) {
    const path = `capabilities.${index}`
    const name = `${provider.id} version ${provider.version}`
    if (lifecycle === null || typeof lifecycle !== 'object' || Array.isArray(lifecycle)) {
        return {
            diagnostics: [{ code: 'invalid-provider', path, message: `the provider of ${name} returned no lifecycle object` }],
            hooks: {},
            methods: new Map(),
        }
    }
    const diagnostics = []
    const hooks = {}
    for (const hook of LIFECYCLE) {
        const fn = lifecycle[hook]
        if (fn !== undefined) {
            if (typeof fn !== 'function') {
                diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} gave a ${hook} that is not a function` })
            } else {
                hooks[hook] = fn
            }
        }
    }
    const rawDeclared = ownProp(ownProp(provider, 'descriptor'), 'methods')
    const declared = []
    if (Array.isArray(rawDeclared)) {
        const declaredLen = rawDeclared.length
        for (let i = 0; i < declaredLen; i++) {
            if (!Object.hasOwn(rawDeclared, i)) continue
            const methodName = rawDeclared[i]
            if (typeof methodName === 'string') declared.push(methodName)
        }
    }
    const declaredSet = new Set(declared)
    const rawMethods = ownProp(lifecycle, 'methods')
    const hasMethods = rawMethods !== undefined
    const methodsObj = hasMethods && isRecord(rawMethods)
        ? rawMethods
        : null
    if (hasMethods && !methodsObj) {
        diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} gave methods that is not an object` })
    }
    const methodsMap = new Map()
    if (methodsObj) {
        for (const method of Object.keys(methodsObj)) {
            methodsMap.set(method, ownProp(methodsObj, method))
        }
    }
    for (const method of declared) {
        if (!methodsMap.has(method) || typeof methodsMap.get(method) !== 'function') {
            diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} does not give the method ${method} that its descriptor names` })
        }
    }
    for (const method of methodsMap.keys()) {
        if (!declaredSet.has(method)) {
            diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} gives a method ${method} that its descriptor does not name` })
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
    if (definition === null || typeof definition !== 'object' || Array.isArray(definition)) {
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
        for (const controller of composed.controllers ?? []) controller.abort()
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
    if (definition === null || typeof definition !== 'object' || Array.isArray(definition)) {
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
    try {
        resolved.forEach(({ declaration, provider }, index) => {
            const controller = new AbortController()
            controllers.push(controller)
            const rawBindings = ownProp(declaration, 'bindings')
            const ownBindings = isRecord(rawBindings) ? rawBindings : {}
            const rawParamBindings = ownProp(ownBindings, 'parameters')
            const paramBindings = isRecord(rawParamBindings) ? rawParamBindings : {}
            const rawGlobals = ownProp(definition, 'globals')
            const ownGlobals = isRecord(rawGlobals) ? rawGlobals : null
            const uniforms = Object.fromEntries(Object.entries(paramBindings)
                .map(([role, name]) => {
                    const rawSpec = ownGlobals && typeof name === 'string' ? ownProp(ownGlobals, name) : undefined
                    const globalSpec = isRecord(rawSpec) ? rawSpec : null
                    const rawUniform = globalSpec ? ownProp(globalSpec, 'uniform') : undefined
                    const uniformName = rawUniform != null ? rawUniform : name
                    return [role, uniformName]
                }))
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
            lifecycles.push({ lifecycle, hooks: checked.hooks, methods: checked.methods })
        })
    } catch (error) {
        for (const controller of controllers) controller.abort()
        let hasDiagnostics = false
        try {
            const entries = ownProp(error, 'diagnostics')
            const count = Array.isArray(entries) ? entries.length : 0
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
        for (const key of Reflect.ownKeys(definition)) {
            if (!Object.getOwnPropertyDescriptor(definition, key)?.enumerable) continue
            const value = key === 'namespace' && Object.hasOwn(options, 'declaredNamespace')
                ? options.declaredNamespace : definition[key]
            Object.defineProperty(fields, key, { value, enumerable: true, writable: true, configurable: true })
        }
        delete fields.capabilities
        delete fields.includes
        delete fields.pointAttributeLayout
        delete fields.starter
        config = composeHooks(lifecycles, resolved)
        const probe = new Effect({ ...fields, ...config })
        lifecycles.forEach((lifecycle, index) => {
            for (const [name, method] of lifecycle.methods.entries()) {
                if (name.startsWith('_') || name in probe) {
                    problems.push({ code: 'invalid-provider', path: `capabilities.${index}`, message: `the method ${name} would replace a member of the effect` })
                } else if (added.has(name)) {
                    problems.push({ code: 'duplicate-method', path: `capabilities.${index}`, message: `the method ${name} is also added by capabilities.${added.get(name)}` })
                } else {
                    added.set(name, index)
                    Object.defineProperty(methods, name, {
                        value: function (...args) { return applyMethod(method, this, args) },
                        writable: true,
                        enumerable: true,
                        configurable: true,
                    })
                }
            }
        })
        if (problems.length > 0) {
            throw refuse(problems)
        }
        // The parameters and resources whose change draws the effect again. A
        // package records an empty use, which the pipeline reads as no dependency:
        // without one, a change of any parameter draws an asyncInit again. A
        // catalog effect records one only when it depends on something, as its
        // module did before it was generated.
        const dependencies = [...new Set(resolved.flatMap(({ declaration, provider }) => dependencyGlobals(declaration, provider.descriptor)))]
        const resources = [...new Set(resolved.flatMap(({ declaration, provider }) => dependencyTextures(declaration, provider.descriptor)))]
        use = resolved.length > 0 && (recordEmptyUse || dependencies.length || resources.length) ? { dependencies, resources } : null
        hasProgramCamera = resolved.some(({ declaration }) => ownProp(declaration, 'id') === 'noisemaker/program-camera' && ownProp(declaration, 'version') === 1)
    } catch (error) {
        for (const controller of controllers) controller.abort()
        throw error
    }
    return {
        fields,
        hooks: config,
        methods,
        controllers,
        attach(effect) {
            if (effect === null || (typeof effect !== 'object' && typeof effect !== 'function')) {
                throw new TypeError('attach requires an effect object')
            }
            for (const [name, method] of Object.entries(methods)) {
                if (!(name in effect)) effect[name] = method
            }
            if (use) setCapabilityUse(effect, { dependencies: [...use.dependencies], resources: [...use.resources] })
            if (hasProgramCamera) markProgramCamera(effect)
            creations.set(effect, controllers)
        },
    }
}

function resolveHook(lifecycle, hooks, name) {
    if (Object.hasOwn(hooks, name)) return hooks[name]
    // Preserve compose-stage property access for abort-on-throw callers without
    // adopting a hook that was absent during checkLifecycle().
    if (lifecycle[name] !== undefined) return undefined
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
        if (typeof onInit === 'function') initHooks.push(onInit)
        const onUpdate = resolveHook(lifecycle, hooks, 'onUpdate')
        if (typeof onUpdate === 'function') updateHooks.push(onUpdate)
        const asyncInit = resolveHook(lifecycle, hooks, 'asyncInit')
        if (typeof asyncInit === 'function') asyncInitHooks.push({ index, fn: asyncInit })
        const onDestroy = resolveHook(lifecycle, hooks, 'onDestroy')
        if (typeof onDestroy === 'function') destroyHooks.push(onDestroy)
    }
    if (initHooks.length > 0) {
        config.onInit = function onInit() {
            for (const fn of initHooks) applyMethod(fn, this, [])
        }
    }
    if (updateHooks.length > 0) {
        config.onUpdate = function onUpdate(context) {
            const uniforms = {}
            for (const fn of updateHooks) {
                const returned = applyMethod(fn, this, [context])
                if (isRecord(returned)) {
                    for (const [key, value] of Object.entries(returned)) {
                        Object.defineProperty(uniforms, key, {
                            value,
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
            for (const { index, fn } of asyncInitHooks) {
                // Between providers only: the first checks for itself, as an inline
                // implementation does, so a single provider makes its own checks alone.
                if (index > 0 && typeof context?.isCancelled === 'function' && context.isCancelled()) return
                await applyMethod(fn, this, [providerContext(context, resolved[index].provider.descriptor)])
            }
        }
    }
    if (destroyHooks.length > 0) {
        const reversedDestroyHooks = [...destroyHooks].reverse()
        config.onDestroy = function onDestroy() {
            for (const fn of reversedDestroyHooks) applyMethod(fn, this, [])
        }
    }
    return config
}

export { capabilityUseOf }
