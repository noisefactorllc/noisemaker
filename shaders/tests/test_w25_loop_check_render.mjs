#!/usr/bin/env node
/**
 * Dual-backend GPU verification of the loop check:
 *   1. `points/physical` (noise level, stateful, 1-periodic circular wander)
 *      PASSES on both WebGL2 and WebGPU when noise is observed apart from
 *      accumulated state.
 *   2. Non-periodic control (`points/physical` driven by `osc(speed: 0.25)`)
 *      FAILS on both WebGL2 and WebGPU between phase 0 and phase 1 from
 *      identical initial state S0.
 *   3. `points/flow` (noise level, stateful, TAU-periodic) PASSES on both WebGL2
 *      and WebGPU when noise is observed apart from accumulated state.
 *   4. `synth/noise` with nonzero speed (exact mode via measureLoopSeam)
 *      PASSES on both WebGL2 and WebGPU.
 *
 *   node shaders/tests/test_w25_loop_check_render.mjs [--backend webgl2|webgpu|both]
 */
import assert from 'node:assert/strict'

import {
    measureExactLoopSeam,
    measureNoiseLoopSeam,
} from '../../scripts/lib/w25-loop-check.mjs'

const backendArg = process.argv.indexOf('--backend')
const backend = backendArg >= 0 ? process.argv[backendArg + 1] : 'both'

const PHYSICAL_DSL = [
    'search synth, points, render',
    'solid(color: #ffffff).pointsEmit(stateSize: 64).physical(wander: 1, gravity: 0, wind: 0).pointsRender().write(o0)',
    'render(o0)',
].join('\n')

const NON_PERIODIC_DSL = [
    'search synth, points, render',
    'solid(color: #ffffff).pointsEmit(stateSize: 64).physical(wander: osc(type: oscKind.sine, speed: 0.25, min: 0.1, max: 1), gravity: 0, wind: 0).pointsRender().write(o0)',
    'render(o0)',
].join('\n')

const FLOW_DSL = [
    'search synth, points, render',
    'noise(seed: 1, speed: 0).pointsEmit(stateSize: 64).flow().pointsRender().write(o0)',
    'render(o0)',
].join('\n')

const EXACT_NOISE_DSL = [
    'search synth',
    'noise(speed: 1).write(o0)',
    'render(o0)',
].join('\n')

const physical = await measureNoiseLoopSeam(PHYSICAL_DSL, { backend, width: 96, height: 96, warmupSteps: 2 })
assert.equal(physical.passed, true, `points/physical must pass isolated noise loop check: ${JSON.stringify(physical)}`)
for (const b of physical.backends) {
    assert.equal(b.hasSimulation, true, `points/physical must run as simulation (${b.backend})`)
    assert.ok(Number.isInteger(b.stepsPerLoop) && b.stepsPerLoop >= 1, `points/physical must report clock.stepsPerLoop (${b.backend})`)
    assert.deepEqual(b.probeSteps, [1, 1], `points/physical probe must advance exactly 1 step per phase (${b.backend})`)
    assert.equal(b.pixelsAbove2, 0, `points/physical must have zero noise seam on ${b.backend}: ${JSON.stringify(b)}`)
    console.log(`PASS points/physical isolated noise loop holds (${b.backend}): stepsPerLoop=${b.stepsPerLoop}, probeSteps=${JSON.stringify(b.probeSteps)}, pixelsAbove2=${b.pixelsAbove2}, maxDiff=${b.maxDifference}`)
}

const nonPeriodic = await measureNoiseLoopSeam(NON_PERIODIC_DSL, { backend, width: 96, height: 96, warmupSteps: 2 })
assert.equal(nonPeriodic.passed, false, `non-periodic control must fail noise loop check: ${JSON.stringify(nonPeriodic)}`)
for (const b of nonPeriodic.backends) {
    assert.equal(b.hasSimulation, true, `non-periodic control must run as simulation (${b.backend})`)
    assert.ok(Number.isInteger(b.stepsPerLoop) && b.stepsPerLoop >= 1, `non-periodic control must report clock.stepsPerLoop (${b.backend})`)
    assert.deepEqual(b.probeSteps, [1, 1], `non-periodic control probe must advance exactly 1 step per phase (${b.backend})`)
    assert.ok(b.pixelsAbove2 > 0, `non-periodic control must show seam on ${b.backend}: ${JSON.stringify(b)}`)
    console.log(`PASS non-periodic control failure detected (${b.backend}): stepsPerLoop=${b.stepsPerLoop}, probeSteps=${JSON.stringify(b.probeSteps)}, pixelsAbove2=${b.pixelsAbove2}, maxDiff=${b.maxDifference}`)
}

const flow = await measureNoiseLoopSeam(FLOW_DSL, { backend, width: 96, height: 96, warmupSteps: 2 })
assert.equal(flow.passed, true, `points/flow must pass isolated noise loop check: ${JSON.stringify(flow)}`)
for (const b of flow.backends) {
    assert.equal(b.hasSimulation, true, `points/flow must run as simulation (${b.backend})`)
    assert.ok(Number.isInteger(b.stepsPerLoop) && b.stepsPerLoop >= 1, `points/flow must report clock.stepsPerLoop (${b.backend})`)
    assert.deepEqual(b.probeSteps, [1, 1], `points/flow probe must advance exactly 1 step per phase (${b.backend})`)
    assert.equal(b.pixelsAbove2, 0, `points/flow must have zero noise seam on ${b.backend}: ${JSON.stringify(b)}`)
    console.log(`PASS points/flow isolated noise loop holds (${b.backend}): stepsPerLoop=${b.stepsPerLoop}, probeSteps=${JSON.stringify(b.probeSteps)}, pixelsAbove2=${b.pixelsAbove2}, maxDiff=${b.maxDifference}`)
}

const exact = await measureExactLoopSeam(EXACT_NOISE_DSL, { backend, width: 96, height: 96, frames: 12 })
assert.equal(exact.passed, true, `synth/noise exact check must pass: ${JSON.stringify(exact)}`)
for (const b of exact.backends) {
    assert.equal(b.pixelsAbove2, 0, `synth/noise must have zero seam on ${b.backend}: ${JSON.stringify(b)}`)
    console.log(`PASS synth/noise exact loop holds (${b.backend}): pixelsAbove2=${b.pixelsAbove2}, maxDiff=${b.maxDifference}`)
}
