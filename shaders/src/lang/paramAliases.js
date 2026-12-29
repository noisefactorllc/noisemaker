/**
 * Manages deprecated parameter name aliases for shader effects.
 *
 * Old param names are remapped to new names at runtime with deprecation
 * warnings. All aliases will be hard-removed on ALIAS_EOL_DATE.
 */

/** Hard removal date for all parameter aliases. */
export const ALIAS_EOL_DATE = '2028-06-01'

/**
 * Internal registry.  Shape: { [opName]: { oldName: newName, ... } }
 * @type {Object<string, Object<string, string>>}
 */
const defaultRegistry = Object.create(null)
let registry = defaultRegistry

export function withParamAliasRegistry(nextRegistry, fn) {
    if (!nextRegistry || typeof nextRegistry !== 'object' || Array.isArray(nextRegistry)) {
        throw new TypeError('withParamAliasRegistry: nextRegistry must be a non-null object')
    }
    if (typeof fn !== 'function') {
        throw new TypeError('withParamAliasRegistry: fn must be a function')
    }
    const prev = registry
    registry = nextRegistry
    try {
        return fn()
    } finally {
        registry = prev
    }
}

/**
 * Register alias mappings for a given op.
 *
 * @param {string} opName   Fully-qualified op name, e.g. 'synth.noise'
 * @param {Object<string, string>} aliases  { oldParamName: newParamName }
 */
export function registerParamAliases(opName, aliases) {
    if (typeof opName !== 'string' || !opName) return
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return
    const existing = Object.hasOwn(registry, opName) ? registry[opName] : null
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        Object.defineProperty(registry, opName, {
            value: Object.create(null),
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    const target = registry[opName]
    for (const [oldName, newName] of Object.entries(aliases)) {
        if (!oldName || typeof newName !== 'string' || !newName || oldName === newName) continue
        Object.defineProperty(target, oldName, {
            value: newName,
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
}

/**
 * Read the alias map registered for an op (read-only; no mutation).
 *
 * @param {string} opName   Fully-qualified op name, e.g. 'synth.noise'
 * @returns {Object<string, string>} { oldName: newName } (empty when none)
 */
export function getParamAliases(opName) {
    if (typeof opName !== 'string' || !opName) return {}
    const aliases = registry && Object.hasOwn(registry, opName) ? registry[opName] : null
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return {}
    const out = {}
    for (const [oldName, newName] of Object.entries(aliases)) {
        if (!oldName || typeof newName !== 'string' || !newName || oldName === newName) continue
        Object.defineProperty(out, oldName, {
            value: newName,
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    return out
}

/**
 * Resolve any deprecated param names in `kwargs` for the given op,
 * mutating the object in place.
 *
 * - If only the old key is present, it is renamed to the new key.
 * - If both old and new keys are present, the new key's value wins
 *   and the old key is deleted.
 * - A warning string is produced for every alias hit.
 *
 * @param {string} opName   Fully-qualified op name
 * @param {Object}  kwargs  Keyword-argument object to mutate
 * @returns {string[]} Array of deprecation warning strings
 */
export function resolveParamAliases(opName, kwargs) {
    const warnings = []
    if (typeof opName !== 'string' || !opName) return warnings
    if (!kwargs || typeof kwargs !== 'object' || Array.isArray(kwargs)) return warnings
    const aliases = registry && Object.hasOwn(registry, opName) ? registry[opName] : null
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return warnings

    for (const [oldName, newName] of Object.entries(aliases)) {
        if (!oldName || typeof newName !== 'string' || !newName || oldName === newName) continue
        if (!Object.hasOwn(kwargs, oldName)) continue

        // If the new name is NOT already present, migrate the value.
        if (!Object.hasOwn(kwargs, newName)) {
            Object.defineProperty(kwargs, newName, {
                value: kwargs[oldName],
                writable: true,
                enumerable: true,
                configurable: true,
            })
        }

        // Always remove the old key.
        delete kwargs[oldName]

        // Always produce a warning.
        warnings.push(
            `param '${oldName}' is deprecated, use '${newName}' instead. Aliases will be removed on ${ALIAS_EOL_DATE}.`
        )
    }

    return warnings
}
