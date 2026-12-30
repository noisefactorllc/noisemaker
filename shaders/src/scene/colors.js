import { decodeSrgb, encodeSrgb } from '../runtime/display-p3-conversion.js'
import { numericViewLength } from './linalg.js'
import { isVectorLike } from './node.js'

const typedArrayAt = Object.getPrototypeOf(Uint8Array.prototype).at
const unit = v => Math.max(0, Math.min(1, v))
const turn = h => h - Math.floor(h)

// Hue is measured in turns in the sRGB domain. Scene slots store linear RGB.
function hslRgb(hue, saturation, lightness) {
    const channel = offset => {
        const k = (offset + 12 * turn(hue)) % 12
        const amplitude = saturation * Math.min(lightness, 1 - lightness)
        return lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    }
    return [channel(0), channel(8), channel(4)]
}

export function hsl(h, s, l) {
    return hslRgb(h, unit(s), unit(l)).map(decodeSrgb)
}

function rgbHsl({ 0: r, 1: g, 2: b }) {
    const hi = Math.max(r, g, b)
    const lo = Math.min(r, g, b)
    const d = hi - lo
    const l = (hi + lo) / 2
    if (!d) return [null, 0, l]
    const h = hi === r ? (g - b) / d : hi === g ? (b - r) / d + 2 : (r - g) / d + 4
    // Keep the channel differences that rounded lightness loses near black or white.
    const span = l <= 0.5 ? hi + lo : (1 - hi) + (1 - lo)
    return [turn(h / 6), d / span, l]
}

function ownChannels(color, maxLen) {
    const isArray = Array.isArray(color)
    if (!isArray && !isVectorLike(color)) {
        throw new TypeError('scene colors require an array or numeric typed array')
    }
    const length = isArray ? color.length : numericViewLength(color)
    // Invalidated views also report zero length, but reject indexed operations.
    if (!isArray && length === 0) typedArrayAt.call(color, 0)
    const len = maxLen === undefined ? length : Math.min(length, maxLen)
    return Array.from({ __proto__: null, length: len }, (_, i) =>
        (!isArray || Object.hasOwn(color, i)) ? color[i] : undefined)
}

export function colorMix(a, b, amount, space) {
    const ca = ownChannels(a)
    const cb = ownChannels(b)
    if (amount <= 0) return ca
    if (amount >= 1) return cb
    // Equal endpoints need no transfer curve round trip, which can overflow at the HDR limit.
    if (Number.isFinite(amount) && ca.length === 3 && cb.length === 3 &&
        ca.every((v, i) => Number.isFinite(v) && v === cb[i])) return ca
    const mix = (x, y) => (1 - amount) * x + amount * y
    if (space === 'linear') return ca.map((x, i) => mix(x, cb[i]))
    const x = ca.map(encodeSrgb)
    const y = cb.map(encodeSrgb)
    if (space === 'srgb') return x.map((v, i) => decodeSrgb(mix(v, y[i])))
    // HSL saturation assumes lightness in the unit interval. Keep a common
    // black and white point for both colors without clipping HDR channels.
    let low = 0, high = 1
    const include = value => {
        low = Math.min(low, value)
        high = Math.max(high, value)
    }
    x.forEach(include)
    y.forEach(include)
    const span = high - low
    const normalize = v => (v - low) / span
    const { 0: h1, 1: s1, 2: l1 } = rgbHsl(x.map(normalize))
    const { 0: h2, 1: s2, 2: l2 } = rgbHsl(y.map(normalize))
    const start = h1 ?? h2 ?? 0
    const arc = turn((h2 ?? start) - start)
    const hue = start + amount * (arc > 0.5 ? arc - 1 : arc)
    return hslRgb(hue, mix(s1, s2), mix(l1, l2)).map(v => decodeSrgb(v * span + low))
}

export function hexRgb(components) {
    return ownChannels(components, 3).map(decodeSrgb)
}
