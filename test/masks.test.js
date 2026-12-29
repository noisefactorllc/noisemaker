import assert from 'assert'
import { ValueMask } from '../js/noisemaker/constants.js'
import { maskValues, maskShape, getAtlas, Masks } from '../js/noisemaker/masks.js'
import { loadGlyphs, loadFonts } from '../js/noisemaker/glyphs.js'
import { setSeed } from '../js/noisemaker/util.js'

// Static bitmap mask
let shape = maskShape(ValueMask.chess)
let [tensor] = maskValues(ValueMask.chess, shape)
let data = Array.from(tensor.read())
assert.deepStrictEqual(shape, [2, 2, 1])
assert.deepStrictEqual(data, [0, 1, 1, 0])

// Triangular masks
shape = maskShape(ValueMask.h_tri);
[tensor] = maskValues(ValueMask.h_tri, shape)
 data = Array.from(tensor.read())
 assert.deepStrictEqual(shape, [4, 2, 1])
 assert.deepStrictEqual(data, [0, 1, 0, 0, 1, 0, 0, 0])

shape = maskShape(ValueMask.v_tri);
[tensor] = maskValues(ValueMask.v_tri, shape)
 data = Array.from(tensor.read())
 assert.deepStrictEqual(shape, [2, 4, 1])
 assert.deepStrictEqual(data, [1, 0, 0, 0, 0, 0, 1, 0])

// Color masks
const colorMaskTests = [
  [ValueMask.rgb, [4, 4, 3], [1, 0, 0], [0, 0, 0]],
  [ValueMask.rbggbr, [6, 6, 3], [1, 0, 0], [1, 0, 0]],
  [ValueMask.rgbgr, [7, 7, 3], [1, 0, 0], [1, 0, 0]],
  [ValueMask.roygbiv, [8, 8, 3], [1, 0, 0.5], [0, 0, 0]],
  [ValueMask.rggb, [2, 2, 3], [1, 0, 0], [0, 0, 1]],
  [ValueMask.rainbow, [7, 7, 3], [1, 0, 0.5], [0.75, 0, 0.75]],
  [ValueMask.ace, [4, 4, 3], [0, 0, 0], [0.625, 0, 0.625]],
  [ValueMask.nb, [4, 4, 3], [1, 1, 0], [0, 0, 0]],
  [ValueMask.trans, [6, 6, 3], [0, 1, 1], [0, 0, 0]],
]
for (const [mask, expectedShape, firstPixel, lastPixel] of colorMaskTests) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, expectedShape)
  assert.strictEqual(data.length, expectedShape[0] * expectedShape[1] * expectedShape[2])
  assert.deepStrictEqual(data.slice(0, 3), firstPixel)
  assert.deepStrictEqual(data.slice(-3), lastPixel)
}

// Alphanum masks
shape = maskShape(ValueMask.alphanum_0);
[tensor] = maskValues(ValueMask.alphanum_0, shape)
data = Array.from(tensor.read())
assert.deepStrictEqual(shape, [6, 6, 1])
assert.deepStrictEqual(data, [
  0, 0, 0, 0, 0, 0,
  0, 1, 1, 1, 0, 0,
  1, 0, 0, 1, 1, 0,
  1, 0, 1, 0, 1, 0,
  1, 1, 0, 0, 1, 0,
  0, 1, 1, 1, 0, 0,
])

shape = maskShape(ValueMask.alphanum_1);
[tensor] = maskValues(ValueMask.alphanum_1, shape)
data = Array.from(tensor.read())
assert.deepStrictEqual(shape, [6, 6, 1])
assert.deepStrictEqual(data, [
  0, 0, 0, 0, 0, 0,
  0, 0, 1, 0, 0, 0,
  0, 1, 1, 0, 0, 0,
  0, 0, 1, 0, 0, 0,
  0, 0, 1, 0, 0, 0,
  0, 1, 1, 1, 0, 0,
])

shape = maskShape(ValueMask.alphanum_2);
[tensor] = maskValues(ValueMask.alphanum_2, shape)
data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, [6, 6, 1])
  assert.deepStrictEqual(data, [
    0, 0, 0, 0, 0, 0,
    0, 1, 1, 1, 0, 0,
    0, 0, 0, 0, 1, 0,
    0, 1, 1, 1, 0, 0,
    1, 0, 0, 0, 0, 0,
    1, 1, 1, 1, 1, 0,
  ])

for (const mask of [
  ValueMask.alphanum_3,
  ValueMask.alphanum_4,
  ValueMask.alphanum_5,
  ValueMask.alphanum_6,
  ValueMask.alphanum_7,
  ValueMask.alphanum_8,
  ValueMask.alphanum_9,
]) {
  shape = maskShape(mask)
  assert.deepStrictEqual(shape, [6, 6, 1])
}

// Tromino masks
const trominoMasks = [
  [ValueMask.tromino_i, [
    [1, 0, 0, 0],
    [1, 0, 0, 0],
    [1, 0, 0, 0],
    [1, 0, 0, 0],
  ]],
  [ValueMask.tromino_l, [
    [0, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 1, 0, 0],
    [0, 1, 1, 0],
  ]],
  [ValueMask.tromino_o, [
    [0, 0, 0, 0],
    [0, 1, 1, 0],
    [0, 1, 1, 0],
    [0, 0, 0, 0],
  ]],
  [ValueMask.tromino_s, [
    [0, 0, 0, 0],
    [0, 1, 1, 0],
    [1, 1, 0, 0],
    [0, 0, 0, 0],
  ]],
]
for (const [mask, expected] of trominoMasks) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, [4, 4, 1])
  assert.deepStrictEqual(data, expected.flat())
}

// Bank OCR masks
const bankOcrMasks = [
  [ValueMask.bank_ocr_0, [
    [0, 1, 1, 1, 1, 0, 0],
    [1, 0, 0, 0, 0, 1, 0],
    [1, 0, 0, 0, 0, 1, 0],
    [1, 0, 0, 0, 0, 1, 0],
    [1, 0, 0, 0, 0, 1, 0],
    [1, 0, 0, 0, 0, 1, 0],
    [0, 1, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0],
  ]],
  [ValueMask.bank_ocr_1, [
    [0, 0, 1, 1, 0, 0, 0],
    [0, 0, 0, 1, 0, 0, 0],
    [0, 0, 0, 1, 0, 0, 0],
    [0, 0, 0, 1, 0, 0, 0],
    [0, 0, 1, 1, 1, 0, 0],
    [0, 0, 1, 1, 1, 0, 0],
    [0, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0],
  ]],
  [ValueMask.bank_ocr_2, [
    [0, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 1, 0, 0],
    [0, 0, 0, 0, 1, 0, 0],
    [0, 0, 1, 1, 1, 0, 0],
    [0, 0, 1, 0, 0, 0, 0],
    [0, 0, 1, 0, 0, 0, 0],
    [0, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0],
  ]],
]

for (const [mask, expected] of bankOcrMasks) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, [8, 7, 1])
  assert.deepStrictEqual(data, expected.flat())
}

// Truchet curve and tile masks
shape = maskShape(ValueMask.truchet_curves_00);
[tensor] = maskValues(ValueMask.truchet_curves_00, shape)
data = Array.from(tensor.read())
assert.deepStrictEqual(shape, [6, 6, 1])
assert.deepStrictEqual(data, [
  0, 0, 0, 1, 0, 0,
  0, 0, 0, 1, 0, 0,
  0, 0, 0, 0, 1, 1,
  1, 1, 0, 0, 0, 0,
  0, 0, 1, 0, 0, 0,
  0, 0, 1, 0, 0, 0,
])

shape = maskShape(ValueMask.truchet_tile_00);
[tensor] = maskValues(ValueMask.truchet_tile_00, shape)
data = Array.from(tensor.read())
assert.deepStrictEqual(shape, [6, 6, 1])
assert.deepStrictEqual(data, [
  0, 0, 0, 0, 0, 1,
  0, 0, 0, 0, 1, 1,
  0, 0, 0, 1, 1, 1,
  0, 0, 1, 1, 1, 1,
  0, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1,
])

// Halftone masks
const halftoneMasks = [
  [ValueMask.halftone_0, [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]],
  [ValueMask.halftone_1, [
    [0, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]],
  [ValueMask.halftone_2, [
    [0, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 1],
  ]],
  [ValueMask.halftone_3, [
    [0, 0, 0, 0],
    [0, 1, 0, 1],
    [0, 0, 0, 0],
    [0, 1, 0, 1],
  ]],
  [ValueMask.halftone_4, [
    [1, 0, 1, 0],
    [0, 1, 0, 1],
    [1, 0, 1, 0],
    [0, 1, 0, 1],
  ]],
  [ValueMask.halftone_5, [
    [0, 1, 0, 1],
    [1, 0, 1, 0],
    [0, 1, 0, 1],
    [1, 0, 1, 0],
  ]],
  [ValueMask.halftone_6, [
    [1, 1, 1, 1],
    [1, 0, 1, 0],
    [1, 1, 1, 1],
    [1, 0, 1, 0],
  ]],
  [ValueMask.halftone_7, [
    [1, 1, 1, 1],
    [1, 0, 1, 1],
    [1, 1, 1, 1],
    [1, 1, 1, 0],
  ]],
  [ValueMask.halftone_8, [
    [1, 1, 1, 1],
    [1, 0, 1, 1],
    [1, 1, 1, 1],
    [1, 1, 1, 1],
  ]],
  [ValueMask.halftone_9, [
    [1, 1, 1, 1],
    [1, 1, 1, 1],
    [1, 1, 1, 1],
    [1, 1, 1, 1],
  ]],
]
for (const [mask, expected] of halftoneMasks) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, [4, 4, 1])
  assert.deepStrictEqual(data, expected.flat())
}

// LCD masks
const lcdMasks = [
  [ValueMask.lcd_0, [
    [0, 1, 1, 0, 0],
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0],
    [0, 0, 0, 0, 0],
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_1, [
    [0, 0, 0, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_2, [
    [0, 1, 1, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [1, 0, 0, 0, 0],
    [1, 0, 0, 0, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_3, [
    [0, 1, 1, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_4, [
    [0, 0, 0, 0, 0],
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_5, [
    [0, 1, 1, 0, 0],
    [1, 0, 0, 0, 0],
    [1, 0, 0, 0, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_6, [
    [0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0],
    [1, 0, 0, 0, 0],
    [0, 1, 1, 0, 0],
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_7, [
    [0, 1, 1, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_8, [
    [0, 1, 1, 0, 0],
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
  [ValueMask.lcd_9, [
    [0, 1, 1, 0, 0],
    [1, 0, 0, 1, 0],
    [1, 0, 0, 1, 0],
    [0, 1, 1, 0, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ]],
]
for (const [mask, expected] of lcdMasks) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, [8, 5, 1])
  assert.deepStrictEqual(data, expected.flat())
}

// Fat LCD masks
const fatLcdMasks = [
  [ValueMask.fat_lcd_0, [
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 1, 1, 0],
    [1, 0, 0, 0, 0, 0, 1, 0, 1, 0],
    [1, 0, 0, 0, 0, 1, 0, 0, 1, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    [1, 0, 1, 0, 0, 0, 0, 0, 1, 0],
    [1, 1, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ]],
  [ValueMask.fat_lcd_1, [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 1, 1, 0, 0, 0, 0, 0],
    [0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
    [0, 1, 0, 0, 1, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ]],
  [ValueMask.fat_lcd_2, [
    [0, 1, 1, 1, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 1, 0, 0],
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ]],
  [ValueMask.fat_lcd_3, [
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    [0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ]],
  [ValueMask.fat_lcd_4, [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    [0, 0, 1, 0, 0, 0, 0, 0, 1, 0],
    [0, 1, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ]],
  [ValueMask.fat_lcd_5, [
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 1, 1, 1, 0, 1, 1, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 1, 0, 0],
    [0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    [0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    [0, 1, 1, 1, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ]],
]
for (const [mask, expected] of fatLcdMasks) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, [10, 10, 1])
  assert.deepStrictEqual(data, expected.flat())
}

// McPaint masks
shape = maskShape(ValueMask.mcpaint_00);
[tensor] = maskValues(ValueMask.mcpaint_00, shape)
data = Array.from(tensor.read())
assert.deepStrictEqual(shape, [8, 8, 1])
assert.deepStrictEqual(data.slice(0, 8), Array(8).fill(0))
assert.deepStrictEqual(data.slice(-8), Array(8).fill(0))

// Emoji masks
for (const mask of [
  ValueMask.emoji_00,
  ValueMask.emoji_01,
  ValueMask.emoji_02,
  ValueMask.emoji_03,
  ValueMask.emoji_04,
  ValueMask.emoji_05,
]) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  assert.deepStrictEqual(shape, [13, 13, 1])
  assert.strictEqual(tensor.read().length, 13 * 13)
}

// Convolution kernels
const conv2dMasks = [
  [ValueMask.conv2d_blur, [
    [1, 4, 6, 4, 1],
    [4, 16, 24, 16, 4],
    [6, 24, 36, 24, 6],
    [4, 16, 24, 16, 4],
    [1, 4, 6, 4, 1],
  ]],
  [ValueMask.conv2d_deriv_x, [
    [0, 0, 0],
    [0, 1, -1],
    [0, 0, 0],
  ]],
  [ValueMask.conv2d_deriv_y, [
    [0, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
  ]],
  [ValueMask.conv2d_edges, [
    [1, 2, 1],
    [2, -12, 2],
    [1, 2, 1],
  ]],
  [ValueMask.conv2d_sharpen, [
    [0, -1, 0],
    [-1, 5, -1],
    [0, -1, 0],
  ]],
]
for (const [mask, expected] of conv2dMasks) {
  shape = maskShape(mask);
  [tensor] = maskValues(mask, shape)
  data = Array.from(tensor.read())
  assert.deepStrictEqual(shape, [expected.length, expected[0].length, 1])
  assert.deepStrictEqual(data, expected.flat())
}

// Procedural mask
const procShape = [4, 4, 1];
[tensor] = maskValues(ValueMask.truchet_lines, procShape)
const vals = Array.from(tensor.read())
assert.strictEqual(vals.length, 16)
assert(vals.some(v => v === 1))
assert(vals.some(v => v === 0))

// Sparse masks deterministic with seed
let sparseShape = maskShape(ValueMask.sparse)
assert.deepStrictEqual(sparseShape, [10, 10, 1])
setSeed(123)
let [t1] = maskValues(ValueMask.sparse, sparseShape)
const d1 = Array.from(t1.read())
setSeed(123)
let [t2] = maskValues(ValueMask.sparse, sparseShape)
const d2 = Array.from(t2.read())
assert.deepStrictEqual(d1, d2)

let sparserShape = maskShape(ValueMask.sparser)
assert.deepStrictEqual(sparserShape, [10, 10, 1])
setSeed(321);
[t1] = maskValues(ValueMask.sparser, sparserShape)
const d3 = Array.from(t1.read())
setSeed(321);
[t2] = maskValues(ValueMask.sparser, sparserShape)
const d4 = Array.from(t2.read())
assert.deepStrictEqual(d3, d4)

let sparsestShape = maskShape(ValueMask.sparsest)
assert.deepStrictEqual(sparsestShape, [10, 10, 1])
setSeed(213);
[t1] = maskValues(ValueMask.sparsest, sparsestShape)
const d5 = Array.from(t1.read())
setSeed(213);
[t2] = maskValues(ValueMask.sparsest, sparsestShape)
const d6 = Array.from(t2.read())
assert.deepStrictEqual(d5, d6)

// Additional procedural masks deterministic with seed
const matrixShape = maskShape(ValueMask.matrix)
assert.deepStrictEqual(matrixShape, [6, 4, 1])
setSeed(42);
[t1] = maskValues(ValueMask.matrix, matrixShape)
const m1 = Array.from(t1.read())
setSeed(42);
[t2] = maskValues(ValueMask.matrix, matrixShape)
const m2 = Array.from(t2.read())
assert.deepStrictEqual(m1, m2)

setSeed(101)
const lettersShape1 = maskShape(ValueMask.letters)
setSeed(101)
const lettersShape2 = maskShape(ValueMask.letters)
assert.deepStrictEqual(lettersShape1, lettersShape2)
setSeed(101);
[t1] = maskValues(ValueMask.letters, lettersShape1)
const l1 = Array.from(t1.read())
setSeed(101);
[t2] = maskValues(ValueMask.letters, lettersShape1)
const l2 = Array.from(t2.read())
assert.deepStrictEqual(l1, l2)

const ichingShape = maskShape(ValueMask.iching)
assert.deepStrictEqual(ichingShape, [14, 8, 1])
setSeed(202);
[t1] = maskValues(ValueMask.iching, ichingShape)
const i1 = Array.from(t1.read())
setSeed(202);
[t2] = maskValues(ValueMask.iching, ichingShape)
const i2 = Array.from(t2.read())
assert.deepStrictEqual(i1, i2)

setSeed(303)
const ideogramShape1 = maskShape(ValueMask.ideogram)
setSeed(303)
const ideogramShape2 = maskShape(ValueMask.ideogram)
assert.deepStrictEqual(ideogramShape1, ideogramShape2)
setSeed(303);
[t1] = maskValues(ValueMask.ideogram, ideogramShape1)
const id1 = Array.from(t1.read())
setSeed(303);
[t2] = maskValues(ValueMask.ideogram, ideogramShape1)
const id2 = Array.from(t2.read())
assert.deepStrictEqual(id1, id2)

setSeed(404)
const scriptShape1 = maskShape(ValueMask.script)
setSeed(404)
const scriptShape2 = maskShape(ValueMask.script)
assert.deepStrictEqual(scriptShape1, scriptShape2)
setSeed(404);
[t1] = maskValues(ValueMask.script, scriptShape1)
const s1 = Array.from(t1.read())
setSeed(404);
[t2] = maskValues(ValueMask.script, scriptShape1)
const s2 = Array.from(t2.read())
assert.deepStrictEqual(s1, s2)

const trominoShape = maskShape(ValueMask.tromino)
assert.deepStrictEqual(trominoShape, [4, 4, 1])
setSeed(505);
[t1] = maskValues(ValueMask.tromino, trominoShape)
const tr1 = Array.from(t1.read())
setSeed(505);
[t2] = maskValues(ValueMask.tromino, trominoShape)
const tr2 = Array.from(t2.read())
assert.deepStrictEqual(tr1, tr2)

// Invader-style masks
setSeed(999)
const invShape1 = maskShape(ValueMask.invaders)
setSeed(999)
const invShape2 = maskShape(ValueMask.invaders)
assert.deepStrictEqual(invShape1, invShape2)
assert(invShape1[0] >= 5 && invShape1[0] <= 7)
assert(invShape1[1] >= 6 && invShape1[1] <= 12)

const invLargeShape = maskShape(ValueMask.invaders_large)
assert.deepStrictEqual(invLargeShape, [18, 18, 1])
setSeed(555);
[t1] = maskValues(ValueMask.invaders_large, invLargeShape)
const il1 = Array.from(t1.read())
setSeed(555);
[t2] = maskValues(ValueMask.invaders_large, invLargeShape)
const il2 = Array.from(t2.read())
assert.deepStrictEqual(il1, il2)

const invSquareShape = maskShape(ValueMask.invaders_square)
assert.deepStrictEqual(invSquareShape, [6, 6, 1])
setSeed(777);
[t1] = maskValues(ValueMask.invaders_square, invSquareShape)
const is1 = Array.from(t1.read())
setSeed(777);
[t2] = maskValues(ValueMask.invaders_square, invSquareShape)
const is2 = Array.from(t2.read())
assert.deepStrictEqual(is1, is2)

const whiteBearShape = maskShape(ValueMask.white_bear)
assert.deepStrictEqual(whiteBearShape, [4, 4, 1])
setSeed(888);
[t1] = maskValues(ValueMask.white_bear, whiteBearShape)
const wb1 = Array.from(t1.read())
setSeed(888);
[t2] = maskValues(ValueMask.white_bear, whiteBearShape)
const wb2 = Array.from(t2.read())
assert.deepStrictEqual(wb1, wb2)

// Bar code masks produce vertical bars
const barShape = [20, 30, 1]
setSeed(111);
[t1] = maskValues(ValueMask.bar_code, barShape)
const barData = Array.from(t1.read())
// Ensure each column is internally consistent, forming vertical bars
for (let x = 0; x < barShape[1]; x++) {
  const col = barData[x]
  for (let y = 1; y < barShape[0]; y++) {
    assert.strictEqual(barData[y * barShape[1] + x], col)
  }
}
// Verify that at least two unique bar values exist so the mask isn't solid
const barSet = new Set(barData.slice(0, barShape[1]))
assert.ok(barSet.size > 1, 'bar_code should produce multiple bar values')

setSeed(111);
[t1] = maskValues(ValueMask.bar_code_short, barShape)
const barShort = Array.from(t1.read())
// Columns should be vertically consistent like standard bar code
for (let x = 0; x < barShape[1]; x++) {
  const col = barShort[x]
  for (let y = 1; y < barShape[0]; y++) {
    assert.strictEqual(barShort[y * barShape[1] + x], col)
  }
}
// Ensure there is variation across columns
const barShortSet = new Set(barShort.slice(0, barShape[1]))
assert.ok(barShortSet.size > 1, 'bar_code_short should produce multiple bar values')

// Fake QR code follows the Python reference (masks.fake_qr): a solid border and
// fixed rings, with random modules between them. test/parity compares every
// pixel with Python.
const fakeQr = Masks[ValueMask.fake_qr]
const qrShape = [33, 33, 1]
const qrPix = (x, y) => fakeQr({ x, y, shape: qrShape, uvNoise: [[0]], uvX: 0, uvY: 0 })
for (let i = 0; i < 33; i++) {
  for (const [x, y] of [[i, 0], [0, i], [i, 32], [32, i]]) assert.strictEqual(qrPix(x, y), 1)
}
assert.strictEqual(qrPix(25, 25), 0)
for (let i = 23; i < 28; i++) {
  assert.strictEqual(qrPix(27, i), 0)
  assert.strictEqual(qrPix(i, 27), 0)
}

// Dropout mask drops ~75% of pixels (matches Python reference RNG sequence)
const dropShape = [40, 40, 1]
setSeed(333);
[t1] = maskValues(ValueMask.dropout, dropShape)
const dropData = Array.from(t1.read())
const zeroCount = dropData.filter((v) => v === 0).length
const dropRatio = zeroCount / dropData.length
assert(dropRatio > 0.7 && dropRatio < 0.8)

// Procedural atlas masks respect shapes
const atlasMasks = [
  [ValueMask.alphanum_binary, [6, 6, 1]],
  [ValueMask.halftone, [4, 4, 1]],
  [ValueMask.lcd, [8, 5, 1]],
  [ValueMask.fat_lcd, [10, 10, 1]],
  [ValueMask.bank_ocr, [8, 7, 1]],
  [ValueMask.mcpaint, [8, 8, 1]],
  [ValueMask.emoji, [13, 13, 1]],
]
for (const [mask, expected] of atlasMasks) {
  const shape = maskShape(mask)
  assert.deepStrictEqual(shape, expected)
  const atlas = getAtlas(mask)
  assert.ok(atlas && atlas.length > 0)
  for (const glyph of atlas) {
    assert.strictEqual(glyph.length, expected[0])
    assert.strictEqual(glyph[0].length, expected[1])
  }
  const [tensor] = maskValues(mask, shape, { atlas })
  const data = Array.from(tensor.read())
  assert.strictEqual(data.length, expected[0] * expected[1])
}

// Arecibo masks wrap indices and stay finite
const areciboMasks = [
  [ValueMask.arecibo_dna, maskShape(ValueMask.arecibo_dna)],
  [ValueMask.arecibo, maskShape(ValueMask.arecibo)],
]
for (const [mask, shape] of areciboMasks) {
  const [tensor] = maskValues(mask, shape)
  const data = Array.from(tensor.read())
  assert.strictEqual(data.length, shape[0] * shape[1] * shape[2])
  assert.ok(
    data.every((v) => Number.isFinite(v) && v >= 0 && v <= 1),
    `mask ${mask} should only emit finite [0, 1] values`,
  )
}

// Font loading cache
const fonts1 = loadFonts()
const fonts2 = loadFonts()
assert.strictEqual(fonts1, fonts2)

// Glyph atlas caching
const atlas1 = loadGlyphs([2, 2, 1])
const atlas2 = loadGlyphs([2, 2, 1])
assert.strictEqual(atlas1, atlas2)

const invalidGlyphShapes = [
  null, Symbol('shape'), Object.create(null), [], [2], Array(2),
  [Symbol('height'), 8], [2, NaN, 1], [Infinity, 2, 1], [2, -1, 1], [2, 0, 1],
  ['2', 2, 1],
]
const inheritedWidth = [2, 2, 1]
delete inheritedWidth[1]
Object.setPrototypeOf(inheritedWidth, [2, 2, 1])
assert.throws(() => loadGlyphs(inheritedWidth), /Glyph shape/)
for (const shape of invalidGlyphShapes) {
  assert.throws(() => loadGlyphs(shape), /Glyph shape/)
}
assert.strictEqual(loadGlyphs([2, 2, 1]), atlas1)

// Own-property validation in maskShape and null options in maskValues
for (const badMask of ['toString', 'constructor', 999999, Object.create(null), Symbol('m')]) {
  assert.throws(
    () => maskShape(badMask),
    (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown mask/.test(err.message),
  )
}
const [mvNullOpts] = maskValues(ValueMask.chess, null, null)
assert.deepStrictEqual(mvNullOpts.shape, [2, 2, 1])

// maskValues does not mutate caller glyphShape and guards non-finite uvNoise samples
const callerShape = [4, 4, 3]
const [chessOut] = maskValues(ValueMask.chess, callerShape)
assert.deepStrictEqual(callerShape, [4, 4, 3])
assert.deepStrictEqual(chessOut.shape, [4, 4, 1])

const inheritedNoise = Object.setPrototypeOf(Array(1), Object.assign(Object.create(Array.prototype), { 0: [0.5] }))
for (const uvNoise of [Array(1), inheritedNoise]) {
  assert.throws(
    () => maskValues(ValueMask.halftone, [4, 4, 1], { uvNoise }),
    err => err instanceof RangeError && /uvNoise override/.test(err.message),
  )
}
const [typedNoise] = maskValues(ValueMask.halftone, [4, 4, 1], { uvNoise: [Float32Array.of(0.5)] })
assert.ok(Array.from(typedNoise.read()).every(Number.isFinite))

const [halftoneNan] = maskValues(ValueMask.halftone, [4, 4, 1], { uvNoise: [[Number.NaN]] })
assert.ok(Array.from(halftoneNan.read()).every((v) => Number.isFinite(v)))

const syntheticAtlas = [
  Array.from({ length: 15 }, () => Array(15).fill(0)),
  Array.from({ length: 15 }, () => Array(15).fill(1)),
]
const [ttNan] = maskValues(ValueMask.truetype, [15, 15, 1], {
  atlas: syntheticAtlas,
  uvNoise: [[Number.NaN]],
})
assert.ok(Array.from(ttNan.read()).every((v) => Number.isFinite(v)))

console.log('masks ok')
