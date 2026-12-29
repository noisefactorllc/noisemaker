import assert from 'assert'
import { PALETTES, samplePalette } from '../shaders/src/palettes.js'

function arraysClose(a, b, eps = 1e-6) {
  assert.strictEqual(a.length, b.length)
  for (let i = 0; i < a.length; i++) {
    assert.ok(Math.abs(a[i] - b[i]) < eps, `index ${i}`)
  }
}

// ensure palettes are exported
assert.ok(PALETTES.grayscale)
assert.ok(PALETTES.hypercolor)

// known sample values (validated against Python)
arraysClose(samplePalette('grayscale', 0), [0.9619397662556433, 0.9619397662556433, 0.9619397662556433])
arraysClose(samplePalette('hypercolor', 0), [1.2439416985052072, 0.8790748587125117, 0.4895436930642642])
arraysClose(samplePalette('hypercolor', 0.5), [0.0577177227653477, 0.20208660251050242, 0.32675983715483087])

assert.throws(() => samplePalette('bogus', 0))

for (const key of ['toString', 'constructor', 'valueOf', '__proto__']) {
  assert.throws(
    () => samplePalette(key, 0.5),
    err => err instanceof Error && !(err instanceof TypeError) && err.message === `Unknown palette ${key}`,
    `samplePalette must reject prototype key '${key}' as unknown palette`
  )
}

for (const badT of [NaN, Infinity, -Infinity, undefined, null, '0.5']) {
  assert.throws(
    () => samplePalette('blueSkies', badT),
    RangeError,
    `samplePalette must throw RangeError for non-finite or non-numeric t (${String(badT)})`
  )
}

// Keep the original cosine expression bit-identical when it has a finite angle.
for (const [name, palette] of Object.entries(PALETTES)) {
  for (const t of [-2.3, -0.1, 0, 0.125, 0.5, 1, Math.PI, 1e6, 1e20]) {
    const legacy = [0, 1, 2].map(i =>
      palette.offset[i] + palette.amp[i] * Math.cos(Math.PI * 2 * (palette.freq[i] * t * 0.875 + 0.0625 + palette.phase[i]))
    )
    assert.deepStrictEqual(samplePalette(name, t), legacy, `${name}: ${t}`)
  }
  for (const t of [1e308, -1e308, Number.MAX_VALUE, -Number.MAX_VALUE]) {
    const rgb = samplePalette(name, t)
    assert.strictEqual(rgb.length, 3)
    assert.ok(rgb.every(Number.isFinite), `${name}: finite RGB for ${t}`)
  }
}

for (const name of [Symbol('palette'), Object.create(null)]) {
  assert.throws(
    () => samplePalette(name, 0.5),
    err => err.constructor === Error && /Unknown palette/.test(err.message)
  )
}
for (const t of [Symbol('position'), Object.create(null)]) {
  assert.throws(() => samplePalette('blueSkies', t), RangeError)
}

try {
  const valid = PALETTES.grayscale
  let reads = 0
  const inherited = Object.setPrototypeOf(new Array(3), [99, 0, 0])
  PALETTES.malformed = {
    ...valid,
    get offset() { return ++reads === 1 ? [0, 0, 0] : inherited },
    amp: [0, 0, 0]
  }
  assert.deepStrictEqual(samplePalette('malformed', 0.5), [0, 0, 0])
  assert.strictEqual(reads, 1)

  PALETTES.malformed = {
    offset: [0, 0, 0], amp: [1, 1, 1], freq: [1, -1, 2], phase: [0, 0.25, 0.5]
  }
  for (const t of [2 ** 1023, -(2 ** 1023)]) {
    assert.deepStrictEqual(samplePalette('malformed', t), samplePalette('malformed', 0))
  }

  const sparse = [1, 1, 1]
  delete sparse[1]
  for (const bad of [
    { ...valid, amp: [] }, { ...valid, freq: [1, NaN, 1] },
    { ...valid, offset: sparse }, { ...valid, phase: Array(3).fill(Number.MAX_VALUE) },
    Object.create(valid), {}, null
  ]) {
    PALETTES.malformed = bad
    assert.throws(() => samplePalette('malformed', 0.5), /Invalid palette malformed/)
  }
} finally {
  delete PALETTES.malformed
}

console.log('Palette tests passed')
