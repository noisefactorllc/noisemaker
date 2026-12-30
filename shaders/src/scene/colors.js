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

function mapChannels(values, convert) {
    return Array.from({ __proto__: null, length: values.length }, (_, i) => convert(values[i], i))
}

function channelAt(values, i) {
    return Object.hasOwn(values, i) ? values[i] : undefined
}

export function hsl(h, s, l) {
    return mapChannels(hslRgb(h, unit(s), unit(l)), decodeSrgb)
}

function rgbHsl(rgb) {
    const r = channelAt(rgb, 0), g = channelAt(rgb, 1), b = channelAt(rgb, 2)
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
    if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) {
        throw new RangeError('Invalid color array length')
    }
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
    if (Number.isFinite(amount) && ca.length === 3 && cb.length === 3) {
        let equal = true
        for (let i = 0; i < 3; i++) {
            if (!Number.isFinite(ca[i]) || ca[i] !== cb[i]) {
                equal = false
                break
            }
        }
        if (equal) return ca
    }
    const mix = (x, y) => (1 - amount) * x + amount * y
    if (space === 'linear') return mapChannels(ca, (x, i) => mix(x, channelAt(cb, i)))
    const x = mapChannels(ca, encodeSrgb)
    const y = mapChannels(cb, encodeSrgb)
    if (space === 'srgb') return mapChannels(x, (v, i) => decodeSrgb(mix(v, channelAt(y, i))))
    // HSL saturation assumes lightness in the unit interval. Keep a common
    // black and white point for both colors without clipping HDR channels.
    let low = 0, high = 1
    const include = value => {
        low = Math.min(low, value)
        high = Math.max(high, value)
    }
    for (let i = 0; i < x.length; i++) include(x[i])
    for (let i = 0; i < y.length; i++) include(y[i])
    const span = high - low
    const normalize = v => (v - low) / span
    const { 0: h1, 1: s1, 2: l1 } = rgbHsl(mapChannels(x, normalize))
    const { 0: h2, 1: s2, 2: l2 } = rgbHsl(mapChannels(y, normalize))
    const start = h1 ?? h2 ?? 0
    const arc = turn((h2 ?? start) - start)
    const hue = start + amount * (arc > 0.5 ? arc - 1 : arc)
    return mapChannels(hslRgb(hue, mix(s1, s2), mix(l1, l2)), v => decodeSrgb(v * span + low))
}

export function hexRgb(components) {
    return mapChannels(ownChannels(components, 3), decodeSrgb)
}
