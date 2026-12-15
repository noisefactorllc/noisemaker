#!/usr/bin/env node
/**
 * The loop-seam tool in a real browser, at the default size and frames.
 *
 * - A program whose only time term is a sine osc() with speed 1, which has
 *   period 1 in time, has no seam: 0 pixels above 2.
 * - A program whose only time term is a sine osc() with speed 0.25 does not
 *   return to its start, so it has a seam.
 * - The demo's points program moves its particles on every frame, so it has
 *   a seam.
 *
 *   node shaders/tests/test_loop_seam.mjs [--backend webgl2|webgpu]
 */
import assert from 'node:assert/strict'
import { DEFAULT_FRAMES, measureLoopSeam } from '../../scripts/lib/loop-seam.mjs'

const backendArg = process.argv.indexOf('--backend')
const backends = backendArg >= 0 ? [process.argv[backendArg + 1]] : ['webgl2', 'webgpu']

const PROGRAMS = [
    { name: 'a sine osc() of speed 1 has no seam', seam: false, dsl: 'search synth\n\ngradient(rotation: osc(type: oscKind.sine))\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'a sine osc() of speed 0.25 has a seam', seam: true, dsl: 'search synth\n\ngradient(rotation: osc(type: oscKind.sine, speed: 0.25))\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'moving particles have a seam', seam: true, dsl: 'search points, synth, render\n\nperlin()\n  .pointsEmit()\n  .physical()\n  .pointsRender()\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'filter/kaleido wraps time with no seam', seam: false, dsl: 'search synth, filter\n\nperlin()\n  .kaleido()\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'synth/noise + filter/plasticWrap wraps time with no seam', seam: false, dsl: 'search synth, filter\n\nnoise(seed: 1, scaleX: 50, scaleY: 50)\n  .plasticWrap(highlight: 80, lightDirection: vec3(0.2, -0.4, 0.8))\n  .write(o0)\n\nrender(o0)\n' },
    { name: 'filter/dither bayer4x4 repeats on a fixed gradient', seam: false, animated: false, dsl: 'search synth, filter\ntestPattern(pattern: gradient).dither(type: bayer4x4).write(o0)\nrender(o0)' },
    { name: 'filter/dither noise repeats on a fixed gradient', seam: false, animated: true, dsl: 'search synth, filter\ntestPattern(pattern: gradient).dither(type: noise).write(o0)\nrender(o0)' },
    { name: 'filter/osd speed 0 repeats on a fixed input', seam: false, animated: false, dsl: 'search synth, filter\ntestPattern(pattern: colorBars).osd(speed: 0).write(o0)\nrender(o0)' },
    { name: 'filter/osd speed 4 repeats on a fixed input', seam: false, animated: true, dsl: 'search synth, filter\ntestPattern(pattern: colorBars).osd(speed: 4).write(o0)\nrender(o0)' },
    { name: 'filter/osd speed 2.5 repeats on a fixed input', seam: false, animated: true, dsl: 'search synth, filter\ntestPattern(pattern: colorBars).osd(speed: 2.5).write(o0)\nrender(o0)' },
    { name: 'filter/snow paused repeats on a fixed input', seam: false, animated: false, dsl: 'search synth, filter\ntestPattern(pattern: gradient).snow(pause: true).write(o0)\nrender(o0)' },
    { name: 'filter/snow animated repeats on a fixed input', seam: false, animated: true, dsl: 'search synth, filter\ntestPattern(pattern: gradient).snow(pause: false).write(o0)\nrender(o0)' },
]

for (const backend of backends) {
    for (const { name, seam, animated, dsl } of PROGRAMS) {
        const started = Date.now()
        const seekFrames = animated === undefined ? [] : [0, DEFAULT_FRAMES, DEFAULT_FRAMES / 2]
        const { run, backends: measured } = await measureLoopSeam(dsl, { backend, seekFrames })
        assert.equal(run.frames, 600)
        assert.deepEqual(run.size, { width: 96, height: 96 })
        assert.equal(measured.length, 1)
        const [result] = measured
        assert.equal(result.backend, backend)
        if (seam) assert.ok(result.pixelsAbove2 > 0, `${name} (${backend}): ${JSON.stringify(result)}`)
        else assert.equal(result.pixelsAbove2, 0, `${name} (${backend}): ${JSON.stringify(result)}`)
        if (animated !== undefined) {
            const [start, end, middle] = result.seeks
            assert.equal(start.maxDifference, 0, `${name} (${backend}) changed after seeking to phase zero`)
            assert.equal(end.maxDifference, 0, `${name} (${backend}) changed after seeking to phase one`)
            assert.equal(middle.pixelsAbove2 > 0, animated, `${name} (${backend}) unexpected motion at mid-loop`)
        }
        console.log(`PASS ${name} (${backend}): ${result.pixelsAbove2} pixels above 2, ${((Date.now() - started) / 1000).toFixed(1)} s`)
    }
}
