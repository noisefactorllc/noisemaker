/**
 * 1.x `shaders` pragma resolution and isolated edition registry support.
 *
 * A 2.x program may declare `shaders 1`, `shaders 1.0`, or `shaders 1.0.353`
 * as a header directive after `search`. It resolves to the corresponding 1.x
 * CDN line or exact release (`/1/`, `/1.0/`, `/1.0.353/`) — or to host-supplied
 * 1.x shader bundles (e.g., desktop/mobile bundled 1.x shaders or local tests) —
 * and loads/compiles/renders in an isolated edition store without mutating any
 * 2.x shared registry (`effects`, `ops`, `stdEnums`, aliases, or starter ops).
 */

import { lex } from '../lang/lexer.js'
import { parse } from '../lang/parser.js'
import { withOpsMap, registerOp } from '../lang/ops.js'
import { withParamAliasRegistry, registerParamAliases } from '../lang/paramAliases.js'
import { withEffectAliasRegistry, registerEffectAlias } from '../lang/effectAliases.js'
import { isStarterOp, withStarterOps, registerStarterOps } from '../lang/validator.js'
import globalEnums, { createIsolatedEnumStore, mergeIntoIsolatedEnumStore, withEnumsStore } from '../lang/enums.js'
import { stdEnums as baseStdEnums } from '../lang/std_enums.js'
import { withEffectsMap, registerEffect } from './registry.js'
import { Effect } from './effect.js'

export const SHADERS_PRAGMA_PATTERN = /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/
export const DEFAULT_SHADERS_CDN_ORIGIN = 'https://shaders.noisedeck.app'

function ownProp(obj, key) {
    return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

/**
 * Whether a pragma version string or compiled graph targets the 1.x shader
 * edition (major version 1). Keeps 2.x-only runtime transforms off `shaders 1*`
 * programs without disabling them for any future major pragma.
 */
export function isLegacy1xEdition(versionOrGraph) {
    const version = typeof versionOrGraph === 'string'
        ? versionOrGraph
        : (versionOrGraph && typeof versionOrGraph === 'object' ? ownProp(versionOrGraph, 'shaders') : null)
    return typeof version === 'string' && SHADERS_PRAGMA_PATTERN.test(version)
}

function formatValue(value) {
    if (typeof value === 'string') return value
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

/**
 * Parse and classify a 1.x `shaders` pragma version string.
 * Accepts major (`1`), minor (`1.0`), or exact patch (`1.0.353`) with no leading zeros.
 */
export function parseShadersPragma(version) {
    if (typeof version !== 'string' || !SHADERS_PRAGMA_PATTERN.test(version)) {
        throw new Error(`Invalid shaders pragma version '${formatValue(version)}': expected 1, 1.0, or 1.0.353`)
    }
    const parts = version.split('.')
    const precision = parts.length === 1 ? 'major' : parts.length === 2 ? 'minor' : 'patch'
    return {
        version,
        precision,
        pathSegment: `/${version}/`,
    }
}

/**
 * Resolve the source for a 1.x `shaders` pragma version.
 *
 * Host-supplied `legacyShadersProvider` may be:
 *   - a function `(version, parsed) => string | { baseUrl, manifest?, loadEffect? }`
 *   - a Map or plain object keyed by exact version string (or `'*'` fallback)
 * Otherwise resolves to `${origin}/${version}` on the CDN (`https://shaders.noisedeck.app`).
 */
export function resolveShadersPragmaSource(version, options = {}) {
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const legacyShadersOrigin = ownProp(opts, 'legacyShadersOrigin')
    const legacyShadersProvider = ownProp(opts, 'legacyShadersProvider')
    const parsed = parseShadersPragma(version)
    let supplied = null
    if (typeof legacyShadersProvider === 'function') {
        supplied = legacyShadersProvider(version, parsed)
    } else if (legacyShadersProvider instanceof Map) {
        supplied = legacyShadersProvider.get(version) ?? legacyShadersProvider.get('*') ?? null
    } else if (legacyShadersProvider && typeof legacyShadersProvider === 'object' && !Array.isArray(legacyShadersProvider)) {
        supplied = Object.hasOwn(legacyShadersProvider, version)
            ? legacyShadersProvider[version]
            : (Object.hasOwn(legacyShadersProvider, '*') ? legacyShadersProvider['*'] : null)
    }

    if (typeof supplied === 'string' && supplied.trim()) {
        const baseUrl = supplied.trim().replace(/\/+$/, '')
        return {
            ...parsed,
            kind: 'host-url',
            baseUrl,
            manifestUrl: `${baseUrl}/effects/manifest.json`,
            effectBundleUrl: (namespace, name) => `${baseUrl}/effects/${namespace}/${name}.js`,
        }
    }
    if (supplied && typeof supplied === 'object' && !Array.isArray(supplied)) {
        const rawBaseUrl = ownProp(supplied, 'baseUrl')
        const rawManifestUrl = ownProp(supplied, 'manifestUrl')
        const rawManifest = ownProp(supplied, 'manifest')
        const baseUrl = typeof rawBaseUrl === 'string' && rawBaseUrl.trim() ? rawBaseUrl.trim().replace(/\/+$/, '') : null
        const manifestUrl = typeof rawManifestUrl === 'string' && rawManifestUrl.trim()
            ? rawManifestUrl.trim()
            : (baseUrl ? `${baseUrl}/effects/manifest.json` : null)
        return {
            ...parsed,
            kind: 'host-provider',
            baseUrl,
            manifest: rawManifest ?? null,
            manifestUrl,
            loadEffect: typeof supplied.loadEffect === 'function' ? supplied.loadEffect : null,
            effectBundleUrl: typeof supplied.effectBundleUrl === 'function'
                ? supplied.effectBundleUrl
                : (baseUrl ? ((namespace, name) => `${baseUrl}/effects/${namespace}/${name}.js`) : null),
        }
    }

    const rawOrigin = typeof legacyShadersOrigin === 'string' && legacyShadersOrigin.trim()
        ? legacyShadersOrigin.trim()
        : DEFAULT_SHADERS_CDN_ORIGIN
    const origin = rawOrigin.replace(/\/+$/, '')
    const baseUrl = `${origin}/${version}`
    return {
        ...parsed,
        kind: 'cdn',
        baseUrl,
        manifestUrl: `${baseUrl}/effects/manifest.json`,
        effectBundleUrl: (namespace, name) => `${baseUrl}/effects/${namespace}/${name}.js`,
    }
}

/**
 * Extract the `shaders` pragma version string from DSL source if present, or null.
 * Throws the parser's `P014` error if the pragma is syntactically invalid.
 */
export function extractShadersPragma(dsl) {
    if (typeof dsl !== 'string' || !/\bshaders\b/.test(dsl)) return null
    const ast = parse(lex(dsl))
    return ownProp(ownProp(ast, 'shaders'), 'value') ?? null
}

/**
 * Create an isolated 1.x edition store. Every registry (`effects`, `ops`,
 * `paramAliases`, `effectAliases`, `starterOps`, `enums`, `loadedEffects`,
 * `loadingPromises`) is completely separate from 2.x's global registries.
 */
export function createLegacyEdition(version, source, baseEnums = baseStdEnums) {
    return {
        version,
        source,
        manifest: null,
        manifestPromise: null,
        manifestStartersRegistered: false,
        loadedEffects: new Map(),
        loadingPromises: new Map(),
        effects: new Map(),
        ops: Object.create(null),
        paramAliases: Object.create(null),
        effectAliases: Object.create(null),
        starterOps: new Set(),
        enumStore: createIsolatedEnumStore(baseEnums),
    }
}

/**
 * Register all manifest-declared starter ops inside `edition`'s isolated
 * starter set (zero mutation of 2.x globals).
 */
export function registerLegacyManifestStarterOps(edition) {
    if (!edition || typeof edition !== 'object'
        || !edition.manifest || typeof edition.manifest !== 'object' || Array.isArray(edition.manifest)
        || !(edition.starterOps instanceof Set)
        || edition.manifestStartersRegistered) {
        return
    }
    const starterNames = []
    for (const [effectId, entry] of Object.entries(edition.manifest)) {
        if (!ownProp(entry, 'starter')) continue
        const parts = effectId.split('/')
        if (parts.length === 2) {
            starterNames.push(parts[1])
            starterNames.push(`${parts[0]}.${parts[1]}`)
        }
        const entryFunc = ownProp(entry, 'func')
        if (typeof entryFunc === 'string' && entryFunc) {
            starterNames.push(entryFunc)
            if (parts.length === 2) starterNames.push(`${parts[0]}.${entryFunc}`)
        }
    }
    if (starterNames.length > 0) {
        withStarterOps(edition.starterOps, () => registerStarterOps(starterNames))
    }
    edition.manifestStartersRegistered = true
}

const BUNDLED_BASE_HOOK_PATTERN = /_config(OnInit|OnUpdate|OnDestroy|AsyncInit)\b/

/**
 * Normalize bundled 1.x Effect base-class forwarding stubs so pipeline.js's
 * `=== Effect.prototype[hook]` checks recognize no-op hooks on 1.x bundles
 * (which inline their own Effect base class rather than sharing 2.x's Effect).
 */
function normalizeBundledBaseHooks(instance) {
    if (!instance || typeof instance !== 'object') return
    for (const hook of ['onInit', 'onUpdate', 'onDestroy', 'asyncInit']) {
        const configKey = '_config' + hook.charAt(0).toUpperCase() + hook.slice(1)
        if (typeof instance[configKey] === 'function') continue
        if (typeof instance[hook] !== 'function') continue
        if (instance[hook] === Effect.prototype[hook]) continue
        if (Object.hasOwn(instance, hook)) continue

        // Walk the prototype chain to find which prototype owns `hook`.
        let owner = Object.getPrototypeOf(instance)
        while (owner && !Object.hasOwn(owner, hook)) {
            owner = Object.getPrototypeOf(owner)
        }
        if (!owner || Object.getPrototypeOf(owner) !== Object.prototype) continue
        if (!BUNDLED_BASE_HOOK_PATTERN.test(Function.prototype.toString.call(owner[hook]))) continue

        Object.defineProperty(instance, hook, {
            value: Effect.prototype[hook],
            configurable: true,
            writable: true,
        })
    }
}

const USER_PIPELINE_INPUTS = new Set([
    'inputTex', 'inputColor', 'inputTex3d', 'inputGeo',
    'inputXyz', 'inputVel', 'inputRgba', 'src',
    'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7',
])

function assertValidEdition(edition, caller) {
    if (!edition || typeof edition !== 'object' || Array.isArray(edition)
        || !(edition.effects instanceof Map)
        || !edition.ops || typeof edition.ops !== 'object' || Array.isArray(edition.ops)
        || !edition.paramAliases || typeof edition.paramAliases !== 'object' || Array.isArray(edition.paramAliases)
        || !edition.effectAliases || typeof edition.effectAliases !== 'object' || Array.isArray(edition.effectAliases)
        || !(edition.starterOps instanceof Set)
        || !edition.enumStore || typeof edition.enumStore !== 'object' || Array.isArray(edition.enumStore)
        || !edition.enumStore.mutable || typeof edition.enumStore.mutable !== 'object' || Array.isArray(edition.enumStore.mutable)) {
        throw new TypeError(`${caller}: edition must be a valid legacy edition object`)
    }
}

/**
 * Execute `fn()` synchronously with `edition`'s isolated registries active,
 * optionally exposing user-registered Portable effects (`user.*`) without
 * mutating 2.x's global registries.
 */
export function withLegacyEdition(edition, fn, options = {}) {
    assertValidEdition(edition, 'withLegacyEdition')
    if (typeof fn !== 'function') {
        throw new TypeError('withLegacyEdition: fn must be a function')
    }
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const rawUserEffects = Object.hasOwn(opts, 'userEffects') ? opts.userEffects : undefined
    const userEffects = rawUserEffects === undefined ? null : rawUserEffects
    const addedUserKeys = []
    const addedUserOps = []
    const addedUserStarters = []
    const prevMutableUser = Object.prototype.hasOwnProperty.call(edition.enumStore.mutable, 'user')
        ? edition.enumStore.mutable.user
        : undefined
    const prevFrozenEnums = edition.enumStore.frozen
    let touchedUserEnum = false

    try {
        if (userEffects instanceof Map) {
            if (globalEnums?.user && !Object.prototype.hasOwnProperty.call(edition.enumStore.mutable, 'user')) {
                edition.enumStore.mutable.user = globalEnums.user
                edition.enumStore.frozen = { ...prevFrozenEnums, user: globalEnums.user }
                touchedUserEnum = true
            }
            for (const [id, effect] of userEffects) {
                if (typeof id !== 'string' || !id.startsWith('user/')) continue
                const inst = effect?.instance
                if (!inst || typeof inst !== 'object') continue
                const func = inst.func || effect.name
                if (typeof func !== 'string' || !func) continue
                const userEffectKeys = new Set([`user.${func}`, `user/${func}`])
                if (typeof effect.name === 'string' && effect.name) {
                    userEffectKeys.add(`user.${effect.name}`)
                    userEffectKeys.add(`user/${effect.name}`)
                }
                for (const key of userEffectKeys) {
                    if (!edition.effects.has(key)) {
                        edition.effects.set(key, inst)
                        addedUserKeys.push(key)
                    }
                }
                const opKey = `user.${func}`
                if (!Object.hasOwn(edition.ops, opKey)) {
                    const userArgs = []
                    const userGlobals = inst.globals && typeof inst.globals === 'object'
                        ? Object.entries(inst.globals)
                        : []
                    for (const [name, spec] of userGlobals) {
                        if (!spec || typeof spec !== 'object') continue
                        let enumPath = spec.enum || spec.enumPath
                        const hasChoices = spec.choices && typeof spec.choices === 'object' && !Array.isArray(spec.choices)
                        if (hasChoices && !enumPath) enumPath = `user.${func}.${name}`
                        userArgs.push({
                            name,
                            type: spec.type === 'vec4' ? 'color' : spec.type,
                            default: spec.default,
                            min: spec.min,
                            max: spec.max,
                            step: spec.step,
                            uniform: spec.uniform,
                            choices: hasChoices ? spec.choices : undefined,
                            enum: enumPath,
                            enumPath,
                            ...(spec.inheritsSeed && { inheritsSeed: true }),
                        })
                    }
                    edition.ops[opKey] = {
                        name: func,
                        args: userArgs,
                    }
                    addedUserOps.push(opKey)
                }
                let hasUserPipelineInput = false
                if (Array.isArray(inst.passes)) {
                    for (let i = 0; i < inst.passes.length && !hasUserPipelineInput; i++) {
                        if (!Object.hasOwn(inst.passes, i)) continue
                        const pass = inst.passes[i]
                        const inputs = ownProp(pass, 'inputs')
                        if (inputs && typeof inputs === 'object' && !Array.isArray(inputs)) {
                            for (const val of Object.values(inputs)) {
                                if (USER_PIPELINE_INPUTS.has(val)) {
                                    hasUserPipelineInput = true
                                    break
                                }
                            }
                        }
                    }
                }
                const isUserStarter = inst.starter === false
                    ? false
                    : (inst.starter === true
                        || isStarterOp(opKey)
                        || !Array.isArray(inst.passes)
                        || inst.passes.length === 0
                        || !hasUserPipelineInput)
                if (isUserStarter) {
                    if (!edition.starterOps.has(opKey)) {
                        edition.starterOps.add(opKey)
                        addedUserStarters.push(opKey)
                    }
                }
            }
        }

        return withEffectsMap(edition.effects, () =>
            withOpsMap(edition.ops, () =>
                withParamAliasRegistry(edition.paramAliases, () =>
                    withEffectAliasRegistry(edition.effectAliases, () =>
                        withStarterOps(edition.starterOps, () =>
                            withEnumsStore(edition.enumStore, fn)
                        )
                    )
                )
            )
        )
    } finally {
        for (const key of addedUserKeys) edition.effects.delete(key)
        for (const key of addedUserOps) delete edition.ops[key]
        for (const key of addedUserStarters) edition.starterOps.delete(key)
        if (touchedUserEnum) {
            if (prevMutableUser === undefined) delete edition.enumStore.mutable.user
            else edition.enumStore.mutable.user = prevMutableUser
            edition.enumStore.frozen = prevFrozenEnums
        }
    }
}

function sanitizeLegacyEnumName(name) {
    const result = name.replace(/\s+(.)/g, (_, c) => c.toUpperCase()).replace(/\s+/g, '').replace(/[^a-zA-Z0-9_]/g, '')
    return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(result) ? result : null
}

/**
 * Register a loaded 1.x effect object `{ namespace, name, instance }` solely
 * inside `edition`'s isolated registries (zero writes to 2.x global state).
 */
export function registerLegacyEffectInEdition(edition, effect) {
    assertValidEdition(edition, 'registerLegacyEffectInEdition')
    if (!effect || typeof effect !== 'object' || Array.isArray(effect)) {
        throw new TypeError('registerLegacyEffectInEdition: effect must be an object')
    }
    const namespace = ownProp(effect, 'namespace')
    const effectName = ownProp(effect, 'name')
    const instance = ownProp(effect, 'instance')
    if (!instance || typeof instance !== 'object' || Array.isArray(instance)) {
        throw new TypeError('registerLegacyEffectInEdition: effect.instance must be an object')
    }
    if (typeof namespace !== 'string' || !namespace) {
        throw new TypeError('registerLegacyEffectInEdition: effect.namespace must be a non-empty string')
    }
    if (effectName !== undefined && (typeof effectName !== 'string' || !effectName)) {
        throw new TypeError('registerLegacyEffectInEdition: effect.name must be a non-empty string')
    }
    if (instance.func !== undefined && (typeof instance.func !== 'string' || !instance.func)) {
        throw new TypeError('registerLegacyEffectInEdition: effect.instance.func must be a non-empty string')
    }
    const func = instance.func || effectName
    if (typeof func !== 'string' || !func) {
        throw new TypeError('registerLegacyEffectInEdition: effect must provide a non-empty name or instance.func')
    }
    const resolvedEffectName = effectName || func
    normalizeBundledBaseHooks(instance)
    const choicesToRegister = Object.create(null)

    withLegacyEdition(edition, () => {
        registerEffect(func, instance)
        registerEffect(`${namespace}.${func}`, instance)
        registerEffect(`${namespace}/${resolvedEffectName}`, instance)
        registerEffect(`${namespace}.${resolvedEffectName}`, instance)

        const args = []
        const globalEntries = instance.globals && typeof instance.globals === 'object'
            ? Object.entries(instance.globals)
            : []
        for (const [key, spec] of globalEntries) {
            if (!spec || typeof spec !== 'object') continue
            let enumPath = spec.enum || spec.enumPath
            const hasChoices = spec.choices && typeof spec.choices === 'object' && !Array.isArray(spec.choices)
            if (hasChoices && !enumPath) {
                enumPath = `${namespace}.${func}.${key}`
                if (!Object.hasOwn(choicesToRegister, namespace)) choicesToRegister[namespace] = Object.create(null)
                if (!Object.hasOwn(choicesToRegister[namespace], func)) choicesToRegister[namespace][func] = Object.create(null)
                const enumObj = Object.create(null)
                for (const [choiceName, choiceVal] of Object.entries(spec.choices)) {
                    if (choiceVal === null || choiceName.endsWith(':')) continue
                    enumObj[choiceName] = { type: 'Number', value: choiceVal }
                    const sanitized = sanitizeLegacyEnumName(choiceName)
                    if (sanitized && sanitized !== choiceName) {
                        enumObj[sanitized] = { type: 'Number', value: choiceVal }
                    }
                }
                choicesToRegister[namespace][func][key] = enumObj
            }
            const argSpec = {
                name: key,
                type: spec.type === 'vec4' ? 'color' : spec.type,
                default: spec.default,
                min: spec.min,
                max: spec.max,
                step: spec.step,
                uniform: spec.uniform,
                choices: hasChoices ? spec.choices : undefined,
                enum: enumPath,
                enumPath,
            }
            if (spec.zero !== undefined) argSpec.zero = spec.zero
            if (spec.randMin !== undefined) argSpec.randMin = spec.randMin
            if (spec.randMax !== undefined) argSpec.randMax = spec.randMax
            if (spec.randChance !== undefined) argSpec.randChance = spec.randChance
            if (spec.randChoices !== undefined) argSpec.randChoices = spec.randChoices
            if (spec.inheritsSeed) argSpec.inheritsSeed = true
            args.push(argSpec)
        }

        const opSpec = { name: func, args }
        registerOp(`${namespace}.${func}`, opSpec)

        if (instance.paramAliases && typeof instance.paramAliases === 'object' && !Array.isArray(instance.paramAliases) && Object.keys(instance.paramAliases).length > 0) {
            registerParamAliases(`${namespace}.${func}`, instance.paramAliases)
        }
        if (instance.hidden && instance.deprecatedBy) {
            registerEffectAlias(`${namespace}.${func}`, instance.deprecatedBy)
        }
        if (instance.starter === true) {
            registerStarterOps([`${namespace}.${func}`, func])
        }
    })

    if (Object.keys(choicesToRegister).length > 0) {
        mergeIntoIsolatedEnumStore(edition.enumStore, choicesToRegister)
    }
    return effect
}
