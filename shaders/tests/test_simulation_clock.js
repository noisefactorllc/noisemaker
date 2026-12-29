/**
 * The fixed-step simulation clock, on its own: exact grid steps across the
 * wrap, after a frame at time 0, after a seek and a start, at a discontinuity,
 * and at 24, 30 and 60 renders a second.
 */

import assert from 'node:assert/strict'
import { SimulationClock, stepsPerLoop, jumpLimit } from '../src/runtime/simulation-clock.js'

const tests = []
const test = (name, fn) => tests.push({ name, fn })

// Renders at the given loop times; returns the steps each one ran.
function run(clock, times, options) {
    return times.map(t => clock.advance(t, options).steps)
}

test('a growing live backlog advances to the current tick without replaying missed frames', () => {
    const clock = new SimulationClock(10)
    const live = { stopped: false }
    const at = tick => clock.advance((tick % 600) / 600, live)
    assert.deepEqual(at(0).steps, [0])
    assert.deepEqual(at(4).steps, [4], 'slow start')
    assert.deepEqual(at(7).steps, [7], 'still behind')
    assert.equal(clock.stepsSinceStart, 3, 'count executed steps only')
    assert.deepEqual(at(8).steps, [8])
    assert.deepEqual(at(10).steps, [10], 'a single fast submission does not end the overload')
    for (let i = 11; i <= 41; i++) assert.deepEqual(at(i).steps, [i])
    assert.deepEqual(at(43).steps, [42, 43], 'ordinary catch-up after recovery')
    const late = at(47)
    assert.deepEqual(late.steps, [47])
    assert.equal(late.discontinuity, false)
    assert.equal(clock.lastStep, 47)
    assert.deepEqual(clock.advance(51 / 600).steps, [48, 49, 50, 51], 'offline rendering')
    clock.reset()
    assert.deepEqual(at(598).steps, [598])
    assert.deepEqual(at(602).steps, [602])
    clock.seek(0)
    assert.deepEqual(at(2).steps, [1, 2])
})

test('stable live playback and isolated stalls keep their fixed steps', () => {
    for (const fps of [24, 30, 60]) {
        for (const phase of [0, 0.75]) {
            const clock = new SimulationClock(10)
            const samples = Array.from({ length: fps + 1 }, (_, i) => (phase + i * 60 / fps) / 600)
            assert.deepEqual(run(clock, samples, { stopped: false }).flat(), Array.from({ length: 61 }, (_, i) => i))
        }
    }
    assert.deepEqual(run(new SimulationClock(10), [0, 1 / 600, 5 / 600, 6 / 600], { stopped: false }),
        [[0], [1], [2, 3, 4, 5], [6]])
})

test('starting playback after preview renders avoids a catch-up burst', () => {
    const clock = new SimulationClock(10)
    run(clock, [0, 1 / 600, 2 / 600])
    assert.deepEqual(clock.advance(9 / 600, { stopped: false }).steps, [9])
    assert.deepEqual(clock.advance(12 / 600).steps, [10, 11, 12])
})

test('queued GPU submissions between delayed frames do not hide repeated catch-up', () => {
    const ticks = [0, 1, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 18]
    const steps = run(new SimulationClock(10), ticks.map(t => t / 600), { stopped: false })
    assert.deepEqual(steps[2], [2, 3], 'first isolated hitch')
    assert.deepEqual(steps[7], [10])
    assert.deepEqual(steps[12], [18])
})

test('a loop of L seconds has round(60 L) steps, and the jump limit is min(30, ceil(N / 2))', () => {
    assert.equal(stepsPerLoop(10), 600)
    assert.equal(stepsPerLoop(30), 1800)
    assert.equal(stepsPerLoop(7.25), 435)
    assert.equal(stepsPerLoop(0.1), 6)
    assert.equal(stepsPerLoop(0.001), 1)
    assert.equal(jumpLimit(600), 30)
    assert.equal(jumpLimit(6), 3)
    assert.equal(new SimulationClock(10).stepSize, 1 / 600)
})

test('the first render is a start and runs one step, at the grid step of its time', () => {
    const clock = new SimulationClock(10)
    const first = clock.advance(0)
    assert.deepEqual(first.steps, [0])
    assert.equal(first.start, true)
    assert.equal(first.deltaTime, 0)
    const later = new SimulationClock(10).advance(0.5)
    assert.deepEqual(later.steps, [300])
})

test('at 60 renders a second each render runs one step, and the step after a frame at time 0 is a step', () => {
    const clock = new SimulationClock(10)
    const steps = run(clock, Array.from({ length: 5 }, (_, k) => k / 60 / 10))
    assert.deepEqual(steps, [[0], [1], [2], [3], [4]])
})

test('across the wrap the steps continue with no reset and no odd step (L = 10 and L = 30)', () => {
    for (const L of [10, 30]) {
        const n = stepsPerLoop(L)
        const clock = new SimulationClock(L)
        const times = [n - 3, n - 2, n - 1, 0, 1, 2].map(k => k / n)
        const steps = run(clock, times)
        assert.deepEqual(steps, [[n - 3], [n - 2], [n - 1], [n], [n + 1], [n + 2]], `L = ${L}`)
        // Every step is one grid step: the wrap gives exactly one step too.
        const flat = steps.flat()
        for (let i = 1; i < flat.length; i++) assert.equal(flat[i] - flat[i - 1], 1, `L = ${L}, step ${i}`)
        assert.equal(clock.stepTime(n), 0)
    }
})

test('24, 30 and 60 renders a second show the same grid step at the same loop times', () => {
    const shown = fps => {
        const clock = new SimulationClock(10)
        const byTime = new Map()
        for (let k = 0; k <= fps * 10; k++) {
            const t = (k / (fps * 10)) % 1
            const { steps } = clock.advance(t)
            // Frame k is at grid position k * 600 / (fps * 10), that is k * 60 / fps.
            byTime.set(Math.round(k * 60 / fps * 1e6) / 1e6, clock.lastStep)
            assert.ok(steps.length <= 3, `fps ${fps}: ${steps.length} steps in one render`)
        }
        return byTime
    }
    const at24 = shown(24), at30 = shown(30), at60 = shown(60)
    // The frame at t = 1/6 is frame 40 at 24 fps, 50 at 30 fps and 100 at 60 fps.
    assert.equal(at24.get(100), 100)
    assert.equal(at30.get(100), 100)
    assert.equal(at60.get(100), 100)
    let common = 0
    for (const [position, step] of at24) {
        if (at30.has(position)) { assert.equal(at30.get(position), step, `24/30 at ${position}`); common++ }
        if (at60.has(position)) { assert.equal(at60.get(position), step, `24/60 at ${position}`); common++ }
    }
    assert.ok(common > 0)
    // 24 fps alternates 2 and 3 steps a frame.
    const clock = new SimulationClock(10)
    const counts = run(clock, [0, 1, 2, 3, 4].map(k => k / 240)).map(s => s.length)
    assert.deepEqual(counts, [1, 2, 3, 2, 3])
})

test('a render at the same time runs no step', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.25)
    assert.deepEqual(clock.advance(0.25).steps, [])
    assert.deepEqual(clock.advance(0.25 - 1e-12).steps, [], 'a hair earlier is the same time')
})

test('a seek moves the clock without stepping, and the next render steps from the first grid step after it', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.1)
    clock.seek(0.5)
    assert.equal(clock.lastStep, 300)
    const seekRender = clock.advance(0.5)
    assert.deepEqual(seekRender.steps, [])
    assert.deepEqual(clock.advance(0.5 + 2 / 600).steps, [301, 302])
    const fresh = new SimulationClock(10)
    fresh.seek(0.5)
    assert.equal(fresh.startPending, true, 'a seek before the first render leaves the start pending')
})

test('a jump of more than K steps is a discontinuity that re-anchors and runs one step', () => {
    const clock = new SimulationClock(10)
    clock.advance(0)
    assert.deepEqual(clock.advance(30 / 600).steps.length, 30, 'K steps run')
    const forward = clock.advance(0.5)
    assert.equal(forward.discontinuity, true)
    assert.deepEqual(forward.steps, [300])
    assert.equal(clock.stepsSinceStart, 1)
    const backward = clock.advance(0.25)
    assert.equal(backward.discontinuity, true, 'a backward jump reads as a wrap of more than K steps')
    assert.deepEqual(backward.steps, [150])
    assert.equal(backward.deltaTime, 0)
})

test('a loop duration where 60 L is not an integer keeps whole steps per loop', () => {
    for (const [duration, n] of [[7.33, 440], [7.32, 439]]) {
        assert.equal(Number.isInteger(60 * duration), false)
        const clock = new SimulationClock(duration)
        assert.equal(clock.stepsPerLoop, n)
        assert.equal(clock.stepSize, 1 / n)
        const times = [n - 1, 0, 1].map(k => k / n)
        assert.deepEqual(run(clock, times), [[n - 1], [n], [n + 1]])
        assert.equal(clock.nextStepTime((n - 1) / n), 0)
        assert.equal(clock.nextStepTime(0), 1 / n)
    }
})

test('reset() makes the next render a start', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.1)
    clock.advance(0.1 + 1 / 600)
    clock.reset()
    const result = clock.advance(0.3)
    assert.equal(result.start, true)
    assert.deepEqual(result.steps, [180])
    assert.equal(clock.stepsSinceStart, 1)
})

test('a paused wrap keeps its grid step until a jump starts a new sequence', () => {
    const clock = new SimulationClock(10)
    assert.deepEqual(run(clock, [599 / 600, 0, 0]), [[599], [600], []])
    const jump = clock.advance(0.5)
    assert.equal(jump.discontinuity, true)
    assert.deepEqual(jump.steps, [300])
    const next = clock.advance(301 / 600)
    assert.equal(next.discontinuity, false)
    assert.deepEqual(next.steps, [301])
})

test('a backwards seek and a cleared edit leave the next step on the grid', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.9)
    clock.seek(0.1)
    clock.markEdit()
    clock.clearEdit()
    assert.deepEqual(clock.advance(0.1).steps, [])
    const next = clock.advance(61 / 600)
    assert.equal(next.discontinuity, false)
    assert.deepEqual(next.steps, [61])
})

test('reset clears a pending seek even if the first timestamp is unusable', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.5)
    clock.setLoopDuration(5)
    assert.equal(clock.seekPending, true)
    clock.reset()
    clock.advance(NaN)
    assert.equal(clock.lastStep, null)
    assert.equal(clock.stepsSinceStart, 0)
    assert.deepEqual(run(clock, [0, 1 / 300]), [[0], [1]])
})

test('a change of loop duration seeks to the next render time and keeps going', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.5)
    clock.setLoopDuration(20)
    const after = clock.advance(0)
    assert.equal(after.seek, true)
    assert.deepEqual(after.steps, [])
    assert.deepEqual(clock.advance(1 / 1200).steps, [1])
})

test('an edit mark runs one step only while stopped with no step due, and every render clears it', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.2)
    clock.markEdit()
    const edit = clock.advance(0.2, { stopped: true })
    assert.equal(edit.edit, true)
    assert.deepEqual(edit.steps, [121])
    assert.deepEqual(clock.advance(0.2, { stopped: true }).steps, [], 'the mark is used once')
    clock.markEdit()
    assert.deepEqual(clock.advance(0.2, { stopped: false }).steps, [], 'no step while playing')
    assert.deepEqual(clock.advance(0.2, { stopped: true }).steps, [], 'the render while playing cleared the mark')
    clock.markEdit()
    assert.deepEqual(clock.advance(0.2 + 2 / 600, { stopped: true }).steps, [121, 122],
        'a render with steps due runs only its due steps, and the edit step left the grid where it was')
})

test('paused edits never run the clock ahead, so playback resumes without a pause', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.5)
    for (let i = 0; i < 120; i++) {
        clock.markEdit()
        assert.equal(clock.advance(0.5, { stopped: true }).steps.length, 1)
    }
    assert.equal(clock.lastStep, 300)
    assert.equal(clock.nextStepTime(0.5), 301 / 600)
    let ran = 0
    for (let k = 1; k <= 180; k++) ran += clock.advance(0.5 + k / 600, { stopped: false }).steps.length
    assert.equal(ran, 180, 'every frame after the resume runs its step')
})

test('edits while playing at 120 Hz add no steps: 60 steps a second', () => {
    const clock = new SimulationClock(10)
    let ran = 0
    for (let k = 0; k <= 120; k++) {
        clock.markEdit()
        ran += clock.advance(k / 1200, { stopped: false }).steps.length
    }
    assert.equal(ran, 61)
})

test('the deltaTime of a render is the loop time since the previous render, with the wrap as +1', () => {
    const clock = new SimulationClock(10)
    clock.advance(599 / 600)
    const wrap = clock.advance(0)
    assert.ok(Math.abs(wrap.deltaTime - 1 / 600) < 1e-12, String(wrap.deltaTime))
    assert.deepEqual(wrap.steps, [600])
    const next = clock.advance(1 / 600)
    assert.ok(Math.abs(next.deltaTime - 1 / 600) < 1e-12, String(next.deltaTime))
})

test('large grid steps round trip without stalling queued steps', () => {
    const n = 100 * 2 ** 32
    const g = 29 * 2 ** 32
    const clock = new SimulationClock(n / 60)
    const t = clock.stepTime(g)
    assert.deepEqual(clock.advance(t).steps, [g])
    assert.equal(clock.nextStepTime(t), clock.stepTime(g + 1))
    assert.equal(clock.nextStepTime(t - 0.25 / n), t)
})

test('nextStepTime() gives the loop time of the grid step after the time it is given', () => {
    const clock = new SimulationClock(7.25)
    assert.equal(clock.nextStepTime(0.5), (Math.floor(0.5 * 435 + 1e-6) + 1) / 435)
    clock.advance(434 / 435)
    assert.equal(clock.nextStepTime(434 / 435), 0)
    // Two queued steps: the second steps from the first one's time.
    const first = clock.nextStepTime(0.5)
    assert.equal(clock.nextStepTime(first), (Math.floor(0.5 * 435 + 1e-6) + 2) / 435)
})

test('a change of loop duration with the same steps per loop also seeks', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.5)
    clock.setLoopDuration(10)
    assert.equal(clock.seekPending, true)
    const after = clock.advance(0)
    assert.equal(after.seek, true)
    assert.equal(after.discontinuity, false)
})

test('nextStepTime() wraps negative and positive times into [0, 1) and handles non-finite inputs', () => {
    const clock = new SimulationClock(10)
    assert.equal(clock.nextStepTime(-0.5), 301 / 600)
    assert.equal(clock.nextStepTime(-0.01), 595 / 600)
    assert.equal(clock.nextStepTime(-1 / 600), 0)
    assert.equal(clock.nextStepTime(1.5), 301 / 600)
    for (const bad of [NaN, Infinity, -Infinity, 1e308, undefined]) {
        const t = clock.nextStepTime(bad)
        assert.equal(Number.isFinite(t), true, `unanchored nextStepTime(${String(bad)}) must be finite`)
        assert.ok(t >= 0 && t < 1, `unanchored nextStepTime(${String(bad)}) must be in [0, 1), got ${t}`)
        assert.equal(t, 0)
    }
    clock.advance(0.5)
    for (const bad of [NaN, Infinity, -Infinity, 1e308]) {
        const t = clock.nextStepTime(bad)
        assert.equal(t, 301 / 600, `anchored nextStepTime(${String(bad)}) advances from lastStep`)
    }
})

test('advance() and seek() ignore non-finite timestamps without wedging the clock', () => {
    // Non-finite before start leaves the clock unanchored so the first valid render starts normally.
    const cold = new SimulationClock(10)
    for (const bad of [NaN, Infinity, -Infinity, 1e308]) {
        const res = cold.advance(bad)
        assert.deepEqual(res, { steps: [], start: false, discontinuity: false, seek: false, edit: false, deltaTime: 0 })
        assert.equal(cold.startPending, true)
        assert.equal(cold.lastStep, null)
    }
    const started = cold.advance(0.1)
    assert.equal(started.start, true)
    assert.deepEqual(started.steps, [60])

    // Non-finite after start leaves _lastTime, _lastStep, and pending edit/seek state intact.
    cold.markEdit()
    for (const bad of [NaN, Infinity, -Infinity, 1e308]) {
        const res = cold.advance(bad)
        assert.deepEqual(res, { steps: [], start: false, discontinuity: false, seek: false, edit: false, deltaTime: 0 })
        assert.equal(cold.lastStep, 60)
    }
    const edited = cold.advance(0.1, { stopped: true })
    assert.equal(edited.edit, true)
    assert.deepEqual(edited.steps, [61])
    assert.deepEqual(cold.advance(0.1 + 1 / 600).steps, [61])

    // Non-finite seek() leaves _lastStep and subsequent advances intact.
    for (const bad of [NaN, Infinity, -Infinity, 1e308]) {
        cold.seek(bad)
        assert.equal(cold.lastStep, 61)
    }
    assert.deepEqual(cold.advance(0.1 + 2 / 600).steps, [62])

    // Non-finite advance() while seekPending stays pending until a finite render arrives.
    cold.setLoopDuration(20)
    assert.equal(cold.seekPending, true)
    assert.deepEqual(cold.advance(NaN).steps, [])
    assert.equal(cold.seekPending, true)
    const sought = cold.advance(0.25)
    assert.equal(sought.seek, true)
    assert.equal(cold.lastStep, 300)
})

test('jumpLimit() and stepTime() guard invalid and non-finite inputs', () => {
    for (const bad of [NaN, Infinity, -Infinity, 0, -5, null, undefined]) {
        assert.equal(jumpLimit(bad), 1, `jumpLimit(${String(bad)}) must fall back to 1`)
    }
    const clock = new SimulationClock(10)
    for (const bad of [NaN, Infinity, -Infinity, null, undefined]) {
        assert.equal(clock.stepTime(bad), 0, `stepTime(${String(bad)}) must fall back to 0`)
    }
})

test('advance() normalizes null/non-object options, rejects unsafe >MAX_SAFE_INTEGER timestamps, and treats negative jumps as discontinuities', () => {
    // null / non-object options normalize to { stopped: true } without TypeError
    const clock = new SimulationClock(10)
    const first = clock.advance(0.1, null)
    assert.equal(first.start, true)
    assert.deepEqual(first.steps, [60])
    clock.markEdit()
    const edited = clock.advance(0.1, null)
    assert.equal(edited.edit, true)
    assert.deepEqual(edited.steps, [61])
    assert.deepEqual(clock.advance(0.1, 'invalid').steps, [])

    // Timestamps whose grid step exceeds MAX_SAFE_INTEGER are rejected as unusable
    const unsafeClock = new SimulationClock(10)
    assert.equal(unsafeClock._isUsableTime(1e15), false)
    assert.equal(unsafeClock._isUsableTime(-1e15), false)
    assert.equal(unsafeClock._isUsableTime(Number.MAX_SAFE_INTEGER / 600), false)
    const ignored = unsafeClock.advance(1e15)
    assert.deepEqual(ignored, { steps: [], start: false, discontinuity: false, seek: false, edit: false, deltaTime: 0 })
    assert.equal(unsafeClock.startPending, true)
    assert.equal(unsafeClock.lastStep, null)
    assert.equal(unsafeClock.nextStepTime(1e15), 0)

    // Large negative jump must re-anchor as a discontinuity with deltaTime 0, never negative deltaTime
    const negClock = new SimulationClock(10)
    negClock.advance(0)
    const jump = negClock.advance(-100)
    assert.equal(jump.discontinuity, true)
    assert.equal(jump.deltaTime, 0)
    assert.deepEqual(jump.steps, [-60000])
    assert.equal(negClock.stepsSinceStart, 1)
    assert.equal(negClock.lastStep, -60000)

    // GAP-327: large finite loopDuration stays within safe integer bounds and never wedges advance/seek
    for (const hugeDuration of [1e15, 1e20, 1e308]) {
        const n = stepsPerLoop(hugeDuration)
        assert.equal(Number.isSafeInteger(n), true, `stepsPerLoop(${hugeDuration}) must be a safe integer`)
        const hugeClock = new SimulationClock(hugeDuration)
        assert.equal(Number.isSafeInteger(hugeClock.stepsPerLoop), true)
        assert.equal(hugeClock._isUsableTime(0), true)
        assert.equal(hugeClock._isUsableTime(0.5), true)
        assert.equal(hugeClock._isUsableTime(0.999999), true)
        const started = hugeClock.advance(0.5)
        assert.equal(started.start, true, `advance(0.5) must start on loopDuration=${hugeDuration}`)
        assert.equal(started.steps.length, 1)
        assert.equal(Number.isSafeInteger(started.steps[0]), true)
        hugeClock.seek(0.25)
        assert.equal(Number.isSafeInteger(hugeClock.lastStep), true)
        assert.ok(hugeClock.lastStep < started.steps[0])
    }
    assert.equal(stepsPerLoop(Infinity), 1)
    assert.equal(stepsPerLoop(NaN), 1)
    assert.equal(stepsPerLoop(0), 1)
    assert.equal(stepsPerLoop(-5), 1)
})

test('GAP-785: advance() ignores prototype-inherited stopped option', () => {
    const clock = new SimulationClock(10)
    clock.advance(0.1)
    clock.markEdit()
    const inherited = clock.advance(0.1, Object.create({ stopped: false }))
    assert.equal(inherited.edit, true)
    assert.deepEqual(inherited.steps, [61])

    clock.markEdit()
    const own = clock.advance(0.1, { stopped: false })
    assert.equal(own.edit, false)
    assert.deepEqual(own.steps, [])
})

for (const { name, fn } of tests) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
    } catch (error) {
        console.error(`FAIL: ${name}`)
        console.error(error)
        process.exit(1)
    }
}
