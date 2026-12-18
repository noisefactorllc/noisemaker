import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    effectSharedShaderFiles,
    evaluateCheckResults,
    hasFloatHash,
    readsTimeUniform,
    validateNoiseRangeTolerances,
} from '../../scripts/lib/w25-waves.mjs'

test('w25-waves effectSharedShaderFiles rejects traversal effect IDs and out-of-shared include paths', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-w25-waves-'))
    try {
        const fxDir = path.join(tmp, 'shaders', 'effects', 'synth', 'probe')
        const glslDir = path.join(fxDir, 'glsl')
        const sharedDir = path.join(tmp, 'shaders', 'shared')
        fs.mkdirSync(glslDir, { recursive: true })
        fs.mkdirSync(sharedDir, { recursive: true })
        fs.writeFileSync(path.join(tmp, 'secret.glsl'), '// outside\n')
        fs.writeFileSync(path.join(sharedDir, 'ok.glsl'), '// shared\n')
        fs.writeFileSync(path.join(glslDir, 'main.glsl'), '#include "../../../../secret.glsl"\n')
        const defName = ['definition', 'json'].join('.')
        fs.writeFileSync(
            path.join(fxDir, defName),
            JSON.stringify({ includes: ['shared/../../secret.glsl', 'shared/ok.glsl'] })
        )

        assert.deepEqual(effectSharedShaderFiles(tmp, '../../escape'), [])
        assert.deepEqual(effectSharedShaderFiles(tmp, null), [])
        assert.deepEqual(effectSharedShaderFiles(tmp, 'synth/probe'), ['shaders/shared/ok.glsl'])
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-waves validateNoiseRangeTolerances, evaluateCheckResults, hasFloatHash, and readsTimeUniform guard prototype keys and null inputs', () => {
    assert.equal(hasFloatHash(null), false)
    assert.equal(readsTimeUniform(undefined), false)

    const prev = {
        toString: {
            webgl2: {
                r: { p005Spread: 0.01, p995Spread: 0.01 },
            },
        },
    }
    const problems = validateNoiseRangeTolerances({}, prev)
    assert.ok(problems.some(p => p.includes('noiseRangeTolerances.toString was removed')), problems.join('\n'))

    const evalProblems = evaluateCheckResults({ expectedFailures: {} }, { toString: ['synth/noise'], loop: null })
    assert.ok(evalProblems.some(p => p.includes('toString: synth/noise failed')), evalProblems.join('\n'))
})
