import assert from 'assert'
import { setSeed, random, randomInt, choice, uniform, Random } from '../js/noisemaker/rng.js'
import { Tensor } from '../js/noisemaker/tensor.js'
import { shuffle, withTensorDatas, setLogger, logger } from '../js/noisemaker/util.js'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixturesDir = join(__dirname, 'fixtures', 'rng')

for (const file of fs.readdirSync(fixturesDir)) {
  const m = file.match(/seed_(\d+)\.json/)
  if (!m) continue
  const seed = Number(m[1])
  const expected = JSON.parse(fs.readFileSync(join(fixturesDir, file)))

  setSeed(seed)
  for (let i = 0; i < expected.length; i++) {
    const v = random()
    assert.ok(Math.abs(v - expected[i]) < 1e-9, `seed ${seed} index ${i}`)
  }

  setSeed(seed)
  for (let i = 0; i < expected.length; i++) {
    const v = randomInt(0, 99)
    const exp = Math.floor(expected[i] * 100)
    assert.strictEqual(v, exp, `randomInt seed ${seed} index ${i}`)
  }

  const seq = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  setSeed(seed)
  for (let i = 0; i < expected.length; i++) {
    const v = choice(seq)
    const exp = seq[Math.floor(expected[i] * seq.length)]
    assert.strictEqual(v, exp, `choice seed ${seed} index ${i}`)
  }

  const rng = new Random(seed)
  for (let i = 0; i < expected.length; i++) {
    const v = rng.random()
    assert.ok(Math.abs(v - expected[i]) < 1e-9, `class seed ${seed} index ${i}`)
  }

  const rngInt = new Random(seed)
  for (let i = 0; i < expected.length; i++) {
    const v = rngInt.randomInt(0, 99)
    const exp = Math.floor(expected[i] * 100)
    assert.strictEqual(v, exp, `class randomInt seed ${seed} index ${i}`)
  }

  const rngChoice = new Random(seed)
  for (let i = 0; i < expected.length; i++) {
    const v = rngChoice.choice(seq)
    const exp = seq[Math.floor(expected[i] * seq.length)]
    assert.strictEqual(v, exp, `class choice seed ${seed} index ${i}`)
  }
}

// Wide finite RNG bounds avoid max - min overflow
{
  setSeed(1)
  const uScalar = uniform(null, -1e308, 1e308)
  assert.ok(Number.isFinite(uScalar) && uScalar >= -1e308 && uScalar <= 1e308, `uniform scalar finite: ${uScalar}`)

  const uArr = uniform(4, -1e308, 1e308)
  assert.strictEqual(uArr.length, 4)
  for (let i = 0; i < uArr.length; i++) {
    assert.ok(!Number.isNaN(uArr[i]), `uniform array element ${i} must not be NaN`)
  }

  const rngWide = new Random(1)
  for (let i = 0; i < 16; i++) {
    const f = rngWide.float(-1e308, 1e308)
    assert.ok(Number.isFinite(f) && f >= -1e308 && f <= 1e308, `Random.float wide finite: ${f}`)
    const k = rngWide.randomInt(-1e308, 1e308)
    assert.ok(Number.isFinite(k) && k >= -1e308 && k <= 1e308, `Random.randomInt wide finite: ${k}`)
  }

  setSeed(7)
  const topInt = randomInt(-1e308, 1e308)
  assert.ok(Number.isFinite(topInt) && topInt >= -1e308 && topInt <= 1e308, `randomInt wide finite: ${topInt}`)

  // Overflowed shape products throw RangeError before allocation
  assert.throws(
    () => uniform([1e200, 1e200]),
    (err) => err instanceof RangeError && !err.message.includes('Invalid typed array length')
  )
  assert.throws(
    () => uniform(1e200),
    (err) => err instanceof RangeError && !err.message.includes('Invalid typed array length')
  )

  // Null / empty guards in choice and Random.object
  assert.strictEqual(choice(null), undefined)
  assert.strictEqual(choice(undefined), undefined)
  assert.strictEqual(choice([]), undefined)
  const rngNull = new Random(1)
  assert.strictEqual(rngNull.object(null), undefined)
  assert.strictEqual(rngNull.object(undefined), undefined)
  assert.strictEqual(rngNull.object({}), undefined)
  assert.strictEqual(rngNull.object({ only: 42 }), 42)
}

// Tensor rejects DataView cleanly and formats Symbol/null-prototype shape errors safely
{
  const dv = new DataView(new ArrayBuffer(12))
  assert.throws(
    () => new Tensor(null, dv, [1, 1, 3]),
    (err) => err instanceof Error && err.message === 'Tensor data must be null, Float32Array, or array-like'
  )
  // Valid typed arrays and plain arrays remain accepted
  assert.deepStrictEqual(Array.from(new Tensor(null, new Float32Array([1, 2, 3]), [1, 1, 3]).data), [1, 2, 3])
  assert.deepStrictEqual(Array.from(new Tensor(null, new Uint8Array([4, 5, 6]), [1, 1, 3]).data), [4, 5, 6])
  assert.deepStrictEqual(Array.from(new Tensor(null, [7, 8, 9], [1, 1, 3]).data), [7, 8, 9])

  const toxic = {
    toString() { throw new Error('toxic toString') },
    get [Symbol.toStringTag]() { throw new Error('toxic tag') },
  }
  for (const [label, makeShape] of [
    ['height', (bad) => [bad, 1, 3]],
    ['width', (bad) => [1, bad, 3]],
    ['channels', (bad) => [1, 1, bad]],
  ]) {
    for (const bad of [Symbol('dim'), Object.create(null), toxic]) {
      assert.throws(
        () => new Tensor(null, null, makeShape(bad)),
        (err) => err instanceof Error && err.constructor === Error && err.message.startsWith(`Invalid ${label} in shape: `)
      )
    }
  }
}

// util.js shuffle, withTensorDatas, and logger guards
{
  assert.strictEqual(shuffle(null), null)
  assert.strictEqual(shuffle(undefined), undefined)
  setSeed(1)
  const arr = [1, 2, 3, 4]
  assert.strictEqual(shuffle(arr), arr)
  assert.deepStrictEqual([...arr].sort((a, b) => a - b), [1, 2, 3, 4])

  const received = withTensorDatas(null, (...args) => args)
  assert.deepStrictEqual(received, [])
  assert.strictEqual(withTensorDatas(undefined, (...args) => args.length), 0)

  try {
    setLogger({})
    assert.doesNotThrow(() => {
      logger.debug('d')
      logger.info('i')
      logger.warn('w')
      logger.error('e')
    })
    const logged = []
    setLogger({ log: (...args) => logged.push(['log', ...args]), warn: (...args) => logged.push(['warn', ...args]) })
    logger.info('a')
    logger.warn('b')
    assert.deepStrictEqual(logged, [['log', 'a'], ['warn', 'b']])
  } finally {
    setLogger(console)
  }
}

console.log('RNG tests passed')
