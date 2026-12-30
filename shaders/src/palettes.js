/**
 * Cosine palette collection.
 * Loaded from shared JSON source (share/palettes.json).
 * https://iquilezles.org/www/articles/palettes/palettes.htm
 */

import palettesData from '../../share/palettes.json' with { type: "json" }

const TAU = Math.PI * 2

// Export raw JSON data with camelCase keys
export const PALETTES = palettesData

export default PALETTES

function formatValueSafely(value) {
  try {
    return String(value)
  } catch {
    return '[unprintable]'
  }
}

/**
 * Sample a palette at position t (0-1).
 * @param {string} name - Palette name (camelCase, e.g., "blueSkies")
 * @param {number} t - Position along palette (0-1)
 * @returns {number[]} RGB values
 */
export function samplePalette(name, t) {
  if (typeof name !== 'string' || !Object.hasOwn(PALETTES, name)) {
    throw new Error(`Unknown palette ${formatValueSafely(name)}`)
  }
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new RangeError(`Palette sample position t must be a finite number, got ${formatValueSafely(t)}`)
  }
  const palette = PALETTES[name]
  if (!palette || typeof palette !== 'object' || Array.isArray(palette)) {
    throw new TypeError(`Invalid palette ${name}: expected palette object`)
  }
  const p = Object.create(null)
  for (const key of ['offset', 'amp', 'freq', 'phase']) {
    const source = Object.hasOwn(palette, key) ? palette[key] : null
    let channels = null
    if (Array.isArray(source) && source.length === 3) {
      channels = [0, 0, 0]
      for (let i = 0; i < 3; i++) {
        const value = Object.hasOwn(source, i) ? source[i] : undefined
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          channels = null
          break
        }
        channels[i] = value
      }
    }
    if (!channels) {
      throw new TypeError(`Invalid palette ${name}: expected three finite ${key} channels`)
    }
    p[key] = channels
  }
  const result = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    let angle = TAU * (p.freq[i] * t * 0.875 + 0.0625 + p.phase[i])
    if (!Number.isFinite(angle)) {
      // At overflow scale the product of two finite doubles times 7/8
      // contains only whole cycles. Keep the offset and phase separately.
      angle = TAU * (0.0625 + p.phase[i])
    }
    const sample = p.offset[i] + p.amp[i] * Math.cos(angle)
    if (!Number.isFinite(sample)) throw new RangeError(`Invalid palette ${name}: non-finite sample`)
    result[i] = sample
  }
  return result
}
