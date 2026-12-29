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
        if (error !== null && error !== undefined && error.message !== undefined) {
            raw = error.message
        }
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
        return [{ code: 'invalid-provider', path, message: `the provider of ${name} returned no lifecycle object` }]
    }
    const diagnostics = []
    for (const hook of LIFECYCLE) {
        if (lifecycle[hook] !== undefined && typeof lifecycle[hook] !== 'function') {
            diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} gave a ${hook} that is not a function` })
        }
    }
    const declared = Array.isArray(provider.descriptor?.methods) ? provider.descriptor.methods : []
    const rawMethods = ownProp(lifecycle, 'methods')
    const hasMethods = rawMethods !== undefined
    const methodsObj = hasMethods && isRecord(rawMethods)
        ? rawMethods
        : null
    if (hasMethods && !methodsObj) {
        diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} gave methods that is not an object` })
    }
    const given = methodsObj ? Object.keys(methodsObj) : []
    const givenSet = new Set(given)
    for (const method of declared) {
        if (!givenSet.has(method) || typeof methodsObj[method] !== 'function') {
            diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} does not give the method ${method} that its descriptor names` })
        }
    }
    for (const method of given) {
        if (!declared.includes(method)) {
            diagnostics.push({ code: 'invalid-provider', path, message: `the provider of ${name} gives a method ${method} that its descriptor does not name` })
        }
    }
    return diagnostics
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
    const namespace = ownProp(definition, 'namespace') ?? 'user'
    if (namespace !== 'user' && registrationContext !== CATALOG_CONTEXT) {
        throw refuse([{ code: 'reserved-namespace', path: 'namespace', message: `namespace ${formatValue(namespace)} is the engine's; a package registers in user` }])
    }
    const composed = composeCapabilities(definition, { capabilities, host, recordEmptyUse: true })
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

function composeCapabilities(definition, { capabilities, host, recordEmptyUse }) {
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
            const ownBindings = Object.hasOwn(declaration, 'bindings') && isRecord(declaration.bindings)
                ? declaration.bindings
                : {}
            const paramBindings = Object.hasOwn(ownBindings, 'parameters') && isRecord(ownBindings.parameters)
                ? ownBindings.parameters
                : {}
            const ownGlobals = Object.hasOwn(definition, 'globals') && isRecord(definition.globals)
                ? definition.globals
                : null
            const uniforms = Object.fromEntries(Object.entries(paramBindings)
                .map(([role, name]) => {
                    const globalSpec = ownGlobals && typeof name === 'string' && Object.hasOwn(ownGlobals, name) && isRecord(ownGlobals[name])
                        ? ownGlobals[name]
                        : null
                    const uniformName = globalSpec && Object.hasOwn(globalSpec, 'uniform') && globalSpec.uniform != null
                        ? globalSpec.uniform
                        : name
                    return [role, uniformName]
                }))
            const ownOptions = Object.hasOwn(declaration, 'options') && declaration.options != null
                ? declaration.options
                : {}
            const lifecycle = provider.create({
                options: structuredClone(ownOptions),
                bindings: structuredClone(ownBindings),
                uniforms,
                host,
                signal: controller.signal,
            })
            const problems = checkLifecycle(lifecycle, provider, index)
            if (problems.length > 0) throw refuse(problems)
            lifecycles.push(lifecycle)
        })
    } catch (error) {
        for (const controller of controllers) controller.abort()
        let hasDiagnostics = false
        try {
            const entries = ownProp(error, 'diagnostics')
            hasDiagnostics = Array.isArray(entries) && entries.length > 0
            for (let i = 0; hasDiagnostics && i < entries.length; i++) {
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
        fields = { ...definition }
        delete fields.capabilities
        delete fields.includes
        delete fields.pointAttributeLayout
        delete fields.starter
        config = composeHooks(lifecycles, resolved)
        const probe = new Effect({ ...fields, ...config })
        lifecycles.forEach((lifecycle, index) => {
            const rawLifecycleMethods = ownProp(lifecycle, 'methods')
            const lifecycleMethods = isRecord(rawLifecycleMethods) ? rawLifecycleMethods : {}
            for (const name of Object.keys(lifecycleMethods)) {
                if (name.startsWith('_') || name in probe) {
                    problems.push({ code: 'invalid-provider', path: `capabilities.${index}`, message: `the method ${name} would replace a member of the effect` })
                } else if (added.has(name)) {
                    problems.push({ code: 'duplicate-method', path: `capabilities.${index}`, message: `the method ${name} is also added by capabilities.${added.get(name)}` })
                } else {
                    added.set(name, index)
                    const method = lifecycleMethods[name]
                    methods[name] = function (...args) { return method.apply(this, args) }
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

function composeHooks(lifecycles, resolved) {
    const has = hook => lifecycles.some(lifecycle => typeof lifecycle[hook] === 'function')
    const config = {}
    if (has('onInit')) {
        config.onInit = function onInit() {
            for (const lifecycle of lifecycles) {
                if (typeof lifecycle.onInit === 'function') lifecycle.onInit.call(this)
            }
        }
    }
    if (has('onUpdate')) {
        config.onUpdate = function onUpdate(context) {
            const uniforms = {}
            for (const lifecycle of lifecycles) {
                const returned = typeof lifecycle.onUpdate === 'function' ? lifecycle.onUpdate.call(this, context) : undefined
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
    if (has('asyncInit')) {
        config.asyncInit = async function asyncInit(context) {
            for (const [index, lifecycle] of lifecycles.entries()) {
                // Between providers only: the first checks for itself, as an inline
                // implementation does, so a single provider makes its own checks alone.
                if (index > 0 && typeof context?.isCancelled === 'function' && context.isCancelled()) return
                if (typeof lifecycle.asyncInit === 'function') {
                    await lifecycle.asyncInit.call(this, providerContext(context, resolved[index].provider.descriptor))
                }
            }
        }
    }
    if (has('onDestroy')) {
        config.onDestroy = function onDestroy() {
            for (const lifecycle of [...lifecycles].reverse()) {
                if (typeof lifecycle.onDestroy === 'function') lifecycle.onDestroy.call(this)
            }
        }
    }
    return config
}

export { capabilityUseOf }
