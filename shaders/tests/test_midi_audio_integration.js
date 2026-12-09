/**
 * Integration Tests for MIDI and Audio with Full Pipeline
 *
 * Tests the complete flow: DSL source → compile → pipeline → resolveUniformValue
 */

import { compile } from '../src/lang/index.js'
import { Pipeline, evaluateOscillator, evaluateMidi, evaluateAudio } from '../src/runtime/pipeline.js'
import { MidiState, AudioState } from '../src/runtime/external-input.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { registerOp } from '../src/lang/ops.js'

// Register test ops
registerOp('synth.noise', {
    name: 'noise',
    args: [
        { name: 'scale', type: 'float', default: 10 },
        { name: 'speed', type: 'float', default: 1 }
    ]
})

registerStarterOps(['synth.noise'])

let passCount = 0
let failCount = 0

function test(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
        passCount++
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e.message)
        if (e.stack) console.error(e.stack.split('\n').slice(1, 3).join('\n'))
        failCount++
    }
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message || 'Assertion failed'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
}

function assertApprox(actual, expected, tolerance = 0.01, message) {
    if (Math.abs(actual - expected) > tolerance) {
        throw new Error(`${message || 'Assertion failed'}: expected ~${expected}, got ${actual}`)
    }
}

// Helper to create pipeline with external state
function createTestPipeline() {
    const pipeline = new Pipeline(null, null)
    const midiState = new MidiState()
    const audioState = new AudioState()
    pipeline.setMidiState(midiState)
    pipeline.setAudioState(audioState)
    return { pipeline, midiState, audioState }
}

// ============================================================================
// MIDI Integration Tests
// ============================================================================

console.log('\n=== MIDI Integration ===\n')

test('midi() compiles to runtime config and resolves correctly', () => {
    // Compile DSL with midi()
    // min/max on automation are a normalized [0, 1] sub-range; the absolute
    // output range comes from the consuming parameter's spec.
    const result = compile('search synth\nnoise(scale: midi(channel: 1, min: 0, max: 1)).write(o0)')

    // Get the compiled midi config from the step args
    const scaleArg = result.plans[0].chain[0].args.scale

    // Verify it compiled correctly
    assertEqual(scaleArg.type, 'Midi', 'should have type Midi')
    assertEqual(scaleArg.channel, 1, 'should have channel')
    assertEqual(scaleArg.min, 0, 'should have min')
    assertEqual(scaleArg.max, 1, 'should have max')

    // Now test that it resolves correctly at runtime
    const { pipeline, midiState } = createTestPipeline()

    // Simulate MIDI note on channel 1 (just happened - no decay yet)
    midiState.getChannel(1).key = 60
    midiState.getChannel(1).velocity = 100
    midiState.getChannel(1).gate = 1
    midiState.getChannel(1).time = Date.now()  // Just happened

    // Resolve against a consumer range of 1-10 (velocity mode by default)
    const value = pipeline.resolveUniformValue(scaleArg, 0, { min: 1, max: 10 })

    // velocity mode with no decay: pct = velocity/127 = 100/127
    // mapped to 1-10: 1 + (100/127) * 9 ≈ 8.09
    assertApprox(value, 1 + (100/127) * 9, 0.1, 'should resolve midi value correctly')
})

test('midi with different modes resolves correctly', () => {
    // Compile with gateVelocity mode
    const result = compile('search synth\nnoise(scale: midi(channel: 2, mode: midiMode.gateVelocity, min: 0, max: 1)).write(o0)')
    const scaleArg = result.plans[0].chain[0].args.scale

    assertEqual(scaleArg.mode, 2, 'should have gateVelocity mode (2)')

    const { pipeline, midiState } = createTestPipeline()
    const range = { min: 0, max: 100 }

    // Gate is off - should return min
    midiState.getChannel(2).velocity = 127
    midiState.getChannel(2).gate = 0

    let value = pipeline.resolveUniformValue(scaleArg, 0, range)
    assertEqual(value, 0, 'should return min when gate is off')

    // Gate is on - should return velocity mapped
    midiState.getChannel(2).gate = 1

    value = pipeline.resolveUniformValue(scaleArg, 0, range)
    assertEqual(value, 100, 'should return max when gate is on and velocity is 127')
})

test('midi sensitivity affects trigger falloff', () => {
    // Compile with triggerNote mode and high sensitivity
    const result = compile('search synth\nnoise(scale: midi(channel: 1, mode: midiMode.triggerNote, sensitivity: 5, min: 0, max: 1)).write(o0)')
    const scaleArg = result.plans[0].chain[0].args.scale

    assertEqual(scaleArg.sensitivity, 5, 'should have sensitivity 5')
    assertEqual(scaleArg.mode, 3, 'should have triggerNote mode (3)')

    const { pipeline, midiState } = createTestPipeline()

    // Simulate note that just triggered - no decay yet
    midiState.getChannel(1).key = 127  // Max note
    midiState.getChannel(1).gate = 1
    midiState.getChannel(1).time = Date.now()  // Just happened

    // No decay yet, should get full value
    let value = pipeline.resolveUniformValue(scaleArg, 0)
    assertApprox(value, 1, 0.01, 'should be ~1 at trigger time')

    // Simulate note from 500ms ago - should be fully decayed with sensitivity 5
    // decay = min(1, 500 * 5 * 0.001) = min(1, 2.5) = 1 (fully decayed)
    midiState.getChannel(1).time = Date.now() - 500
    value = pipeline.resolveUniformValue(scaleArg, 0)
    assertEqual(value, 0, 'should be 0 when fully decayed')
})

test('midi resolves from only the exact selected Web MIDI port', () => {
    const result = compile('search synth\nnoise(scale: midi(channel: 1, mode: midiMode.gateVelocity, name: "Launch Control XL", id: "left-id")).write(o0)')
    const scaleArg = result.plans[0].chain[0].args.scale
    const { pipeline, midiState } = createTestPipeline()

    midiState.handleMessage(new Uint8Array([0x90, 60, 32]), { id: 'left-id', name: 'Launch Control XL' })
    midiState.handleMessage(new Uint8Array([0x90, 72, 127]), { id: 'right-id', name: 'Launch Control XL' })

    const value = pipeline.resolveUniformValue(scaleArg, 0)
    assertApprox(value, 32 / 127, 0.01, 'selected port should not be overwritten by its identical sibling')
})

test('name-only midi is inert when duplicate readable names are ambiguous', () => {
    const result = compile('search synth\nnoise(scale: midi(channel: 1, mode: midiMode.gateVelocity, min: 0.25, name: "Launch Control XL")).write(o0)')
    const scaleArg = result.plans[0].chain[0].args.scale
    const { pipeline, midiState } = createTestPipeline()

    midiState.handleMessage(new Uint8Array([0x90, 60, 127]), { id: 'left-id', name: 'Launch Control XL' })
    midiState.handleMessage(new Uint8Array([0x90, 72, 127]), { id: 'right-id', name: 'Launch Control XL' })

    assertEqual(pipeline.resolveUniformValue(scaleArg, 0), 0.25,
        'ambiguous readable name should resolve to the automation minimum')
})

test('midi passes its compiled descriptor directly to port selection', () => {
    const result = compile('search synth\nnoise(scale: midi(channel: 1, name: "Controller", id: "port-id")).write(o0)')
    const descriptor = result.plans[0].chain[0].args.scale
    const pipeline = new Pipeline(null, null)
    let selectedWith = null
    pipeline.setMidiState({
        getPortState(selector) {
            selectedWith = selector
            return null
        }
    })

    pipeline.resolveUniformValue(descriptor, 0)
    assertEqual(selectedWith, descriptor,
        'render path should reuse the compiled descriptor instead of allocating a selector')
})

// ============================================================================
// Audio Integration Tests
// ============================================================================

console.log('\n=== Audio Integration ===\n')

test('audio() compiles to runtime config and resolves correctly', () => {
    // Compile DSL with audio()
    const result = compile('search synth\nnoise(scale: audio(band: audioBand.low, min: 0, max: 1)).write(o0)')

    // Get the compiled audio config from the step args
    const scaleArg = result.plans[0].chain[0].args.scale

    // Verify it compiled correctly
    assertEqual(scaleArg.type, 'Audio', 'should have type Audio')
    assertEqual(scaleArg.band, 0, 'should have low band (0)')
    assertEqual(scaleArg.min, 0, 'should have min')
    assertEqual(scaleArg.max, 1, 'should have max')

    // Now test that it resolves correctly at runtime
    const { pipeline, audioState } = createTestPipeline()

    // Simulate audio input
    audioState.low = 0.5

    // Resolve against a consumer range of 1-10
    const value = pipeline.resolveUniformValue(scaleArg, 0, { min: 1, max: 10 })

    // 0.5 mapped to the consumer range 1-10 is 5.5.
    assertApprox(value, 5.5, 0.01, 'should resolve audio value correctly')
})

test('audio with different bands resolves correctly', () => {
    const bands = [
        { name: 'low', enum: 'audioBand.low', index: 0 },
        { name: 'mid', enum: 'audioBand.mid', index: 1 },
        { name: 'high', enum: 'audioBand.high', index: 2 },
        { name: 'vol', enum: 'audioBand.vol', index: 3 }
    ]

    for (const { name, enum: enumVal, index } of bands) {
        const result = compile(`search synth\nnoise(scale: audio(band: ${enumVal}, min: 0, max: 1)).write(o0)`)
        const scaleArg = result.plans[0].chain[0].args.scale

        assertEqual(scaleArg.band, index, `should have ${name} band (${index})`)

        const { pipeline, audioState } = createTestPipeline()

        // Set the specific band
        audioState[name] = 0.75

        const value = pipeline.resolveUniformValue(scaleArg, 0)
        assertApprox(value, 0.75, 0.01, `should resolve ${name} band correctly`)
    }
})

// ============================================================================
// Combined MIDI + Audio Tests
// ============================================================================

console.log('\n=== Combined MIDI + Audio ===\n')

test('multiple parameters can use different automation sources', () => {
    // Compile with both midi and audio on different parameters
    const result = compile(`search synth
noise(scale: midi(channel: 1, min: 0, max: 1), speed: audio(band: audioBand.mid, min: 0, max: 1)).write(o0)`)

    const step = result.plans[0].chain[0]

    // Check scale uses midi
    const scaleArg = step.args.scale
    assertEqual(scaleArg.type, 'Midi', 'scale should use midi')

    // Check speed uses audio
    const speedArg = step.args.speed
    assertEqual(speedArg.type, 'Audio', 'speed should use audio')

    // Resolve both
    const { pipeline, midiState, audioState } = createTestPipeline()

    midiState.getChannel(1).velocity = 127
    midiState.getChannel(1).gate = 1
    midiState.getChannel(1).time = Date.now()  // Just happened
    audioState.mid = 0.5

    const scaleValue = pipeline.resolveUniformValue(scaleArg, 0, { min: 1, max: 5 })
    const speedValue = pipeline.resolveUniformValue(speedArg, 0, { min: 0.5, max: 2 })

    // scale: 1 + (127/127) * 4 = 5
    assertApprox(scaleValue, 5, 0.01, 'scale should resolve from midi')
    // speed: 0.5 + 0.5 * 1.5 = 1.25
    assertApprox(speedValue, 1.25, 0.01, 'speed should resolve from audio')
})

test('static values still work alongside automation', () => {
    // Compile with mix of static and automated values
    const result = compile(`search synth
noise(scale: 5, speed: midi(channel: 1, min: 0, max: 1)).write(o0)`)

    const step = result.plans[0].chain[0]

    // Check scale is static
    const scaleArg = step.args.scale
    assertEqual(scaleArg, 5, 'scale should be static number')

    // Check speed uses midi
    const speedArg = step.args.speed
    assertEqual(speedArg.type, 'Midi', 'speed should use midi')

    const { pipeline, midiState } = createTestPipeline()

    midiState.getChannel(1).velocity = 64
    midiState.getChannel(1).gate = 1
    midiState.getChannel(1).time = Date.now()  // Just happened

    const scaleValue = pipeline.resolveUniformValue(scaleArg, 0)
    const speedValue = pipeline.resolveUniformValue(speedArg, 0, { min: 0.5, max: 2 })

    assertEqual(scaleValue, 5, 'static value should resolve as-is')
    // 0.5 + (64/127) * 1.5 ≈ 1.26
    assertApprox(speedValue, 0.5 + (64/127) * 1.5, 0.01, 'midi value should resolve correctly')
})

// ============================================================================
// Edge Cases
// ============================================================================

console.log('\n=== Edge Cases ===\n')

test('midi resolves to min when no external state', () => {
    const result = compile('search synth\nnoise(scale: midi(channel: 1, min: 0, max: 1)).write(o0)')
    const scaleArg = result.plans[0].chain[0].args.scale

    // Pipeline without external state
    const pipeline = new Pipeline(null, null)

    const value = pipeline.resolveUniformValue(scaleArg, 0, { min: 5, max: 10 })
    assertEqual(value, 5, 'should return min when no midi state')
})

test('audio resolves to min when no external state', () => {
    const result = compile('search synth\nnoise(scale: audio(band: audioBand.high, min: 0, max: 1)).write(o0)')
    const scaleArg = result.plans[0].chain[0].args.scale

    // Pipeline without external state
    const pipeline = new Pipeline(null, null)

    const value = pipeline.resolveUniformValue(scaleArg, 0, { min: 3, max: 7 })
    assertEqual(value, 3, 'should return min when no audio state')
})

test('oscillator still works correctly', () => {
    // Verify we didn't break osc() when adding midi/audio
    const result = compile('search synth\nnoise(scale: osc(type: oscKind.sine, min: 0, max: 1, speed: 1)).write(o0)')
    const scaleArg = result.plans[0].chain[0].args.scale

    assertEqual(scaleArg.type, 'Oscillator', 'should have oscillator type')

    const pipeline = new Pipeline(null, null)

    // At time 0, sine wave starts at min: oscSine(0) = (1 - cos(0)) * 0.5 = 0
    const value = pipeline.resolveUniformValue(scaleArg, 0, { min: 0, max: 10 })
    assertApprox(value, 0, 0.1, 'oscillator should start at min')

    // At time 0.5, sine wave peaks: oscSine(0.5) = (1 - cos(π)) * 0.5 = 1
    const valueMid = pipeline.resolveUniformValue(scaleArg, 0.5, { min: 0, max: 10 })
    assertApprox(valueMid, 10, 0.1, 'oscillator should peak at max')
})

test('compiled out-of-range bounds produce normalized runtime endpoints', () => {
    const { pipeline, midiState, audioState } = createTestPipeline()
    for (const source of [
        'midi(channel: 1, mode: midiMode.gateVelocity, min: -2, max: 10)',
        'audio(band: audioBand.low, min: -2, max: 10)',
        'osc(type: oscKind.sine, speed: 1, min: -2, max: 10)'
    ]) {
        midiState.getChannel(1).noteOn(60, 127)
        audioState.low = 1
        const compiled = compile(`search synth\nnoise(scale: ${source}).write(o0)`)
        const descriptor = compiled.plans[0].chain[0].args.scale
        assertEqual(descriptor.min, 0, `${descriptor.type} compiled lower bound`)
        assertEqual(descriptor.max, 1, `${descriptor.type} compiled upper bound`)
        assertApprox(pipeline.resolveUniformValue(descriptor, 0.5), 1, 0.001,
            `${descriptor.type} compiled value stays normalized`)
        midiState.getChannel(1).noteOff(60)
        audioState.low = 0
        assertApprox(pipeline.resolveUniformValue(descriptor, 0), 0, 0.001,
            `${descriptor.type} compiled lower endpoint stays normalized`)
    }
})

test('evaluateOscillator guards non-finite normalizedTime across modes 0..6 (GAP-225)', () => {
    for (let oscType = 0; oscType <= 6; oscType++) {
        const osc = { oscType, min: 0.2, max: 0.8, speed: 2, offset: 0.1, seed: 3 }
        const atZero = evaluateOscillator(osc, 0)
        for (const badTime of [NaN, Infinity, -Infinity, undefined]) {
            const val = evaluateOscillator(osc, badTime)
            if (!Number.isFinite(val)) {
                throw new Error(`oscType ${oscType} at ${String(badTime)} returned non-finite ${val}`)
            }
            assertEqual(val, atZero, `oscType ${oscType} at ${String(badTime)} should match normalizedTime=0`)
            if (val < 0.2 - 1e-9 || val > 0.8 + 1e-9) {
                throw new Error(`oscType ${oscType} at ${String(badTime)} out of [0.2, 0.8]: ${val}`)
            }
        }
        const overflowed = evaluateOscillator({ oscType, min: 0.2, max: 0.8, speed: 1e308, offset: 0, seed: 3 }, 10)
        if (!Number.isFinite(overflowed) || overflowed < 0.2 - 1e-9 || overflowed > 0.8 + 1e-9) {
            throw new Error(`oscType ${oscType} with overflowing phase returned invalid ${overflowed}`)
        }
    }
})

test('evaluateMidi normalizes omitted or non-finite min and max to [0, 1] (GAP-225)', () => {
    const midiState = new MidiState()
    midiState.getChannel(1).noteOn(64, 127)
    midiState.getChannel(1).controlChange(1, 64)
    midiState.getChannel(1).pitchBend = 8192
    midiState.getChannel(1).pressure = 64

    assertEqual(evaluateMidi({ channel: 1, mode: 0 }, null, 0), 0, 'null midiState with omitted min returns 0')
    assertEqual(evaluateMidi({ channel: 1, mode: 0, _invalid: true, min: NaN, max: Infinity }, midiState, 0), 0, '_invalid with non-finite min returns 0')

    for (const mode of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        const omitted = evaluateMidi({ channel: 1, mode, cc: 1, nrpn: 0 }, midiState, Date.now())
        if (!Number.isFinite(omitted) || omitted < 0 || omitted > 1) {
            throw new Error(`evaluateMidi mode ${mode} omitted min/max returned invalid ${omitted}`)
        }
        const nonFinite = evaluateMidi({ channel: 1, mode, cc: 1, nrpn: 0, min: NaN, max: Infinity }, midiState, Date.now(), -Infinity, NaN)
        if (!Number.isFinite(nonFinite) || nonFinite < 0 || nonFinite > 1) {
            throw new Error(`evaluateMidi mode ${mode} non-finite min/max returned invalid ${nonFinite}`)
        }
    }
})

test('evaluateAudio normalizes omitted or non-finite min and max to [0, 1] (GAP-225)', () => {
    const audioState = new AudioState()
    audioState.low = 0.5
    audioState.mid = 0.25
    audioState.high = 0.75
    audioState.vol = 0.5
    audioState.raw = 0
    audioState.rawReady = true

    assertEqual(evaluateAudio({ band: 0 }, null), 0, 'null audioState with omitted min returns 0')
    assertEqual(evaluateAudio({ band: 0, _invalid: true, min: NaN, max: Infinity }, audioState), 0, '_invalid with non-finite min returns 0')

    for (const band of [0, 1, 2, 3, 4]) {
        const omitted = evaluateAudio({ band }, audioState)
        if (!Number.isFinite(omitted) || omitted < 0 || omitted > 1) {
            throw new Error(`evaluateAudio band ${band} omitted min/max returned invalid ${omitted}`)
        }
        const nonFinite = evaluateAudio({ band, min: NaN, max: Infinity }, audioState, -Infinity, NaN)
        if (!Number.isFinite(nonFinite) || nonFinite < 0 || nonFinite > 1) {
            throw new Error(`evaluateAudio band ${band} non-finite min/max returned invalid ${nonFinite}`)
        }
    }
})

// ============================================================================
// Summary
// ============================================================================

console.log('\n=== Test Summary ===')
console.log(`Passed: ${passCount}`)
console.log(`Failed: ${failCount}`)

if (failCount > 0) {
    process.exit(1)
}
