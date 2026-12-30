/**
 * Pass-level uniform aliases.
 *
 * A pass definition can feed a shader uniform from a differently named global
 * (`uniforms: { layoutMode: "layout" }`). The expander resolves that once, at
 * compile time, and records the mapping on the pass as `uniformAliases`
 * (`{ shaderUniform: globalName }`). The runtime parameter paths write a
 * changed parameter under its own uniform name; this writes it to the aliased
 * shader uniforms too, so a live change reaches the shader exactly as a
 * recompile would.
 *
 * @module runtime/uniform-aliases
 */

const UNSAFE_ALIAS_KEYS = new Set()
UNSAFE_ALIAS_KEYS.add('__proto__').add('constructor').add('prototype')

function safeArrayLength(arr) {
    const length = arr.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function writeOwnValue(target, key, value) {
    if (Object.hasOwn(target, key)) {
        target[key] = value
    } else {
        Object.defineProperty(target, key, {
            __proto__: null,
            value, writable: true, enumerable: true, configurable: true
        })
    }
}

function snapshotArray(source, length) {
    const copy = new Array(length)
    for (let i = 0; i < length; i++) {
        writeOwnValue(copy, i, Object.hasOwn(source, i) ? source[i] : undefined)
    }
    return copy
}

function passUniforms(pass) {
    if (!pass || typeof pass !== 'object' || Array.isArray(pass) || !Object.hasOwn(pass, 'uniforms')) return null
    const { uniforms } = pass
    return uniforms && typeof uniforms === 'object' && !Array.isArray(uniforms) ? uniforms : null
}

/**
 * @param {object} pass - Pipeline graph pass
 * @param {string} paramName - Global parameter name
 * @param {string} uniformName - The parameter's own uniform name
 * @param {*} value - Converted uniform value
 * @param {object} [options]
 * @param {boolean} [options.componentsOnly] - Apply just numeric edits to a partially bound vector
 * @param {function(*): boolean} [options.shouldSkip] - Skip writing when returning true for the current own value
 * @returns {boolean} True if any aliased uniform was written
 */
export function writeUniformAliases(pass, paramName, uniformName, value, options = {}) {
    const uniforms = passUniforms(pass)
    if (!uniforms) return false
    return writeAliases(pass, uniforms, paramName, uniformName, value, options)
}

function writeAliases(pass, uniforms, paramName, uniformName, value, options, edits, valueLength) {
    const aliases = Object.hasOwn(pass, 'uniformAliases') ? pass.uniformAliases : undefined
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return false
    const hasParam = typeof paramName === 'string' && paramName.length > 0
    const hasUniform = typeof uniformName === 'string' && uniformName.length > 0
    if (!hasParam && !hasUniform) return false
    const hasOptions = options && typeof options === 'object' && !Array.isArray(options)
    const componentsOnly = hasOptions && Object.hasOwn(options, 'componentsOnly') && options.componentsOnly === true
    const skip = hasOptions && Object.hasOwn(options, 'shouldSkip') ? options.shouldSkip : null
    const shouldSkip = typeof skip === 'function' ? skip : null
    const isArrayValue = Array.isArray(value)
    let resolvedLength = valueLength
    let arraySnapshot = null
    let wrote = false
    const names = Object.keys(aliases)
    for (let i = 0; i < names.length; i++) {
        const shaderName = names[i]
        if (UNSAFE_ALIAS_KEYS.has(shaderName) || !Object.hasOwn(aliases, shaderName)) continue
        const globalName = aliases[shaderName]
        if (typeof globalName !== 'string' || globalName.length === 0) continue
        if ((!hasParam || globalName !== paramName) && (!hasUniform || globalName !== uniformName)) continue
        if (shouldSkip) {
            const currentValue = Object.hasOwn(uniforms, shaderName) ? uniforms[shaderName] : undefined
            if (shouldSkip(currentValue)) continue
        }
        if (isArrayValue && resolvedLength === undefined) {
            resolvedLength = safeArrayLength(value)
        }
        if (componentsOnly) {
            if (!isArrayValue || resolvedLength < 0) continue
            edits ??= Object.create(null)
            wrote = updateComponents(uniforms, shaderName, value, edits, resolvedLength) || wrote
            continue
        }
        let next = value
        if (isArrayValue) {
            if (resolvedLength < 0) continue
            arraySnapshot ??= snapshotArray(value, resolvedLength)
            next = snapshotArray(arraySnapshot, resolvedLength)
        }
        writeOwnValue(uniforms, shaderName, next)
        wrote = true
    }
    return wrote
}

// The editor can hold just a variable name where the compiled uniform has
// the full descriptor. Only numbers on both sides are live component edits.
function updateComponents(uniforms, name, value, edits, valueLength) {
    if (valueLength < 0 || !Object.hasOwn(uniforms, name)) return false
    const current = uniforms[name]
    if (!Array.isArray(current)) return false
    const currentLength = safeArrayLength(current)
    if (currentLength !== valueLength) return false
    const snapshot = snapshotArray(current, currentLength)
    let changed = false
    for (let i = 0; i < currentLength; i++) {
        const previous = snapshot[i]
        if (typeof previous !== 'number') continue
        // Read each edit lazily so bound slots stay untouched across aliases.
        if (!Object.hasOwn(edits, i)) {
            if (!Object.hasOwn(value, i)) continue
            edits[i] = value[i]
        }
        const component = edits[i]
        if (!Number.isFinite(component) || previous === component) continue
        snapshot[i] = component
        changed = true
    }
    if (!changed) return false
    writeOwnValue(uniforms, name, snapshot)
    return true
}

export function writeBoundVectorComponents(pass, paramName, uniformName, value) {
    if (!Array.isArray(value)) return
    const uniforms = passUniforms(pass)
    if (!uniforms) return
    const valueLength = safeArrayLength(value)
    if (valueLength < 0) return
    const edits = Object.create(null)
    if (typeof uniformName === 'string' && uniformName && !UNSAFE_ALIAS_KEYS.has(uniformName)) {
        updateComponents(uniforms, uniformName, value, edits, valueLength)
    }
    writeAliases(pass, uniforms, paramName, uniformName, value, { componentsOnly: true }, edits, valueLength)
}
