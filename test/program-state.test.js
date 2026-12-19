/**
 * Tests for ProgramState and Emitter classes
 *
 * Run with: node test/program-state.test.js
 */

import assert from 'assert'
import { Emitter } from '../demo/shaders/lib/emitter.js'
import { ProgramState } from '../demo/shaders/lib/program-state.js'
import { extractEffectsFromDsl } from '../demo/shaders/lib/dsl-utils.js'
import { compile, unparse } from '../shaders/src/lang/index.js'
import { registerOp } from '../shaders/src/lang/ops.js'
import { registerStarterOps } from '../shaders/src/lang/validator.js'
import { stdEnums } from '../shaders/src/lang/std_enums.js'
import { Effect } from '../shaders/src/runtime/effect.js'
import { getEffect, withEffectsMap } from '../shaders/src/runtime/registry.js'
import noiseEffect from '../shaders/effects/synth/noise/definition.js'
import {
    createLegacyEdition,
    registerLegacyEffectInEdition,
    withLegacyEdition
} from '../shaders/src/runtime/shaders-pragma.js'

// ============================================================================
// Emitter Tests
// ============================================================================

console.log('Testing Emitter...')

// Test: on/off/emit basic functionality
{
    const emitter = new Emitter()
    const events = []

    const handler = (data) => events.push(data)
    emitter.on('test', handler)

    emitter.emit('test', { value: 1 })
    emitter.emit('test', { value: 2 })

    assert.strictEqual(events.length, 2)
    assert.deepStrictEqual(events[0], { value: 1 })
    assert.deepStrictEqual(events[1], { value: 2 })

    // Remove handler
    emitter.off('test', handler)
    emitter.emit('test', { value: 3 })

    assert.strictEqual(events.length, 2, 'Handler should not fire after off()')
    console.log('  ✓ on/off/emit basic functionality')
}

// Test: once() fires only once
{
    const emitter = new Emitter()
    let callCount = 0

    emitter.once('single', () => callCount++)

    emitter.emit('single', {})
    emitter.emit('single', {})
    emitter.emit('single', {})

    assert.strictEqual(callCount, 1, 'once() should fire only once')
    console.log('  ✓ once() fires only once')
}

// Test: error in handler doesn't break other handlers
{
    const emitter = new Emitter()
    const results = []

    emitter.on('error-test', () => results.push('first'))
    emitter.on('error-test', () => { throw new Error('Intentional error') })
    emitter.on('error-test', () => results.push('third'))

    // Suppress console.error for this test
    const originalError = console.error
    console.error = () => {}

    emitter.emit('error-test', {})

    console.error = originalError

    assert.strictEqual(results.length, 2, 'Both non-throwing handlers should run')
    assert.strictEqual(results[0], 'first')
    assert.strictEqual(results[1], 'third')
    console.log('  ✓ error in handler does not break other handlers')
}

// Test: removeAllListeners clears correctly
{
    const emitter = new Emitter()
    let count1 = 0
    let count2 = 0

    emitter.on('event1', () => count1++)
    emitter.on('event2', () => count2++)

    emitter.emit('event1', {})
    emitter.emit('event2', {})

    assert.strictEqual(count1, 1)
    assert.strictEqual(count2, 1)

    // Remove only event1 listeners
    emitter.removeAllListeners('event1')
    emitter.emit('event1', {})
    emitter.emit('event2', {})

    assert.strictEqual(count1, 1, 'event1 handler should not fire after removeAllListeners')
    assert.strictEqual(count2, 2, 'event2 handler should still fire')

    // Remove all remaining listeners
    emitter.removeAllListeners()
    emitter.emit('event2', {})

    assert.strictEqual(count2, 2, 'No handlers should fire after removeAllListeners()')
    console.log('  ✓ removeAllListeners clears correctly')
}

// Test: multiple handlers for same event
{
    const emitter = new Emitter()
    const order = []

    emitter.on('multi', () => order.push('A'))
    emitter.on('multi', () => order.push('B'))
    emitter.on('multi', () => order.push('C'))

    emitter.emit('multi', {})

    assert.deepStrictEqual(order, ['A', 'B', 'C'])
    console.log('  ✓ multiple handlers execute in order')
}

console.log('Emitter tests passed!\n')

// ============================================================================
// ProgramState Tests
// ============================================================================

console.log('Testing ProgramState...')

// Test: getValue/setValue basic operations
{
    const state = new ProgramState()

    // Set up a mock step state
    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: {
            globals: {
                brightness: { type: 'float', default: 0, min: -1, max: 1 },
                contrast: { type: 'float', default: 1, min: 0, max: 2 }
            }
        },
        stepIndex: 0,
        values: { brightness: 0, contrast: 1 }
    })

    // Get existing value
    assert.strictEqual(state.getValue('step_0', 'brightness'), 0)
    assert.strictEqual(state.getValue('step_0', 'contrast'), 1)

    // Set value
    state.setValue('step_0', 'brightness', 0.5)
    assert.strictEqual(state.getValue('step_0', 'brightness'), 0.5)

    // Get non-existent step returns undefined
    assert.strictEqual(state.getValue('step_999', 'brightness'), undefined)

    // Get non-existent param returns undefined
    assert.strictEqual(state.getValue('step_0', 'nonexistent'), undefined)

    console.log('  ✓ getValue/setValue basic operations')
}

// Test: emit change event on setValue
{
    const state = new ProgramState()
    const changes = []

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: { scale: { type: 'float', default: 1 } } },
        stepIndex: 0,
        values: { scale: 1 }
    })

    state.on('change', (data) => changes.push(data))

    state.setValue('step_0', 'scale', 2)

    assert.strictEqual(changes.length, 1)
    assert.strictEqual(changes[0].stepKey, 'step_0')
    assert.strictEqual(changes[0].paramName, 'scale')
    assert.strictEqual(changes[0].value, 2)
    assert.strictEqual(changes[0].previousValue, 1)

    console.log('  ✓ emit change event on setValue')
}

// Test: validate float values (clamping)
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: {
            globals: {
                brightness: { type: 'float', default: 0, min: -1, max: 1 }
            }
        },
        stepIndex: 0,
        values: { brightness: 0 }
    })

    // Set value above max
    state.setValue('step_0', 'brightness', 5)
    assert.strictEqual(state.getValue('step_0', 'brightness'), 1, 'Value should be clamped to max')

    // Set value below min
    state.setValue('step_0', 'brightness', -10)
    assert.strictEqual(state.getValue('step_0', 'brightness'), -1, 'Value should be clamped to min')

    // Set value within range
    state.setValue('step_0', 'brightness', 0.5)
    assert.strictEqual(state.getValue('step_0', 'brightness'), 0.5)

    console.log('  ✓ validate float values (clamping)')
}

// Test: validate int values
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.posterize',
        effectDef: {
            globals: {
                levels: { type: 'int', default: 4, min: 2, max: 16 }
            }
        },
        stepIndex: 0,
        values: { levels: 4 }
    })

    // Set float value should be rounded to int
    state.setValue('step_0', 'levels', 7.8)
    assert.strictEqual(state.getValue('step_0', 'levels'), 8, 'Float should be rounded to int')

    // Set value above max
    state.setValue('step_0', 'levels', 100)
    assert.strictEqual(state.getValue('step_0', 'levels'), 16, 'Int should be clamped to max')

    console.log('  ✓ validate int values')
}

// Test: batch() groups events correctly
{
    const state = new ProgramState()
    const changeEvents = []
    const stepChangeEvents = []

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: {
            globals: {
                brightness: { type: 'float', default: 0 },
                contrast: { type: 'float', default: 1 },
                saturation: { type: 'float', default: 1 }
            }
        },
        stepIndex: 0,
        values: { brightness: 0, contrast: 1, saturation: 1 }
    })

    state.on('change', (data) => changeEvents.push(data))
    state.on('stepchange', (data) => stepChangeEvents.push(data))

    state.batch(() => {
        state.setValue('step_0', 'brightness', 0.5)
        state.setValue('step_0', 'contrast', 1.5)
        state.setValue('step_0', 'saturation', 0.8)
    })

    // Individual change events should NOT have fired
    assert.strictEqual(changeEvents.length, 0, 'No individual change events during batch')

    // stepchange event should have fired once with all changes
    assert.strictEqual(stepChangeEvents.length, 1, 'One stepchange event after batch')
    assert.strictEqual(stepChangeEvents[0].stepKey, 'step_0')
    assert.deepStrictEqual(stepChangeEvents[0].values, {
        brightness: 0.5,
        contrast: 1.5,
        saturation: 0.8
    })

    console.log('  ✓ batch() groups events correctly')
}

// Test: nested batches
{
    const state = new ProgramState()
    const stepChangeEvents = []

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: {
            globals: {
                a: { type: 'float', default: 0 },
                b: { type: 'float', default: 0 }
            }
        },
        stepIndex: 0,
        values: { a: 0, b: 0 }
    })

    state.on('stepchange', (data) => stepChangeEvents.push(data))

    state.batch(() => {
        state.setValue('step_0', 'a', 1)
        state.batch(() => {
            state.setValue('step_0', 'b', 2)
        })
        // Should still be batching here
    })

    // Only one stepchange event after all batches complete
    assert.strictEqual(stepChangeEvents.length, 1, 'Nested batch should emit once')
    assert.deepStrictEqual(stepChangeEvents[0].values, { a: 1, b: 2 })

    console.log('  ✓ nested batches')
}

// Test: getStepValues returns all values
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: { a: 1, b: 2, c: 3 }
    })

    const values = state.getStepValues('step_0')
    assert.deepStrictEqual(values, { a: 1, b: 2, c: 3 })

    // Non-existent step returns empty object
    assert.deepStrictEqual(state.getStepValues('step_999'), {})

    console.log('  ✓ getStepValues returns all values')
}

// Test: setStepValues sets multiple values
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: { a: 0, b: 0 }
    })

    state.setStepValues('step_0', { a: 10, b: 20 })

    assert.strictEqual(state.getValue('step_0', 'a'), 10)
    assert.strictEqual(state.getValue('step_0', 'b'), 20)

    console.log('  ✓ setStepValues sets multiple values')
}

// Test: resetStep restores defaults
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: {
            globals: {
                brightness: { type: 'float', default: 0 },
                contrast: { type: 'float', default: 1 }
            }
        },
        stepIndex: 0,
        values: { brightness: 0.8, contrast: 1.5, _skip: false }
    })

    const resetEvents = []
    state.on('reset', (data) => resetEvents.push(data))

    state.resetStep('step_0')

    assert.strictEqual(state.getValue('step_0', 'brightness'), 0, 'Brightness should be reset to default')
    assert.strictEqual(state.getValue('step_0', 'contrast'), 1, 'Contrast should be reset to default')
    assert.strictEqual(resetEvents.length, 1)
    assert.strictEqual(resetEvents[0].stepKey, 'step_0')

    console.log('  ✓ resetStep restores defaults')
}

// Test: resetStep preserves skip flag
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: {
            globals: {
                brightness: { type: 'float', default: 0 }
            }
        },
        stepIndex: 0,
        values: { brightness: 0.8, _skip: true }
    })

    state.resetStep('step_0')

    assert.strictEqual(state.getValue('step_0', 'brightness'), 0)
    assert.strictEqual(state.isSkipped('step_0'), true, 'Skip flag should be preserved')

    console.log('  ✓ resetStep preserves skip flag')
}

// Test: resetStep emits recompileNeeded when a compile-time define param changes
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.halftone',
        effectDef: {
            globals: {
                mode: { type: 'int', define: 'MODE', default: 0 },
                scale: { type: 'float', default: 1 }
            }
        },
        stepIndex: 0,
        values: { mode: 2, scale: 3.5, _skip: false }
    })

    const events = []
    state.on('reset', (data) => events.push(['reset', data.stepKey, state.getValue('step_0', 'mode')]))
    state.on('recompileNeeded', () => events.push(['recompileNeeded', state.getValue('step_0', 'mode')]))

    state.resetStep('step_0')

    assert.strictEqual(state.getValue('step_0', 'mode'), 0)
    assert.strictEqual(state.getValue('step_0', 'scale'), 1)
    assert.deepStrictEqual(events, [
        ['reset', 'step_0', 0],
        ['recompileNeeded', 0]
    ], 'resetStep must emit reset then recompileNeeded when a define param changes')

    // Resetting again when define param already matches default must not emit recompileNeeded
    events.length = 0
    state.setValue('step_0', 'scale', 2.5)
    state.resetStep('step_0')
    assert.strictEqual(state.getValue('step_0', 'scale'), 1)
    assert.deepStrictEqual(events, [
        ['reset', 'step_0', 0]
    ], 'resetStep must not emit recompileNeeded when define params are already at default')

    console.log('  ✓ resetStep emits recompileNeeded only when a define param changes')
}

// Test: resetStep emits recompileNeeded when a define param without a default is cleared
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.custom',
        effectDef: {
            globals: {
                mode: { type: 'int', define: 'MODE' }
            }
        },
        stepIndex: 0,
        values: { mode: 1 }
    })

    let recompiles = 0
    state.on('recompileNeeded', () => { recompiles++ })

    state.resetStep('step_0')
    assert.strictEqual(state.getValue('step_0', 'mode'), undefined)
    assert.strictEqual(recompiles, 1, 'clearing a define param without default must emit recompileNeeded')

    state.resetStep('step_0')
    assert.strictEqual(recompiles, 1, 'second reset with no define change must not emit recompileNeeded')

    console.log('  ✓ resetStep emits recompileNeeded when clearing a defaultless define param')
}

// Test: setSkip/isSkipped
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: {}
    })

    assert.strictEqual(state.isSkipped('step_0'), false)

    state.setSkip('step_0', true)
    assert.strictEqual(state.isSkipped('step_0'), true)

    state.setSkip('step_0', false)
    assert.strictEqual(state.isSkipped('step_0'), false)

    console.log('  ✓ setSkip/isSkipped')
}

// Test: serialize produces valid JSON
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: { brightness: 0.5, _skip: false }
    })

    state._writeTargetOverrides.set(0, 'o1')
    state._readSourceOverrides.set(1, 'fb0')

    const serialized = state.serialize()

    assert.strictEqual(serialized.version, 1)
    assert.ok(serialized.stepStates)
    assert.ok(serialized.stepStates.step_0)
    assert.strictEqual(serialized.stepStates.step_0.effectKey, 'filter.grade')
    assert.strictEqual(serialized.stepStates.step_0.values.brightness, 0.5)
    assert.deepStrictEqual(serialized.overrides.writeTargets, { '0': 'o1' })
    assert.deepStrictEqual(serialized.overrides.readSources, { '1': 'fb0' })

    // Ensure it's valid JSON
    const json = JSON.stringify(serialized)
    const parsed = JSON.parse(json)
    assert.deepStrictEqual(parsed, serialized)

    console.log('  ✓ serialize produces valid JSON')
}

// Test: deserialize restores state
{
    const state = new ProgramState()

    const data = {
        version: 1,
        dsl: '',
        stepStates: {
            step_0: {
                effectKey: 'filter.grade',
                values: { brightness: 0.7, contrast: 1.2 }
            }
        },
        overrides: {
            writeTargets: { '0': 'o2' },
            readSources: { '1': 'fb1' }
        },
        mediaInputs: {},
        textInputs: {}
    }

    // Pre-populate stepStates for deserialize to work (it only overrides existing)
    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: {}
    })

    state.deserialize(data)

    assert.strictEqual(state.getWriteTarget(0), 'o2')
    assert.strictEqual(state.getReadSource(1), 'fb1')
    assert.strictEqual(state._writeTargetOverrides.get(0), 'o2')
    assert.strictEqual(state._readSourceOverrides.get(1), 'fb1')

    console.log('  ✓ deserialize restores state')
}

// Test: structure access methods
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'synth.noise',
        effectDef: { name: 'noise', globals: {} },
        stepIndex: 0,
        values: {}
    })
    state._stepStates.set('step_1', {
        effectKey: 'filter.grade',
        effectDef: { name: 'grade', globals: {} },
        stepIndex: 1,
        values: {}
    })

    state._structure = [
        { effectKey: 'synth.noise', stepIndex: 0 },
        { effectKey: 'filter.grade', stepIndex: 1 }
    ]

    assert.strictEqual(state.stepCount, 2)
    assert.deepStrictEqual(state.getStepKeys(), ['step_0', 'step_1'])

    const structure = state.getStructure()
    assert.strictEqual(structure.length, 2)
    assert.strictEqual(structure[0].effectKey, 'synth.noise')

    // Mutating returned structure shouldn't affect internal state
    structure.push({ effectKey: 'test' })
    assert.strictEqual(state.getStructure().length, 2)

    const effectDef = state.getEffectDef('step_0')
    assert.strictEqual(effectDef.name, 'noise')

    console.log('  ✓ structure access methods')
}

// Test: routing override methods
{
    const state = new ProgramState()

    // Write targets
    state.setWriteTarget(0, 'o1')
    assert.strictEqual(state.getWriteTarget(0), 'o1')
    assert.strictEqual(state.getWriteTarget(1), undefined)

    // Read sources
    state.setReadSource(1, 'fb0')
    assert.strictEqual(state.getReadSource(1), 'fb0')

    // Render target
    state.setRenderTarget('o2')
    assert.strictEqual(state.getRenderTarget(), 'o2')

    // 3D resources
    state.setRead3dVolume(0, 'vol1')
    state.setRead3dGeometry(0, 'geo1')
    state.setWrite3dVolume(1, 'vol2')
    state.setWrite3dGeometry(1, 'geo2')

    assert.strictEqual(state._read3dVolOverrides.get(0), 'vol1')
    assert.strictEqual(state._read3dGeoOverrides.get(0), 'geo1')
    assert.strictEqual(state._write3dVolOverrides.get(1), 'vol2')
    assert.strictEqual(state._write3dGeoOverrides.get(1), 'geo2')

    console.log('  ✓ routing override methods')
}

// Test: oscillator binding unwrapping
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: {
            scale: 1.5,
            brightness: { _varRef: 'osc1', value: 0.3 }  // Oscillator-bound
        }
    })

    // getValue should unwrap oscillator bindings
    assert.strictEqual(state.getValue('step_0', 'scale'), 1.5)
    assert.strictEqual(state.getValue('step_0', 'brightness'), 0.3, 'Should unwrap oscillator binding')

    // getStepValues should also unwrap
    const values = state.getStepValues('step_0')
    assert.strictEqual(values.brightness, 0.3)

    console.log('  ✓ oscillator binding unwrapping')
}

// Test: setValue preserves oscillator binding
{
    const state = new ProgramState()

    state._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: {} },
        stepIndex: 0,
        values: {
            brightness: { _varRef: 'osc1', value: 0.3 }
        }
    })

    // Setting value should preserve the _varRef
    state.setValue('step_0', 'brightness', 0.8)

    const rawValue = state._stepStates.get('step_0').values.brightness
    assert.strictEqual(rawValue._varRef, 'osc1', 'Should preserve oscillator binding')
    assert.strictEqual(rawValue.value, 0.8, 'Should update value within binding')

    console.log('  ✓ setValue preserves oscillator binding')
}

console.log('ProgramState tests passed!\n')

// ============================================================================
// extractEffectsFromDsl Tests
// ============================================================================

// Register effects for compiler tests
registerOp('synth.noise', { name: 'noise', args: [{ name: 'scale', type: 'float', default: 1 }] })
registerOp('filter.grade', { name: 'grade', args: [{ name: 'brightness', type: 'float', default: 0 }] })
registerStarterOps(['synth.noise'])

// A snapshot can change a compile-time define without changing the DSL.
withEffectsMap(new Map([['synth/noise', noiseEffect]]), () => {
    const dsl = 'search synth\nnoise().write(o0)\nrender(o0)'
    for (const scenario of ['same DSL', 'empty DSL', 'standalone']) {
        const renderer = scenario === 'standalone' ? null : { currentDsl: dsl, enums: stdEnums }
        const state = new ProgramState({ renderer })
        state.fromDsl(dsl)
        state.setValue('step_0', 'type', 2)
        const snapshot = state.serialize()
        if (scenario === 'empty DSL') snapshot.dsl = ''
        state.setValue('step_0', 'type', 1)

        const events = []
        state.on('load', () => events.push('load'))
        state.on('recompileNeeded', () => events.push(state.getValue('step_0', 'type')))
        state.deserialize(snapshot)
        assert.deepStrictEqual(events.slice(-2), ['load', 2], scenario)
        assert.strictEqual(events.filter(event => event !== 'load').length, 1, scenario)

        state.setValue('step_0', 'octaves', 5)
        events.length = 0
        state.deserialize(snapshot)
        assert.strictEqual(state.getValue('step_0', 'octaves'), snapshot.stepStates.step_0.values.octaves)
        assert.ok(events.includes('load') && events.every(event => event === 'load'), scenario)
    }
    console.log('  ✓ deserialize recompiles only for changed defines with unchanged or absent DSL')
})

console.log('Testing extractEffectsFromDsl...')

// Test: basic DSL parsing structure
{
    const dsl = 'search synth, filter\n\nnoise().grade().write(o0)\n\nrender(o0)'
    const effects = extractEffectsFromDsl(dsl)
    assert.ok(effects?.length > 0, 'Registered effects must produce a parsed chain')
    const noise = effects.find(e => e.effectKey === 'synth.noise' || e.name === 'noise')
    const grade = effects.find(e => e.effectKey === 'filter.grade' || e.name === 'grade')
    assert.ok(noise, 'Should find noise effect')
    assert.ok(grade, 'Should find grade effect')
    console.log('  ✓ basic DSL parsing (with effects loaded)')
}

// Test: DSL with args
{
    const dsl = 'search synth, filter\n\nnoise(scale: 2).grade(brightness: 0.5).write(o0)\n\nrender(o0)'
    const effects = extractEffectsFromDsl(dsl)
    assert.ok(effects?.length > 0, 'Registered effects must produce a parsed chain')
    const noise = effects.find(e => e.effectKey === 'synth.noise' || e.name === 'noise')
    const grade = effects.find(e => e.effectKey === 'filter.grade' || e.name === 'grade')
    assert.strictEqual(noise?.args?.scale, 2, 'Noise should have scale=2')
    assert.strictEqual(grade?.args?.brightness, 0.5, 'Grade should have brightness=0.5')
    console.log('  ✓ DSL with args (with effects loaded)')
}

// Test: invalid DSL returns null or empty
{
    const effects = extractEffectsFromDsl('this is not valid dsl {{{')
    assert.ok(!effects || effects.length === 0, 'Invalid DSL should return null or empty')

    console.log('  ✓ invalid DSL returns null or empty')
}

// Test: empty DSL returns empty array
{
    const effects = extractEffectsFromDsl('')
    assert.ok(!effects || effects.length === 0, 'Empty DSL should return null or empty')

    for (const nonString of [null, undefined, 123, {}, []]) {
        assert.deepStrictEqual(extractEffectsFromDsl(nonString), [], 'Non-string DSL should return empty array')
    }

    const autoEffects = extractEffectsFromDsl('search synth\n\nnoise(scale: osc()).write(o0)\n\nrender(o0)')
    const autoNoise = autoEffects.find(e => e.effectKey === 'synth.noise' || e.name === 'noise')
    assert.ok(autoNoise && autoNoise.args?.scale && typeof autoNoise.args.scale === 'object', 'Should preserve automation binding in args')
    assert.strictEqual(Object.getPrototypeOf(autoNoise.args), Object.prototype, 'args prototype must remain Object.prototype')

    console.log('  ✓ empty DSL returns null or empty')
}

console.log('extractEffectsFromDsl tests passed!\n')

// ============================================================================
// _skip leak on structure change (classic → stripped)
// ============================================================================

console.log('Testing _skip leak on structure change...')

// Test: _skip must not leak from removed effect to surviving effect
// This tests _rebuildStepStates directly by setting up step states manually,
// bypassing DSL parsing (which requires full effect registration).
//
// Scenario: Classic mode has two "synth.noise" effects:
//   step_0: noise(seed: 1, _skip: true)   ← disabled/hidden
//   step_2: noise(seed: 2, hueRange: 100) ← active
//
// When stripped DSL removes the disabled noise, only one noise remains:
//   step_0: noise(seed: 2, hueRange: 100) ← now occurrence 0
//
// Bug: _preserveValuesByOccurrence maps by effect name + occurrence index.
//   Old occurrence 0 of "synth.noise" had _skip: true.
//   New occurrence 0 of "synth.noise" is the ACTIVE effect.
//   _rebuildStepStates restores _skip: true from the wrong occurrence.
{
    const ps = new ProgramState()

    // Simulate classic mode state: two noise effects
    ps._stepStates.set('step_0', {
        effectKey: 'synth.noise',
        effectDef: {
            globals: {
                seed: { type: 'int', default: 1 },
                hueRange: { type: 'float', default: 0 },
            }
        },
        stepIndex: 0,
        values: { seed: 1, _skip: true }  // disabled noise
    })
    ps._stepStates.set('step_2', {
        effectKey: 'synth.noise',
        effectDef: {
            globals: {
                seed: { type: 'int', default: 1 },
                hueRange: { type: 'float', default: 0 },
            }
        },
        stepIndex: 2,
        values: { seed: 2, hueRange: 100 }  // active noise
    })
    ps._stepStates.set('step_3', {
        effectKey: 'mixer.coalesce',
        effectDef: {
            globals: {}
        },
        stepIndex: 3,
        values: { _skip: true }  // disabled mixer
    })

    // Preserve values (this is what fromDsl does before rebuilding)
    const preserved = ps._preserveValuesByOccurrence()

    // Verify preservation captured correctly
    const noisePreserved = preserved.get('synth.noise')
    assert.strictEqual(noisePreserved.length, 2,
        'Should have 2 preserved noise occurrences')
    assert.strictEqual(noisePreserved[0]._skip, true,
        'Preserved occurrence 0 should have _skip: true')
    assert.strictEqual(noisePreserved[1]._skip, undefined,
        'Preserved occurrence 1 should NOT have _skip')

    // Now rebuild with stripped structure — only the active noise remains
    const strippedEffects = [
        {
            stepIndex: 0,
            effectKey: 'synth.noise',
            args: { seed: 2, hueRange: 100 }
        },
        {
            stepIndex: 1,
            effectKey: 'filter.celShading',
            args: {}
        },
        {
            stepIndex: 2,
            effectKey: 'filter.fxaa',
            args: {}
        }
    ]

    ps._rebuildStepStates(strippedEffects, preserved)

    // The surviving noise(seed:2) is now occurrence 0.
    // It must NOT have _skip: true leaked from the old occurrence 0.
    const skipAfter = ps.getValue('step_0', '_skip')
    const seedAfter = ps.getValue('step_0', 'seed')

    assert.strictEqual(seedAfter, 2,
        `After strip: step_0 should have seed: 2, got seed: ${seedAfter}`)
    assert.ok(skipAfter !== true,
        `BUG: _skip: true leaked from removed noise(seed:1) to surviving noise(seed:2). ` +
        `step_0._skip = ${skipAfter}`)

    console.log('  ✓ _skip does not leak across occurrences on structure change')
}

// Test: setWriteTarget override updates terminal _write step for unparse roundtrip
{
    const dsl = 'search synth, filter\n\nnoise().grade().write(o0)\n\nrender(o0)'
    const compiled = compile(dsl)

    // Verify compiler produced a real _write step
    const plan = compiled.plans[0]
    const lastStep = plan.chain[plan.chain.length - 1]
    assert.strictEqual(lastStep.builtin, true)
    assert.strictEqual(lastStep.op, '_write')
    assert.strictEqual(lastStep.args.tex.name, 'o0')

    // Apply override to change write target from o0 to o3
    const state = new ProgramState()
    state.setWriteTarget(0, 'o3')
    state._applyRoutingOverridesToCompiled(compiled)

    // Both plan.write and the terminal _write step should be updated
    assert.strictEqual(plan.write.name, 'o3')
    assert.strictEqual(plan.write.kind, 'output')
    assert.strictEqual(lastStep.args.tex.name, 'o3')
    assert.strictEqual(lastStep.args.tex.kind, 'output')

    // Unparse should emit .write(o3), not .write(o0)
    const output = unparse(compiled)
    assert.ok(output.includes('.write(o3)'), `Expected .write(o3) in output, got: ${output}`)
    assert.ok(!output.includes('.write(o0)'), `Should not contain .write(o0), got: ${output}`)

    console.log('  ✓ setWriteTarget override updates terminal _write step for unparse roundtrip')
}

// Test: setWriteTarget override on multi-write chain updates only terminal _write
{
    const dsl = 'search synth, filter\n\nnoise().write(o0).grade().write(o1)\n\nrender(o0)'
    const compiled = compile(dsl)

    const plan = compiled.plans[0]
    // Chain: noise -> _write(o0) -> grade -> _write(o1)
    assert.strictEqual(plan.chain.length, 4)
    assert.strictEqual(plan.chain[1].op, '_write')
    assert.strictEqual(plan.chain[1].args.tex.name, 'o0')
    assert.strictEqual(plan.chain[3].op, '_write')
    assert.strictEqual(plan.chain[3].args.tex.name, 'o1')

    // Override terminal write target from o1 to o5
    const state = new ProgramState()
    state.setWriteTarget(0, 'o5')
    state._applyRoutingOverridesToCompiled(compiled)

    // Terminal _write step should be o5, mid-chain _write should remain o0
    assert.strictEqual(plan.chain[3].args.tex.name, 'o5')
    assert.strictEqual(plan.chain[1].args.tex.name, 'o0', 'Mid-chain write should be unchanged')

    const output = unparse(compiled)
    assert.ok(output.includes('.write(o5)'), `Expected .write(o5) in output, got: ${output}`)
    assert.ok(output.includes('.write(o0)'), `Expected mid-chain .write(o0) preserved, got: ${output}`)

    console.log('  ✓ setWriteTarget override on multi-write chain updates only terminal _write')
}

// ============================================================================
// Shaders 1 Legacy Edition Isolation Tests
// ============================================================================

console.log('\nTesting ProgramState with shaders 1 legacy editions...')

{
    class LegacyCaustic extends Effect {
        name = 'Caustic'
        namespace = 'classicNoisedeck'
        func = 'caustic'
        starter = true
        globals = {
            scale: { type: 'float', default: 25, min: 1, max: 100 },
            legacyGain: { type: 'float', default: 1.0, min: 0, max: 4 },
            mode: {
                type: 'int',
                default: 0,
                choices: { soft: 0, sharp: 1 }
            }
        }
        passes = [{ name: 'main', program: 'caustic', inputs: {}, outputs: { fragColor: 'outputTex' } }]
    }

    class LegacyTint extends Effect {
        name = 'LegacyTint'
        namespace = 'classicNoisedeck'
        func = 'legacyTint'
        starter = false
        globals = {
            legacyMix: { type: 'float', default: 0.5, min: 0, max: 1 }
        }
        passes = [{ name: 'main', program: 'legacyTint', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }]
    }

    const edition = createLegacyEdition('1', { kind: 'host-provider', manifest: {} }, stdEnums)
    registerLegacyEffectInEdition(edition, {
        namespace: 'classicNoisedeck',
        name: 'caustic',
        instance: new LegacyCaustic()
    })
    registerLegacyEffectInEdition(edition, {
        namespace: 'classicNoisedeck',
        name: 'legacyTint',
        instance: new LegacyTint()
    })

    const dsl = 'search classicNoisedeck\nshaders 1\ncaustic(scale: 40, legacyGain: 2.5, mode: sharp).write(o0)\nrender(o0)'

    // Confirm 2.x global registry does not know the retired 1.x effect beforehand
    assert.strictEqual(getEffect('caustic'), undefined)
    assert.strictEqual(getEffect('classicNoisedeck/caustic'), undefined)
    assert.strictEqual(getEffect('classicNoisedeck.caustic'), undefined)

    const renderer = {
        _legacyEditions: new Map([['1', edition]]),
        _loadedEffects: new Map(),
        currentDsl: dsl,
        enums: stdEnums
    }
    const state = new ProgramState({ renderer })

    // Listeners emitted by fromDsl must run after withLegacyEdition exits
    let listenerSawLegacyGlobal = null
    state.on('load', () => {
        listenerSawLegacyGlobal = Boolean(getEffect('classicNoisedeck/caustic'))
    })

    state.fromDsl(dsl)

    assert.strictEqual(listenerSawLegacyGlobal, false, 'Event listeners must execute with 2.x globals restored')
    assert.deepStrictEqual(state.getCompiled()?.diagnostics || [], [])
    assert.strictEqual(state.getStructure().length, 2, 'Expected caustic + _write steps')
    assert.strictEqual(state.getStructure()[0].effectKey, 'classicNoisedeck.caustic')
    assert.strictEqual(state.getStructure()[0].name, 'caustic')
    assert.strictEqual(state.getEffectDef('step_0')?.func, 'caustic')
    assert.strictEqual(state.getValue('step_0', 'scale'), 40)
    assert.strictEqual(state.getValue('step_0', 'legacyGain'), 2.5)
    assert.strictEqual(state.getValue('step_0', 'mode'), 1)

    // setValue validates and clamps against the 1.x effect definition
    state.setValue('step_0', 'scale', 65)
    state.setValue('step_0', 'legacyGain', 10)
    assert.strictEqual(state.getValue('step_0', 'scale'), 65)
    assert.strictEqual(state.getValue('step_0', 'legacyGain'), 4, 'legacyGain should clamp to 1.x max')

    // toDsl rewrites against the isolated 1.x edition and preserves shaders 1 + 1.x enum formatting
    const rewritten = state.toDsl()
    assert.ok(rewritten.includes('shaders 1'), `Expected shaders 1 pragma in rewritten DSL:\n${rewritten}`)
    assert.ok(rewritten.includes('scale: 65'), `Expected scale: 65 in rewritten DSL:\n${rewritten}`)
    assert.ok(rewritten.includes('legacyGain: 4'), `Expected legacyGain: 4 in rewritten DSL:\n${rewritten}`)
    assert.ok(rewritten.includes('mode: sharp'), `Expected 1.x choice enum formatted as sharp in rewritten DSL:\n${rewritten}`)
    const recompiled = withLegacyEdition(edition, () => compile(rewritten))
    assert.deepStrictEqual(recompiled.diagnostics || [], [])

    // wouldChangeStructure, insertStep, deleteStep, getSeed/setSeed, and deserialize use the isolated edition
    assert.strictEqual(state.wouldChangeStructure(rewritten), false)
    renderer.currentDsl = rewritten

    const inserted = state.insertStep(0, 'classicNoisedeck/legacyTint')
    assert.strictEqual(inserted.success, true, `insertStep failed: ${inserted.error}`)
    assert.ok(inserted.newDsl.includes('shaders 1'))
    assert.ok(inserted.newDsl.includes('legacyTint'))
    assert.strictEqual(state.getEffectDef('step_1')?.func, 'legacyTint')
    const starterInsert = state.insertStep(0, 'classicNoisedeck/caustic')
    assert.strictEqual(starterInsert.success, false, 'insertStep must reject 1.x starter mid-chain')
    renderer.currentDsl = inserted.newDsl

    const seededDsl = state.setSeed(42)
    assert.ok(seededDsl.includes('shaders 1'))
    assert.strictEqual(state.getSeed(), 42)
    assert.strictEqual(state.getBinding('step_0', 'scale'), null)

    const snapshot = state.serialize()
    const deleted = state.deleteStep(1)
    assert.strictEqual(deleted.success, true, `deleteStep failed: ${deleted.error}`)
    assert.ok(!deleted.newDsl.includes('legacyTint'))
    renderer.currentDsl = deleted.newDsl

    let recompileFired = false
    state.on('recompileNeeded', () => { recompileFired = true })
    state.deserialize(snapshot)
    assert.strictEqual(recompileFired, true, 'deserialize restoring added 1.x step must emit recompileNeeded')
    assert.strictEqual(state.getEffectDef('step_1')?.func, 'legacyTint')

    // Verify 2.x global registries remained completely isolated throughout
    assert.strictEqual(getEffect('caustic'), undefined)
    assert.strictEqual(getEffect('classicNoisedeck/caustic'), undefined)
    assert.strictEqual(getEffect('classicNoisedeck.caustic'), undefined)
    assert.strictEqual(getEffect('legacyTint'), undefined)
    assert.strictEqual(getEffect('classicNoisedeck/legacyTint'), undefined)
    assert.strictEqual(stdEnums.classicNoisedeck?.caustic, undefined)
    const outsideCompile = compile(dsl)
    assert.ok(
        (outsideCompile.diagnostics || []).some(d => d.code === 'S001'),
        'Compiling shaders 1 DSL outside withLegacyEdition must still not see isolated 1.x effects'
    )

    console.log('  ✓ fromDsl, setValue, toDsl, step edits, seeds, and deserialize use isolated shaders 1 edition without mutating 2.x globals')
}

{
    // Switching between 2.x and shaders 1 editions refreshes effectDef even when effectKey matches
    class LegacyNoise extends Effect {
        name = 'LegacyNoise'
        namespace = 'synth'
        func = 'noise'
        starter = true
        globals = {
            legacyOnlyParam: { type: 'float', default: 7, min: 0, max: 10 }
        }
        passes = [{ name: 'main', program: 'noise', inputs: {}, outputs: { fragColor: 'outputTex' } }]
    }

    const edition = createLegacyEdition('1', { kind: 'host-provider', manifest: {} }, stdEnums)
    registerLegacyEffectInEdition(edition, {
        namespace: 'synth',
        name: 'noise',
        instance: new LegacyNoise()
    })

    const dsl2x = 'search synth\nnoise().write(o0)\nrender(o0)'
    const dsl1x = 'search synth\nshaders 1\nnoise(legacyOnlyParam: 3).write(o0)\nrender(o0)'
    const renderer = {
        _legacyEditions: new Map([['1', edition]]),
        _loadedEffects: new Map(),
        currentDsl: dsl2x,
        enums: stdEnums
    }
    const state = new ProgramState({ renderer })
    state.fromDsl(dsl2x)
    assert.strictEqual(state.wouldChangeStructure(dsl1x), true, 'Edition change must report structure change')

    renderer.currentDsl = dsl1x
    state.fromDsl(dsl1x)
    assert.ok(state.getEffectDef('step_0')?.globals?.legacyOnlyParam, 'Expected 1.x effectDef after switching from 2.x to shaders 1')
    assert.strictEqual(state.getValue('step_0', 'legacyOnlyParam'), 3)

    // Invalid shaders pragma version falls back cleanly without throwing from edition resolution
    state.fromDsl('search classicNoisedeck\nshaders 999\nrender(o0)')
    assert.strictEqual(state.getCompiled(), null)

    console.log('  ✓ switching editions refreshes step effectDef and invalid pragmas fail cleanly')
}

// ============================================================================
// Search Directive Preservation in deleteStep and insertStep
// ============================================================================

console.log('\nTesting ProgramState search directive preservation...')

{
    const casesWithFilter = [
        ['trailing-comment', 'search synth, filter // note\nnoise().grade().write(o0)\nrender(o0)'],
        ['multiline-search', 'search synth,\n  filter\nnoise().grade().write(o0)\nrender(o0)'],
        ['semicolon-search', 'search synth, filter; noise().grade().write(o0)\nrender(o0)'],
        ['block-comment-fake-search', '/*\nsearch bogus\n*/\nsearch synth, filter\nnoise().grade().write(o0)\nrender(o0)']
    ]

    for (const [label, dsl] of casesWithFilter) {
        // deleteStep preserves parsed searchNamespaces
        const delRenderer = { _loadedEffects: new Map(), currentDsl: dsl, enums: stdEnums }
        const delState = new ProgramState({ renderer: delRenderer })
        delState.fromDsl(dsl)
        const deleted = delState.deleteStep(1)
        assert.strictEqual(deleted.success, true, `${label} deleteStep failed: ${deleted.error}`)
        assert.match(deleted.newDsl, /^search synth, filter$/m, `${label} deleteStep header corrupted:\n${deleted.newDsl}`)
        const delCompiled = compile(deleted.newDsl)
        assert.deepStrictEqual(delCompiled.diagnostics || [], [], `${label} deleteStep reparse diagnostics`)
        assert.deepStrictEqual(delCompiled.searchNamespaces, ['synth', 'filter'], `${label} deleteStep searchNamespaces`)

        // insertStep when namespace is already present does not duplicate or corrupt header
        const insRenderer = { _loadedEffects: new Map(), currentDsl: dsl, enums: stdEnums }
        const insState = new ProgramState({ renderer: insRenderer })
        insState.fromDsl(dsl)
        const inserted = insState.insertStep(0, 'filter/grade')
        assert.strictEqual(inserted.success, true, `${label} insertStep (existing ns) failed: ${inserted.error}`)
        assert.match(inserted.newDsl, /^search synth, filter$/m, `${label} insertStep (existing ns) header corrupted:\n${inserted.newDsl}`)
        const insCompiled = compile(inserted.newDsl)
        assert.deepStrictEqual(insCompiled.diagnostics || [], [], `${label} insertStep (existing ns) reparse diagnostics`)
        assert.deepStrictEqual(insCompiled.searchNamespaces, ['synth', 'filter'], `${label} insertStep (existing ns) searchNamespaces`)
    }

    const casesAppendingFilter = [
        ['trailing-comment', 'search synth // note\nnoise().write(o0)\nrender(o0)', ['synth', 'filter']],
        ['multiline-search', 'search synth,\n  mixer\nnoise().write(o0)\nrender(o0)', ['synth', 'mixer', 'filter']],
        ['semicolon-search', 'search synth; noise().write(o0)\nrender(o0)', ['synth', 'filter']],
        ['block-comment-fake-search', '/*\nsearch bogus\n*/\nsearch synth\nnoise().write(o0)\nrender(o0)', ['synth', 'filter']]
    ]

    for (const [label, dsl, expectedNs] of casesAppendingFilter) {
        const renderer = { _loadedEffects: new Map(), currentDsl: dsl, enums: stdEnums }
        const state = new ProgramState({ renderer })
        state.fromDsl(dsl)
        const inserted = state.insertStep(0, 'filter/grade')
        assert.strictEqual(inserted.success, true, `${label} insertStep (append ns) failed: ${inserted.error}`)
        assert.match(
            inserted.newDsl,
            new RegExp(`^search ${expectedNs.join(', ')}$`, 'm'),
            `${label} insertStep (append ns) header corrupted:\n${inserted.newDsl}`
        )
        const reparsed = compile(inserted.newDsl)
        assert.deepStrictEqual(reparsed.diagnostics || [], [], `${label} insertStep (append ns) reparse diagnostics`)
        assert.deepStrictEqual(reparsed.searchNamespaces, expectedNs, `${label} insertStep (append ns) searchNamespaces`)
    }

    console.log('  ✓ deleteStep and insertStep preserve parsed searchNamespaces across comments, newlines, and semicolons')
}

// Test: GAP-246 color/float/vector validation, default cloning, own-property lookups, and null guards
{
    assert.doesNotThrow(() => new ProgramState(null))
    const ps = new ProgramState(null)
    assert.doesNotThrow(() => ps.deserialize(null))
    assert.doesNotThrow(() => ps.deserialize(undefined))

    // Shorthand #RGB, full #RRGGBB, and 8-digit #RRGGBBAA hex colors, plus invalid hex fallback without aliasing default
    const colorDefault = [0.25, 0.5, 0.75]
    const colorSpec = { type: 'color', default: colorDefault }
    assert.deepStrictEqual(ps._validateValue('#f00', colorSpec), [1, 0, 0])
    assert.deepStrictEqual(ps._validateValue('#0a5', colorSpec), [0, 0xaa / 255, 0x55 / 255])
    assert.deepStrictEqual(ps._validateValue('#336699', colorSpec), [0x33 / 255, 0x66 / 255, 0x99 / 255])
    assert.deepStrictEqual(ps._validateValue('#336699cc', colorSpec), [0x33 / 255, 0x66 / 255, 0x99 / 255])
    for (const badHex of ['#zzzzzz', '#12', '#1234', '#1234567', '#123456789', '#336699zz', '#', '#12g']) {
        const res = ps._validateValue(badHex, colorSpec)
        assert.deepStrictEqual(res, colorDefault, `bad hex ${badHex} should fall back to default`)
        assert.notStrictEqual(res, colorDefault, `bad hex ${badHex} must clone default array`)
    }
    // Public setValue / getValue regression for 8-digit hex color RGB extraction and malformed hex guard
    ps._stepStates.set('colorStep', {
        effectKey: 'filter.grade',
        effectDef: { globals: { tint: { type: 'color', default: [0, 0, 0] } } },
        stepIndex: 0,
        values: { tint: [0, 0, 0] }
    })
    ps.setValue('colorStep', 'tint', '#336699cc')
    assert.deepStrictEqual(ps.getValue('colorStep', 'tint'), [0.2, 0.4, 0.6],
        'public setValue/getValue must preserve 8-digit hex RGB extraction')
    ps.setValue('colorStep', 'tint', '#336699zz')
    assert.deepStrictEqual(ps.getValue('colorStep', 'tint'), [0, 0, 0],
        'public setValue/getValue must fall back to finite default on malformed 8-digit hex')
    const shortColor = ps._validateValue([0.5], colorSpec)
    assert.deepStrictEqual(shortColor, [0.5, 0.5, 0.75])
    const nonFiniteColor = ps._validateValue([Infinity, NaN, 0.1], colorSpec)
    assert.deepStrictEqual(nonFiniteColor, [0.25, 0.5, 0.1])

    // Float rejects Infinity / -Infinity / NaN and clamps finite values
    const floatSpec = { type: 'float', default: 1.5, min: 0, max: 10 }
    assert.strictEqual(ps._validateValue(Infinity, floatSpec), 1.5)
    assert.strictEqual(ps._validateValue(-Infinity, floatSpec), 1.5)
    assert.strictEqual(ps._validateValue(NaN, floatSpec), 1.5)
    assert.strictEqual(ps._validateValue(Infinity, { type: 'float', default: 2 }), 2)
    assert.strictEqual(ps._validateValue(5, floatSpec), 5)

    // Vectors pad to exact length, reject non-finite entries, and clone defaults
    const vec2Def = [1, 2]
    const vec3Def = [0.1, 0.2, 0.3]
    const vec4Def = [1, 2, 3, 4]
    assert.deepStrictEqual(ps._validateValue([7], { type: 'vec2', default: vec2Def }), [7, 2])
    assert.deepStrictEqual(ps._validateValue([1], { type: 'vec3', default: vec3Def }), [1, 0.2, 0.3])
    assert.deepStrictEqual(ps._validateValue([Infinity, 1, -Infinity], { type: 'vec3', default: vec3Def }), [0.1, 1, 0.3])
    assert.deepStrictEqual(ps._validateValue([9, NaN], { type: 'vec4', default: vec4Def }), [9, 2, 3, 4])
    const fallbackVec3 = ps._validateValue('not-an-array', { type: 'vec3', default: vec3Def })
    assert.deepStrictEqual(fallbackVec3, vec3Def)
    assert.notStrictEqual(fallbackVec3, vec3Def, 'vec3 fallback must clone default array')

    // Own-property isolation in getValue / setValue
    ps._stepStates.set('step_0', {
        effectKey: 'filter.grade',
        effectDef: { globals: { x: { type: 'float', default: 0 } } },
        stepIndex: 0,
        values: { x: 1 }
    })
    assert.strictEqual(ps.getValue('step_0', 'toString'), undefined)
    assert.strictEqual(ps.getValue('step_0', 'constructor'), undefined)
    assert.strictEqual(ps.getValue('step_0', 'valueOf'), undefined)
    ps.setValue('step_0', 'toString', 'literal')
    assert.strictEqual(ps.getValue('step_0', 'toString'), 'literal')
    ps.setValue('step_0', '__proto__', { polluted: true })
    assert.strictEqual(Object.getPrototypeOf(ps._stepStates.get('step_0').values), Object.prototype)
    assert.strictEqual(ps.getValue('step_0', 'polluted'), undefined)

    console.log('  ✓ ProgramState color/float/vector validation, default cloning, own-property lookups, and null guards (GAP-246)')
}

// _validateValue Symbol/null-prototype handling, setStepValues null/non-object guards,
// and _flushBatchedChanges __proto__ own-property isolation (GAP-358)
{
    const ps = new ProgramState()
    const np = Object.create(null)
    const throwingToString = { toString() { throw new Error('boom') } }

    assert.strictEqual(ps._validateValue(Symbol('f'), { type: 'float', default: 0.5 }), 0.5)
    assert.strictEqual(ps._validateValue(np, { type: 'float', default: 0.5 }), 0.5)
    assert.strictEqual(ps._validateValue(throwingToString, { type: 'float', default: 0.5 }), 0.5)
    assert.strictEqual(ps._validateValue(Symbol('f'), { type: 'float', default: np }), 0)
    assert.deepStrictEqual(ps._validateValue([Symbol('x'), np], { type: 'vec2', default: [0.25, 0.75] }), [0.25, 0.75])
    assert.deepStrictEqual(ps._validateValue([Symbol('r'), np, throwingToString], { type: 'vec3', default: [0.1, 0.2, 0.3] }), [0.1, 0.2, 0.3])
    assert.deepStrictEqual(ps._validateValue([Symbol('x'), 2, np, 4], { type: 'vec4', default: [1, 2, 3, 4] }), [1, 2, 3, 4])
    assert.deepStrictEqual(ps._validateValue([Symbol('r'), np, 0.5], { type: 'color', default: [0.1, 0.2, 0.3] }), [0.1, 0.2, 0.5])
    assert.deepStrictEqual(ps._validateValue([Symbol('x'), np], { type: 'vec2', default: [Symbol('d'), np] }), [0, 0])

    assert.doesNotThrow(() => ps.setStepValues('step_0', null))
    assert.doesNotThrow(() => ps.setStepValues('step_0', undefined))
    assert.doesNotThrow(() => ps.setStepValues('step_0', 42))
    assert.doesNotThrow(() => ps.setStepValues('step_0', 'bad'))

    let emitted = null
    ps.on('stepchange', (ev) => { emitted = ev })
    ps.batch(() => {
        ps.setValue('step_0', '__proto__', { polluted: 1 })
    })
    assert.ok(emitted, 'batched __proto__ write must still emit stepchange')
    assert.strictEqual(Object.getPrototypeOf(emitted.values), Object.prototype)
    assert.strictEqual(Object.hasOwn(emitted.values, '__proto__'), true)
    assert.strictEqual(emitted.values.polluted, undefined)
    assert.strictEqual(Object.getPrototypeOf(emitted.previousValues), Object.prototype)
    assert.strictEqual(Object.hasOwn(emitted.previousValues, '__proto__'), true)

    console.log('  ✓ ProgramState _validateValue Symbol/null-prototype, setStepValues null/non-object, and _flushBatchedChanges __proto__ guards (GAP-358)')
}

// Test: GAP-426 deserialize restores numeric keys for routing, media, and text override maps
{
    const dsl2d = [
        'search synth',
        'noise().write(o1)',
        'read(o1).write(o0)',
        'render(o0)'
    ].join('\n')

    const before2d = new ProgramState({ renderer: { currentDsl: dsl2d, enums: null, pipeline: null } })
    before2d.fromDsl(dsl2d)
    before2d.setWriteTarget(0, 'o2')
    before2d.setWriteStepTarget(1, 'o3')
    before2d.setReadSource(2, 'o2')
    before2d.setMediaInput(0, { type: 'image', textureId: 'tex_0', filename: 'a.png' })
    before2d.setTextInput(0, { text: 'hello', font: 'sans' })

    const dsl2dBefore = before2d.toDsl()
    const snapshot2d = JSON.parse(JSON.stringify(before2d.serialize()))

    const after2d = new ProgramState({ renderer: { currentDsl: dsl2d, enums: null, pipeline: null } })
    after2d.deserialize(snapshot2d)

    assert.strictEqual(after2d.getWriteTarget(0), 'o2', 'getWriteTarget(0) must survive deserialize')
    assert.strictEqual(after2d.getWriteStepTarget(1), 'o3', 'getWriteStepTarget(1) must survive deserialize')
    assert.strictEqual(after2d.getReadSource(2), 'o2', 'getReadSource(2) must survive deserialize')
    assert.deepStrictEqual(after2d.getMediaInput(0), { type: 'image', textureId: 'tex_0', filename: 'a.png' })
    assert.deepStrictEqual(after2d.getTextInput(0), { text: 'hello', font: 'sans' })
    assert.strictEqual(after2d.toDsl(), dsl2dBefore, '2D routing overrides in toDsl() must survive deserialize')

    const dsl3d = [
        'search synth',
        'read3d(vol0, geo0).write3d(vol1, geo1)',
        'noise().write(o0)',
        'render(o0)'
    ].join('\n')

    const before3d = new ProgramState({ renderer: { currentDsl: dsl3d, enums: null, pipeline: null } })
    before3d.fromDsl(dsl3d)
    before3d.setRead3dVolume(0, 'vol2')
    before3d.setRead3dGeometry(0, 'geo2')
    before3d.setWrite3dVolume(1, 'vol3')
    before3d.setWrite3dGeometry(1, 'geo3')

    const dsl3dBefore = before3d.toDsl()
    assert.ok(dsl3dBefore.includes('read3d(vol2, geo2)'), `expected overridden read3d in:\n${dsl3dBefore}`)
    assert.ok(dsl3dBefore.includes('.write3d(vol3, geo3)'), `expected overridden write3d in:\n${dsl3dBefore}`)

    const snapshot3d = JSON.parse(JSON.stringify(before3d.serialize()))
    const after3d = new ProgramState({ renderer: { currentDsl: dsl3d, enums: null, pipeline: null } })
    after3d.deserialize(snapshot3d)

    assert.strictEqual(after3d._read3dVolOverrides.get(0), 'vol2')
    assert.strictEqual(after3d._read3dGeoOverrides.get(0), 'geo2')
    assert.strictEqual(after3d._write3dVolOverrides.get(1), 'vol3')
    assert.strictEqual(after3d._write3dGeoOverrides.get(1), 'geo3')
    assert.strictEqual(after3d.toDsl(), dsl3dBefore, '3D routing overrides in toDsl() must survive deserialize')

    // Non-numeric and malformed map sections stay safe and preserve non-index string keys
    const customState = new ProgramState()
    assert.doesNotThrow(() => customState.deserialize({
        version: 1,
        dsl: '',
        overrides: {
            writeTargets: { '0': 'o1', customKey: 'o4' },
            readSources: null,
            writeStepTargets: ['ignored']
        },
        mediaInputs: 'bad',
        textInputs: null
    }))
    assert.strictEqual(customState.getWriteTarget(0), 'o1')
    assert.strictEqual(customState.getWriteTarget('customKey'), 'o4')
    assert.strictEqual(customState._readSourceOverrides.size, 0)
    assert.strictEqual(customState._writeStepTargetOverrides.size, 0)
    assert.strictEqual(customState._mediaInputs.size, 0)
    assert.strictEqual(customState._textInputs.size, 0)

    console.log('  ✓ ProgramState.deserialize restores numeric keys for routing, media, and text override maps (GAP-426)')
}

// Test: GAP-427 fromDsl clears stale _skip flag on same-structure DSL reload without _skip
{
    const skippedDsl = 'search synth\nnoise(_skip: true).write(o0)\nrender(o0)'
    const activeDsl = 'search synth\nnoise().write(o0)\nrender(o0)'
    const host = { currentDsl: skippedDsl, enums: null, pipeline: null }
    const ps = new ProgramState({ renderer: host })

    ps.fromDsl(skippedDsl)
    assert.strictEqual(ps.isSkipped('step_0'), true)
    assert.ok(ps.toDsl().includes('_skip: true'))

    // Reload same structure with _skip removed
    host.currentDsl = activeDsl
    ps.fromDsl(activeDsl)
    assert.strictEqual(ps.isSkipped('step_0'), false, 'same-structure reload without _skip must clear isSkipped')
    assert.ok(!ps.toDsl().includes('_skip'), `toDsl() must not re-emit stale _skip:\n${ps.toDsl()}`)

    // Reload same structure after imperative setSkip(true)
    ps.setSkip('step_0', true)
    assert.strictEqual(ps.isSkipped('step_0'), true)
    ps.fromDsl(activeDsl)
    assert.strictEqual(ps.isSkipped('step_0'), false, 'same-structure reload without _skip must clear imperative setSkip')

    // Reloading with explicit _skip: true still sets isSkipped
    host.currentDsl = skippedDsl
    ps.fromDsl(skippedDsl)
    assert.strictEqual(ps.isSkipped('step_0'), true)
    assert.ok(ps.toDsl().includes('_skip: true'))

    console.log('  ✓ ProgramState.fromDsl clears stale _skip on same-structure DSL reload (GAP-427)')
}

// Test: GAP-428 toDsl emits setValue and resetStep changes on parameters automated in the initial DSL
withEffectsMap(new Map([
    ['synth/noise', { func: 'noise', namespace: 'synth', globals: { scale: { type: 'float', default: 1, min: 0, max: 100 } } }],
    ['filter/grade', { func: 'grade', namespace: 'filter', globals: { brightness: { type: 'float', default: 0, min: -1, max: 1 } } }]
]), () => {
    const autoDsl = 'search synth\nnoise(scale: osc(sine)).write(o0)\nrender(o0)'
    const host = { currentDsl: autoDsl, enums: stdEnums, pipeline: null }
    const ps = new ProgramState({ renderer: host })
    ps.fromDsl(autoDsl)

    // Untouched automated parameter still preserves original DSL automation syntax
    assert.ok(ps.toDsl().includes('scale: osc('), `untouched automation must pass through:\n${ps.toDsl()}`)

    // Replacing automated parameter with a static value via setValue must appear in toDsl()
    ps.setValue('step_0', 'scale', 42)
    assert.strictEqual(ps.getValue('step_0', 'scale'), 42)
    const staticDsl = ps.toDsl()
    assert.ok(staticDsl.includes('scale: 42'), `toDsl() must reflect static setValue on automated param:\n${staticDsl}`)
    assert.ok(!staticDsl.includes('osc('), `toDsl() must not retain stale osc() after static setValue:\n${staticDsl}`)

    // Editing automated parameter to a different oscillator config via setValue must appear in toDsl()
    ps.setValue('step_0', 'scale', { type: 'Oscillator', oscType: 1, min: 0.2, max: 0.8, speed: 2, offset: 0, seed: 1 })
    const editedAutoDsl = ps.toDsl()
    assert.ok(editedAutoDsl.includes('osc(type: tri, min: 0.2, max: 0.8, speed: 2)'),
        `toDsl() must reflect edited automation config:\n${editedAutoDsl}`)

    // Resetting step via resetStep() must clear automation back to default (omitted in DSL)
    ps.fromDsl(autoDsl)
    ps.resetStep('step_0')
    const resetDsl = ps.toDsl()
    assert.ok(!resetDsl.includes('osc('), `toDsl() must clear osc() after resetStep:\n${resetDsl}`)
    assert.ok(!resetDsl.includes('scale:'), `toDsl() must omit scale at default after resetStep:\n${resetDsl}`)

    // Same for midi() and audio() bindings
    const midiAudioDsl = 'search synth, filter\nnoise(scale: midi(channel: 1)).grade(brightness: audio(band: low)).write(o0)\nrender(o0)'
    const host2 = { currentDsl: midiAudioDsl, enums: stdEnums, pipeline: null }
    const ps2 = new ProgramState({ renderer: host2 })
    ps2.fromDsl(midiAudioDsl)
    assert.ok(ps2.toDsl().includes('midi(') && ps2.toDsl().includes('audio('))
    ps2.setValue('step_0', 'scale', 30)
    ps2.setValue('step_1', 'brightness', 0.5)
    const replacedDsl = ps2.toDsl()
    assert.ok(replacedDsl.includes('scale: 30') && replacedDsl.includes('brightness: 0.5'),
        `toDsl() must reflect static edits on midi/audio params:\n${replacedDsl}`)
    assert.ok(!replacedDsl.includes('midi(') && !replacedDsl.includes('audio('))

    console.log('  ✓ ProgramState.toDsl emits setValue and resetStep changes on initially automated parameters (GAP-428)')
})

// Test: ProgramState guards non-string identifiers, crypto fallback, null unpin keep, unparse/compile errors, own-property pipeline writes, and array deserialize values
withEffectsMap(new Map([
    ['synth/noise', { func: 'noise', namespace: 'synth', globals: { scale: { type: 'float', default: 1, min: 0, max: 100 } } }],
    ['filter/grade', { func: 'grade', namespace: 'filter', passes: [{ inputs: { inputTex: 'inputTex' } }], globals: { brightness: { type: 'float', default: 0, min: -1, max: 1 } } }]
]), () => {
    const baseDsl = 'search synth, filter\nseed 1\nnoise(scale: random(1, 10)).write(o0)\nrender(o0)'
    const host = { currentDsl: baseDsl, enums: stdEnums, pipeline: null }
    const ps = new ProgramState({ renderer: host })
    ps.fromDsl(baseDsl)

    // Non-string step keys and effect names return null/clean errors without Symbol coercion crashes
    assert.strictEqual(ps._stepIndexOf(Symbol('s')), null)
    assert.strictEqual(ps._stepIndexOf(123), null)
    assert.strictEqual(ps._stepIndexOf(null), null)
    assert.throws(() => ps._requireStepIndex(Symbol('s')), /Unknown step 'Symbol\(s\)'/)
    assert.strictEqual(ps._resolveEffectDef(123), null)
    assert.strictEqual(ps._resolveEffectDef(Symbol('e')), null)
    assert.strictEqual(ps._resolveEffectDef('noise', Symbol('ns')), null)

    // unpin tolerates null/non-array keep lists and malformed entries
    const unpinnedNull = ps.unpin('step_0', 'scale', null)
    assert.strictEqual(typeof unpinnedNull, 'string')
    const unpinnedMalformed = ps.unpin('step_0', 'scale', [null, ['onlyOne'], 42])
    assert.strictEqual(typeof unpinnedMalformed, 'string')

    // reseed falls back cleanly when globalThis.crypto.getRandomValues is unavailable
    const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
    try {
        Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true })
        const fallbackSeed = ps.reseed()
        assert.ok(Number.isInteger(fallbackSeed) && fallbackSeed >= 0 && fallbackSeed <= 0xffffffff)
    } finally {
        if (cryptoDesc) Object.defineProperty(globalThis, 'crypto', cryptoDesc)
    }

    // insertStep rejects non-string/empty effectId and deleteStep/insertStep handle compile errors cleanly
    assert.deepStrictEqual(ps.insertStep(0, null), { success: false, error: 'invalid effect id' })
    assert.deepStrictEqual(ps.insertStep(0, ''), { success: false, error: 'invalid effect id' })
    assert.deepStrictEqual(ps.insertStep(0, 123), { success: false, error: 'invalid effect id' })

    const badSyntaxHost = { currentDsl: 'not valid @@@ dsl', enums: stdEnums, pipeline: null }
    const badPs = new ProgramState({ renderer: badSyntaxHost })
    const delBad = badPs.deleteStep(0)
    assert.strictEqual(delBad.success, false)
    assert.ok(delBad.error.startsWith('DSL syntax error:'))
    const insBad = badPs.insertStep(0, 'filter/grade')
    assert.strictEqual(insBad.success, false)
    assert.ok(insBad.error.startsWith('DSL syntax error:'))

    // deleteStep and insertStep catch unparse failures and return structured error objects
    const unparseBoomHost = {
        currentDsl: 'search synth, filter\nnoise(scale: 2).grade().write(o0)\nrender(o0)',
        enums: stdEnums,
        pipeline: null
    }
    const unparseBoomPs = new ProgramState({ renderer: unparseBoomHost })
    const origResolve = unparseBoomPs._resolveEffectDef.bind(unparseBoomPs)
    unparseBoomPs._resolveEffectDef = (name, ns) => {
        if (name === 'noise' || name === 'synth.noise') throw new Error('unparse boom')
        return origResolve(name, ns)
    }
    const delBoom = unparseBoomPs.deleteStep(1)
    assert.strictEqual(delBoom.success, false)
    assert.ok(delBoom.error.includes('Failed to generate DSL: unparse boom'))
    const insBoom = unparseBoomPs.insertStep(0, 'filter/grade')
    assert.strictEqual(insBoom.success, false)
    assert.ok(insBoom.error.includes('Failed to generate DSL: unparse boom'))

    // _applyToPipeline checks Object.hasOwn for globals, pass.uniforms, and pass.scopedParams
    let broadcastCalls = 0
    const pass = {
        id: 'node_0_pass',
        uniforms: { scale: 1 },
        scopedParams: {}
    }
    const pipeHost = {
        currentDsl: 'search synth\nnoise().write(o0)\nrender(o0)',
        enums: stdEnums,
        pipeline: {
            graph: { passes: [pass] },
            broadcastChainScopedParam() { broadcastCalls++ }
        }
    }
    const pipePs = new ProgramState({ renderer: pipeHost })
    pipePs.fromDsl(pipeHost.currentDsl)
    pipePs.setValue('step_0', 'toString', 42)
    pipePs.setValue('step_0', 'scale', 7)
    assert.strictEqual(Object.hasOwn(pass.uniforms, 'toString'), false)
    assert.strictEqual(pass.uniforms.scale, 7)
    assert.strictEqual(broadcastCalls, 0)

    // deserialize ignores array savedState.values and array stepStates instead of spreading indices
    pipePs.deserialize({
        version: 1,
        stepStates: {
            step_0: { effectKey: 'synth/noise', values: ['polluted', 'array'] }
        }
    })
    assert.strictEqual(Object.hasOwn(pipePs.getStepValues('step_0'), '0'), false)
    assert.strictEqual(pipePs.getValue('step_0', 'scale'), 7)
    pipePs.deserialize({
        version: 1,
        stepStates: [{ values: { scale: 99 } }]
    })
    assert.strictEqual(pipePs.getValue('step_0', 'scale'), 7)

    console.log('  ✓ ProgramState guards non-string identifiers, crypto fallback, unpin keep, pipeline own-keys, and deserialize arrays')
})

// ============================================================================
// Summary
// ============================================================================

console.log('═══════════════════════════════════════')
console.log('All ProgramState tests passed! ✓')
console.log('═══════════════════════════════════════')
