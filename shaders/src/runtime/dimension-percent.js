export const PERCENT_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/

/**
 * Parse a dimension percentage string (e.g. '50%', '.5%').
 * Returns a positive finite number (or 0 when `allowZero` is true),
 * or null if invalid, negative, zero (when `allowZero` is false), or non-finite.
 * @param {unknown} spec
 * @param {{ allowZero?: boolean }} [options]
 * @returns {number | null}
 */
export function parseDimensionPercent(spec, options = {}) {
    if (typeof spec !== 'string' || !spec.endsWith('%')) return null
    const raw = spec.slice(0, -1)
    if (!PERCENT_PATTERN.test(raw)) return null
    const percent = Number(raw)
    if (typeof percent !== 'number' || !Number.isFinite(percent)) return null
    const allowZero = options && typeof options === 'object' && !Array.isArray(options) && Object.hasOwn(options, 'allowZero') && options.allowZero === true
    return allowZero ? (percent >= 0 ? percent : null) : (percent > 0 ? percent : null)
}
