import { decodeSrgb, encodeSrgb } from '../runtime/display-p3-conversion.js'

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

function rgbHsl([r, g, b]) {
    const hi = Math.max(r, g, b)
    const lo = Math.min(r, g, b)
    const d = hi - lo
    const l = (hi + lo) / 2
    if (!d) return [null, 0, l]
    const h = hi === r ? (g - b) / d : hi === g ? (b - r) / d + 2 : (r - g) / d + 4
    return [turn(h / 6), d / (1 - Math.abs(2 * l - 1)), l]
}

export function colorMix(a, b, amount, space) {
    if (amount <= 0) return [...a]
    if (amount >= 1) return [...b]
    const mix = (x, y) => (1 - amount) * x + amount * y
    if (space === 'linear') return a.map((x, i) => mix(x, b[i]))
    const x = a.map(encodeSrgb)
    const y = b.map(encodeSrgb)
    if (space === 'srgb') return x.map((v, i) => decodeSrgb(mix(v, y[i])))
    // HSL saturation assumes lightness in the unit interval. Keep a common
    // black and white point for both colors without clipping HDR channels.
    const low = Math.min(0, ...x, ...y)
    const span = Math.max(1, ...x, ...y) - low
    const normalize = v => (v - low) / span
    const [h1, s1, l1] = rgbHsl(x.map(normalize))
    const [h2, s2, l2] = rgbHsl(y.map(normalize))
    const start = h1 ?? h2 ?? 0
    const arc = turn((h2 ?? start) - start)
    const hue = start + amount * (arc > 0.5 ? arc - 1 : arc)
    return hslRgb(hue, mix(s1, s2), mix(l1, l2)).map(v => decodeSrgb(v * span + low))
}

export function hexRgb(components) {
    return components.slice(0, 3).map(decodeSrgb)
}
