/**
 * Exact integer admission and coercion for `type: "int"` parameters.
 *
 * Values transported through 32-bit floats stay exact only while |n| < 2^24.
 * Authored numeric inputs are checked before clamping. Evaluated frame values
 * are checked after rounding and clamping because only the result is uploaded.
 * Both paths use binary64 `Math.round` and canonicalize `-0` to `+0`.
 */

export const DISCRETE_INT_LIMIT = 2 ** 24

/**
 * Whether `value` is a finite integer strictly inside the exact f32 integer
 * range (`|value| < 2^24`).
 * @param {*} value
 * @returns {boolean}
 */
export function isValidDiscreteIntBound(value) {
    return typeof value === 'number' &&
        Number.isFinite(value) &&
        Number.isInteger(value) &&
        Math.abs(value) < DISCRETE_INT_LIMIT
}

/**
 * Coerce a numeric input for a `type: "int"` parameter.
 *
 * @param {*} raw - Numeric value to coerce.
 * @param {object} [bounds]
 * @param {number} [bounds.min]
 * @param {number} [bounds.max]
 * @param {boolean} [validateClampedResult] - Check transport precision after applying the bounds.
 * @returns {{ ok: true, rounded: number, value: number, outOfRange: boolean } | { ok: false, reason: 'non-finite' | 'out-of-precision' }}
 */
export function coerceDiscreteInt(raw, bounds = {}, validateClampedResult = false) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return { ok: false, reason: 'non-finite' }
    }
    let rounded = Math.round(raw)
    if (!validateClampedResult &&
        (Math.abs(raw) >= DISCRETE_INT_LIMIT || Math.abs(rounded) >= DISCRETE_INT_LIMIT)) {
        return { ok: false, reason: 'out-of-precision' }
    }
    if (rounded === 0) rounded = 0

    const safeBounds = bounds && typeof bounds === 'object' && !Array.isArray(bounds) && !ArrayBuffer.isView(bounds) ? bounds : {}
    const min = Object.hasOwn(safeBounds, 'min') ? safeBounds.min : undefined
    const max = Object.hasOwn(safeBounds, 'max') ? safeBounds.max : undefined
    let clamped = rounded
    const hasMin = isValidDiscreteIntBound(min)
    const hasMax = isValidDiscreteIntBound(max)
    if (!(hasMin && hasMax && min > max)) {
        if (hasMin && clamped < min) clamped = min
        if (hasMax && clamped > max) clamped = max
    }
    if (Math.abs(clamped) >= DISCRETE_INT_LIMIT) {
        return { ok: false, reason: 'out-of-precision' }
    }
    if (clamped === 0) clamped = 0

    return {
        ok: true,
        rounded,
        value: clamped,
        outOfRange: clamped !== rounded,
    }
}
