import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const HARNESS_URL = pathToFileURL(path.join(TESTS_DIR, 'test-harness.js')).href

test('test-harness.js imports cleanly and fails closed on nameCollisions, missingDescription, non-finite FPS, and invalid CLI flags', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(HARNESS_URL)}).then((m) => process.stdout.write(typeof m.isDirectEntry + ':' + typeof m.parseArgs + ':' + typeof m.classifyStructureResult + ':' + typeof m.classifyEffectResult + ':' + typeof m.evaluateBenchmarkFps))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing test-harness.js must not run main or exit: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function:function:function')

    const harness = await import(HARNESS_URL)

    assert.throws(() => harness.parseArgs(null), TypeError)
    assert.throws(() => harness.parseArgs(['--unknown-flag']), /Unknown (?:flag|argument)/)
    assert.throws(() => harness.parseArgs(['--backend']), /requires a value|--backend/)
    assert.throws(() => harness.parseArgs(['--backend', '--structure']), /requires a value|--backend/)
    assert.throws(() => harness.parseArgs(['--backend', 'metal']), /webgl2|webgpu|glsl|wgsl/i)
    assert.throws(() => harness.parseArgs(['--effects']), /requires a value|--effects/)
    assert.throws(() => harness.parseArgs(['--effects', '--webgl2']), /requires a value|--effects/)
    assert.throws(() => harness.parseArgs(['--effects', 'synth/noise\0']), /NUL/i)

    const parsed = harness.parseArgs(['--effects', 'synth/noise, filter/blur', '--wgsl', '--structure'])
    assert.deepEqual(parsed.effects, ['synth/noise', 'filter/blur'])
    assert.equal(parsed.backend, 'webgpu')
    assert.equal(parsed.runStructure, true)

    assert.equal(harness.evaluateBenchmarkFps(60).failed, false)
    assert.equal(harness.evaluateBenchmarkFps(29.9).failed, true)
    assert.equal(harness.evaluateBenchmarkFps(NaN).failed, true)
    assert.equal(harness.evaluateBenchmarkFps(Infinity).failed, true)

    const baseOk = {
        effectId: 'synth/noise',
        compile: 'ok',
        render: 'ok',
        isMonochrome: false,
        isEssentiallyBlank: false,
        isAllTransparent: false,
        isLowVarietyFailed: false,
        consoleErrors: [],
        uniformsFailed: false,
        passthroughFailed: false,
        pixelParityFailed: false,
        benchmarkFailed: false,
        visionFailed: false,
        algEquivDivergent: false,
        structure: {
            missingDescription: false,
            namingIssues: [],
            unusedFiles: [],
            leakedInternalUniforms: [],
            structuralParityIssues: [],
            nameCollisions: [],
        },
    }
    assert.equal(harness.classifyEffectResult(baseOk, { runStructure: true }).passed, true)

    const withCollision = {
        ...baseOk,
        structure: { ...baseOk.structure, nameCollisions: [{ message: 'duplicate helper foo' }] },
    }
    const collisionRes = harness.classifyEffectResult(withCollision, { runStructure: true })
    assert.equal(collisionRes.passed, false)
    assert.ok(collisionRes.reasons.some(r => r.includes('name collision')))

    const withMissingDesc = {
        ...baseOk,
        structure: { ...baseOk.structure, missingDescription: true },
    }
    const missingDescRes = harness.classifyEffectResult(withMissingDesc, { runStructure: true })
    assert.equal(missingDescRes.passed, false)
    assert.ok(missingDescRes.reasons.some(r => r.includes('missing description')))

    assert.deepEqual(harness.classifyStructureResult({
        missingDescription: true,
        nameCollisions: [{ message: 'dup' }],
    }), ['missing description', '1 name collision(s)'])
})
