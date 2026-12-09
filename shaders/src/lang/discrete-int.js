/**
 * Exact integer admission and coercion for `type: "int"` parameters.
 *
 * Values transported through 32-bit floats stay exact only while |n| < 2^24.
 * Non-finite inputs and values whose raw or binary64-rounded magnitude reaches
 * 2^24 are rejected rather than silently clamped. Valid values round via
 * binary64 `Math.round` (ties toward +Infinity), clamp to declared `[min, max]`,
 * and canonicalize `-0` to `+0`.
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
 * @returns {{ ok: true, rounded: number, value: number, outOfRange: boolean } | { ok: false, reason: 'non-finite' | 'out-of-precision' }}
 */
export function coerceDiscreteInt(raw, bounds = {}) {
    const safeBounds = bounds && typeof bounds === 'object' ? bounds : {}
    const min = Object.hasOwn(safeBounds, 'min') ? safeBounds.min : undefined
    const max = Object.hasOwn(safeBounds, 'max') ? safeBounds.max : undefined
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return { ok: false, reason: 'non-finite' }
    }
    if (Math.abs(raw) >= DISCRETE_INT_LIMIT) {
        return { ok: false, reason: 'out-of-precision' }
    }
    let rounded = Math.round(raw)
    if (Math.abs(rounded) >= DISCRETE_INT_LIMIT) {
        return { ok: false, reason: 'out-of-precision' }
    }
    if (rounded === 0) rounded = 0

    let clamped = rounded
    if (isValidDiscreteIntBound(min) && clamped < min) clamped = min
    if (isValidDiscreteIntBound(max) && clamped > max) clamped = max
    if (clamped === 0) clamped = 0

    return {
        ok: true,
        rounded,
        value: clamped,
        outOfRange: clamped !== rounded,
    }
}
