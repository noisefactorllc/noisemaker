/**
 * Manages deprecated effect name aliases.
 *
 * Hidden effects that have been replaced by newer effects register here
 * so the validator can emit deprecation warnings when they are used.
 * The old effects still work — they just warn.
 */

/**
 * Internal registry.  Shape: { [oldOpName]: newEffectName }
 * @type {Object<string, string>}
 */
const defaultRegistry = Object.create(null)
let registry = defaultRegistry

export function withEffectAliasRegistry(nextRegistry, fn) {
    if (!nextRegistry || typeof nextRegistry !== 'object' || Array.isArray(nextRegistry)) {
        throw new TypeError('withEffectAliasRegistry: nextRegistry must be a non-null object')
    }
    if (typeof fn !== 'function') {
        throw new TypeError('withEffectAliasRegistry: fn must be a function')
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
 * Register a deprecated effect alias.
 *
 * @param {string} oldOpName  Fully-qualified old op name
 * @param {string} newName    Human-readable replacement name, e.g. 'adjust'
 */
function effectLeafName(opName) {
    const leaf = opName.slice(opName.lastIndexOf('.') + 1)
    return leaf || opName
}

export function registerEffectAlias(oldOpName, newName) {
    if (typeof oldOpName !== 'string' || !oldOpName) return
    if (typeof newName !== 'string' || !newName) return
    const oldName = effectLeafName(oldOpName)
    if (newName === oldOpName || newName === oldName) return
    Object.defineProperty(registry, oldOpName, {
        __proto__: null,
        value: newName,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

/**
 * Check whether an op is a deprecated effect alias.
 *
 * @param {string} opName  Fully-qualified op name
 * @returns {string|null}  Deprecation warning string, or null if not deprecated
 */
export function checkEffectAlias(opName) {
    if (typeof opName !== 'string' || !opName) return null
    const newName = registry && Object.hasOwn(registry, opName) ? registry[opName] : null
    if (typeof newName !== 'string' || !newName) return null
    const oldName = effectLeafName(opName)
    if (newName === opName || newName === oldName) return null
    return `effect '${oldName}' is deprecated, use '${newName}' instead.`
}
