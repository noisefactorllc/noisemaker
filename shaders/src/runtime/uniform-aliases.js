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

/**
 * @param {object} pass - Pipeline graph pass
 * @param {string} paramName - Global parameter name
 * @param {string} uniformName - The parameter's own uniform name
 * @param {*} value - Converted uniform value
 * @param {object} [options]
 * @param {function(*): boolean} [options.shouldSkip] - Skip writing when returning true for the current own value
 * @returns {boolean} True if any aliased uniform was written
 */
export function writeUniformAliases(pass, paramName, uniformName, value, options = {}) {
    if (!pass || typeof pass !== 'object' || Array.isArray(pass)) return false
    const aliases = Object.hasOwn(pass, 'uniformAliases') ? pass.uniformAliases : undefined
    const uniforms = Object.hasOwn(pass, 'uniforms') ? pass.uniforms : undefined
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return false
    if (!uniforms || typeof uniforms !== 'object' || Array.isArray(uniforms)) return false
    const hasParam = typeof paramName === 'string' && paramName.length > 0
    const hasUniform = typeof uniformName === 'string' && uniformName.length > 0
    if (!hasParam && !hasUniform) return false
    const shouldSkip = options && typeof options === 'object' && !Array.isArray(options) && Object.hasOwn(options, 'shouldSkip') && typeof options.shouldSkip === 'function'
        ? options.shouldSkip
        : null
    let wrote = false
    for (const [shaderName, globalName] of Object.entries(aliases)) {
        if (UNSAFE_ALIAS_KEYS.has(shaderName)) continue
        if (typeof globalName !== 'string' || globalName.length === 0) continue
        if ((!hasParam || globalName !== paramName) && (!hasUniform || globalName !== uniformName)) continue
        if (shouldSkip) {
            const currentValue = Object.hasOwn(uniforms, shaderName) ? uniforms[shaderName] : undefined
            if (shouldSkip(currentValue)) continue
        }
        uniforms[shaderName] = Array.isArray(value)
            ? Array.from({ length: value.length }, (_, i) => (Object.hasOwn(value, i) ? value[i] : undefined))
            : value
        wrote = true
    }
    return wrote
}
