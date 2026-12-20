function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

// A module loader hook for test_seeded_programs.mjs. It wraps drawU32 in
// shaders/src/lang/draws.js so that each draw a compile makes is logged with
// its seed and key. It changes no value.
export async function load(url, context, nextLoad) {
    if (typeof url !== 'string' || !url.trim() || url.includes('\0')) {
        throw new TypeError('seeded-draw-log-hooks load requires a non-empty url string without NUL bytes')
    }
    if (typeof nextLoad !== 'function') {
        throw new TypeError('seeded-draw-log-hooks load requires a nextLoad function')
    }
    const result = await nextLoad(url, context)
    if (!url.endsWith('/shaders/src/lang/draws.js')) return result
    const rawSource = ownProp(result, 'source')
    if ((rawSource instanceof ArrayBuffer && rawSource.detached) ||
        (ArrayBuffer.isView(rawSource) && rawSource.buffer?.detached)) {
        throw new TypeError('seeded-draw-log-hooks load source buffer must not be detached')
    }
    let original
    if (typeof rawSource === 'string') {
        original = rawSource
    } else if (Buffer.isBuffer(rawSource)) {
        original = rawSource.toString('utf8')
    } else if (rawSource instanceof ArrayBuffer) {
        original = Buffer.from(rawSource).toString('utf8')
    } else if (ArrayBuffer.isView(rawSource)) {
        original = Buffer.from(rawSource.buffer, rawSource.byteOffset, rawSource.byteLength).toString('utf8')
    } else {
        throw new TypeError('seeded-draw-log-hooks load expected a module result with string or buffer source')
    }
    const source = original.replace(
        'export function drawU32(seed, key) {',
        'export function drawU32(seed, key) { const u = drawU32Unlogged(seed, key); globalThis.__seededDrawLog?.push({ seed, key, u }); return u }\nfunction drawU32Unlogged(seed, key) {'
    )
    if (source === original) throw new Error('drawU32 has changed shape: update seeded-draw-log-hooks.mjs')
    return { ...result, source, shortCircuit: true }
}
