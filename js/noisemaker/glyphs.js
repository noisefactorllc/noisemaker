import { choice } from './util.js'

let loadedFonts = null

/**
 * Discover available fonts in the current environment. In browsers we use the
 * `document.fonts` API and fall back to a default font when unavailable.
 *
 * @returns {Array<string>} Array of loaded font family names
 */
export function loadFonts() {
  if (loadedFonts) return loadedFonts

  loadedFonts = []

  if (typeof document !== 'undefined' && document.fonts && typeof document.fonts.forEach === 'function') {
    document.fonts.forEach((f) => {
      if (f && typeof f.family === 'string' && f.family.trim().length > 0) {
        loadedFonts.push(f.family)
      }
    })
  }

  if (!loadedFonts.length) {
    loadedFonts.push('sans-serif')
  }

  return loadedFonts
}

const cache = new Map()

/**
 * Rasterise printable ASCII glyphs into monochrome textures sorted by
 * brightness. Glyph atlases are cached by shape for reuse.
 *
 * @param {number[]} shape [height, width, channels]
 * @returns {Array} atlas of glyph textures
 */
export function loadGlyphs(shape) {
  if (!Array.isArray(shape) || shape.length < 2) {
    throw new TypeError('Glyph shape must be an array with a height and width')
  }
  if (shape.length > 3) {
    throw new RangeError(`Glyph shape must have 2 or 3 dimensions, got ${shape.length}`)
  }
  const dimensions = new Array(shape.length)
  for (let index = 0; index < dimensions.length; index++) {
    const dimension = Object.hasOwn(shape, index) ? shape[index] : undefined
    if (!Number.isSafeInteger(dimension) || dimension <= 0) {
      throw new RangeError('Glyph shape dimensions must be positive integers')
    }
    dimensions[index] = dimension
  }
  if (dimensions.length === 3 && dimensions[2] > 4) {
    throw new RangeError(`Glyph shape channel count must be between 1 and 4, got ${dimensions[2]}`)
  }
  const key = dimensions.join('x')
  if (cache.has(key)) return cache.get(key)

  if (typeof document === 'undefined') {
    const empty = []
    cache.set(key, empty)
    return empty
  }

  const fonts = loadFonts()
  if (!fonts.length) {
    const empty = []
    cache.set(key, empty)
    return empty
  }

  const [h, w] = dimensions
  const glyphs = []
  const fontFamily = choice(fonts)

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  // willReadFrequently improves performance when repeatedly calling getImageData
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    throw new Error('loadGlyphs failed to acquire a 2D canvas context')
  }

  for (let i = 32; i < 127; i++) {
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#fff'
    ctx.textBaseline = 'top'
    ctx.font = `${h}px '${fontFamily}'`
    ctx.fillText(String.fromCharCode(i), 0, 0)
    const data = ctx.getImageData(0, 0, w, h).data
    const pixels = []
    let total = 0
    for (let y = 0; y < h; y++) {
      const row = []
      for (let x = 0; x < w; x++) {
        const v = data[(y * w + x) * 4] / 255
        row.push([v])
        total += v
      }
      pixels.push(row)
    }
    glyphs.push({ pixels, total })
  }

  glyphs.sort((a, b) => a.total - b.total)
  const atlas = glyphs.map((g) => g.pixels)
  cache.set(key, atlas)
  return atlas
}

