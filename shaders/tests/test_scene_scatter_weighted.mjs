import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import {
  INSTANCE_FLOATS_PER_RECORD, MAX_INSTANCES_PER_SCENE, planInstancedBatches
} from '../src/rendering/mesh-instancing.js'
import { composeTransform } from '../src/scene/math.js'
import { scatterBox } from '../src/scene/scatter.js'
import { createWeightedScatter, scatterWeighted, MAX_WEIGHT_CELLS } from '../src/scene/scatter-weighted.js'

const field = (width, values) => ({
  width, height: values.length / width, channels: 1, data: new Float32Array(values)
})
const bright = field(3, [0, 0, 0, 0, 1, 0])
const positions = rows => rows.map(row => [...row.position])
function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, actual + ' differs from ' + expected)
}

function checkFrame(row) {
  for (const key of ['position', 'normal', 'tangent', 'scale', 'rotation', 'uv']) {
    assert.ok(row[key] instanceof Float32Array && row[key].every(Number.isFinite))
  }
  close(Math.hypot(...row.normal), 1)
  close(Math.hypot(...row.tangent), 1)
  close(row.normal.reduce((a, v, i) => a + v * row.tangent[i], 0), 0)
}

function pack(instances) {
  const parent = composeTransform([8, 9, 10], [30, 60, 90], [1, -1, 1])
  const node = { id: 'weighted', getWorldMatrix: () => parent }
  return planInstancedBatches([{ node, handle: { meshId: 'box', vertexCount: 36 }, material: {}, instances }])
}

test('weighted transforms pack the final placement and seeded orientation with signed scale', () => {
  for (const [mode, source] of [
    ['mask', bright],
    ['height', field(2, [0.25, 0.75, 0, 1])],
    ['volume', { ...field(1, [1, 1]), height: 1, depth: 2 }]
  ]) {
    const options = {
      mode, source, count: 8, revision: 1, seed: 7, offset: [1, 2, -3], normalOffset: 0.5,
      rotation: [30, 0, 90], rotationVariation: 45, scaleVariation: 0.25, albedo: bright
    }
    const scatter = createWeightedScatter({ maxRebuilds: 1 })
    for (const y of [3, -3]) {
      const rows = scatter({ ...options, scale: [2, y, 4] })
      const plan = pack(rows)
      assert.equal(plan.totalInstances, options.count)
      assert.deepEqual(plan.draws.map(draw => draw.cullMode), [y < 0 ? 'front' : 'back'])
      for (const [i, row] of rows.entries()) {
        assert.deepEqual(row.indexPath, [i])
        assert.equal(row.negativeDeterminant, y < 0)
        assert.deepEqual(row.worldMatrix, composeTransform(row.position, row.rotation, row.scale))
        const k = i * INSTANCE_FLOATS_PER_RECORD
        assert.deepEqual(plan.packedData.slice(k, k + 16), row.worldMatrix)
        assert.deepEqual(plan.packedData.slice(k + 16, k + 32), row.normalMatrix)
        for (let axis = 0; axis < 3; axis++) {
          for (let j = 0; j < 3; j++) {
            const index = 4 * axis + j
            close(row.normalMatrix[index] * row.scale[axis], row.worldMatrix[index] / row.scale[axis])
          }
        }
      }
    }
  }
})

test('invalid transforms leave rebuild capacity intact and zero mass packs no instances', () => {
  const scatter = createWeightedScatter({ maxRebuilds: 1 })
  for (const x of [0, 1e-42]) {
    assert.throws(() => scatter({ source: bright, scale: [x, 1, 1] }), { code: 'ERR_SCENE_INSTANCE_TRANSFORM' })
  }
  const diagnostics = []
  const rows = scatter({ source: field(1, [0]), count: 8, diagnostics })
  assert.equal(pack(rows).totalInstances, 0)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].code, 'zero-mass')
  assert.equal(diagnostics[0].severity, 'warning')
  assert.match(diagnostics[0].message, /weight/)
  assert.throws(() => scatter({ source: bright }), /budget/)
})

test('weighted scatter skips the fallback getter for a declared source', () => {
  const options = { source: null, get inheritedSource() { throw new Error('unused') } }
  assert.deepEqual(scatterWeighted(options), [])
  options.source = bright
  assert.equal(scatterWeighted(options)[0].cell, 4)
})

test('weighted scatter normalizes foreign byte fields like local byte fields', () => {
  const source = { width: 1, height: 1, data: runInNewContext('new Uint8Array([128])') }
  assert.deepEqual(scatterWeighted({ source, threshold: 0.6 }), [])
  assert.equal(scatterWeighted({ source, threshold: 0.4 })[0].cell, 0)
  source.data = runInNewContext('new Float32Array([0.5])')
  assert.equal(scatterWeighted({ source, threshold: 0.4 })[0].cell, 0)
})

test('missing inherits only a declared source, none disconnects and zero mass never falls back', () => {
  const diagnostics = []
  assert.deepEqual(scatterWeighted({ diagnostics }), [])
  assert.equal(diagnostics[0].code, 'missing-source')
  assert.equal(scatterWeighted({ source: undefined, inheritedSource: bright })[0].cell, 4)
  for (const source of [null, 'none', { kind: 'output', name: 'none' }]) {
    assert.deepEqual(scatterWeighted({ source, inheritedSource: bright, diagnostics }), [])
    assert.equal(diagnostics.at(-1).code, 'no-source')
  }
  for (const source of [field(1, [0]), field(2, [0.1, 0.2])]) {
    assert.deepEqual(scatterWeighted({ source, count: 50, threshold: 0.3, diagnostics }), [])
    assert.equal(diagnostics.at(-1).code, 'zero-mass')
    assert.equal(diagnostics.at(-1).severity, 'warning')
  }
})

test('a sole bright texel owns all mass, with row-major UV centers and positive Y up the rows', () => {
  const rows = scatterWeighted({ source: bright, count: 64, extent: [3, 2, 1], offset: [1, 2, 3] })
  assert.equal(rows.length, 64)
  for (const row of rows) {
    checkFrame(row)
    assert.equal(row.cell, 4)
    assert.deepEqual([...row.uv], [0.5, 0.75])
    assert.deepEqual([...row.position], [1, 2.5, 3])
    assert.deepEqual([...row.normal], [0, 0, 1])
  }
})

test('thin diagonal selection and jitter stay inside the selected texel', () => {
  const source = field(8, Array.from({ length: 64 }, (_, i) => Number(i % 9 === 0)))
  const rows = scatterWeighted({ source, count: 512, jitter: 1, seed: 7 })
  assert.equal(new Set(rows.map(r => r.cell)).size, 8)
  for (const { cell, uv } of rows) {
    assert.equal(cell % 9, 0)
    assert.equal(Math.floor(uv[0] * 8), cell % 8)
    assert.equal(Math.floor(uv[1] * 8), Math.floor(cell / 8))
  }
})

test('positive weights drive the CDF and the curve changes probability mass', () => {
  const source = field(2, [0.25, 0.75])
  for (const [curve, expected] of [['linear', 0.25], ['power', 0.1], ['smoothstep', 0.15625]]) {
    const rows = scatterWeighted({ source, seed: 9, curve, power: 2, count: 4096 })
    assert.ok(Math.abs(rows.filter(r => r.cell === 0).length / rows.length - expected) < 0.025)
  }
  assert.ok(scatterWeighted({ source, threshold: 0.25, count: 100 }).every(r => r.cell === 1))
})

test('positive power weights retain their relative mass below the normal range', () => {
  const source = field(3, [0.5, 0, 0.5])
  const cells = power => {
    const diagnostics = []
    const rows = scatterWeighted({ source, curve: 'power', power, count: 64, diagnostics })
    assert.deepEqual(diagnostics, [])
    return rows.map(row => row.cell)
  }
  const expected = cells(1)
  assert.deepEqual(cells(1074), expected)
  assert.deepEqual(cells(2000), expected)
})

test('moving masks respect a per-window rebuild budget, atomic failure and a hard cell cap', () => {
  const scatter = createWeightedScatter({ maxRebuilds: 2, maxCells: 2 })
  const source = field(2, [1, 0])
  assert.throws(() => scatter({ source: bright }), /cell/i)
  assert.throws(() => scatter({ source, scale: [3e38, 1, 1], scaleVariation: 2 }))
  assert.throws(() => scatter({ source: field(1, [2]), curve: 'power', power: 2000 }), /weight/i)
  assert.throws(() => scatter({ source, albedo: field(1, [NaN]) }))
  assert.equal(scatter({ source, revision: 0 })[0].cell, 0)
  assert.equal(scatter({ source, revision: 0, seed: 5 })[0].cell, 0)
  source.data.set([0, 1])
  assert.equal(scatter({ source, revision: 1 })[0].cell, 1)
  assert.throws(() => scatter({ source, revision: 2 }), /budget/i)
  assert.equal(scatter({ source, revision: 1 })[0].cell, 1)
  assert.throws(() => createWeightedScatter({ maxCells: MAX_WEIGHT_CELLS + 1 }))
  assert.throws(() => createWeightedScatter({ maxRebuilds: Infinity }))
  const uncached = createWeightedScatter({ maxRebuilds: 1 })
  uncached({ source })
  assert.throws(() => uncached({ source }), /budget/i)
})

test('height displacement uses raw field height and a physical gradient normal', () => {
  const source = field(3, [0, 0.5, 1, 0, 0.5, 1])
  const options = { source, mode: 'height', heightScale: 2, extent: [3, 2, 1], threshold: 0.75 }
  const [row] = scatterWeighted({ ...options, normalOffset: Math.SQRT2 })
  checkFrame(row)
  close(row.position[0], 0)
  close(row.position[2], 3)
  close(row.normal[0], -Math.SQRT1_2)
  close(row.normal[2], Math.SQRT1_2)
  close(row.tangent[2], Math.SQRT1_2)
  const [flat] = scatterWeighted({ source: field(1, [1]), mode: 'height', extent: [0, 0, 0] })
  checkFrame(flat)
  assert.equal(flat.normal[2], 1)
})

test('density selects the correct depth slice and applies the volume offset', () => {
  const source = { ...field(2, [0, 0, 1, 0]), height: 1, depth: 2 }
  const rows = scatterWeighted({ source, mode: 'volume', offset: [3, 4, 5], extent: [2, 1, 4], count: 24 })
  for (const row of rows) {
    assert.equal(row.cell, 2)
    checkFrame(row)
    assert.deepEqual([...row.position], [2.5, 4, 6])
  }
  assert.deepEqual(scatterWeighted({ source: { ...source, data: new Float32Array(4) }, mode: 'volume' }), [])
})

test('RGBA weights and albedo have separate channels and never share probability mass', () => {
  const source = { width: 2, height: 1, channels: 4, data: new Uint8Array([255, 0, 0, 0, 0, 255, 255, 255]) }
  const albedo = { ...source, data: new Uint8Array([1, 2, 3, 4, 0, 0, 0, 0]) }
  for (const [channel, cell] of [['r', 0], ['g', 1], ['b', 1], ['a', 1], ['luma', 1]]) {
    const options = { source, channel, threshold: 0.5, count: 20, seed: 2 }
    const tinted = scatterWeighted({ ...options, albedo })
    assert.deepEqual(positions(tinted), positions(scatterWeighted(options)))
    for (const row of tinted) {
      assert.equal(row.cell, cell)
      assert.deepEqual(row.baseColor, new Float32Array(cell ? [0, 0, 0] : [1 / 255, 2 / 255, 3 / 255]))
    }
  }
})

test('ordinal prefixes and byte replay survive appearance changes and match scatter transform streams', () => {
  const source = field(2, [1, 0.1, 0.5, 0.75])
  const options = { source, seed: 42, count: 20, occurrence: 4, jitter: 1, rotationVariation: 90, scaleVariation: 0.5 }
  const before = structuredClone(options)
  const rows = scatterWeighted(options)
  const rerun = scatterWeighted(options)
  const box = scatterBox(options)
  const modified = scatterWeighted({ ...options, rotationSeed: 124, appearanceSeed: 1 })
  assert.deepEqual(positions(rows), positions(modified))
  assert.notDeepEqual(rows[0].rotation, modified[0].rotation)
  assert.notDeepEqual(rows[0].scale, modified[0].scale)
  assert.notDeepEqual(positions(rows), positions(scatterWeighted({ ...options, occurrence: 5 })))
  assert.deepEqual(scatterWeighted({ ...options, count: 5 }), rows.slice(0, 5))
  for (const [i, row] of rows.entries()) {
    assert.equal(row.ordinal, i)
    assert.deepEqual(row.rotation, box[i].rotation)
    assert.deepEqual(row.scale, box[i].scale)
    for (const key of ['position', 'tangent', 'normal', 'scale', 'rotation', 'uv', 'worldMatrix', 'normalMatrix']) {
      assert.deepEqual(Buffer.from(row[key].buffer), Buffer.from(rerun[i][key].buffer))
    }
  }
  assert.deepEqual(options, before)
})

test('invalid data, unsafe dimensions, malformed controls and inherited properties cannot drive placement', () => {
  const diagnostics = []
  for (const bad of [{ width: 0 }, { height: 1.5 }, { depth: 2 }, { channels: 3 }, { data: Array(6) },
    { data: new Float32Array([1, 0, NaN, 0, 0, 1]) }, { width: 1e10 }]) {
    assert.throws(() => scatterWeighted({ source: { ...bright, ...bad }, diagnostics }))
  }
  for (const options of [{ count: -1 }, { count: 0.5 }, { count: MAX_INSTANCES_PER_SCENE + 1 },
    { mode: 'other' }, { threshold: NaN }, { curve: 'constructor' }, { channel: 'bad' },
    { mode: 'volume' }, { offset: Array(3) }, { jitter: 2 }, { normalOffset: Infinity },
    { power: 0 }, { seed: -1 }, { albedo: Object.create(bright) }]) {
    assert.throws(() => scatterWeighted({ source: bright, diagnostics, ...options }))
  }
  assert.throws(() => scatterWeighted({ source: Object.create(bright) }))
  assert.deepEqual(diagnostics, [])
  assert.deepEqual(scatterWeighted({ source: bright, count: 0 }), [])
  const inherited = Object.create({ count: 4, curve: 'unknown', source: bright })
  assert.deepEqual(scatterWeighted(inherited), [])
  inherited.source = bright
  assert.deepEqual(scatterWeighted(inherited), scatterWeighted({ source: bright }))
})
