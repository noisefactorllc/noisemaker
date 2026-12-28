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
  const p = PALETTES[name]
  for (const key of ['offset', 'amp', 'freq', 'phase']) {
    const channels = p && Object.hasOwn(p, key) ? p[key] : null
    if (!Array.isArray(channels) || channels.length !== 3 ||
        ![0, 1, 2].every(i => Object.hasOwn(channels, i) && Number.isFinite(channels[i]))) {
      throw new TypeError(`Invalid palette ${name}: expected three finite ${key} channels`)
    }
  }
  return [0, 1, 2].map(i => {
    let angle = TAU * (p.freq[i] * t * 0.875 + 0.0625 + p.phase[i])
    if (!Number.isFinite(angle)) {
      const frequency = p.freq[i] * 0.875
      angle = TAU * (frequency * (t % (1 / frequency)) + 0.0625 + p.phase[i])
    }
    const sample = p.offset[i] + p.amp[i] * Math.cos(angle)
    if (!Number.isFinite(sample)) throw new RangeError(`Invalid palette ${name}: non-finite sample`)
    return sample
  })
}
