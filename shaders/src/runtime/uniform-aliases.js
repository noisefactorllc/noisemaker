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
 * @returns {boolean} True if any aliased uniform was written
 */
export function writeUniformAliases(pass, paramName, uniformName, value) {
    const aliases = pass?.uniformAliases
    const uniforms = pass?.uniforms
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return false
    if (!uniforms || typeof uniforms !== 'object') return false
    const hasParam = typeof paramName === 'string' && paramName.length > 0
    const hasUniform = typeof uniformName === 'string' && uniformName.length > 0
    if (!hasParam && !hasUniform) return false
    let wrote = false
    for (const [shaderName, globalName] of Object.entries(aliases)) {
        if (UNSAFE_ALIAS_KEYS.has(shaderName)) continue
        if (typeof globalName !== 'string' || globalName.length === 0) continue
        if ((!hasParam || globalName !== paramName) && (!hasUniform || globalName !== uniformName)) continue
        uniforms[shaderName] = Array.isArray(value) ? value.slice() : value
        wrote = true
    }
    return wrote
}
