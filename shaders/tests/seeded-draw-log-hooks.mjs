// A module loader hook for test_seeded_programs.mjs. It wraps drawU32 in
// shaders/src/lang/draws.js so that each draw a compile makes is logged with
// its seed and key. It changes no value.
export async function load(url, context, nextLoad) {
    if (typeof url !== 'string' || !url.trim()) {
        throw new TypeError('seeded-draw-log-hooks load requires a non-empty url string')
    }
    if (typeof nextLoad !== 'function') {
        throw new TypeError('seeded-draw-log-hooks load requires a nextLoad function')
    }
    const result = await nextLoad(url, context)
    if (!url.endsWith('/shaders/src/lang/draws.js')) return result
    if (!result || typeof result !== 'object' || result.source === undefined || result.source === null) {
        throw new TypeError('seeded-draw-log-hooks load expected a module result with source')
    }
    const original = String(result.source)
    const source = original.replace(
        'export function drawU32(seed, key) {',
        'export function drawU32(seed, key) { const u = drawU32Unlogged(seed, key); globalThis.__seededDrawLog?.push({ seed, key, u }); return u }\nfunction drawU32Unlogged(seed, key) {'
    )
    if (source === original) throw new Error('drawU32 has changed shape: update seeded-draw-log-hooks.mjs')
    return { ...result, source, shortCircuit: true }
}
