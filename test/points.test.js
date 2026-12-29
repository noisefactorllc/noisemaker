import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'assert'
import { PointDistribution, ValueMask } from '../js/noisemaker/constants.js'
import { pointCloud, rand, cloudPoints, squareGrid, spiral, circular } from '../js/noisemaker/points.js'
import { setSeed as setSimplexSeed } from '../js/noisemaker/simplex.js'
import { setSeed as setUtilSeed } from '../js/noisemaker/util.js'

// deterministic seeds for tests
setSimplexSeed(1)
setUtilSeed(1)

function within(arr, max) {
  return arr.every(v => v >= 0 && v < max)
}

let x, y;

// The expected counts are those of the reference noisemaker.points.point_cloud,
// which skips a generated point at the coordinates of the starting point.

// grid
[x, y] = pointCloud(2, { distrib: PointDistribution.square, shape: [64, 64] })
assert.strictEqual(x.length, 3)
assert.strictEqual(y.length, 3)
assert.ok(within(x, 64) && within(y, 64));

// waffle
[x, y] = pointCloud(2, { distrib: PointDistribution.waffle, shape: [64, 64] })
assert.strictEqual(x.length, 3);

// chess
[x, y] = pointCloud(2, { distrib: PointDistribution.chess, shape: [64, 64] })
assert.strictEqual(x.length, 2);

// hex grids
[x, y] = pointCloud(2, { distrib: PointDistribution.h_hex, shape: [64, 64] })
assert.strictEqual(x.length, 3);
[x, y] = pointCloud(2, { distrib: PointDistribution.v_hex, shape: [64, 64] })
assert.strictEqual(x.length, 4);

// spiral
[x, y] = pointCloud(2, { distrib: PointDistribution.spiral, shape: [64, 64] })
assert.strictEqual(x.length, 3);

// circular variants
[x, y] = pointCloud(2, { distrib: PointDistribution.circular, shape: [64, 64] })
assert.strictEqual(x.length, 4);
[x, y] = pointCloud(2, { distrib: PointDistribution.concentric, shape: [64, 64] })
assert.strictEqual(x.length, 4);
[x, y] = pointCloud(2, { distrib: PointDistribution.rotating, shape: [64, 64] })
assert.strictEqual(x.length, 4);

// mask-driven
[x, y] = pointCloud(2, { distrib: ValueMask.chess, shape: [64, 64] })
assert.strictEqual(x.length, 2)
assert.ok(within(x, 64) && within(y, 64));

// drift and generations
[x, y] = pointCloud(1, {
  distrib: PointDistribution.square,
  shape: [32, 32],
  generations: 2,
  drift: 0.5,
})
assert.ok(x.length > 1)

// deterministic layout via seed
let sx1, sy1, sx2, sy2;
[sx1, sy1] = pointCloud(2, { distrib: PointDistribution.spiral, shape: [64, 64], seed: 123 });
[sx2, sy2] = pointCloud(2, { distrib: PointDistribution.spiral, shape: [64, 64], seed: 123 })
assert.deepStrictEqual(sx1, sx2)
assert.deepStrictEqual(sy1, sy2)

// Procedural ValueMask rejection, null options, invalid shape, and prototype distrib isolation
assert.throws(
  () => pointCloud(2, { distrib: ValueMask.matrix }),
  (err) => err instanceof Error && !(err instanceof TypeError) && /Procedural ValueMask/.test(err.message),
)
assert.throws(
  () => pointCloud(2, { shape: [0, 0] }),
  RangeError,
)
assert.throws(
  () => pointCloud(2, { shape: [-4, 8] }),
  RangeError,
)
assert.throws(
  () => pointCloud(2, { shape: [4] }),
  TypeError,
)
const [nx, ny] = pointCloud(2, null)
assert.strictEqual(nx.length, ny.length)
assert.ok(nx.every(Number.isFinite) && ny.every(Number.isFinite))
const [rx, ry] = rand(null)
assert.strictEqual(rx.length, 4)
assert.strictEqual(ry.length, 4)
const [cx, cy] = cloudPoints(2, null)
assert.strictEqual(cx.length, cy.length)
const [px, py] = pointCloud(2, { distrib: 'toString', shape: [32, 32], seed: 1 })
const [bx, by] = pointCloud(2, { distrib: PointDistribution.random, shape: [32, 32], seed: 1 })
assert.deepStrictEqual([px, py], [bx, by])

console.log('All points tests passed')


for (const generate of [rand, squareGrid, spiral, circular]) {
  test(`${generate.name} normalizes null options without changing its default output`, () => {
    setUtilSeed(123)
    const actual = generate(null)
    setUtilSeed(123)
    assert.deepStrictEqual(actual, generate({}))
  })
}

test('squareGrid rejects overflow after applying fractional frequency drift', () => {
  assert.deepStrictEqual(squareGrid({ freq: 0.125, rangeX: 2 ** 1021 }), [[], []])
  assert.deepStrictEqual(squareGrid({ freq: 0.125, rangeY: 2 ** 1021 }), [[], []])
  assert.deepStrictEqual(squareGrid({ freq: 0.125, rangeX: 2 ** 1020 }), [[0], [0]])
})

test('a frequency whose square underflows cannot generate nonfinite coordinates', () => {
  assert.deepStrictEqual(squareGrid({ freq: Number.MIN_VALUE }), [[], []])
  assert.deepStrictEqual(pointCloud(Number.MIN_VALUE, { distrib: PointDistribution.square }), [[], []])
})

test('point generators refuse invalid frequencies, dimensions and generations without unbounded loops', () => {
  const moduleUrl = new URL('../js/noisemaker/points.js', import.meta.url).href
  const script = `import assert from 'node:assert/strict';const {pointCloud,cloudPoints,rand,squareGrid,spiral,circular}=await import(${JSON.stringify(moduleUrl)});for(const freq of [0,-2,NaN,Infinity,-Infinity,Number.MAX_VALUE]){for(const generate of [pointCloud,cloudPoints])assert.deepEqual(generate(freq),[[],[]]);for(const generate of [rand,squareGrid,spiral,circular])assert.deepEqual(generate({freq}),[[],[]])};for(const generate of [rand,squareGrid,spiral,circular]){for(const value of [0,-1,NaN,Infinity,-Infinity]){assert.deepEqual(generate({width:value}),[[],[]]);assert.deepEqual(generate({height:value}),[[],[]])}};for(const generations of [NaN,Infinity,-Infinity])assert.deepEqual(pointCloud(1,{generations}),[[],[]])`
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 2000 })
  assert.strictEqual(result.status, 0, result.stderr || result.error?.message)
})
