import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const RUNNER_URL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'run_scene_composition_playwright.mjs')).href

test('run_scene_composition_playwright.mjs guards direct entry and rejects NaN, empty, or mismatched RGBA buffers', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(RUNNER_URL)}).then((m) => process.stdout.write(typeof m.diffRgba + ':' + typeof m.expectedTonemappedByte + ':' + typeof m.expectedFoggedRgb8))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing run_scene_composition_playwright.mjs must not launch browser: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function')

    const { diffRgba, expectedTonemappedByte, expectedFoggedRgb8 } = await import(RUNNER_URL)
    assert.throws(() => diffRgba([], []), /non-empty|empty/i)
    assert.throws(() => diffRgba(new Uint8Array(3), new Uint8Array(3)), /multiple of 4|RGBA/i)
    assert.throws(() => diffRgba(new Uint8Array(4), new Uint8Array(8)), /length|match/i)
    assert.throws(() => diffRgba([Number.NaN, 0, 0, 255], [0, 0, 0, 255]), /finite/i)
    assert.throws(() => diffRgba([0, 0, 0, 255], [0, Number.POSITIVE_INFINITY, 0, 255]), /finite/i)
    assert.deepEqual(diffRgba(new Uint8Array([10, 20, 30, 255]), new Uint8Array([10, 22, 30, 255])), { maxDelta: 2, diffPixels: 1 })

    assert.throws(() => expectedTonemappedByte(Number.NaN), /finite/i)
    assert.throws(() => expectedTonemappedByte(1, Number.NaN), /finite/i)
    assert.throws(() => expectedFoggedRgb8([1, 2], [0, 0, 0], 0.5), /lit|3/i)
    assert.throws(() => expectedFoggedRgb8([1, 2, 3], [0, 0, 0], Number.NaN), /weight|finite/i)
})
