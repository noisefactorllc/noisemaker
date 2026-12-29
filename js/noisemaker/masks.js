import masksData from '../../share/masks.json' with { type: "json" }
import { ValueMask, isValueMaskProcedural } from './constants.js'
import { Tensor } from './tensor.js'
import { loadGlyphs } from './glyphs.js'
import { simplex } from './simplex.js'
import { random, randomInt } from './util.js'

// Float32 sum and floored modulo, as the Python reference computes it with a
// float32 noise value. Noise values can be slightly negative.
function uvRandom(uvNoise, uvX, uvY) {
  const sum = Math.fround(Math.fround(uvNoise[uvY][uvX]) + Math.fround(random()))
  const mod = sum % 1
  return mod < 0 ? Math.fround(mod + 1) : mod
}

function _invaders({ x, y, row, shape, uvNoise, uvX, uvY }) {
  const height = shape[0]
  const width = shape[1]
  if (y % height === 0 || x % width === 0) {
    return 0
  }
  if (x % width > width / 2) {
    return row[x - Math.floor(((x % width) - width / 2) * 2)]
  }
  return uvRandom(uvNoise, uvX, uvY) < 0.5 ? 1 : 0
}

function whiteBear(opts) {
  return _invaders(opts)
}

function matrix({ x, y, shape, uvNoise, uvX, uvY }) {
  const height = shape[0]
  const width = shape[1]
  if (y % height === 0 || x % width === 0) return 0
  return uvRandom(uvNoise, uvX, uvY) < 0.5 ? 1 : 0
}

function letters({ x, y, shape, uvNoise, uvX, uvY }) {
  const height = shape[0]
  const width = shape[1]
  const xMod = x % width
  const yMod = y % height
  if (xMod === 0 || yMod === 0) return 0
  if (width - xMod === 1 || height - yMod === 1) return 0
  if (xMod % 2 === 0 && yMod % 2 === 0) return 0
  if (x % 2 === 0 || y % 2 === 0) {
    return uvRandom(uvNoise, uvX, uvY) > 0.25 ? 1 : 0
  }
  return uvRandom(uvNoise, uvX, uvY) > 0.75 ? 1 : 0
}

function iching({ x, y, row, shape, uvNoise, uvX, uvY }) {
  const height = shape[0]
  const width = shape[1]
  const xMod = x % width
  const yMod = y % height
  if (xMod === 0 || yMod === 0) return 0
  if (width - xMod === 1 || height - yMod === 1) return 0
  if (y % 2 === 0) return 0
  if (x % 2 === 1 && xMod !== 3 && xMod !== 4) return 1
  if (x % 2 === 0) return row[x - 1]
  return uvRandom(uvNoise, uvX, uvY) < 0.5 ? 1 : 0
}

function ideogram({ x, y, shape, uvNoise, uvX, uvY }) {
  const height = shape[0]
  const width = shape[1]
  const xMod = x % width
  const yMod = y % height
  if (xMod === 0 || yMod === 0) return 0
  if (width - xMod === 1 || height - yMod === 1) return 0
  if (xMod % 2 === 1 && yMod % 2 === 1) return 0
  return uvRandom(uvNoise, uvX, uvY) > 0.5 ? 1 : 0
}

function script({ x, y, row, shape, uvNoise, uvX, uvY }) {
  const height = shape[0]
  const width = shape[1]
  const xStep = x % width
  const yStep = y % height
  if (x > 0 && (x + y) % 2 === 1) return row[x - 1]
  if (yStep === 0) return 0
  if ([1, 3, 6].includes(yStep)) return uvRandom(uvNoise, uvX, uvY) > 0.25 ? 1 : 0
  if ([2, 4, 5].includes(yStep)) return uvRandom(uvNoise, uvX, uvY) > 0.9 ? 1 : 0
  if (xStep === 0) return 0
  if (width - xStep === 0 || height - yStep === 0) return 0
  if (xStep % 2 === 0 && yStep % 2 === 0) return 0
  if (yStep === height - 1) return 0
  return uvRandom(uvNoise, uvX, uvY) > 0.5 ? 1 : 0
}

function tromino({ x, y, shape, uvNoise, uvX, uvY, uvShape, atlas }) {
  if (!atlas || atlas.length === 0) return 0
  let texX = x % shape[1]
  let texY = y % shape[0]
  const uvValue = uvNoise[uvY][uvX] * (atlas.length - 1)
  const uvFloor = Math.floor(uvValue)
  const uvFract = uvValue - uvFloor
  // The reference wraps these offsets by uv_shape, not by the noise array.
  const [uvHeight, uvWidth] = uvShape
  const float2 = uvNoise[(uvY + Math.floor(shape[0] * 0.5)) % uvHeight][uvX]
  const float3 = uvNoise[uvY][(uvX + Math.floor(shape[1] * 0.5)) % uvWidth]
  if (uvFract < 0.5) {
    const _x = texX
    texX = texY
    texY = _x
  }
  if (float2 < 0.5) {
    texX = shape[1] - texX - 1
  }
  if (float3 < 0.5) {
    texY = shape[0] - texY - 1
  }
  // The reference reads the tile as atlas[uv_floor][tex_x][tex_y].
  const tile = atlas[uvFloor]
  if (!tile) return 0
  return tile[texX][texY]
}

function barCode({ uvNoise, uvX }) {
  // uvNoise values are already in the [0, 1] range. The previous
  // implementation mistakenly shifted the value into the [0.5, 1]
  // interval by adding 1 and dividing by 2, which meant the
  // comparison against 0.5 always evaluated to true. As a result the
  // bar code mask produced a solid field of 1s rather than alternating
  // bars. The Python reference simply compares the noise value
  // directly to 0.5, so do the same here to restore proper masking
  // behaviour.
  return uvNoise[0][uvX] < 0.5 ? 1 : 0
}

function barCodeShort({ uvNoise, uvX }) {
  // `bar_code_short` is the same as `bar_code` but with a smaller
  // atlas; replicate the corrected logic.
  return uvNoise[0][uvX] < 0.5 ? 1 : 0
}

function fakeQr({ x, y, shape, uvNoise, uvX, uvY }) {
  // Port of the Python reference, which wraps both coordinates by the width.
  x = x % shape[1]
  y = y % shape[1]
  const [h, w] = shape
  const inRange = (v, lo, hi) => v >= lo && v < hi
  if (
    x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
    ((y === 8 || y === h - 9) && x < 9) ||
    (y === 8 && x > w - 10) ||
    ((x === 8 || x === w - 9) && y < 9) ||
    (x === 8 && y > h - 10) ||
    ((y === 2 || y === 6) && (inRange(x, 2, 7) || inRange(x, w - 7, w - 2))) ||
    ((y === w - 3 || y === w - 7) && inRange(x, 2, 7)) ||
    ((x === 2 || x === 6) && (inRange(y, 2, 7) || inRange(y, h - 7, h - 2))) ||
    ((x === h - 3 || x === h - 7) && inRange(y, 2, 7)) ||
    ((x === h - 7 || x === h - 9) && inRange(y, h - 9, h - 6)) ||
    ((y === w - 7 || y === w - 9) && inRange(x, w - 9, w - 6))
  ) {
    return 1
  }
  if (
    (x === w - 8 && y === h - 8) ||
    ((x === h - 6 || x === h - 10) && inRange(y, h - 10, h - 5)) ||
    ((y === w - 6 || y === w - 10) && inRange(x, w - 10, w - 5))
  ) {
    return 0
  }
  if ((x > 8 && x < w - 8) || (y > 8 && y < h - 8) || (x >= w - 8 && y >= h - 8)) {
    return uvRandom(uvNoise, uvX, uvY) < 0.5 ? 1 : 0
  }
  return 0
}

function dropout({ uvNoise, uvX, uvY }) {
  return uvRandom(uvNoise, uvX, uvY) < 0.25 ? 1 : 0
}

const ARECIBO_DNA_TEMPLATE = [
  [0, 1, 0, 0, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 0, 0, 1, 0],
  [0, 0, 1, 0, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 0, 1, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 1, 0, 0, 0],
  [0, 0, 0, 0, 1, 1, 0, 0, -1, 0, 0, 0, 1, 1, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 1, 1, 0, 0, 0, -1, 0, 0, 1, 1, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 1, 0, 0, 0],
  [0, 0, 1, 0, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 0, 1, 0, 0],
  [0, 1, 0, 0, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 0, 0, 1, 0],
]

function wrapIndex(value, size) {
  const truncated = Math.trunc(value)
  const result = truncated % size
  return result < 0 ? result + size : result
}

function areciboNum({ x, y, shape, uvNoise, uvX, uvY }) {
  const texX = x % shape[1]
  const texY = y % shape[0]
  if (texY === 0 || texY === shape[0] - 1 || texX === 0) return 0
  if (texY === shape[0] - 2) return texX === 1 ? 1 : 0
  return uvRandom(uvNoise, uvX, uvY) < 0.5 ? 1 : 0
}

function areciboNucleotide({ x, y, shape, uvNoise, uvX, uvY }) {
  const texX = x % shape[1]
  const texY = y % shape[0]
  if (texY === 0 || texY === shape[0] - 1 || texX === 0) return 0
  if (texY === shape[0] - 2) return 1
  if (texY < shape[0] - 3 && texX > shape[1] - 2) return 0
  return uvRandom(uvNoise, uvX, uvY) < 0.5 ? 1 : 0
}

function areciboDna({ x, y, shape, uvNoise, uvX, uvY }) {
  const texX = wrapIndex(x, shape[1])
  const texY = wrapIndex(y, shape[0])
  const value = ARECIBO_DNA_TEMPLATE[texY][texX]
  return value === -1 ? (uvRandom(uvNoise, uvX, uvY) < 0.5 ? 1 : 0) : value
}

function arecibo({ x, y, shape, uvNoise, uvX, uvY, glyphShape }) {
  const thirdHeight = glyphShape[0] / 3
  const halfWidth = glyphShape[1] / 2
  const dnaHalfWidth = maskShape(ValueMask.arecibo_dna)[1] * 0.5

  if (x > halfWidth - dnaHalfWidth && x < halfWidth + dnaHalfWidth) {
    const dnaX = Math.trunc(x - halfWidth - dnaHalfWidth)
    return areciboDna({
      x: dnaX,
      y,
      shape: maskShape(ValueMask.arecibo_dna),
      uvNoise,
      uvX,
      uvY,
    })
  }

  if (x > halfWidth - (dnaHalfWidth + 2) && x < halfWidth + dnaHalfWidth + 1) {
    return 0
  }

  if (y < thirdHeight) {
    return areciboNum({
      x,
      y,
      shape: maskShape(ValueMask.arecibo_num),
      uvNoise,
      uvX,
      uvY,
    })
  }

  if (y < thirdHeight * 2) {
    return areciboNucleotide({
      x,
      y,
      shape: maskShape(ValueMask.arecibo_nucleotide),
      uvNoise,
      uvX,
      uvY,
    })
  }

  return areciboNum({
    x,
    y,
    shape: maskShape(ValueMask.arecibo_bignum),
    uvNoise,
    uvX,
    uvY,
  })
}

function _glyphFromAtlasRange({ x, y, shape, uvX, uvY, uvNoise, atlas }) {
  if (!atlas || atlas.length === 0) return 0
  const sample = uvNoise[uvY][uvX]
  const safeSample = Number.isFinite(sample) ? sample : 0
  let glyphIndex = Math.floor(safeSample * atlas.length)
  glyphIndex = Math.min(Math.max(glyphIndex, 0), atlas.length - 1)
  return atlas[glyphIndex][y % shape[0]][x % shape[1]]
}

// Bitmap masks encoded as nested arrays or procedural functions

const StaticMasks = {}
for (const [name, value] of Object.entries(masksData.Masks)) {
  StaticMasks[ValueMask[name]] = value
}

export const Masks = {
  ...StaticMasks,
  // Procedural masks computed on demand
  [ValueMask.alphanum_binary]: _glyphFromAtlasRange,
  [ValueMask.alphanum_numeric]: _glyphFromAtlasRange,
  [ValueMask.alphanum_hex]: _glyphFromAtlasRange,
  [ValueMask.truetype]: ({ x, y, shape, uvX, uvY, uvNoise, atlas }) => {
    if (!atlas || !atlas.length) return 0
    const raw = uvNoise[uvY][uvX]
    const value = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0
    const glyph = atlas[Math.floor(value * (atlas.length - 1))]
    return glyph[y % shape[0]][x % shape[1]]
  },
  [ValueMask.halftone]: _glyphFromAtlasRange,
  [ValueMask.lcd]: _glyphFromAtlasRange,
  [ValueMask.lcd_binary]: _glyphFromAtlasRange,
  [ValueMask.lcd_numeric]: _glyphFromAtlasRange,
  [ValueMask.lcd_hex]: _glyphFromAtlasRange,
  [ValueMask.fat_lcd]: _glyphFromAtlasRange,
  [ValueMask.fat_lcd_binary]: _glyphFromAtlasRange,
  [ValueMask.fat_lcd_numeric]: _glyphFromAtlasRange,
  [ValueMask.fat_lcd_hex]: _glyphFromAtlasRange,
  [ValueMask.bank_ocr]: _glyphFromAtlasRange,
  [ValueMask.mcpaint]: _glyphFromAtlasRange,
  [ValueMask.emoji]: _glyphFromAtlasRange,
  [ValueMask.arecibo_num]: areciboNum,
  [ValueMask.arecibo_bignum]: areciboNum,
  [ValueMask.arecibo_nucleotide]: areciboNucleotide,
  [ValueMask.arecibo_dna]: areciboDna,
  [ValueMask.arecibo]: arecibo,
  [ValueMask.sparse]: ({ uvNoise, uvX, uvY }) => (uvRandom(uvNoise, uvX, uvY) < 0.15 ? 1 : 0),
  [ValueMask.sparser]: ({ uvNoise, uvX, uvY }) => (uvRandom(uvNoise, uvX, uvY) < 0.05 ? 1 : 0),
  [ValueMask.sparsest]: ({ uvNoise, uvX, uvY }) => (uvRandom(uvNoise, uvX, uvY) < 0.0125 ? 1 : 0),

  [ValueMask.matrix]: matrix,
  [ValueMask.letters]: letters,
  [ValueMask.iching]: iching,
  [ValueMask.ideogram]: ideogram,
  [ValueMask.script]: script,
  [ValueMask.tromino]: tromino,

  [ValueMask.truchet_lines]: _glyphFromAtlasRange,
  [ValueMask.truchet_curves]: _glyphFromAtlasRange,
  [ValueMask.truchet_tile]: _glyphFromAtlasRange,
  [ValueMask.bar_code]: barCode,
  [ValueMask.bar_code_short]: barCodeShort,
  [ValueMask.fake_qr]: fakeQr,
  [ValueMask.dropout]: dropout,
  [ValueMask.invaders]: _invaders,
  [ValueMask.invaders_large]: _invaders,
  [ValueMask.invaders_square]: _invaders,
  [ValueMask.white_bear]: whiteBear,
}

// Shapes for procedural masks
const ProceduralShapes = {
  [ValueMask.alphanum_binary]: [6, 6, 1],
  [ValueMask.alphanum_numeric]: [6, 6, 1],
  [ValueMask.alphanum_hex]: [6, 6, 1],
  [ValueMask.truetype]: [15, 15, 1],
  [ValueMask.halftone]: [4, 4, 1],
  [ValueMask.lcd]: [8, 5, 1],
  [ValueMask.lcd_binary]: [8, 5, 1],
  [ValueMask.lcd_numeric]: [8, 5, 1],
  [ValueMask.lcd_hex]: [8, 5, 1],
  [ValueMask.fat_lcd]: [10, 10, 1],
  [ValueMask.fat_lcd_binary]: [10, 10, 1],
  [ValueMask.fat_lcd_numeric]: [10, 10, 1],
  [ValueMask.fat_lcd_hex]: [10, 10, 1],
  [ValueMask.bank_ocr]: [8, 7, 1],
  [ValueMask.mcpaint]: [8, 8, 1],
  [ValueMask.emoji]: [13, 13, 1],
  [ValueMask.arecibo_num]: [6, 3, 1],
  [ValueMask.arecibo_bignum]: [6, 5, 1],
  [ValueMask.arecibo_nucleotide]: [6, 6, 1],
  [ValueMask.arecibo_dna]: [11, 17, 1],
  [ValueMask.arecibo]: () => [64, 64, 1],
  [ValueMask.sparse]: [10, 10, 1],
  [ValueMask.sparser]: [10, 10, 1],
  [ValueMask.sparsest]: [10, 10, 1],
  [ValueMask.matrix]: [6, 4, 1],
  [ValueMask.letters]: () => [randomInt(3, 4) * 2 + 1, randomInt(3, 4) * 2 + 1, 1],
  [ValueMask.iching]: [14, 8, 1],
  [ValueMask.ideogram]: () => {
    const s = randomInt(4, 6) * 2
    return [s, s, 1]
  },
  [ValueMask.script]: () => [randomInt(7, 9), randomInt(12, 24), 1],
  [ValueMask.tromino]: [4, 4, 1],
  [ValueMask.truchet_lines]: [6, 6, 1],
  [ValueMask.truchet_curves]: [6, 6, 1],
  [ValueMask.truchet_tile]: [6, 6, 1],
  [ValueMask.bar_code]: [24, 1, 1],
  [ValueMask.bar_code_short]: [10, 1, 1],
  [ValueMask.fake_qr]: () => {
    const s = randomInt(25, 50)
    return [s, s, 1]
  },
  [ValueMask.dropout]: [10, 10, 1],
  [ValueMask.invaders]: () => [randomInt(5, 7), randomInt(6, 12), 1],
  [ValueMask.invaders_large]: [18, 18, 1],
  [ValueMask.invaders_square]: [6, 6, 1],
  [ValueMask.white_bear]: [4, 4, 1],
}

export const maskAtlas = new Map()

function formatMaskId(mask) {
  if (typeof mask === 'symbol') return mask.toString()
  try {
    return String(mask)
  } catch {
    try {
      return Object.prototype.toString.call(mask)
    } catch {
      return '[unformattable mask]'
    }
  }
}

export function maskShape(mask) {
  const validKey = typeof mask === 'number' || typeof mask === 'string'
  if (validKey && Object.hasOwn(ProceduralShapes, mask)) {
    const shape = ProceduralShapes[mask]
    return typeof shape === 'function' ? shape() : [...shape]
  }
  const m = validKey && Object.hasOwn(Masks, mask) ? Masks[mask] : undefined
  if (!Array.isArray(m) || m.length === 0 || !Array.isArray(m[0])) {
    throw new Error(`Unknown mask: ${formatMaskId(mask)}`)
  }
  const height = m.length
  const width = m[0].length
  const channels = Array.isArray(m[0][0]) ? m[0][0].length : 1
  return [height, width, channels]
}

export function getAtlas(mask) {
  const validKey = (typeof mask === 'number' || typeof mask === 'string') && Object.hasOwn(Masks, mask)
  if (!validKey) return null
  if (maskAtlas.has(mask)) return maskAtlas.get(mask)
  let atlas = null
  if (mask === ValueMask.truetype) {
    atlas = loadGlyphs([15, 15, 1])
  } else if (isValueMaskProcedural(mask)) {
    const entry = Object.entries(ValueMask).find(([, v]) => v === mask)
    if (entry) {
      const name = entry[0]
      const base = name.replace(/_(binary|numeric|hex)$/, '')
      if (name.endsWith('_binary')) {
        atlas = [
          Masks[ValueMask[`${base}_0`]],
          Masks[ValueMask[`${base}_1`]],
        ].filter(Boolean)
      } else if (name.endsWith('_numeric')) {
        atlas = Array.from('0123456789')
          .map((d) => Masks[ValueMask[`${base}_${d}`]])
          .filter(Boolean)
      } else if (name.endsWith('_hex')) {
        atlas = Object.entries(ValueMask)
          .filter(([k]) => k.startsWith(`${base}_`) && /^[0-9a-f]$/.test(k.slice(base.length + 1)))
          .map(([, v]) => Masks[v])
          .filter(Boolean)
      } else {
        atlas = Object.entries(ValueMask)
          .filter(([k, v]) => k.startsWith(`${name}_`) && Masks[v] && typeof Masks[v] !== 'function')
          .map(([, v]) => Masks[v])
      }
    }
  }
  maskAtlas.set(mask, atlas)
  return atlas
}

const preloadMasks = [
  ValueMask.alphanum_binary,
  ValueMask.alphanum_numeric,
  ValueMask.alphanum_hex,
  ValueMask.truetype,
  ValueMask.halftone,
  ValueMask.lcd,
  ValueMask.lcd_binary,
  ValueMask.lcd_numeric,
  ValueMask.lcd_hex,
  ValueMask.fat_lcd,
  ValueMask.fat_lcd_binary,
  ValueMask.fat_lcd_numeric,
  ValueMask.fat_lcd_hex,
  ValueMask.bank_ocr,
  ValueMask.mcpaint,
  ValueMask.emoji,
]
preloadMasks.forEach((m) => getAtlas(m))

function formatMaskArg(value) {
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    return '[unformattable value]'
  }
}

const typedArrayToStringTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get

function ownOpt(opts, key, fallback) {
  if (!Object.hasOwn(opts, key)) return fallback
  const value = opts[key]
  return value === undefined ? fallback : value
}

export function maskValues(mask, glyphShape = null, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {}
  const atlas = ownOpt(safeOpts, 'atlas', null)
  const inverse = ownOpt(safeOpts, 'inverse', false)
  const time = ownOpt(safeOpts, 'time', 0)
  const speed = ownOpt(safeOpts, 'speed', 1)
  const uvNoiseOverride = ownOpt(safeOpts, 'uvNoise', null)
  const shape = maskShape(mask)
  if (glyphShape != null) {
    if (!Array.isArray(glyphShape) || glyphShape.length < 2) {
      throw new TypeError('glyphShape must be a [height, width, channels?] array')
    }
    const rawH = Object.hasOwn(glyphShape, 0) ? glyphShape[0] : undefined
    const rawW = Object.hasOwn(glyphShape, 1) ? glyphShape[1] : undefined
    const hasC = glyphShape.length >= 3
    const rawC = hasC && Object.hasOwn(glyphShape, 2) ? glyphShape[2] : undefined
    if (hasC && (!Number.isSafeInteger(rawC) || rawC <= 0)) {
      throw new RangeError(`Invalid glyphShape channel count: ${formatMaskArg(rawC)}`)
    }
    glyphShape = hasC ? [rawH, rawW, rawC] : [rawH, rawW]
  } else {
    glyphShape = [...shape]
  }
  if (shape.length === 3) glyphShape[2] = shape[2]

  const [h, w, c] = glyphShape
  if (!Number.isSafeInteger(h) || h <= 0 || !Number.isSafeInteger(w) || w <= 0 || !Number.isSafeInteger(c) || c <= 0) {
    throw new RangeError(`Invalid glyphShape dimensions: [${formatMaskArg(h)}, ${formatMaskArg(w)}, ${formatMaskArg(c)}]`)
  }
  const totalSize = h * w * c
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    throw new RangeError(`glyphShape total size exceeds safe integer limit: ${totalSize}`)
  }

  if (atlas != null) {
    if (!Array.isArray(atlas)) {
      throw new TypeError('maskValues atlas override must be an array of 2D glyph grids')
    }
    for (let i = 0; i < atlas.length; i++) {
      const tile = Object.hasOwn(atlas, i) ? atlas[i] : undefined
      if (!Array.isArray(tile)) {
        throw new TypeError(`maskValues atlas entry ${i} must be a 2D array`)
      }
      if (tile.length < shape[0]) {
        throw new RangeError(`maskValues atlas entry ${i} height ${tile.length} is smaller than mask height ${shape[0]}`)
      }
      for (let r = 0; r < shape[0]; r++) {
        const row = Object.hasOwn(tile, r) ? tile[r] : undefined
        if (!Array.isArray(row)) {
          throw new TypeError(`maskValues atlas entry ${i} row ${r} must be an array`)
        }
        if (row.length < shape[1]) {
          throw new RangeError(`maskValues atlas entry ${i} row ${r} width ${row.length} is smaller than mask width ${shape[1]}`)
        }
      }
    }
  }

  const atlasData = atlas ?? getAtlas(mask)

  const data = new Float32Array(totalSize)
  const fn = Masks[mask]

  const uvShape = [Math.floor(h / shape[0]) || 1, Math.floor(w / shape[1]) || 1]
  let uvNoise
  if (uvNoiseOverride != null) {
    const snapshotNoise = []
    let valid = Array.isArray(uvNoiseOverride) && uvNoiseOverride.length >= uvShape[0]
    for (let i = 0; valid && i < uvShape[0]; i++) {
      const row = Object.hasOwn(uvNoiseOverride, i) ? uvNoiseOverride[i] : null
      if (Array.isArray(row)) {
        valid = row.length >= uvShape[1]
      } else if (ArrayBuffer.isView(row)) {
        const tag = typedArrayToStringTag ? typedArrayToStringTag.call(row) : undefined
        valid =
          tag !== undefined &&
          tag !== 'BigInt64Array' &&
          tag !== 'BigUint64Array' &&
          !row.buffer?.detached &&
          row.length >= uvShape[1]
      } else {
        valid = false
      }
      if (valid) {
        snapshotNoise.push(row)
      }
    }
    if (!valid) {
      throw new RangeError(`uvNoise override must be a 2D array of at least [${uvShape[0]}, ${uvShape[1]}]`)
    }
    uvNoise = snapshotNoise
  } else {
    const noiseTensor = simplex([...uvShape, 1], {
      time,
      seed: randomInt(1, 65536),
      speed,
    })
    const noiseData = Array.from(noiseTensor.read())
    uvNoise = []
    for (let yy = 0; yy < uvShape[0]; yy++) {
      uvNoise[yy] = noiseData.slice(yy * uvShape[1], (yy + 1) * uvShape[1])
    }
  }

  for (let y = 0; y < h; y++) {
    const maskRow = []
    for (let x = 0; x < w; x++) {
      let pixel
      if (typeof fn === 'function') {
        const uvY = Math.floor((y / h) * uvShape[0])
        const uvX = Math.floor((x / w) * uvShape[1])
        pixel = fn({
          x,
          y,
          row: maskRow,
          shape,
          uvNoise,
          uvX,
          uvY,
          uvShape,
          atlas: atlasData,
          glyphShape,
        })
      } else {
        pixel = fn[y % shape[0]][x % shape[1]]
      }
      if (!Array.isArray(pixel)) pixel = [pixel]
      if (inverse) pixel = pixel.map((v) => 1 - v)
      for (let k = 0; k < c; k++) {
        data[(y * w + x) * c + k] = pixel[k % pixel.length]
      }
      // Store the full pixel so procedural masks can reference prior
      // channel values (parity with Python implementation)
      maskRow.push(pixel)
    }
  }

  return [Tensor.fromArray(null, data, glyphShape), atlasData]
}

export function squareMasks() {
  const squares = []
  for (const mask of Object.values(ValueMask)) {
    if (typeof mask !== 'number') continue
    if (typeof ProceduralShapes[mask] === 'function') continue
    const [h, w] = maskShape(mask)
    if (h === w) squares.push(mask)
  }
  return squares
}
