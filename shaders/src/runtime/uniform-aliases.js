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

const UNSAFE_ALIAS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function safeArrayLength(arr) {
    const length = arr.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function writeOwnUniform(uniforms, name, value) {
    if (Object.hasOwn(uniforms, name)) {
        uniforms[name] = value
    } else {
        Object.defineProperty(uniforms, name, {
            value, writable: true, enumerable: true, configurable: true
        })
    }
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
    for (const shaderName of Object.keys(aliases)) {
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
            if (arraySnapshot === null) {
                arraySnapshot = new Array(resolvedLength)
                for (let i = 0; i < resolvedLength; i++) {
                    arraySnapshot[i] = Object.hasOwn(value, i) ? value[i] : undefined
                }
            }
            next = arraySnapshot.slice()
        }
        writeOwnUniform(uniforms, shaderName, next)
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
    const snapshot = new Array(currentLength)
    for (let i = 0; i < currentLength; i++) {
        snapshot[i] = Object.hasOwn(current, i) ? current[i] : undefined
    }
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
    writeOwnUniform(uniforms, name, snapshot)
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
