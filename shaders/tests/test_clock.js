// shaders/tests/test_clock.js
import assert from 'assert'
import { Clock } from '../src/scene/clock.js'

function approx(a, b, eps = 0.01) {
  assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`)
}

{
  const clock = new Clock()
  assert.strictEqual(clock.elapsed, 0)
  assert.strictEqual(clock.delta, 0)
  assert.strictEqual(clock.frame, 0)

  clock.tick(1000)
  assert.strictEqual(clock.frame, 1)
  assert.strictEqual(clock.delta, 0)

  clock.tick(1016)
  approx(clock.delta, 0.016)
  approx(clock.elapsed, 0.016)
  assert.strictEqual(clock.frame, 2)

  clock.tick(1033)
  approx(clock.delta, 0.017)
  assert.strictEqual(clock.frame, 3)
}

// Reset
{
  const clock = new Clock()
  clock.tick(1000)
  clock.tick(2000)
  clock.reset()
  assert.strictEqual(clock.elapsed, 0)
  assert.strictEqual(clock.frame, 0)
}

// delta never goes negative when the driving timestamp wraps. canvas.js
// render() feeds an already-wrapped loop position, so time steps backwards
// once per animation loop.
{
  const clock = new Clock()
  const loopMs = 10000
  for (let i = 0; i < 25; i++) {
    clock.tick((i * 1500) % loopMs)
    assert.ok(clock.delta >= 0, `delta ${clock.delta} must never be negative`)
    assert.strictEqual(clock.elapsed, ((i * 1500) % loopMs) / 1000)
  }
}

// A single hard backwards jump reports zero delta, not a negative one.
{
  const clock = new Clock()
  clock.tick(9000)
  clock.tick(9500)
  approx(clock.delta, 0.5)
  clock.tick(0)
  assert.strictEqual(clock.delta, 0)
}

// Clock owns no loop duration. `normalized` was computed against a private
// default that disagreed with the canvas's own loop length, and nothing ever
// read it, so both are gone. Only elapsed/delta/frame are part of the contract.
{
  const clock = new Clock()
  assert.ok(!('normalized' in clock), 'Clock must not expose normalized')
  assert.ok(!('loopDuration' in clock), 'Clock must not own a loop duration')
  clock.tick(0)
  clock.tick(5000)
  approx(clock.elapsed, 5)
  clock.reset()
  assert.ok(!('normalized' in clock), 'reset must not resurrect normalized')
}

// Non-finite and non-numeric timestamps are no-ops and never wedge the clock.
{
  const c1 = new Clock()
  for (const bad of [NaN, Infinity, -Infinity, undefined, null, '1000']) {
    c1.tick(bad)
    assert.strictEqual(c1.frame, 0)
    assert.strictEqual(c1.elapsed, 0)
    assert.strictEqual(c1.delta, 0)
    assert.strictEqual(c1._startTime, null)
    assert.strictEqual(c1._lastTime, null)
  }
  c1.tick(1000)
  assert.strictEqual(c1.frame, 1)
  assert.strictEqual(c1.elapsed, 0)
  assert.strictEqual(c1.delta, 0)
  c1.tick(2000)
  assert.strictEqual(c1.frame, 2)
  approx(c1.elapsed, 1)
  approx(c1.delta, 1)

  // Mid-run non-finite ticks leave _lastTime, elapsed, delta, and frame untouched.
  const c2 = new Clock()
  c2.tick(1000)
  c2.tick(NaN)
  c2.tick(Infinity)
  assert.strictEqual(c2.frame, 1)
  assert.strictEqual(c2._lastTime, 1000)
  c2.tick(2000)
  assert.strictEqual(c2.frame, 2)
  approx(c2.elapsed, 1)
  approx(c2.delta, 1)
}

// Wide finite timestamps keep delta and elapsed finite and non-negative.
{
  const wide = new Clock()
  wide.tick(-1e308)
  wide.tick(1e308)
  assert.strictEqual(wide.frame, 2)
  assert.ok(Number.isFinite(wide.delta) && wide.delta > 0, `expected finite positive delta, got ${wide.delta}`)
  assert.ok(Number.isFinite(wide.elapsed) && wide.elapsed > 0, `expected finite positive elapsed, got ${wide.elapsed}`)

  const extreme = new Clock()
  extreme.tick(-Number.MAX_VALUE)
  extreme.tick(Number.MAX_VALUE)
  assert.ok(Number.isFinite(extreme.delta) && extreme.delta > 0, `expected finite delta at MAX_VALUE, got ${extreme.delta}`)
  assert.ok(Number.isFinite(extreme.elapsed) && extreme.elapsed > 0, `expected finite elapsed at MAX_VALUE, got ${extreme.elapsed}`)

  const reverseWide = new Clock()
  reverseWide.tick(1e308)
  reverseWide.tick(-1e308)
  assert.strictEqual(reverseWide.delta, 0)
  assert.strictEqual(reverseWide.elapsed, 0)
}

// A seek or wrap before the first tick holds the initial scene time. Revisiting
// an in-range timestamp must reproduce its earlier value.
{
  const wrapped = new Clock()
  wrapped.tick(5000)
  wrapped.tick(1000)
  assert.strictEqual(wrapped.frame, 2)
  assert.strictEqual(wrapped.delta, 0)
  assert.strictEqual(wrapped.elapsed, 0)
  wrapped.tick(6000)
  assert.strictEqual(wrapped.frame, 3)
  approx(wrapped.delta, 5)
  assert.strictEqual(wrapped.elapsed, 1)
  for (const [ms, elapsed, delta] of [
    [5500, 0.5, 0], [1000, 0, 0], [2000, 0, 1], [5000, 0, 3], [6000, 1, 1]
  ]) {
    wrapped.tick(ms)
    assert.strictEqual(wrapped.elapsed, elapsed)
    assert.strictEqual(wrapped.delta, delta)
  }
  wrapped.reset()
  wrapped.tick(1000)
  wrapped.tick(2000)
  assert.strictEqual(wrapped.elapsed, 1)
}

console.log('Clock tests passed')
