/**
 * Tests for the transform module (replaceEffect, listSteps, getCompatibleReplacements)
 */

import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { validate, registerStarterOps, withStarterOps } from '../src/lang/validator.js'
import { registerOp, withOpsMap } from '../src/lang/ops.js'
import { registerParamAliases } from '../src/lang/paramAliases.js'
import { replaceEffect, listSteps, getCompatibleReplacements, predictReplacement } from '../src/lang/transform.js'
import { bindingOf, pinParameter } from '../src/lang/seeding.js'
import { unparse } from '../src/lang/unparser.js'
import { expand } from '../src/runtime/expander.js'
import { unregisterEffect } from '../src/runtime/registry.js'

// Register test effects
registerOp('synth.noise', {
    name: 'noise',
    args: [
        { name: 'scale', type: 'float', default: 10 },
        { name: 'seed', type: 'float', default: 1 }
    ]
})

registerOp('synth.voronoi', {
    name: 'voronoi',
    args: [
        { name: 'scale', type: 'float', default: 10 },
        { name: 'jitter', type: 'float', default: 0.5 }
    ]
})

registerOp('filter.kaleid', {
    name: 'kaleid',
    args: [
        { name: 'nSides', type: 'float', default: 4 }
    ]
})

registerOp('filter.bloom', {
    name: 'bloom',
    args: [
        { name: 'intensity', type: 'float', default: 0.5 }
    ]
})

registerOp('filter.blur', {
    name: 'blur',
    args: [
        { name: 'radius', type: 'float', default: 5 }
    ]
})

registerOp('synth.gradient', {
    name: 'gradient',
    args: [
        { name: 'angle', type: 'float', default: 0 }
    ]
})

// Register effects in a different namespace for cross-namespace tests
registerOp('synth3d.fractal', {
    name: 'fractal',
    args: [
        { name: 'scale', type: 'float', default: 10 },
        { name: 'octaves', type: 'float', default: 4 }
    ]
})

registerOp('synth3d.distort', {
    name: 'distort',
    args: [
        { name: 'amount', type: 'float', default: 0.5 }
    ]
})

// Register a starter with surface-type params (like heightmap3d)
registerOp('synth3d.heightmap', {
    name: 'heightmap',
    args: [
        { name: 'heightTex', type: 'surface', default: 'none' },
        { name: 'tex', type: 'surface', default: 'none' },
        { name: 'scale', type: 'float', default: 1 }
    ]
})

registerOp('synth.solid', {
    name: 'solid',
    args: [
        { name: 'color', type: 'color', default: '#ff0000' }
    ]
})

// Register starters
registerStarterOps(['synth.noise', 'synth.voronoi', 'synth.gradient', 'synth3d.fractal', 'synth3d.heightmap', 'synth.solid'])

function compile(code) {
    const tokens = lex(code)
    const ast = parse(tokens)
    return validate(ast)
}

function test(name, fn) {
    try {
        console.log(`Running test: ${name}`)
        fn()
        console.log(`PASS: ${name}`)
    } catch (e) {
        console.error(`FAIL: ${name}`)
        console.error(e.message || e)
        process.exitCode = 1
    }
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
}

function assertTrue(value, message) {
    if (!value) {
        throw new Error(`${message}: expected truthy value`)
    }
}

function assertFalse(value, message) {
    if (value) {
        throw new Error(`${message}: expected falsy value`)
    }
}

// ============================================================================
// listSteps tests
// ============================================================================

test('listSteps - simple chain', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const allSteps = listSteps(compiled)
    const steps = allSteps.filter((s) => s.kind === 'effect')

    assertEqual(steps.length, 2, 'Should have 2 steps')
    assertEqual(steps[0].stepIndex, 0, 'First effect should keep its compiled step index')
    assertEqual(steps[1].stepIndex, 1, 'Second effect should keep its compiled step index')

    // First step is noise (starter)
    assertEqual(steps[0].effectName, 'synth.noise', 'First step should be noise')
    assertTrue(steps[0].isStarterPosition, 'First step should be in starter position')
    assertTrue(steps[0].canReplaceWithStarter, 'First step can be replaced with starter')
    assertFalse(steps[0].canReplaceWithNonStarter, 'First step cannot be replaced with non-starter')

    // Second step is kaleid (non-starter; 2.x allows inline starters mid-chain)
    assertEqual(steps[1].effectName, 'filter.kaleid', 'Second step should be kaleid')
    assertFalse(steps[1].isStarterPosition, 'Second step should not be in starter position')
    assertTrue(steps[1].canReplaceWithStarter, 'Second step can be replaced with inline starter on 2.x')
    assertTrue(steps[1].canReplaceWithNonStarter, 'Second step can be replaced with non-starter')

    // The terminal write is reported, but as a builtin that cannot be targeted
    const builtins = allSteps.filter((s) => s.kind === 'builtin')
    assertEqual(builtins.length, 1, 'Chain should report one builtin node')
    assertEqual(builtins[0].effectName, '_write', 'Builtin should be the terminal write')
    assertFalse(builtins[0].canReplaceWithStarter, 'Builtin cannot be replaced with starter')
    assertFalse(builtins[0].canReplaceWithNonStarter, 'Builtin cannot be replaced with non-starter')
})

test('listSteps - multiple chains', () => {
    const compiled = compile(`search synth, filter
noise(10).kaleid(6).write(o0)
voronoi(5).bloom(0.5).write(o1)
`)
    const steps = listSteps(compiled).filter((s) => s.kind === 'effect')

    assertEqual(steps.length, 4, 'Should have 4 effect steps total')

    // Verify plan indices
    assertEqual(steps[0].planIndex, 0, 'First step should be in plan 0')
    assertEqual(steps[1].planIndex, 0, 'Second step should be in plan 0')
    assertEqual(steps[2].planIndex, 1, 'Third step should be in plan 1')
    assertEqual(steps[3].planIndex, 1, 'Fourth step should be in plan 1')
})

// ============================================================================
// replaceEffect tests
// ============================================================================

test('replaceEffect - starter with starter (valid)', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const noiseStepIndex = steps[0].stepIndex

    const result = replaceEffect(compiled, noiseStepIndex, 'voronoi', { scale: 20 })

    assertTrue(result.success, 'Replacement should succeed')
    assertEqual(result.program.plans[0].chain[0].op, 'synth.voronoi', 'Effect should be replaced')
    assertEqual(result.program.plans[0].chain[0].args.scale, 20, 'Args should be applied')
})

test('replaceEffect - non-starter with non-starter (valid)', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const kaleidStepIndex = steps[1].stepIndex

    const result = replaceEffect(compiled, kaleidStepIndex, 'bloom', { intensity: 0.8 })

    assertTrue(result.success, 'Replacement should succeed')
    assertEqual(result.program.plans[0].chain[1].op, 'filter.bloom', 'Effect should be replaced')
    assertEqual(result.program.plans[0].chain[1].args.intensity, 0.8, 'Args should be applied')
})

test('replaceEffect - starter with non-starter (invalid)', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const noiseStepIndex = steps[0].stepIndex

    const result = replaceEffect(compiled, noiseStepIndex, 'kaleid')

    assertFalse(result.success, 'Replacement should fail')
    assertTrue(result.error.includes('starter'), 'Error should mention starter')
    assertTrue(result.error.includes('non-starter'), 'Error should mention non-starter')
})

test('replaceEffect - non-starter with starter (valid inline starter on 2.x)', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const kaleidStepIndex = steps[1].stepIndex

    const result = replaceEffect(compiled, kaleidStepIndex, 'noise')

    assertTrue(result.success, 'Replacement with inline starter should succeed on 2.x')
    assertEqual(result.program.plans[0].chain[1].op, 'synth.noise', 'Effect should be replaced with starter')
    assertEqual(result.program.plans[0].chain[1].inlineStarter, true, 'Replaced step should carry inlineStarter metadata')
})

test('replaceEffect - non-starter with starter (invalid under shaders 1)', () => {
    const compiled = compile('search synth, filter\nshaders 1\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const kaleidStepIndex = steps[1].stepIndex

    const result = replaceEffect(compiled, kaleidStepIndex, 'noise')

    assertFalse(result.success, 'Replacement should fail under shaders 1')
    assertTrue(result.error.includes('starter'), 'Error should mention starter')
})

test('replaceEffect - nonexistent effect', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = replaceEffect(compiled, steps[0].stepIndex, 'nonexistent_effect')

    assertFalse(result.success, 'Replacement should fail')
    assertTrue(result.error.includes('not found'), 'Error should mention not found')
})

test('replaceEffect - invalid step index', () => {
    const compiled = compile('search synth, filter\nnoise(10).write(o0)')

    const result = replaceEffect(compiled, 999, 'voronoi')

    assertFalse(result.success, 'Replacement should fail')
    assertTrue(result.error.includes('not found'), 'Error should mention not found')
})

test('replaceEffect - builtin step index is not a replacement target', () => {
    const compiled = compile('search synth, filter\nnoise(10).write(o0)')
    const builtinStepIndex = compiled.plans[0].chain.find(step => step.builtin).temp

    const result = replaceEffect(compiled, builtinStepIndex, 'bloom')

    assertFalse(result.success, 'Replacement should fail')
    assertEqual(result.error, `Step with index ${builtinStepIndex} not found`, 'Builtin should use the existing not-found failure')
})

test('replaceEffect - immutability', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const originalOp = compiled.plans[0].chain[0].op

    const result = replaceEffect(compiled, steps[0].stepIndex, 'voronoi')

    assertTrue(result.success, 'Replacement should succeed')
    assertEqual(compiled.plans[0].chain[0].op, originalOp, 'Original should not be modified')
    assertEqual(result.program.plans[0].chain[0].op, 'synth.voronoi', 'New program should have replacement')
})

test('replaceEffect - default args applied', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = replaceEffect(compiled, steps[0].stepIndex, 'voronoi')

    assertTrue(result.success, 'Replacement should succeed')
    // voronoi has defaults: scale=10, jitter=0.5
    assertEqual(result.program.plans[0].chain[0].args.scale, 10, 'Default scale should be applied')
    assertEqual(result.program.plans[0].chain[0].args.jitter, 0.5, 'Default jitter should be applied')
})

// ============================================================================
// getCompatibleReplacements tests
// ============================================================================

test('getCompatibleReplacements - starter position', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const noiseStepIndex = steps[0].stepIndex

    const result = getCompatibleReplacements(compiled, noiseStepIndex)

    assertTrue(result.success, 'Should succeed')
    assertTrue(result.compatible.includes('synth.noise'), 'Should include noise as compatible')
    assertTrue(result.compatible.includes('synth.voronoi'), 'Should include voronoi as compatible')
    assertTrue(result.incompatible.includes('filter.kaleid'), 'Should include kaleid as incompatible')
})

test('getCompatibleReplacements - non-starter position (2.x allows inline starters)', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const kaleidStepIndex = steps[1].stepIndex

    const result = getCompatibleReplacements(compiled, kaleidStepIndex)

    assertTrue(result.success, 'Should succeed')
    assertTrue(result.compatible.includes('filter.kaleid'), 'Should include kaleid as compatible')
    assertTrue(result.compatible.includes('filter.bloom'), 'Should include bloom as compatible')
    assertTrue(result.compatible.includes('synth.noise'), 'Should include noise as compatible on 2.x')
    assertTrue(result.compatible.includes('synth.solid'), 'Should include solid as compatible on 2.x')
    assertEqual(result.incompatible.length, 0, 'All effects should be compatible at non-starter position on 2.x')
})

test('getCompatibleReplacements - non-starter position under shaders 1', () => {
    const compiled = compile('search synth, filter\nshaders 1\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const kaleidStepIndex = steps[1].stepIndex

    const result = getCompatibleReplacements(compiled, kaleidStepIndex)

    assertTrue(result.success, 'Should succeed')
    assertTrue(result.compatible.includes('filter.kaleid'), 'Should include kaleid as compatible')
    assertTrue(result.compatible.includes('filter.bloom'), 'Should include bloom as compatible')
    assertTrue(result.incompatible.includes('synth.noise'), 'Should include noise as incompatible under shaders 1')
})

test('getCompatibleReplacements - invalid step index', () => {
    const compiled = compile('search synth, filter\nnoise(10).write(o0)')

    const result = getCompatibleReplacements(compiled, 999)

    assertFalse(result.success, 'Should fail')
    assertTrue(result.error.includes('not found'), 'Error should mention not found')
})

test('getCompatibleReplacements - builtin step index is not a replacement target', () => {
    const compiled = compile('search synth, filter\nnoise(10).write(o0)')
    const builtinStepIndex = compiled.plans[0].chain.find(step => step.builtin).temp

    const result = getCompatibleReplacements(compiled, builtinStepIndex)

    assertFalse(result.success, 'Compatibility lookup should fail')
    assertEqual(result.error, `Step with index ${builtinStepIndex} not found`, 'Builtin should use the existing not-found failure')
})

// ============================================================================
// Cross-namespace replacement tests
// ============================================================================

test('replaceEffect - cross-namespace starter replacement', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const noiseStepIndex = steps[0].stepIndex

    // Replace synth.noise with synth3d.fractal (different namespace)
    const result = replaceEffect(compiled, noiseStepIndex, 'synth3d.fractal', { scale: 20 })

    assertTrue(result.success, 'Cross-namespace replacement should succeed')
    assertEqual(result.program.plans[0].chain[0].op, 'synth3d.fractal', 'Effect should be replaced')
    assertTrue(result.program.searchNamespaces.includes('synth3d'), 'New namespace should be added to searchNamespaces')
})

test('replaceEffect - cross-namespace filter replacement', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const kaleidStepIndex = steps[1].stepIndex

    // Replace filter.kaleid with synth3d.distort (different namespace)
    const result = replaceEffect(compiled, kaleidStepIndex, 'synth3d.distort', { amount: 0.8 })

    assertTrue(result.success, 'Cross-namespace replacement should succeed')
    assertEqual(result.program.plans[0].chain[1].op, 'synth3d.distort', 'Effect should be replaced')
    assertTrue(result.program.searchNamespaces.includes('synth3d'), 'New namespace should be added to searchNamespaces')
})

test('replaceEffect - round-trip preserves let bindings in unaffected chains', () => {
    const source = 'search synth\nlet amount = 13\nnoise(scale: amount).write(o0)\n' +
        'let amount = 97\nnoise(scale: amount).write(o1)\nrender(o1)'
    const compiled = compile(source)
    const originalDsl = unparse(compiled)
    const result = replaceEffect(compiled, compiled.plans[1].chain[0].temp, 'synth.voronoi', { scale: 31 })
    assertTrue(result.success, 'Replacement should succeed')
    const restored = compile(unparse(result.program))
    assertEqual(restored.diagnostics.length, 0, 'Round-trip should keep valid DSL')
    assertEqual(restored.plans[0].chain[0].args.scale.value, 13, 'Unchanged chain keeps its earlier let binding')
    assertEqual(restored.plans[1].chain[0].args.scale, 31, 'Replacement keeps its explicit argument')
    assertEqual(unparse(compiled), originalDsl, 'Replacement does not mutate the input program')
})

test('replaceEffect - let bindings survive removal of an earlier plan', () => {
    const source = 'search synth\nlet amount = 13\nnoise(scale: amount).write(o0)\n' +
        'let amount = 97\nnoise(scale: amount).write(o1)\nrender(o1)'
    const compiled = compile(source)
    const result = replaceEffect(compiled, compiled.plans[0].chain[0].temp, 'synth.voronoi')
    assertTrue(result.success, 'Replacement should succeed')
    result.program.plans.shift()
    const restored = compile(unparse(result.program))
    assertEqual(restored.diagnostics.length, 0, 'Remaining chain should still compile')
    assertEqual(restored.plans[0].chain[0].args.scale.value, 97, 'Remaining chain keeps its latest preceding let')
    assertEqual(compiled.plans.length, 2, 'Removing a cloned plan does not change the input program')
})

test('replaceEffect - cross-namespace unparse produces valid DSL', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const noiseStepIndex = steps[0].stepIndex

    // Replace with effect from different namespace
    const result = replaceEffect(compiled, noiseStepIndex, 'synth3d.fractal')

    assertTrue(result.success, 'Replacement should succeed')

    // Unparse and verify no namespace prefix in call (it should be stripped)
    const dsl = unparse(result.program)

    // The search directive should include both namespaces
    assertTrue(dsl.includes('search synth, filter, synth3d') || dsl.includes('search synth,filter,synth3d'),
        'Search directive should include both namespaces')

    // The effect call should NOT have namespace prefix (it gets stripped by unparser)
    assertFalse(dsl.includes('synth3d.fractal('), 'Effect call should not have namespace prefix')
    assertTrue(dsl.includes('fractal('), 'Effect call should use bare name')
})

test('replaceEffect preserves a shadowed effect when the program is saved', () => {
    const effects = {
        'synth.gradient': { name: 'gradient', args: [] },
        'synth.noise': { name: 'noise', args: [] },
        'user.noise': { name: 'noise', args: [] }
    }
    withOpsMap(effects, () => withStarterOps(new Set(Object.keys(effects)), () => {
        for (const order of ['synth', 'synth, user', 'user, synth']) {
            const program = compile('search ' + order + '\ngradient().write(o0)')
            const result = replaceEffect(program, 0, 'user.noise')
            assertTrue(result.success, 'Replacement should succeed')
            const saved = unparse(result.program)
            const restored = compile(saved)
            assertEqual(restored.diagnostics.length, 0, saved)
            assertEqual(restored.plans[0].chain[0].op, 'user.noise', saved)
            assertEqual(saved.includes('from('), order !== 'user, synth', saved)
        }
    }))
})

test('replaceEffect - same namespace does not duplicate searchNamespaces', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)
    const noiseStepIndex = steps[0].stepIndex

    // Replace with effect from same namespace
    const result = replaceEffect(compiled, noiseStepIndex, 'synth.voronoi')

    assertTrue(result.success, 'Replacement should succeed')
    assertEqual(result.program.searchNamespaces.length, 2, 'Should not duplicate namespace')
    assertEqual(result.program.searchNamespaces[0], 'synth', 'Should keep original namespace')
})

// ============================================================================
// Inline surface producer tests (effects as texture params, e.g. heightTex: noise())
// ============================================================================

test('listSteps - inline surface producers are in starter position', () => {
    const compiled = compile('search synth, synth3d\nheightmap(heightTex: noise(), tex: gradient()).write(o0)')
    const steps = listSteps(compiled)

    const noiseStep = steps.find(s => s.effectName === 'synth.noise')
    const gradientStep = steps.find(s => s.effectName === 'synth.gradient')
    const heightmapStep = steps.find(s => s.effectName === 'synth3d.heightmap')

    assertTrue(noiseStep, 'Should find noise step')
    assertTrue(gradientStep, 'Should find gradient step')
    assertTrue(heightmapStep, 'Should find heightmap step')

    assertTrue(noiseStep.isStarterPosition, 'Inline noise producer should be in starter position')
    assertTrue(gradientStep.isStarterPosition, 'Inline gradient producer should be in starter position')
    assertTrue(heightmapStep.isStarterPosition, 'Heightmap (chain head) should be in starter position')

    assertTrue(noiseStep.canReplaceWithStarter, 'Inline noise producer should accept starter replacement')
    assertFalse(noiseStep.canReplaceWithNonStarter, 'Inline noise producer should reject non-starter replacement')
})

test('replaceEffect - replace inline surface producer starter with another starter (valid)', () => {
    const compiled = compile('search synth, synth3d\nheightmap(heightTex: noise(), tex: gradient()).write(o0)')
    const steps = listSteps(compiled)
    const gradientStep = steps.find(s => s.effectName === 'synth.gradient')

    const result = replaceEffect(compiled, gradientStep.stepIndex, 'solid')

    assertTrue(result.success, 'Replacing inline starter producer with another starter should succeed')
    const replacedStep = result.program.plans[0].chain.find(s => s.temp === gradientStep.stepIndex)
    assertEqual(replacedStep.op, 'synth.solid', 'Effect should be replaced to solid')
})

test('replaceEffect - replace inline surface producer starter with non-starter (invalid)', () => {
    const compiled = compile('search synth, synth3d, filter\nheightmap(heightTex: noise(), tex: gradient()).write(o0)')
    const steps = listSteps(compiled)
    const gradientStep = steps.find(s => s.effectName === 'synth.gradient')

    const result = replaceEffect(compiled, gradientStep.stepIndex, 'kaleid')

    assertFalse(result.success, 'Replacing inline starter producer with non-starter should fail')
    assertTrue(result.error.includes('starter'), 'Error should mention starter')
})

// ============================================================================
// Replacement preflight prediction tests
// ============================================================================

import { registerEffect } from '../src/runtime/registry.js'

// Full effect instance for filter.grain, registered like the renderer does
registerOp('filter.grain', {
    name: 'grain',
    args: [
        { name: 'amount', type: 'float', default: 0.5, min: 0, max: 1 },
        { name: 'mode', type: 'int', default: 0, choices: { fine: 0, coarse: 1 } }
    ]
})

registerEffect('filter.grain', {
    name: 'Grain',
    namespace: 'filter',
    func: 'grain',
    globals: {
        amount: { type: 'float', default: 0.5, min: 0, max: 1 },
        mode: { type: 'int', default: 0, choices: { fine: 0, coarse: 1 } }
    },
    textures: {
        scratch: { width: 'resolution', height: 'resolution' }
    },
    passes: [
        {
            name: 'grain',
            program: 'grain',
            inputs: {},
            outputs: { color: 'outputTex' }
        }
    ]
})

const GRAIN_MANIFEST = {
    'filter/grain': {
        description: 'Grain',
        glsl: { grain: 'combined' },
        starter: false
        // no wgsl entry: WebGPU unsupported
    }
}

test('getCompatibleReplacements - predictions expose candidate dimensions', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = getCompatibleReplacements(compiled, steps[1].stepIndex)

    assertTrue(result.success, 'Should succeed')
    assertTrue(result.predictions, 'Should return a predictions map')

    const grain = result.predictions['filter.grain']
    assertTrue(grain, 'Should predict filter.grain')
    assertEqual(grain.available, true, 'Registered instance should be available')
    assertEqual(grain.arguments.unknown.length, 0, 'No unknown arguments without provided args')
    assertEqual(grain.types.length, 0, 'No type mismatches without provided args')
    assertEqual(grain.ranges.length, 0, 'No range violations without provided args')
    assertEqual(grain.passes.passes[0].program, 'grain', 'Pass prediction should name the shader program')
    assertEqual(grain.passes.passes[0].outputs.color, 'outputTex', 'Pass prediction should list outputs')
    assertTrue(grain.samplerTopology.internalTextures.includes('scratch'), 'Sampler topology should list internal textures')
    assertEqual(grain.backendSupport, undefined, 'Backend support is unknown without a manifest')
})

test('getCompatibleReplacements - manifest predicts backend support', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = getCompatibleReplacements(compiled, steps[1].stepIndex, { manifest: GRAIN_MANIFEST })
    const grain = result.predictions['filter.grain']

    assertEqual(grain.backendSupport.webgl2, true, 'GLSL-only manifest should mark WebGL2 supported')
    assertEqual(grain.backendSupport.webgpu, false, 'Missing WGSL entry should mark WebGPU unsupported')

    const missing = getCompatibleReplacements(compiled, steps[1].stepIndex, {
        manifest: { 'filter/grain': { glsl: {}, wgsl: {} } }
    })
    assertEqual(missing.predictions['filter.grain'].backendSupport.webgl2, false, 'Missing manifest entry is unsupported')
})

test('getCompatibleReplacements - default classification without preflight opt-in', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = getCompatibleReplacements(compiled, steps[1].stepIndex)

    assertTrue(result.compatible.includes('filter.bloom'), 'Bloom stays compatible without preflight opt-in')
    assertTrue(result.compatible.includes('synth.noise'), 'Starters are compatible at non-starter positions on 2.x without preflight opt-in')

    const legacy = compile('search synth, filter\nshaders 1\nnoise(10).kaleid(6).write(o0)')
    const legacySteps = listSteps(legacy)
    const legacyResult = getCompatibleReplacements(legacy, legacySteps[1].stepIndex)

    assertTrue(legacyResult.compatible.includes('filter.bloom'), 'Bloom stays compatible under shaders 1')
    assertTrue(legacyResult.incompatible.includes('synth.noise'), 'Starters stay incompatible under shaders 1 without preflight opt-in')
})

test('getCompatibleReplacements - preflight moves unavailable candidates to blocked', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    // The runtime registry is populated (filter.grain registered above), so
    // ops without a registered definition are predicted unavailable.
    const result = getCompatibleReplacements(compiled, steps[1].stepIndex, { preflight: true })

    assertFalse(result.compatible.includes('filter.bloom'), 'Bloom should leave compatible under preflight')
    assertTrue(result.compatible.includes('filter.grain'), 'Grain should stay compatible under preflight')
    assertTrue(result.blocked, 'Preflight should return a blocked list')
    const bloomBlock = result.blocked.find(b => b.effect === 'filter.bloom')
    assertTrue(bloomBlock, 'Bloom should be blocked')
    assertTrue(bloomBlock.issues.some(i => i.dimension === 'shader-availability'), 'Block reason should be shader availability')
})

test('replaceEffect - default behavior unchanged, prediction is attached', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    // Unknown argument, out-of-range value: previously accepted, must stay accepted
    const result = replaceEffect(compiled, steps[1].stepIndex, 'grain', { amnt: 9 })

    assertTrue(result.success, 'Previously accepted input must still succeed without opt-in')
    assertTrue(result.prediction, 'Success should carry the prediction')
    assertTrue(result.prediction.arguments.unknown.includes('amnt'), 'Prediction should report the unknown argument')
    assertEqual(result.prediction.ranges.length, 0, 'Unknown arguments have no declared range to check')
})

test('replaceEffect - preflight refuses unknown argument', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = replaceEffect(compiled, steps[1].stepIndex, 'grain', { amnt: 0.9 }, { preflight: true })

    assertFalse(result.success, 'Preflight should refuse unknown arguments')
    assertTrue(result.error.includes('preflight'), 'Error should mention preflight')
    assertTrue(result.error.includes('amnt'), 'Error should name the unknown argument')
    assertEqual(result.program, undefined, 'No program should be produced on preflight failure')
})

test('replaceEffect - preflight refuses out-of-range value', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = replaceEffect(compiled, steps[1].stepIndex, 'grain', { amount: 5 }, { preflight: true })

    assertFalse(result.success, 'Preflight should refuse out-of-range values')
    assertTrue(result.error.includes('outside range'), 'Error should mention the range')
})

test('replaceEffect - preflight refuses choice violation', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = replaceEffect(compiled, steps[1].stepIndex, 'grain', { mode: 7 }, { preflight: true })

    assertFalse(result.success, 'Preflight should refuse invalid choice values')
    assertTrue(result.error.includes('not one of'), 'Error should mention the choices')
})

test('replaceEffect - preflight refuses type mismatch', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = replaceEffect(compiled, steps[1].stepIndex, 'grain', { amount: 'high' }, { preflight: true })

    assertFalse(result.success, 'Preflight should refuse type mismatches')
    assertTrue(result.error.includes('expects float'), 'Error should mention the expected type')
})

test('replaceEffect - preflight passes valid replacement through with prediction', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = replaceEffect(compiled, steps[1].stepIndex, 'grain', { amount: 0.75 }, { preflight: true })

    assertTrue(result.success, 'Valid preflight replacement should succeed')
    assertEqual(result.program.plans[0].chain[1].op, 'filter.grain', 'Effect should be replaced')
    assertEqual(result.program.plans[0].chain[1].args.amount, 0.75, 'Args should be applied')
    assertEqual(result.prediction.available, true, 'Prediction should mark the effect available')
    assertTrue(result.prediction.samplerTopology.internalTextures.includes('scratch'), 'Prediction should carry sampler topology')
})

// ============================================================================
// 2.x inline starter replacement and shaders 1 compatibility tests
// ============================================================================

test('2.x inline starter - replace non-starter with starter and round-trip', () => {
    const compiled = compile('search synth, filter\nnoise(10).blur(5).write(o0)')
    const steps = listSteps(compiled).filter(s => s.kind === 'effect')
    assertEqual(steps[1].effectName, 'filter.blur', 'Second step should be blur')
    assertFalse(steps[1].isStarterPosition, 'blur is not in starter position')
    assertTrue(steps[1].canReplaceWithStarter, 'blur can be replaced with inline starter on 2.x')
    assertTrue(steps[1].canReplaceWithNonStarter, 'blur can be replaced with non-starter on 2.x')

    const result = replaceEffect(compiled, steps[1].stepIndex, 'solid', { color: '#00ff00' })
    assertTrue(result.success, 'Replacing blur with solid on 2.x should succeed')
    const replaced = result.program.plans[0].chain[1]
    assertEqual(replaced.op, 'synth.solid', 'Replaced op should be synth.solid')
    assertEqual(replaced.inlineStarter, true, 'Replaced step should set inlineStarter')
    assertEqual(replaced.authoredInputs, undefined, 'No authoredInputs when no surface args provided')

    const restored = compile(unparse(result.program))
    assertEqual(restored.diagnostics.length, 0, 'Unparsed 2.x inline starter program should recompile cleanly')
    assertEqual(restored.plans[0].chain[1].op, 'synth.solid', 'Recompiled step should preserve synth.solid')
    assertEqual(restored.plans[0].chain[1].inlineStarter, true, 'Recompiled step should preserve inlineStarter')
})

test('2.x inline starter - replace existing inline starter with starter and with non-starter', () => {
    const compiled = compile('search synth, synth3d, filter\nnoise(10).heightmap(heightTex: o0).write(o0)')
    const steps = listSteps(compiled).filter(s => s.kind === 'effect')
    assertEqual(steps[1].effectName, 'synth3d.heightmap', 'Second step should be inline heightmap')
    assertTrue(steps[1].isStarter, 'Inline heightmap is a starter op')
    assertFalse(steps[1].isStarterPosition, 'Inline heightmap with upstream input is not a starter position')
    assertTrue(steps[1].canReplaceWithStarter, 'Inline starter can be replaced with another starter')
    assertTrue(steps[1].canReplaceWithNonStarter, 'Inline starter can be replaced with a non-starter')

    const compat = getCompatibleReplacements(compiled, steps[1].stepIndex)
    assertTrue(compat.success, 'Compatibility lookup should succeed for inline starter')
    assertTrue(compat.compatible.includes('synth.noise'), 'Starters should be compatible for inline starter step')
    assertTrue(compat.compatible.includes('filter.blur'), 'Non-starters should be compatible for inline starter step')
    assertEqual(compat.incompatible.length, 0, 'No effects should be incompatible for inline starter step on 2.x')

    const toStarter = replaceEffect(compiled, steps[1].stepIndex, 'noise', { scale: 15 })
    assertTrue(toStarter.success, 'Replacing inline starter with another starter should succeed')
    assertEqual(toStarter.program.plans[0].chain[1].op, 'synth.noise', 'Replaced op should be synth.noise')
    assertEqual(toStarter.program.plans[0].chain[1].inlineStarter, true, 'Replacement starter should keep inlineStarter')
    assertEqual(toStarter.program.plans[0].chain[1].authoredInputs, undefined, 'Stale authoredInputs should be cleared')

    const toAuthoredSurfaceStarter = replaceEffect(compiled, steps[1].stepIndex, 'heightmap', { heightTex: 'o0' })
    assertTrue(toAuthoredSurfaceStarter.success, 'Replacing inline starter with surface-authored starter should succeed')
    assertEqual(toAuthoredSurfaceStarter.program.plans[0].chain[1].inlineStarter, true, 'inlineStarter should be set')
    assertEqual(JSON.stringify(toAuthoredSurfaceStarter.program.plans[0].chain[1].authoredInputs), JSON.stringify(['heightTex']), 'Authored surface arg should be recorded in authoredInputs')

    const toNonStarter = replaceEffect(compiled, steps[1].stepIndex, 'blur', { radius: 3 })
    assertTrue(toNonStarter.success, 'Replacing inline starter with non-starter should succeed')
    assertEqual(toNonStarter.program.plans[0].chain[1].op, 'filter.blur', 'Replaced op should be filter.blur')
    assertEqual(toNonStarter.program.plans[0].chain[1].inlineStarter, undefined, 'Non-starter replacement should clear inlineStarter')
    assertEqual(toNonStarter.program.plans[0].chain[1].authoredInputs, undefined, 'Non-starter replacement should clear authoredInputs')
})

test('2.x inline starter - preflight blocks unavailable starters at non-starter position', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const result = getCompatibleReplacements(compiled, steps[1].stepIndex, { preflight: true })
    assertTrue(result.success, 'Preflight compatibility lookup should succeed')
    assertEqual(result.incompatible.length, 0, '2.x non-starter position should have no starter-ineligible ops')
    assertTrue(result.compatible.includes('filter.grain'), 'Registered grain should remain compatible')
    assertTrue(result.blocked.some(b => b.effect === 'synth.solid'), 'Unavailable starter should move to blocked under preflight')
})

test('shaders 1 editions reject inline starters across listSteps, replaceEffect, and getCompatibleReplacements', () => {
    for (const pragma of ['shaders 1', 'shaders 1.0', 'shaders 1.0.353']) {
        const compiled = compile(`search synth, filter\n${pragma}\nnoise(10).blur(5).write(o0)`)
        const steps = listSteps(compiled).filter(s => s.kind === 'effect')

        assertFalse(steps[1].isStarterPosition, `${pragma}: second step is not starter position`)
        assertFalse(steps[1].canReplaceWithStarter, `${pragma}: second step cannot be replaced with starter`)
        assertTrue(steps[1].canReplaceWithNonStarter, `${pragma}: second step can be replaced with non-starter`)

        const replaced = replaceEffect(compiled, steps[1].stepIndex, 'solid')
        assertFalse(replaced.success, `${pragma}: replaceEffect should reject starter at non-starter position`)
        assertTrue(replaced.error.includes('starter'), `${pragma}: error should mention starter`)

        const compat = getCompatibleReplacements(compiled, steps[1].stepIndex)
        assertTrue(compat.success, `${pragma}: getCompatibleReplacements should succeed`)
        assertFalse(compat.compatible.includes('synth.solid'), `${pragma}: starters must not be compatible`)
        assertTrue(compat.incompatible.includes('synth.solid'), `${pragma}: starters must be incompatible`)

        const preflight = getCompatibleReplacements(compiled, steps[1].stepIndex, { preflight: true })
        assertTrue(preflight.success, `${pragma}: preflight lookup should succeed`)
        assertTrue(preflight.incompatible.includes('synth.solid'), `${pragma}: starters must stay incompatible under preflight`)
    }
})

// ============================================================================
// Alias canonicalization and stale compiler sidecar cleanup (GAP-183)
// ============================================================================

registerOp('synth.seededNoise', {
    name: 'seededNoise',
    args: [
        { name: 'scale', type: 'float', default: 10, min: 1, max: 20 },
        { name: 'seed', type: 'int', default: 1, min: 0, max: 10000, inheritsSeed: true },
        { name: 'pos', type: 'vec3', default: [0, 0, 0] }
    ]
})
registerOp('synth.seededVoronoi', {
    name: 'seededVoronoi',
    args: [
        { name: 'scale', type: 'float', default: 10, min: 1, max: 20 },
        { name: 'seed', type: 'int', default: 1, min: 0, max: 10000, inheritsSeed: true }
    ]
})
registerStarterOps(['synth.seededNoise', 'synth.seededVoronoi'])

registerOp('filter.aliasBlur', {
    name: 'aliasBlur',
    args: [
        { name: 'radius', type: 'float', default: 5, min: 0, max: 50 }
    ]
})
registerParamAliases('filter.aliasBlur', { blurRadius: 'radius' })
registerEffect('synth.seededNoise', {
    namespace: 'synth',
    name: 'seededNoise',
    func: 'seededNoise',
    globals: { scale: { type: 'float', default: 10, uniform: 'u_scale' } },
    passes: [{ name: 'main', program: 'seededNoise', outputs: { fragColor: 'outputTex' } }]
})
registerEffect('filter.aliasBlur', {
    namespace: 'filter',
    name: 'aliasBlur',
    func: 'aliasBlur',
    paramAliases: { blurRadius: 'radius' },
    globals: { radius: { type: 'float', default: 5, min: 0, max: 50, uniform: 'u_radius' } },
    passes: [{ name: 'main', program: 'aliasBlur', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }]
})

test('replaceEffect - clears stale randomSources, inheritedSeeds, and sidecar metadata', () => {
    const compiled = compile('search synth\nseed 7\nseededNoise(scale: rand(1, 20), pos: [1, 2, 3]).write(o0)\nrender(o0)')
    const stepBefore = compiled.plans[0].chain[0]
    assertTrue(stepBefore.randomSources?.scale, 'Precondition: source step carries randomSources')
    assertTrue(stepBefore.inheritedSeeds?.seed, 'Precondition: source step carries inheritedSeeds')
    assertEqual(stepBefore.argSources?.pos, 'array', 'Precondition: source step carries argSources')
    assertTrue(stepBefore.rawKwargs, 'Precondition: source step carries rawKwargs')
    assertTrue(stepBefore.sourceCall, 'Precondition: source step carries non-configurable sourceCall')

    const steps = listSteps(compiled).filter(s => s.kind === 'effect')
    const replaced = replaceEffect(compiled, steps[0].stepIndex, 'synth.seededVoronoi', { scale: 4, seed: 99 })
    assertTrue(replaced.success, 'Replacement should succeed')

    const newStep = replaced.program.plans[0].chain[0]
    for (const staleKey of [
        'randomSources', 'inheritedSeeds', 'authoredSeeds', 'argSources', 'rawKwargs',
        'sourceCall', 'sourceArgValues', 'sourcePositionalParams', 'pinnedSeeds',
        'occurrence', 'keyName'
    ]) {
        assertEqual(Object.hasOwn(newStep, staleKey), false, `Replaced step must not keep stale '${staleKey}'`)
    }

    const dsl = unparse(replaced.program)
    assertFalse(dsl.includes('rand('), `Unparsed replacement must not leak stale rand(): ${dsl}`)
    assertTrue(dsl.includes('seededVoronoi('), `Unparsed replacement must name seededVoronoi: ${dsl}`)
    assertTrue(dsl.includes('scale: 4'), `Unparsed replacement must emit scale: 4: ${dsl}`)
    assertTrue(dsl.includes('seed: 99'), `Unparsed replacement must emit explicit seed: 99: ${dsl}`)
})

test('replaceEffect - updates let declaration and rebuilds non-configurable sidecars without throwing', () => {
    const compiled = compile('search synth\nlet s = 5\nlet base = seededNoise(scale: s)\nbase().write(o0)\nrender(o0)')
    const stepBefore = compiled.plans[0].chain[0]
    assertEqual(stepBefore.letCall, 'base', 'Precondition: step carries non-configurable letCall')
    assertTrue(stepBefore.sourceCall, 'Precondition: step carries non-configurable sourceCall')
    stepBefore.pinnedSeeds = ['seed']

    const steps = listSteps(compiled).filter(s => s.kind === 'effect')
    const replaced = replaceEffect(compiled, steps[0].stepIndex, 'synth.seededVoronoi', { scale: 5, seed: 12 })
    assertTrue(replaced.success, 'Replacing a let-called step must succeed without throwing on non-configurable sidecars')

    const newStep = replaced.program.plans[0].chain[0]
    assertEqual(newStep.letCall, 'base', 'Replaced let-called step retains its letCall binding')
    assertEqual(newStep.letCallOp, 'synth.seededVoronoi', 'Replaced let-called step updates letCallOp')
    for (const staleKey of [
        'letCallIdFromLet', 'letCallDrawOpFromLet', 'letSkips',
        'sourceArgValues', 'sourcePositionalParams', 'pinnedSeeds'
    ]) {
        assertEqual(Object.hasOwn(newStep, staleKey), false, `Replaced step must clear stale '${staleKey}'`)
    }

    const dsl = unparse(replaced.program)
    assertTrue(dsl.includes('let base = seededVoronoi(scale: 5, seed: 12)'), `Unparsed declaration should be updated, got: ${dsl}`)
    const recompiled = compile(dsl)
    assertEqual(recompiled.diagnostics.length, 0, `Recompiled DSL must have no diagnostics: ${dsl}`)
    assertEqual(recompiled.plans[0].chain[0].op, 'synth.seededVoronoi', 'Recompiled step must retain replacement')
    assertEqual(recompiled.plans[0].chain[0].args.scale, 5, 'Recompiled step must preserve scale')
    assertEqual(recompiled.plans[0].chain[0].args.seed, 12, 'Recompiled step must preserve seed')
})

test('replaceEffect - canonicalizes registered param aliases for expand and unparse', () => {
    const compiled = compile('search synth, filter\nseededNoise().aliasBlur(radius: 2).write(o0)\nrender(o0)')
    const steps = listSteps(compiled).filter(s => s.kind === 'effect')

    const replaced = replaceEffect(compiled, steps[1].stepIndex, 'filter.aliasBlur', { blurRadius: 12 }, { preflight: true })
    assertTrue(replaced.success, 'Replacement using registered param alias must succeed with preflight')

    const stepArgs = replaced.program.plans[0].chain[1].args
    assertEqual(stepArgs.radius, 12, 'Alias value must populate canonical parameter name')
    assertEqual(Object.hasOwn(stepArgs, 'blurRadius'), false, 'Raw alias key must not remain in step.args')

    const expanded = expand(replaced.program)
    const blurPass = expanded.passes.find(p => p.program.includes('aliasBlur'))
    assertEqual(blurPass?.uniforms?.u_radius, 12, 'expand() must bind canonical uniform from aliased arg')

    const dsl = unparse(replaced.program)
    assertTrue(dsl.includes('aliasBlur(radius: 12)'), `unparse() must emit canonical arg name, got: ${dsl}`)
    assertFalse(dsl.includes('blurRadius'), `unparse() must not emit raw alias name, got: ${dsl}`)

    // Explicit canonical arg takes precedence when both alias and canonical are passed.
    const both = replaceEffect(compiled, steps[1].stepIndex, 'filter.aliasBlur', { blurRadius: 12, radius: 7 }, { preflight: true })
    assertTrue(both.success, 'Replacement passing both alias and canonical arg should succeed')
    assertEqual(both.program.plans[0].chain[1].args.radius, 7, 'Explicit canonical arg must win over alias')
    assertEqual(Object.hasOwn(both.program.plans[0].chain[1].args, 'blurRadius'), false, 'Raw alias key must not remain when canonical is also passed')
})

test('replaceEffect - preflight validates the winning canonical argument over a deprecated alias', () => {
    const compiled = compile('search synth, filter\nseededNoise().aliasBlur(radius: 2).write(o0)\nrender(o0)')
    const replace = args => replaceEffect(compiled, 1, 'filter.aliasBlur', args, { preflight: true })
    for (const args of [{ blurRadius: 'bad', radius: 7 }, { radius: 7, blurRadius: 51 }]) {
        const result = replace(args)
        assertTrue(result.success, result.error)
        assertEqual(result.program.plans[0].chain[1].args.radius, 7, 'Use the explicit radius')
    }
    assertFalse(replace({ blurRadius: 'bad' }).success, 'A lone invalid alias must fail')
    assertFalse(replace({ blurRadius: 7, radius: 'bad' }).success, 'An invalid canonical value must fail')
})

registerOp('filter.typedProbe', {
    name: 'typedProbe',
    args: [
        { name: 'gain', type: 'float', default: 1 },
        { name: 'count', type: 'int', default: 2 },
        { name: 'offset', type: 'vec2', default: [0, 0] },
        { name: 'axis', type: 'vec3', default: [0, 0, 1] },
        { name: 'bounds', type: 'vec4', default: [0, 0, 1, 1] },
        { name: 'color', type: 'color', default: [1, 1, 1] }
    ]
})
registerEffect('filter.typedProbe', {
    namespace: 'filter',
    name: 'typedProbe',
    func: 'typedProbe',
    globals: {
        gain: { type: 'float', default: 1 },
        count: { type: 'int', default: 2 },
        offset: { type: 'vec2', default: [0, 0] },
        axis: { type: 'vec3', default: [0, 0, 1] },
        bounds: { type: 'vec4', default: [0, 0, 1, 1] },
        color: { type: 'color', default: [1, 1, 1] }
    },
    passes: [
        {
            name: 'typedProbe',
            program: 'typedProbe',
            inputs: { inputTex: 'inputTex' },
            outputs: { color: 'outputTex' }
        }
    ]
})

registerParamAliases('filter.typedProbe', { tint: 'color' })

test('replaceEffect - rejects Object.prototype op names as unknown effects', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    for (const protoName of ['toString', 'constructor', 'valueOf', 'filter.toString']) {
        const res = replaceEffect(compiled, steps[1].stepIndex, protoName)
        assertFalse(res.success, `Prototype op '${protoName}' must fail`)
        assertEqual(res.error, `Effect '${protoName}' not found`, `Unexpected error for '${protoName}': ${res.error}`)
    }
})

test('predictReplacement - guards alias and manifest/program lookups with own-property checks', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const protoArg = replaceEffect(compiled, steps[1].stepIndex, 'filter.typedProbe', { toString: 1 }, { preflight: true })
    assertFalse(protoArg.success, 'Prototype key argument name must fail preflight as unknown argument')
    assertTrue(protoArg.prediction.arguments.unknown.includes('toString'), 'toString must be reported as unknown argument')

    const protoProgInstance = {
        namespace: 'filter',
        name: 'protoProg',
        func: 'protoProg',
        passes: [{ name: 'p', program: 'toString', inputs: {}, outputs: { color: 'outputTex' } }]
    }
    registerEffect('filter.protoProg', protoProgInstance)
    const pred = predictReplacement(
        'filter.protoProg',
        { name: 'protoProg', args: [] },
        {},
        null,
        { manifest: { 'filter/protoProg': { glsl: {}, wgsl: {} } } }
    )
    assertEqual(pred.backendSupport.webgl2, false, 'Inherited toString in manifest.glsl must not count as supported')
    assertEqual(pred.backendSupport.webgpu, false, 'Inherited toString in manifest.wgsl must not count as supported')

    const protoManifestEntry = {
        namespace: 'toString',
        name: 'protoEntry',
        func: 'protoEntry',
        passes: [{ name: 'p', program: 'main', inputs: {}, outputs: { color: 'outputTex' } }]
    }
    const protoManifestPred = predictReplacement(
        'constructor',
        { name: 'constructor', args: [] },
        {},
        null,
        { manifest: Object.create({ 'toString/protoEntry': { glsl: { main: 'combined' }, wgsl: { main: 1 } } }) }
    )
    assertEqual(protoManifestPred.backendSupport, undefined, 'Unregistered instance has undefined backendSupport')
    registerEffect('toString.protoEntry', protoManifestEntry)
    const inheritedManifestPred = predictReplacement(
        'toString.protoEntry',
        { name: 'protoEntry', args: [] },
        {},
        null,
        { manifest: Object.create({ 'toString/protoEntry': { glsl: { main: 'combined' }, wgsl: { main: 1 } } }) }
    )
    assertEqual(inheritedManifestPred.backendSupport.webgl2, false, 'Inherited manifest entry must not be accepted')
    assertEqual(inheritedManifestPred.backendSupport.webgpu, false, 'Inherited manifest entry must not be accepted')
})

test('replaceEffect - preflight rejects non-finite numbers, fractional ints, invalid vectors, and invalid colors while accepting canonical colors', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    // Non-finite numbers on bounded and unbounded numeric parameters
    for (const bad of [
        ['filter.grain', { amount: Number.NaN }, 'NaN bounded float'],
        ['filter.grain', { amount: Number.POSITIVE_INFINITY }, '+Infinity bounded float'],
        ['filter.grain', { amount: Number.NEGATIVE_INFINITY }, '-Infinity bounded float'],
        ['filter.typedProbe', { gain: Number.POSITIVE_INFINITY }, '+Infinity unbounded float'],
        ['filter.typedProbe', { gain: Number.NaN }, 'NaN unbounded float'],
        ['filter.typedProbe', { count: 1.5 }, 'fractional int'],
        ['filter.typedProbe', { count: Number.NaN }, 'NaN int'],
        ['filter.typedProbe', { offset: 'not-a-vec' }, 'string for vec2'],
        ['filter.typedProbe', { offset: [1] }, 'short vec2'],
        ['filter.typedProbe', { offset: [1, Number.NaN] }, 'NaN component in vec2'],
        ['filter.typedProbe', { axis: [1, 2] }, 'short vec3'],
        ['filter.typedProbe', { axis: [1, 2, Number.POSITIVE_INFINITY] }, 'Infinity component in vec3'],
        ['filter.typedProbe', { bounds: [0, 0, 1] }, 'short vec4'],
        ['filter.typedProbe', { bounds: [0, 0, 1, '1'] }, 'non-number component in vec4'],
        ['filter.typedProbe', { color: '#zzzzzz' }, 'non-hex # string'],
        ['filter.typedProbe', { color: '#12' }, '2-digit hex string'],
        ['filter.typedProbe', { color: '#12345' }, '5-digit hex string'],
        ['filter.typedProbe', { color: [1, 0] }, '2-element color array'],
        ['filter.typedProbe', { color: [1, Number.NaN, 0] }, 'NaN in color array'],
        ['filter.typedProbe', { color: [1, 0, 0, 1, 1] }, '5-element color array']
    ]) {
        const [effect, args, label] = bad
        const res = replaceEffect(compiled, steps[1].stepIndex, effect, args, { preflight: true })
        assertFalse(res.success, `${label} must fail preflight`)
        assertTrue(res.prediction.types.length > 0, `${label} must report a type mismatch`)
    }

    // Valid values across numeric, vector, and color formats
    for (const [args, label] of [
        [{ gain: 2.5, count: 3, offset: [0.5, -0.5], axis: [1, 0, 0], bounds: [0, 0, 1, 1], color: '#f0a' }, '3-digit hex'],
        [{ color: '#f0af' }, '4-digit hex'],
        [{ color: '#ff00aa' }, '6-digit hex'],
        [{ color: '#ff00aaff' }, '8-digit hex'],
        [{ color: [1, 0, 0] }, 'RGB color array'],
        [{ color: [1, 0, 0, 0.5] }, 'RGBA color array']
    ]) {
        const res = replaceEffect(compiled, steps[1].stepIndex, 'filter.typedProbe', args, { preflight: true })
        assertTrue(res.success, `${label} should pass preflight: ${res.error || ''}`)
    }
})

test('replaceEffect - clones caller array arguments so post-call mutation cannot alias returned program', () => {
    const compiled = compile('search synth, filter\nnoise(10).kaleid(6).write(o0)')
    const steps = listSteps(compiled)

    const offset = [0.25, 0.5]
    const tint = [0.1, 0.2, 0.3]
    const res = replaceEffect(compiled, steps[1].stepIndex, 'filter.typedProbe', { offset, tint }, { preflight: true })
    assertTrue(res.success, `Replacement should succeed: ${res.error || ''}`)

    offset[0] = 999
    tint[1] = 888

    const stepArgs = res.program.plans[0].chain[1].args
    assertEqual(stepArgs.offset[0], 0.25, 'Mutating caller canonical array must not mutate returned program')
    assertEqual(stepArgs.offset[1], 0.5, 'Canonical array element must remain intact')
    assertEqual(stepArgs.color[1], 0.2, 'Mutating caller aliased array must not mutate returned program')
})

test('replaceEffect - rejects unregistered Object.prototype names', () => {
    const compiled = compile('search synth, filter\nnoise(10).blur(5).write(o0)')
    const steps = listSteps(compiled).filter(s => s.kind === 'effect')
    for (const protoName of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
        const result = replaceEffect(compiled, steps[1].stepIndex, protoName)
        assertFalse(result.success, `replaceEffect must reject prototype name '${protoName}'`)
        assertTrue(result.error.includes('not found'), `Expected not-found error for '${protoName}', got: ${result.error}`)
    }
})

test('replaceEffect - preserves Map/Set structures for seeding.js, handles omitted searchNamespaces, and guards null options/names', () => {
    // 1. Random let binding survives replaceEffect on another step: compiled.letSources and step.letBindings stay Maps
    const compiled = compile('search synth, filter\nseed 7\nlet s = rand(1, 10)\nnoise(scale: s).blur(5).write(o0)')
    assertTrue(compiled.letSources instanceof Map, 'precondition: compiled.letSources is a Map')
    const steps = listSteps(compiled).filter(s => s.kind === 'effect')
    const blurStep = steps.find(s => s.effectName === 'filter.blur')
    assertTrue(Boolean(blurStep), 'precondition: blur step found')

    const res = replaceEffect(compiled, blurStep.stepIndex, 'filter.bloom')
    assertTrue(res.success, `replaceEffect should succeed: ${res.error}`)
    assertTrue(res.program.letSources instanceof Map, 'replaceEffect must preserve compiled.letSources as a Map')
    assertTrue(res.program.letSources !== compiled.letSources, 'replaceEffect must clone compiled.letSources, not alias it')
    const bindingAfter = bindingOf(res.program, 0, 'scale')
    assertTrue(bindingAfter && bindingAfter.kind === 'random' && bindingAfter.let === 's',
        `bindingOf on untouched random-let step must still work after replaceEffect, got: ${JSON.stringify(bindingAfter)}`)
    assertTrue(pinParameter(res.program, 0, 'scale') === true,
        'pinParameter on untouched random-let step must succeed after replaceEffect')

    // Verify Set cloning as well (preserve Set instance and contents without aliasing)
    const setOrig = new Set(['a', 'b'])
    compiled._testSet = setOrig
    const resWithSet = replaceEffect(compiled, blurStep.stepIndex, 'filter.bloom')
    delete compiled._testSet
    assertTrue(resWithSet.success)
    assertTrue(resWithSet.program._testSet instanceof Set, 'deepClone must preserve Set instances')
    assertTrue(resWithSet.program._testSet !== setOrig, 'deepClone must clone Set instances without aliasing')
    assertTrue(resWithSet.program._testSet.has('a') && resWithSet.program._testSet.has('b'))

    // 2. Omitted searchNamespaces does not throw when adding replacement namespace
    const noNS = {
        plans: [{
            chain: [
                { op: 'synth.noise', temp: 0, args: {}, from: null },
                { op: 'filter.blur', temp: 1, args: {}, from: 0 }
            ]
        }]
    }
    const noNsRes = replaceEffect(noNS, 1, 'filter.bloom')
    assertTrue(noNsRes.success, `replaceEffect with omitted searchNamespaces should succeed: ${noNsRes.error}`)
    assertTrue(Array.isArray(noNsRes.program.searchNamespaces) && noNsRes.program.searchNamespaces.includes('filter'),
        'replaceEffect must initialize searchNamespaces when omitted')

    // 3. Null options and non-string newEffectName handled cleanly
    assertTrue(replaceEffect(compiled, blurStep.stepIndex, 'filter.bloom', {}, null).success,
        'replaceEffect with null options must succeed')
    for (const badName of [null, undefined, '', 123, {}]) {
        const badRes = replaceEffect(compiled, blurStep.stepIndex, badName)
        assertFalse(badRes.success, `replaceEffect with invalid newEffectName ${String(badName)} must fail cleanly`)
        assertTrue(typeof badRes.error === 'string' && badRes.error.length > 0)
    }
    assertTrue(Array.isArray(listSteps(compiled, null)) && listSteps(compiled, null).length > 0,
        'listSteps with null options must succeed')
    assertTrue(getCompatibleReplacements(compiled, blurStep.stepIndex, null).success,
        'getCompatibleReplacements with null options must succeed')
    const pred = predictReplacement('filter.bloom', null, {}, null, null)
    assertEqual(pred.effect, 'filter.bloom', 'predictReplacement with null options must succeed')
})

test('replaceEffect, listSteps, and getCompatibleReplacements guard __proto__ args, non-array searchOrder, null steps, missing op, and unstringifiable stepIndex (GAP-328)', () => {
    const compiled = compile('search synth, filter\nnoise(10).blur(5).write(o0)')
    const steps = listSteps(compiled).filter(s => s.kind === 'effect')
    const blurStep = steps.find(s => s.effectName === 'filter.blur')
    assertTrue(Boolean(blurStep), 'precondition: blur step found')

    // 1. Own '__proto__' key in newArgs must not hijack finalArgs prototype
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"strength":0.5}')
    const protoRes = replaceEffect(compiled, blurStep.stepIndex, 'filter.bloom', protoPayload)
    assertTrue(protoRes.success, `replaceEffect with __proto__ arg should succeed: ${protoRes.error || ''}`)
    const finalArgs = protoRes.program.plans[0].chain[1].args
    assertEqual(Object.getPrototypeOf(finalArgs), Object.prototype,
        'finalArgs prototype must stay Object.prototype')
    assertEqual(finalArgs.polluted, undefined,
        '__proto__ arg must not pollute prototype chain of finalArgs')
    assertTrue(Object.hasOwn(finalArgs, '__proto__'),
        '__proto__ arg must be stored as an own data property if passed')
    assertEqual(finalArgs.strength, 0.5, 'normal args alongside __proto__ must be preserved')

    // 2. Non-array searchOrder falls back cleanly without TypeError: searchOrder is not iterable
    const nonIterableRes = replaceEffect(compiled, blurStep.stepIndex, 'bloom', {}, { searchOrder: 123 })
    assertTrue(nonIterableRes.success, `replaceEffect with numeric searchOrder should fall back to compiled.searchNamespaces: ${nonIterableRes.error || ''}`)
    assertEqual(nonIterableRes.program.plans[0].chain[1].op, 'filter.bloom')

    const noCompiledNs = {
        plans: [{
            chain: [
                { op: 'synth.noise', temp: 0, args: {}, from: null },
                { op: 'filter.blur', temp: 1, args: {}, from: 0 }
            ]
        }]
    }
    const nonIterableFallback = replaceEffect(noCompiledNs, 1, 'nonexistentBare', {}, { searchOrder: 123 })
    assertFalse(nonIterableFallback.success, 'unknown bare effect with non-array searchOrder must fail cleanly')
    assertTrue(nonIterableFallback.error.includes('not found'))

    const stepsWithBadOrder = listSteps(compiled, { searchOrder: 123 })
    assertTrue(Array.isArray(stepsWithBadOrder) && stepsWithBadOrder.length > 0,
        'listSteps must ignore non-array searchOrder')

    const compatWithBadOrder = getCompatibleReplacements(compiled, blurStep.stepIndex, { searchOrder: 123 })
    assertTrue(compatWithBadOrder.success, 'getCompatibleReplacements must ignore non-array searchOrder')

    // 3. Null chain steps and steps missing op never throw raw TypeError
    const malformedProgram = {
        plans: [{
            chain: [
                null,
                undefined,
                { temp: 0 },
                { temp: 1, op: 42 },
                { temp: 2, op: 'filter.blur', args: {}, from: 0 }
            ]
        }]
    }
    const listedMalformed = listSteps(malformedProgram)
    assertEqual(listedMalformed.length, 3, 'listSteps should skip null/undefined entries and keep object steps')
    const missingOpReplace = replaceEffect(malformedProgram, 0, 'filter.bloom')
    assertTrue(missingOpReplace.success, `non-starter step missing op should replace cleanly without TypeError: ${missingOpReplace.error || ''}`)
    const validAfterMalformed = replaceEffect(malformedProgram, 2, 'filter.bloom')
    assertTrue(validAfterMalformed.success, `valid step after malformed entries should replace cleanly: ${validAfterMalformed.error || ''}`)
    const starterNullProtoOp = {
        plans: [{ chain: [{ temp: 0, op: Object.create(null) }] }]
    }
    const starterNullProtoRes = replaceEffect(starterNullProtoOp, 0, 'filter.bloom')
    assertFalse(starterNullProtoRes.success, 'starter-position step with non-string op must reject non-starter replacement without TypeError')
    assertTrue(starterNullProtoRes.error.includes('Cannot replace starter effect'))

    // 4. Null-prototype, cyclic null-prototype, and Symbol stepIndex never throw TypeError in error formatting
    const nullProto = Object.create(null)
    const cyclicNullProto = Object.create(null)
    cyclicNullProto.self = cyclicNullProto
    for (const badIndex of [nullProto, cyclicNullProto, Symbol('idx')]) {
        const repRes = replaceEffect(compiled, badIndex, 'filter.bloom')
        assertFalse(repRes.success, 'replaceEffect with unstringifiable stepIndex must return failure')
        assertTrue(repRes.error.includes('not found'), `Expected not-found error, got: ${repRes.error}`)

        const compatRes = getCompatibleReplacements(compiled, badIndex)
        assertFalse(compatRes.success, 'getCompatibleReplacements with unstringifiable stepIndex must return failure')
        assertTrue(compatRes.error.includes('not found'), `Expected not-found error, got: ${compatRes.error}`)
    }
})

// GAP-355: deepClone preserves TypedArrays and null-prototype objects, predictReplacement formats non-string names/choices safely, and bare ops stay unhijacked
test('GAP-355: deepClone, predictReplacement, and bare op resolution', () => {
    const customOps = Object.create(null)
    customOps.blur = { name: 'blur', args: [{ name: 'radius', type: 'float', default: 1 }] }
    customOps['filter.blur'] = { name: 'filter.blur', args: [{ name: 'strength', type: 'float', default: 2 }] }
    customOps['synth.noise'] = { name: 'synth.noise', args: [] }

    withOpsMap(customOps, () => {
        const nullProtoMeta = Object.create(null)
        nullProtoMeta.k = 1
        const buf = new Float32Array([1, 2, 3])
        const prog = {
            searchNamespaces: ['synth'],
            plans: [{
                chain: [
                    { op: 'synth.noise', temp: 0, args: { buf, meta: nullProtoMeta }, from: null },
                    { op: 'blur', temp: 1, args: { radius: 1 }, from: 0 }
                ]
            }]
        }
        const res = replaceEffect(prog, 1, 'blur', { radius: 3 })
        assertTrue(res.success, `bare op replaceEffect should succeed: ${res.error || ''}`)
        assertEqual(res.program.plans[0].chain[1].op, 'blur', 'direct bare op must not be hijacked by filter.blur')
        const clonedBuf = res.program.plans[0].chain[0].args.buf
        assertTrue(clonedBuf instanceof Float32Array, 'deepClone must preserve Float32Array type')
        assertTrue(clonedBuf !== buf, 'deepClone must clone Float32Array storage')
        assertEqual(Array.from(clonedBuf).join(','), '1,2,3', 'cloned Float32Array values must match')
        const clonedMeta = res.program.plans[0].chain[0].args.meta
        assertEqual(Object.getPrototypeOf(clonedMeta), null, 'deepClone must preserve null prototype')
        assertEqual(clonedMeta.k, 1, 'cloned null-prototype properties must match')
    })

    for (const badName of [Symbol('fx'), Object.create(null)]) {
        const pred = predictReplacement(badName, null, { a: 1 }, null, { manifest: {} })
        assertTrue(Array.isArray(pred.issues) && pred.issues.length > 0, 'predictReplacement should report issues for non-string effect name')
    }
    const symChoiceSpec = {
        args: [{ name: 'mode', type: 'int', choices: { a: Symbol('c'), b: Object.create(null) } }]
    }
    const choicePred = predictReplacement('filter.test', symChoiceSpec, { mode: 5 }, null)
    assertTrue(choicePred.issues.some(i => i.dimension === 'ranges'), 'predictReplacement should format non-string choice entries safely')
})

// GAP-374 (#738): let and part declaration swaps update all uses, retain edits across save/recompile,
// keep sourceLet intact on seeded programs, preserve compatible arguments, and refuse incompatible uses atomically.
registerOp('synth.gapPerlin', {
    name: 'gapPerlin',
    args: [
        { name: 'scale', type: 'float', default: 10 },
        { name: 'octaves', type: 'int', default: 3 },
        { name: 'ridges', type: 'boolean', default: false },
        { name: 'seed', type: 'int', default: 1, inheritsSeed: true }
    ]
})
registerOp('synth.gapNoise', {
    name: 'gapNoise',
    args: [
        { name: 'noiseType', type: 'int', default: 0 },
        { name: 'octaves', type: 'int', default: 1 },
        { name: 'seed', type: 'int', default: 1, inheritsSeed: true }
    ]
})
registerOp('synth.gapGrad', {
    name: 'gapGrad',
    args: [
        { name: 'seed', type: 'int', default: 1, inheritsSeed: true }
    ]
})
registerOp('mixer.gapBlend', {
    name: 'gapBlend',
    args: [
        { name: 'blendTex', type: 'surface', default: 'none' },
        { name: 'mix', type: 'float', default: 0.5 }
    ]
})
registerOp('filter.gapEdge', {
    name: 'gapEdge',
    args: [
        { name: 'amount', type: 'float', default: 1 },
        { name: 'mix', type: 'float', default: 1 }
    ]
})
registerOp('filter.gapPosterize', {
    name: 'gapPosterize',
    args: [
        { name: 'levels', type: 'int', default: 4 },
        { name: 'mix', type: 'float', default: 1 }
    ]
})
registerStarterOps(['synth.gapPerlin', 'synth.gapNoise', 'synth.gapGrad'])

test('GAP-374: replaceEffect on seeded and unseeded let producers updates declaration and all uses without detaching sourceLet', () => {
    for (const [label, src] of [
        ['unseeded', 'search synth, mixer, filter\nlet base = gapPerlin()\ngapGrad().gapBlend(blendTex: base).write(o0)\ngapNoise(octaves: 3).gapBlend(blendTex: base).write(o1)\nrender(o0)'],
        ['seeded', 'search synth, mixer, filter\nseed 55\nlet base = gapPerlin()\ngapGrad().gapBlend(blendTex: base).write(o0)\ngapNoise(octaves: randInt(1, 8)).gapBlend(blendTex: base).write(o1)\nrender(o0)']
    ]) {
        const initial = compile(src)
        assertEqual(initial.diagnostics.length, 0, `${label}: initial must compile cleanly`)
        const otherOctavesBefore = initial.plans[1].chain[0].args.octaves
        const otherSeedBefore = initial.plans[1].chain[0].args.seed

        const result = replaceEffect(initial, 1, 'synth.gapNoise', { octaves: 5 })
        assertTrue(result.success, `${label}: replaceEffect must succeed: ${result.error || ''}`)
        assertEqual(result.program.plans[0].chain[1].op, 'synth.gapNoise', `${label}: first use updated in memory`)
        assertEqual(result.program.plans[1].chain[1].op, 'synth.gapNoise', `${label}: second use updated in memory`)
        assertEqual(initial.plans[0].chain[1].op, 'synth.gapPerlin', `${label}: original program unchanged`)

        const savedText = unparse(result.program)
        assertTrue(savedText.includes('let base = gapNoise(octaves: 5)'), `${label}: declaration updated in DSL:\n${savedText}`)
        if (label === 'seeded') {
            assertTrue(savedText.includes('blendTex: base'), `seeded save must keep sourceLet reference:\n${savedText}`)
        }

        const recompiled = compile(savedText)
        assertEqual(recompiled.diagnostics.length, 0, `${label}: recompiled must have 0 diagnostics:\n${savedText}`)
        assertEqual(recompiled.plans[0].chain[1].op, 'synth.gapNoise', `${label}: first use retained after save`)
        assertEqual(recompiled.plans[1].chain[1].op, 'synth.gapNoise', `${label}: second use retained after save`)
        assertEqual(recompiled.plans[0].chain[1].args.octaves, 5, `${label}: first use keeps new arg`)
        assertEqual(recompiled.plans[1].chain[1].args.octaves, 5, `${label}: second use keeps new arg`)
        assertEqual(recompiled.plans[1].chain[0].args.octaves, otherOctavesBefore, `${label}: sibling octaves preserved`)
        assertEqual(recompiled.plans[1].chain[0].args.seed, otherSeedBefore, `${label}: sibling seed preserved`)
    }
})

test('GAP-374: replaceEffect on multi-step let chain producer updates the targeted step in declaration and all uses', () => {
    const src = 'search synth, mixer, filter\nseed 55\nlet base = gapPerlin().gapEdge()\ngapGrad().gapBlend(blendTex: base).write(o0)\ngapGrad().gapBlend(blendTex: base).write(o1)\nrender(o0)'
    const initial = compile(src)
    assertEqual(initial.diagnostics.length, 0)
    const result = replaceEffect(initial, 2, 'filter.gapPosterize', { levels: 6 })
    assertTrue(result.success, `replaceEffect on let chain step must succeed: ${result.error || ''}`)
    assertEqual(result.program.plans[0].chain[2].op, 'filter.gapPosterize')
    assertEqual(result.program.plans[1].chain[2].op, 'filter.gapPosterize')

    const savedText = unparse(result.program)
    assertTrue(savedText.includes('let base = gapPerlin()') && savedText.includes('.gapPosterize(levels: 6)'), savedText)
    assertTrue(savedText.includes('blendTex: base'), savedText)
    const recompiled = compile(savedText)
    assertEqual(recompiled.diagnostics.length, 0, savedText)
    assertEqual(recompiled.plans[0].chain[2].op, 'filter.gapPosterize')
    assertEqual(recompiled.plans[1].chain[2].op, 'filter.gapPosterize')
    assertEqual(recompiled.plans[0].chain[2].args.levels, 6)
})

test('GAP-374: replaceEffect on let calls preserves compatible use-site keyword and positional arguments across all uses', () => {
    // Compatible use-site keyword argument (`octaves`)
    const kwSrc = 'search synth\nseed 55\nlet base = gapPerlin(scale: 10)\nbase().write(o0)\nbase(octaves: 6).write(o1)\nrender(o0)'
    const kwInit = compile(kwSrc)
    assertEqual(kwInit.diagnostics.length, 0)
    const kwRes = replaceEffect(kwInit, 0, 'synth.gapNoise', { octaves: 2 })
    assertTrue(kwRes.success, `compatible kwarg swap must succeed: ${kwRes.error || ''}`)
    assertEqual(kwRes.program.plans[0].chain[0].op, 'synth.gapNoise')
    assertEqual(kwRes.program.plans[1].chain[0].op, 'synth.gapNoise')
    assertEqual(kwRes.program.plans[0].chain[0].args.octaves, 2)
    assertEqual(kwRes.program.plans[1].chain[0].args.octaves, 6)

    const kwSaved = unparse(kwRes.program)
    assertTrue(kwSaved.includes('let base = gapNoise(octaves: 2)'), kwSaved)
    assertTrue(kwSaved.includes('base(octaves: 6)'), kwSaved)
    const kwRecompiled = compile(kwSaved)
    assertEqual(kwRecompiled.diagnostics.length, 0, kwSaved)
    assertEqual(kwRecompiled.plans[0].chain[0].op, 'synth.gapNoise')
    assertEqual(kwRecompiled.plans[1].chain[0].op, 'synth.gapNoise')
    assertEqual(kwRecompiled.plans[0].chain[0].args.octaves, 2)
    assertEqual(kwRecompiled.plans[1].chain[0].args.octaves, 6)

    // Compatible use-site positional argument (`seededNoise` -> `seededVoronoi`, both have `scale` at slot 0)
    const posSrc = 'search synth\nseed 55\nlet base = seededNoise()\nbase(7).write(o0)\nrender(o0)'
    const posInit = compile(posSrc)
    assertEqual(posInit.diagnostics.length, 0)
    const posRes = replaceEffect(posInit, 0, 'synth.seededVoronoi')
    assertTrue(posRes.success, `compatible positional swap must succeed: ${posRes.error || ''}`)
    assertEqual(posRes.program.plans[0].chain[0].op, 'synth.seededVoronoi')
    assertEqual(posRes.program.plans[0].chain[0].args.scale, 7)
    const posRecompiled = compile(unparse(posRes.program))
    assertEqual(posRecompiled.diagnostics.length, 0)
    assertEqual(posRecompiled.plans[0].chain[0].op, 'synth.seededVoronoi')
    assertEqual(posRecompiled.plans[0].chain[0].args.scale, 7)
})

test('GAP-374: replaceEffect refuses let swap atomically when any use passes an unknown argument or changes positional binding', () => {
    // 1. Unknown keyword argument on a second use (`ridges`)
    {
        const src = 'search synth\nseed 55\nlet base = gapPerlin(scale: 10)\nbase().write(o0)\nbase(ridges: true).write(o1)\nrender(o0)'
        const initial = compile(src)
        const beforeDsl = unparse(initial)
        const res = replaceEffect(initial, 0, 'synth.gapNoise')
        assertFalse(res.success, 'swap must refuse unknown use-site argument')
        assertTrue(res.error.includes('base'), `error must identify use: ${res.error}`)
        assertTrue(res.error.includes('ridges'), `error must identify argument: ${res.error}`)
        assertEqual(unparse(initial), beforeDsl, 'original program must stay unchanged')
        assertEqual(initial.plans[0].chain[0].op, 'synth.gapPerlin', 'original step 0 unchanged')
        assertEqual(initial.plans[1].chain[0].op, 'synth.gapPerlin', 'original step 1 unchanged')
    }

    // 2. Declaration positional shift: `let base = gapPerlin(10)` used as `base(5)` swapped to `gapNoise`
    {
        const src = 'search synth\nseed 55\nlet base = gapPerlin(10)\nbase(5).write(o0)\nrender(o0)'
        const initial = compile(src)
        const beforeDsl = unparse(initial)
        const res = replaceEffect(initial, 0, 'synth.gapNoise')
        assertFalse(res.success, 'swap must refuse positional shift / rebinding')
        assertTrue(res.error.includes('base'), `error must identify use: ${res.error}`)
        assertTrue(res.error.includes('5'), `error must identify argument: ${res.error}`)
        assertEqual(unparse(initial), beforeDsl, 'original program must stay unchanged')
    }

    // 3. Same-order target but declaration positional disappeared (`seededNoise(10)` + `base(5)` -> `seededVoronoi`)
    {
        const src = 'search synth\nseed 55\nlet base = seededNoise(10)\nbase(5).write(o0)\nrender(o0)'
        const initial = compile(src)
        const beforeDsl = unparse(initial)
        const res = replaceEffect(initial, 0, 'synth.seededVoronoi')
        assertFalse(res.success, 'swap must refuse positional slot shift from slot 1 to slot 0')
        assertTrue(res.error.includes('base'), `error must identify use: ${res.error}`)
        assertTrue(res.error.includes('5'), `error must identify argument: ${res.error}`)
        assertEqual(unparse(initial), beforeDsl, 'original program must stay unchanged')
    }

    // 4. Positional slot 0 changes parameter name (`gapPerlin` `scale` -> `gapNoise` `noiseType`)
    {
        const src = 'search synth\nlet base = gapPerlin()\nbase(5).write(o0)\nrender(o0)'
        const initial = compile(src)
        const beforeDsl = unparse(initial)
        const res = replaceEffect(initial, 0, 'synth.gapNoise')
        assertFalse(res.success, 'swap must refuse positional parameter name change')
        assertTrue(res.error.includes('base'), `error must identify use: ${res.error}`)
        assertTrue(res.error.includes('5'), `error must identify argument: ${res.error}`)
        assertEqual(unparse(initial), beforeDsl, 'original program must stay unchanged')
    }

    // 5. Incompatible use inside an untaken maybe(0) branch still refuses
    {
        const src = 'search synth\nseed 55\nlet base = gapPerlin()\nbase().write(o0)\nmaybe(0) {\n    base(ridges: true).write(o1)\n}\nrender(o0)'
        const initial = compile(src)
        const res = replaceEffect(initial, 0, 'synth.gapNoise')
        assertFalse(res.success, 'swap must refuse incompatible use in untaken branch')
        assertTrue(res.error.includes('base') && res.error.includes('ridges'), res.error)
    }
})

test('GAP-374: replaceEffect on part updates declaration for single/multi uses, preserves compatible use args, and refuses incompatible use args', () => {
    // 1. Single and multiple uses (seeded and unseeded), preserving sibling draws
    for (const [label, src] of [
        ['unseeded', 'search synth, filter\npart p {\n    .gapEdge()\n}\ngapNoise(octaves: 3).use(p).use(p).write(o0)\nrender(o0)'],
        ['seeded', 'search synth, filter\nseed 55\npart p {\n    .gapEdge()\n}\ngapNoise(octaves: randInt(1, 8)).use(p).use(p).write(o0)\nrender(o0)']
    ]) {
        const initial = compile(src)
        assertEqual(initial.diagnostics.length, 0, `${label}: initial compiles cleanly`)
        const siblingOctaves = initial.plans[0].chain[0].args.octaves
        const siblingSeed = initial.plans[0].chain[0].args.seed

        const res = replaceEffect(initial, 1, 'filter.gapPosterize', { levels: 5 })
        assertTrue(res.success, `${label}: part replaceEffect must succeed: ${res.error || ''}`)
        assertEqual(res.program.plans[0].chain[1].op, 'filter.gapPosterize', `${label}: first use updated in memory`)
        assertEqual(res.program.plans[0].chain[2].op, 'filter.gapPosterize', `${label}: second use updated in memory`)
        assertEqual(initial.plans[0].chain[1].op, 'filter.gapEdge', `${label}: original unchanged`)

        const savedText = unparse(res.program)
        assertTrue(savedText.includes('.gapPosterize(levels: 5)'), `${label}: part body updated:\n${savedText}`)
        const recompiled = compile(savedText)
        assertEqual(recompiled.diagnostics.length, 0, `${label}: recompiled cleanly:\n${savedText}`)
        assertEqual(recompiled.plans[0].chain[1].op, 'filter.gapPosterize', `${label}: first use retained`)
        assertEqual(recompiled.plans[0].chain[2].op, 'filter.gapPosterize', `${label}: second use retained`)
        assertEqual(recompiled.plans[0].chain[1].args.levels, 5)
        assertEqual(recompiled.plans[0].chain[2].args.levels, 5)
        assertEqual(recompiled.plans[0].chain[0].args.octaves, siblingOctaves, `${label}: sibling draw intact`)
        assertEqual(recompiled.plans[0].chain[0].args.seed, siblingSeed, `${label}: sibling seed intact`)
    }

    // 2. Part with compatible use argument (`mix` exists on both gapEdge and gapPosterize)
    {
        const src = 'search synth, filter\nseed 55\npart p {\n    let m = 0.25\n    .gapEdge(mix: m)\n}\ngapNoise().use(p).use(p, m: 0.75).write(o0)\nrender(o0)'
        const initial = compile(src)
        assertEqual(initial.diagnostics.length, 0)
        const res = replaceEffect(initial, 1, 'filter.gapPosterize', { levels: 6 })
        assertTrue(res.success, `part with compatible use arg must succeed: ${res.error || ''}`)
        assertEqual(res.program.plans[0].chain[1].args.mix?.value ?? res.program.plans[0].chain[1].args.mix, 0.25)
        assertEqual(res.program.plans[0].chain[2].args.mix?.value ?? res.program.plans[0].chain[2].args.mix, 0.75)

        const savedText = unparse(res.program)
        assertTrue(savedText.includes('mix: m'), savedText)
        assertTrue(savedText.includes('levels: 6'), savedText)
        const recompiled = compile(savedText)
        assertEqual(recompiled.diagnostics.length, 0, savedText)
        assertEqual(recompiled.plans[0].chain[1].op, 'filter.gapPosterize')
        assertEqual(recompiled.plans[0].chain[2].op, 'filter.gapPosterize')
        assertEqual(recompiled.plans[0].chain[1].args.mix?.value ?? recompiled.plans[0].chain[1].args.mix, 0.25)
        assertEqual(recompiled.plans[0].chain[2].args.mix?.value ?? recompiled.plans[0].chain[2].args.mix, 0.75)
    }

    // 3. Part with incompatible use argument (`amount` not accepted by gapPosterize)
    {
        const src = 'search synth, filter\nseed 55\npart p {\n    let a = 2\n    .gapEdge(amount: a)\n}\ngapNoise().use(p).use(p, a: 4).write(o0)\nrender(o0)'
        const initial = compile(src)
        const beforeDsl = unparse(initial)
        const res = replaceEffect(initial, 1, 'filter.gapPosterize')
        assertFalse(res.success, 'part swap must refuse incompatible use argument')
        assertTrue(res.error.includes('use(p, a:'), `error must identify use: ${res.error}`)
        assertTrue(res.error.includes("'a'"), `error must identify argument: ${res.error}`)
        assertEqual(unparse(initial), beforeDsl, 'original program must stay unchanged')
    }
})

test('predictReplacement guards malformed specs, non-array passes, Symbol/null-proto metadata, and invalid bounds (GAP-661)', () => {
    const nullProto = Object.create(null)

    const pNonArray = predictReplacement('synth.noise', { args: 123 }, {}, null)
    assertEqual(pNonArray.effect, 'synth.noise')

    const pNullEntry = predictReplacement('synth.noise', { args: [null, { name: 'a', type: 'float', min: Symbol('min'), max: nullProto, choices: true }] }, { a: 1 }, null)
    assertEqual(pNullEntry.ranges.length, 0)

    const pOorNullProtoMax = predictReplacement('synth.noise', { args: [{ name: 'a', type: 'float', min: 5, max: nullProto }] }, { a: 1 }, null)
    assertEqual(pOorNullProtoMax.ranges.length, 1)
    assertTrue(pOorNullProtoMax.issues.some(i => i.dimension === 'ranges'))

    registerEffect('test.gap661BadPass', {
        namespace: Symbol('ns'),
        name: 'gap661BadPass',
        passes: 123,
        globals: { x: null }
    })
    try {
        const pBadPass = predictReplacement('test.gap661BadPass', { args: [] }, {}, { passes: 123 }, { manifest: 'not-an-object' })
        assertEqual(pBadPass.backendSupport, undefined)
        assertEqual(pBadPass.passes.passes.length, 0)
        assertEqual(pBadPass.samplerTopology.changedFrom.passInputs.length, 0)
    } finally {
        unregisterEffect('test.gap661BadPass')
    }

    registerEffect('test.gap661NpProg', {
        namespace: 'test',
        name: 'gap661NpProg',
        passes: [{ program: nullProto }],
        globals: {}
    })
    try {
        const pNpProg = predictReplacement('test.gap661NpProg', { args: [] }, {}, null, {
            manifest: { 'test/gap661NpProg': { glsl: { main: 'combined' }, wgsl: { main: true } } }
        })
        assertEqual(pNpProg.backendSupport.webgl2, undefined)
        assertEqual(pNpProg.backendSupport.webgpu, undefined)
    } finally {
        unregisterEffect('test.gap661NpProg')
    }
})

test('transform kwarg merges preserve own __proto__ properties without mutating prototypes (GAP-733)', () => {
    const protoArg = { name: '__proto__', type: 'float', default: 1 }
    registerOp('filter.gap733Base', { name: 'gap733Base', args: [protoArg, { name: 'x', type: 'float', default: 0 }] })
    registerOp('filter.gap733Target', { name: 'gap733Target', args: [protoArg, { name: 'x', type: 'float', default: 0 }] })
    const src = 'search synth, filter\ngapNoise().gap733Base(__proto__: 2, x: 3).write(o0)\nrender(o0)'
    const initial = compile(src)
    assertEqual(initial.diagnostics.length, 0, JSON.stringify(initial.diagnostics))
    const stepIndex = initial.plans[0].chain[1].temp
    const newArgs = Object.defineProperty({ x: 3 }, '__proto__', { value: 2, writable: true, enumerable: true, configurable: true })
    const res = replaceEffect(initial, stepIndex, 'filter.gap733Target', newArgs)
    assertTrue(res.success, `replaceEffect failed: ${res.error}`)
    const stepArgs = res.program.plans[0].chain[1].args
    assertEqual(Object.getPrototypeOf(stepArgs), Object.prototype)
    assertTrue(Object.hasOwn(stepArgs, '__proto__'), 'step.args must retain own __proto__ data property')
    assertEqual(Object.getOwnPropertyDescriptor(stepArgs, '__proto__').value, 2)

    const letSrc = 'search synth, mixer, filter\nlet b = gapNoise().gap733Base(__proto__: 2, x: 3)\ngapGrad().gapBlend(blendTex: b).write(o0)\nrender(o0)'
    const letCompiled = compile(letSrc)
    assertEqual(letCompiled.diagnostics.length, 0, JSON.stringify(letCompiled.diagnostics))
    const letStep = letCompiled.plans.flatMap(p => p.chain).find(s => s.op === 'filter.gap733Base')
    assertTrue(Boolean(letStep), 'expected filter.gap733Base step in compiled plans')
    const letRes = replaceEffect(letCompiled, letStep.temp, 'filter.gap733Target', newArgs)
    assertTrue(letRes.success, `let replaceEffect failed: ${letRes.error}`)
    const letReplaced = letRes.program.plans.flatMap(p => p.chain).find(s => s.op === 'filter.gap733Target')
    assertEqual(Object.getPrototypeOf(letReplaced.args), Object.prototype)
    assertTrue(Object.hasOwn(letReplaced.args, '__proto__'), 'let step.args must retain own __proto__ data property')
    const letDeclCall = letRes.program.vars[0].expr.chain[1]
    assertEqual(Object.getPrototypeOf(letDeclCall.kwargs), Object.prototype)
    assertTrue(Object.hasOwn(letDeclCall.kwargs, '__proto__'), 'let decl call.kwargs must retain own __proto__ data property')
    assertEqual(Object.getOwnPropertyDescriptor(letDeclCall.kwargs, '__proto__').value.value, 2)

    const partSrc = 'search synth, filter\npart p {\n    let m = 0.25\n    .gap733Base(__proto__: m, x: 1)\n}\ngapNoise().use(p).use(p, m: 4).write(o0)\nrender(o0)'
    const partCompiled = compile(partSrc)
    assertEqual(partCompiled.diagnostics.length, 0, JSON.stringify(partCompiled.diagnostics))
    const partStepIndex = partCompiled.plans[0].chain[1].temp
    const partRes = replaceEffect(partCompiled, partStepIndex, 'filter.gap733Target', { x: 5 })
    assertTrue(partRes.success, `part replaceEffect failed: ${partRes.error}`)
    const partStepArgs = partRes.program.plans[0].chain[1].args
    assertEqual(Object.getPrototypeOf(partStepArgs), Object.prototype)
    assertEqual(partStepArgs.x, 5)
    assertTrue(Object.hasOwn(partRes.program.plans[0].chain[1].args, 'x'), 'part step.args must retain x')
})

test('rebuildReplacedStep preserves own __proto__ in argSources, randomSources, rawKwargs, and sourceArgValues (GAP-737)', () => {
    const protoArg = { name: '__proto__', type: 'float', default: 1 }
    registerOp('synth.gap737Base', { name: 'gap737Base', args: [protoArg, { name: 'x', type: 'float', default: 0 }] })
    registerOp('synth.gap737Target', { name: 'gap737Target', args: [protoArg, { name: 'x', type: 'float', default: 0 }] })
    registerStarterOps(['synth.gap737Base', 'synth.gap737Target'])
    const src = 'search synth, mixer\nlet base = gap737Base(x: 1)\ngapGrad().gapBlend(blendTex: base(__proto__: 2)).write(o0)\nrender(o0)'
    const initial = compile(src)
    assertEqual(initial.diagnostics.length, 0, JSON.stringify(initial.diagnostics))
    const useStep = initial.plans.flatMap(p => p.chain).find(s => s.letCall === 'base')
    assertTrue(Boolean(useStep), 'expected letCall step for base')
    const defineProto = (obj, val) => Object.defineProperty(obj, '__proto__', { value: val, writable: true, enumerable: true, configurable: true })
    defineProto(useStep.args, 2)
    useStep.argSources = defineProto({}, 'array')
    useStep.randomSources = defineProto({}, { type: 'Random', fn: 'rand' })
    useStep.rawKwargs = defineProto({}, { type: 'Number', value: 2 })
    Object.defineProperty(useStep, 'sourceArgValues', {
        value: defineProto({}, '2'),
        configurable: true
    })

    const res = replaceEffect(initial, useStep.temp, 'synth.gap737Target', { x: 3 })
    assertTrue(res.success, `replaceEffect failed: ${res.error}`)
    const updated = res.program.plans.flatMap(p => p.chain).find(s => s.op === 'synth.gap737Target' && s.letCall === 'base')
    assertTrue(Boolean(updated), 'expected updated letCall step')
    for (const [label, obj, expected] of [
        ['argSources', updated.argSources, 'array'],
        ['randomSources', updated.randomSources, { type: 'Random', fn: 'rand' }],
        ['rawKwargs', updated.rawKwargs, { type: 'Number', value: 2 }],
        ['sourceArgValues', updated.sourceArgValues, '2'],
    ]) {
        assertTrue(Boolean(obj), `${label} must be preserved`)
        assertEqual(Object.getPrototypeOf(obj), Object.prototype, `${label} prototype must stay Object.prototype`)
        assertTrue(Object.hasOwn(obj, '__proto__'), `${label} must retain own __proto__ key`)
        assertEqual(JSON.stringify(Object.getOwnPropertyDescriptor(obj, '__proto__').value), JSON.stringify(expected), `${label} __proto__ value mismatch`)
    }
})

test('replaceEffect preserves own __proto__ kwarg in part preservedAstKwargs and positional binding (GAP-748)', () => {
    const defineProto = (obj, val) => Object.defineProperty(obj, '__proto__', { value: val, writable: true, enumerable: true, configurable: true })

    registerOp('filter.gap748Old', {
        name: 'gap748Old',
        args: [
            { name: '__proto__', type: 'float', default: 0 },
            { name: 'y', type: 'float', default: 0 },
            { name: 'x', type: 'float', default: 0 },
        ],
    })
    registerOp('filter.gap748New', {
        name: 'gap748New',
        args: [
            { name: '__proto__', type: 'float', default: 0 },
            { name: 'y', type: 'float', default: 0 },
            { name: 'x', type: 'float', default: 0 },
        ],
    })

    const callKwOnly = {
        type: 'Call',
        name: 'gap748Old',
        args: [],
        kwargs: defineProto({}, { type: 'Ident', name: 'p' }),
    }
    const partKwOnly = {
        type: 'PartDecl',
        name: 'gap748PartKw',
        body: [
            { type: 'VarAssign', name: 'p', expr: { type: 'Number', value: 1 } },
            { chain: [callKwOnly] },
        ],
    }
    const useKwOnly = {
        type: 'Use',
        target: { type: 'Ident', name: 'gap748PartKw' },
        kwargs: { p: { type: 'Number', value: 3 } },
    }
    const stepArgsKw = Object.create(null)
    stepArgsKw.__proto__ = 3
    stepArgsKw.y = 0
    stepArgsKw.x = 0
    const compiledKw = {
        searchNamespaces: ['filter'],
        parts: [partKwOnly],
        plans: [{
            source: useKwOnly,
            chain: [
                { op: 'synth.solid', temp: 0, from: null, args: {} },
                { op: 'filter.gap748Old', temp: 1, from: 0, args: stepArgsKw, sourceCall: callKwOnly },
            ],
        }],
    }
    const resKw = replaceEffect(compiledKw, 1, 'gap748New', { x: 9 })
    assertTrue(resKw.success, `kw-only replaceEffect failed: ${resKw.error}`)
    const newCallKw = resKw.program.plans[0].chain[1].sourceCall
    assertTrue(Object.hasOwn(newCallKw.kwargs, '__proto__'), 'sourceCall.kwargs must retain own __proto__ key')
    assertEqual(Object.getPrototypeOf(newCallKw.kwargs), Object.prototype, 'sourceCall.kwargs prototype must stay Object.prototype')
    assertEqual(Object.getOwnPropertyDescriptor(newCallKw.kwargs, '__proto__').value.name, 'p', 'preserved __proto__ AST node must be p')
    assertEqual(resKw.program.plans[0].chain[1].args.__proto__, 3, 'step args must keep __proto__ value')

    const callWithPos = {
        type: 'Call',
        name: 'gap748Old',
        args: [{ type: 'Ident', name: 'q' }],
        kwargs: defineProto({}, { type: 'Ident', name: 'p' }),
    }
    const partWithPos = {
        type: 'PartDecl',
        name: 'gap748PartPos',
        body: [
            { type: 'VarAssign', name: 'p', expr: { type: 'Number', value: 1 } },
            { type: 'VarAssign', name: 'q', expr: { type: 'Number', value: 2 } },
            { chain: [callWithPos] },
        ],
    }
    const useWithPos = {
        type: 'Use',
        target: { type: 'Ident', name: 'gap748PartPos' },
        kwargs: { p: { type: 'Number', value: 3 }, q: { type: 'Number', value: 4 } },
    }
    const stepArgsPos = Object.create(null)
    stepArgsPos.__proto__ = 3
    stepArgsPos.y = 4
    stepArgsPos.x = 0
    const compiledPos = {
        searchNamespaces: ['filter'],
        parts: [partWithPos],
        plans: [{
            source: useWithPos,
            chain: [
                { op: 'synth.solid', temp: 0, from: null, args: {} },
                { op: 'filter.gap748Old', temp: 1, from: 0, args: stepArgsPos, sourceCall: callWithPos },
            ],
        }],
    }
    const resPos = replaceEffect(compiledPos, 1, 'gap748New', { x: 9 })
    assertTrue(resPos.success, `positional+__proto__ replaceEffect failed: ${resPos.error}`)
    const newCallPos = resPos.program.plans[0].chain[1].sourceCall
    assertTrue(Object.hasOwn(newCallPos.kwargs, '__proto__'), 'positional+__proto__ sourceCall.kwargs must retain own __proto__ key')
    assertEqual(newCallPos.args[0].name, 'q', 'positional arg q must be preserved')
})

console.log('\nAll transform tests completed!')
