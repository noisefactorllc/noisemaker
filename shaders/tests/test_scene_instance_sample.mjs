import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_INSTANCES_PER_SCENE } from '../src/rendering/mesh-instancing.js'
import { mapFieldToInstances, sampleField2D } from '../src/scene/instance-sample.js'

const grid = { width: 2, height: 2, channels: 1, data: new Float32Array([0, 2, 4, 6]) }
const rgba = {
  width: 2, height: 1, channels: 4,
  data: new Uint8Array([255, 0, 64, 128, 0, 255, 32, 255])
}
const item = { ordinal: 7, uv: [0.25, 0.5], position: [1, 2, 3], normal: [0, 3, 4] }
const rgb = ['r', 'g', 'b']
const nearest = { filter: 'nearest' }
const f32 = Math.fround

test('unmapped opacity is validated from the same snapshot that is returned', () => {
  let reads = 0
  const source = { ...item, get opacity() { return ++reads === 1 ? NaN : 0.5 } }
  assert.throws(() => mapFieldToInstances([source], grid, { baseColor: rgb }), RangeError)
  assert.equal(reads, 1)
  const hidden = Object.defineProperty({ ...item }, 'opacity', { value: NaN })
  assert.throws(() => mapFieldToInstances([hidden], grid, { baseColor: rgb }), RangeError)
})

test('normalized texel centers, row order and nearest and bilinear filtering', () => {
  assert.deepEqual(sampleField2D(grid, 0.25, 0.25), new Float32Array([0]))
  assert.deepEqual(sampleField2D(grid, 0.75, 0.75), new Float32Array([6]))
  assert.deepEqual(sampleField2D(grid, 0.5, 0.5), new Float32Array([3]))
  assert.equal(sampleField2D(grid, 0.5, 0.5, nearest)[0], 6)
  assert.equal(sampleField2D(grid, 0.375, 0.625)[0], 3.5)
  assert.deepEqual(sampleField2D(rgba, 0.5, 0.5), new Float32Array([0.5, 0.5, 48 / 255, 191.5 / 255]))
})

test('addressing applies to each tap even across a wrapping bilinear seam', () => {
  const at = (u, v, address, filter = 'nearest') => sampleField2D(grid, u, v, { address, filter })[0]
  assert.equal(at(-0.25, 1.25, 'clamp'), 4)
  assert.equal(at(-0.25, 1.25, 'wrap'), 2)
  assert.equal(at(-0.25, 1.25, 'mirror'), 4)
  assert.equal(at(-0.75, 1.75, 'mirror'), 2)
  assert.equal(at(1, 1, 'wrap'), 0)
  assert.equal(at(1, 1, 'mirror'), 6)
  assert.equal(at(0, 0, 'wrap', 'bilinear'), 3)
  assert.equal(at(1, 1, 'wrap', 'bilinear'), 3)
  assert.equal(at(0, 0, 'mirror', 'bilinear'), 0)
  assert.equal(at(-0.125, 0.25, 'wrap', 'bilinear'), 1.5)
  assert.equal(at(1.125, 0.25, 'clamp', 'bilinear'), 2)
  assert.equal(at(2 ** 60, -(2 ** 62), 'wrap', 'bilinear'), 3)
})

test('single texel axes do not sample outside the field', () => {
  const field = { width: 1, height: 1, channels: 1, data: new Uint8Array([128]) }
  for (const address of ['clamp', 'wrap', 'mirror']) {
    for (const filter of ['nearest', 'bilinear']) {
      assert.equal(sampleField2D(field, -4.2, 100.7, { address, filter })[0], f32(128 / 255))
    }
  }
})

test('nearest instance sampling retains the input side of a texel boundary', () => {
  const uv = [0.5 - 2 ** -28, 0.25]
  const options = { filter: 'nearest', baseColor: 'r' }
  const [record] = mapFieldToInstances([{ ...item, uv }], grid, options)
  assert.equal(record.baseColor[0], sampleField2D(grid, ...uv, options)[0])
})

test('planar projection keeps positions and bounds precise until sampling', () => {
  const x = 0.5 - 2 ** -28
  for (const projection of ['xy', 'xz']) {
    for (const [position, limit] of [[x, 1], [0.5, 1 + 2 ** -27]]) {
      const options = { ...nearest, baseColor: 'r', projection, bounds: [[0, 0], [limit, 1]] }
      const [record] = mapFieldToInstances([{ position: [position, 0.25, 0.25] }], grid, options)
      assert.equal(record.baseColor[0], sampleField2D(grid, position / limit, 0.25, nearest)[0])
      assert.deepEqual(record.position, new Float32Array([position, 0.25, 0.25]))
    }
  }
})

test('a scalar field drives geometry and matching ink from the same unmodified UV', () => {
  const instances = [0.25, 0.5, 0.75].map(u => ({ ...item, uv: [u, u] }))
  const mappings = { position: { channel: 'r', axis: 'z' }, baseColor: 'r', opacity: { channel: 'a' } }
  const result = mapFieldToInstances(instances, grid, mappings)
  assert.deepEqual(result.map(v => v.position[2]), [3, 6, 9])
  for (const record of result) {
    const relief = record.position[2] - 3
    assert.deepEqual([...record.baseColor], [relief, relief, relief])
    assert.equal(record.opacity, 1)
    assert.equal(record.ordinal, 7)
  }
})

test('independent RGBA and linear luma channels drive normal relief, scale, Euler rotation and material', () => {
  const source = { ...item, scale: [2, 3, 4], rotation: [10, 20, 30] }
  const mappings = {
    position: { channel: 'r', axis: 'normal', gain: 5 },
    scale: { channel: 'g', gain: 2, bias: 0.5 },
    rotation: { channel: 'b', axis: 'y', gain: 90 },
    baseColor: ['b', 'luma', 'r'],
    opacity: { channel: 'a' }
  }
  const [out] = mapFieldToInstances([source], rgba, mappings)
  const blue = f32(64 / 255)
  assert.deepEqual(out.position, new Float32Array([1, 5, 7]))
  assert.deepEqual(out.scale, new Float32Array([1, 1.5, 2]))
  assert.deepEqual(out.rotation, new Float32Array([10, 20 + blue * 90, 30]))
  assert.deepEqual(out.baseColor, new Float32Array([blue, 0.2126 + 0.0722 * blue, 1]))
  assert.equal(out.opacity, f32(128 / 255))
})

test('XY and XZ project pre-transform positions through explicit bounds', () => {
  const options = {
    bounds: [[-1, -2], [3, 2]], position: { axis: 'x', channel: 'r' }, baseColor: rgb
  }
  const points = [{ position: [0, -1, 1] }, { position: [2, 1, -1] }]
  const xy = mapFieldToInstances(points, grid, { ...options, projection: 'xy' })
  const xz = mapFieldToInstances(points, grid, { ...options, projection: 'xz' })
  assert.deepEqual(xy.map(v => v.position[0]), [0, 8])
  assert.deepEqual(xz.map(v => v.position[0]), [4, 4])
  assert.deepEqual(xz.map(v => v.baseColor[0]), [4, 2])
})

test('repeatable mappings preserve inputs and isolate output vectors and sibling records', () => {
  const source = [{ ...item, tangent: [1, 0, 0] }, item]
  const options = { baseColor: rgb, opacity: { channel: 'g' } }
  const before = structuredClone([source, rgba, options])
  const out = mapFieldToInstances(source, rgba, options)
  assert.deepEqual(out, mapFieldToInstances(source, rgba, options))
  out[0].position[0] = 4
  out[0].normal[0] = 8
  out[0].uv[0] = 0
  out[0].tangent[0] = 3
  out[0].baseColor[0] = 0
  assert.equal(out[1].baseColor[0], 1)
  assert.equal(out[1].position[0], 1)
  assert.deepEqual([source, rgba, options], before)
})

test('field sampling ignores shadowed view metadata and validates every float', () => {
  const data = new Float32Array(grid.data)
  for (const name of ['buffer', 'length', 'every']) {
    Object.defineProperty(data, name, { get() { throw new Error('read own ' + name) } })
  }
  assert.equal(sampleField2D({ ...grid, data }, 0.5, 0.5)[0], 3)
  data[3] = NaN
  assert.throws(() => sampleField2D({ ...grid, data }, 0, 0, nearest), /Nonfinite field data/)
})

test('a spoofed length cannot make shrunken or detached byte fields sampleable', () => {
  const buffer = new ArrayBuffer(4, { maxByteLength: 8 })
  const data = new Uint8Array(buffer, 0, 4)
  Object.defineProperty(data, 'length', { value: 4 })
  buffer.resize(0)
  const sample = () => sampleField2D({ ...grid, data }, 0.5, 0.5)
  assert.throws(sample, /Invalid field dimensions/)
  buffer.resize(4)
  data.fill(255)
  assert.equal(sample()[0], 1)
  structuredClone(buffer, { transfer: [buffer] })
  assert.throws(sample, /Invalid field dimensions/)
})

test('reject malformed fields, nonfinite samples and unknown addressing or filter choices', () => {
  for (const bad of [{ width: 0 }, { height: 1.5 }, { channels: 2 }, { width: 3 },
    { data: [1, 2, 3, 4] }, { data: new Float32Array([0, 0, 0, NaN]) }]) {
    assert.throws(() => sampleField2D({ ...grid, ...bad }, 0, 0, nearest))
  }
  assert.throws(() => sampleField2D(Object.create(grid), 0, 0))
  assert.throws(() => sampleField2D(grid, NaN, 0))
  assert.throws(() => sampleField2D(grid, 0, Infinity))
  assert.throws(() => sampleField2D(grid, 0, 0, { filter: 'invalid' }))
  assert.throws(() => sampleField2D(grid, 0, 0, { address: 'invalid' }))
  assert.equal(sampleField2D(grid, 0, 0, Object.create({ address: 'wrap' }))[0], 0)
})

test('reject invalid projections, sparse inputs, invalid mappings, overflow and oversized batches', () => {
  const map = (options, instances = [item]) => mapFieldToInstances(instances, grid, options)
  for (const invalid of [{}, { baseColor: 'constructor' }, { baseColor: ['g', 'a'] },
    { baseColor: Array(3) }, { baseColor: rgb, projection: 'bad' },
    { baseColor: rgb, projection: 'xz', bounds: [[0, 1], [1, 1]] },
    { opacity: { channel: 'r', bias: 2 } },
    { rotation: { channel: 'r', axis: 'normal' } }, { scale: { channel: 'r', gain: NaN } },
    { position: Object.create({ channel: 'r', axis: 'x' }) }]) {
    assert.throws(() => map(invalid))
  }
  for (const invalid of [Array(1), Array(MAX_INSTANCES_PER_SCENE + 1), [Object.create(item)],
    [{ ...item, uv: Array(2) }], [{ ...item, opacity: NaN }], [{ ...item, position: [Infinity, 1, 1] }]]) {
    assert.throws(() => map({ baseColor: rgb }, invalid))
  }
  assert.throws(() => map({ scale: { channel: 'g' } }, [{ ...item, uv: [0.25, 0.25] }]), /scale/)
  assert.throws(() => map({ position: { channel: 'r', axis: 'normal' } }, [{ ...item, normal: [0, 0, 0] }]))
  assert.throws(() => map({ rotation: { channel: 'r', axis: 'x', gain: 2e38 } }, [{ ...item, uv: [1, 1] }]))
})

test('instance mapping uses own projection, channel and scale components', () => {
  const options = {
    projection: 'xy', bounds: [[0, 0], [2, 3]], baseColor: rgb,
    rotation: { channel: 'g', axis: 'y' }, scale: { channel: 'a', bias: 1 }
  }
  const expected = mapFieldToInstances([item], rgba, options)
  const proto = Array.prototype
  const { map, includes, indexOf, fill, [Symbol.iterator]: iterator } = proto
  const fail = () => { throw new Error('inherited sample operation') }
  let mapped, single
  try {
    proto.map = proto.includes = proto.indexOf = proto.fill = proto[Symbol.iterator] = fail
    mapped = mapFieldToInstances([item], rgba, options)
    single = mapFieldToInstances([item], grid, { baseColor: 'r' })
  } finally {
    proto.map = map
    proto.includes = includes
    proto.indexOf = indexOf
    proto.fill = fill
    proto[Symbol.iterator] = iterator
  }
  assert.deepEqual(mapped, expected)
  assert.deepEqual(single, mapFieldToInstances([item], grid, { baseColor: 'r' }))
})
