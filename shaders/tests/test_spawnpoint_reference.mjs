#!/usr/bin/env node

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const SCRIPT = path.join(__dirname, 'test_spawnpoint_wgsl_vertical_mirror.mjs')

const EXPECTED_REFERENCES = [
    {
        backend: 'WebGPU',
        filename: 'spawnpoint-webgpu-3600f.png',
        sha256: '84d46e958b465e77c8d7980ee81ef54bb1a27fd97ebdabc8aeb9741030a207d2'
    },
    {
        backend: 'WebGL2',
        filename: 'spawnpoint-webgl2-3600f.png',
        sha256: 'b5b5987ebe075be5be834c752ed5fff43a3d8373809e8897e51acb7e8470fe1c'
    }
]

function clonePng(src) {
    const dst = new PNG({ width: src.width, height: src.height })
    src.data.copy(dst.data)
    return dst
}

function flipVertical(src) {
    const dst = new PNG({ width: src.width, height: src.height })
    for (let y = 0; y < src.height; y++) {
        const srcRow = (src.height - 1 - y) * src.width * 4
        const dstRow = y * src.width * 4
        src.data.copy(dst.data, dstRow, srcRow, srcRow + src.width * 4)
    }
    return dst
}

function makeCollapsedRingRender(width, height) {
    // Deliberately wrong non-blank, non-mirrored render: a compact bright core
    // with asymmetric spikes that passes blankness and mirror checks.
    const png = new PNG({ width, height })
    const cx = width * 0.48
    const cy = height * 0.53
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const dx = x - cx
            const dy = y - cy
            const r = Math.hypot(dx, dy)
            const angle = Math.atan2(dy, dx)
            const spike = 90 + 55 * Math.sin(angle * 7 + 0.4) + 25 * Math.cos(angle * 3 - 0.8)
            let v = 0
            if (r < 42) v = 250
            else if (r >= 42 && r < 48) v = 10
            else if (r < spike) v = Math.max(0, Math.round(220 * (1 - (r - 48) / Math.max(1, spike - 48))))
            const i = (y * width + x) * 4
            png.data[i] = v
            png.data[i + 1] = v
            png.data[i + 2] = v
            png.data[i + 3] = 255
        }
    }
    return png
}

function runCli(args) {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
        encoding: 'utf8',
        timeout: 30000
    })
}

test('spawnpoint uses installed headless Chrome with D3D11 only on Windows', async () => {
    const { spawnpointBrowserOptions } = await import('./test_spawnpoint_wgsl_vertical_mirror.mjs')
    const args = ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features']
    assert.deepEqual(spawnpointBrowserOptions('win32'), {
        headless: true, channel: 'chrome', args: [...args, '--use-angle=d3d11']
    })
    for (const platform of ['darwin', 'linux']) {
        assert.deepEqual(spawnpointBrowserOptions(platform), { headless: false, args })
    }
})

test('committed spawnpoint reference captures exist, match exact digests, and pass baseline checks', async () => {
    const mod = await import('./test_spawnpoint_wgsl_vertical_mirror.mjs')
    assert.equal(typeof mod.defaultReferencePath, 'function')
    assert.equal(typeof mod.compareAgainstReference, 'function')
    assert.equal(typeof mod.assertMatchesReference, 'function')
    assert.equal(typeof mod.mirrorStats, 'function')

    for (const ref of EXPECTED_REFERENCES) {
        const refPath = mod.defaultReferencePath(ref.backend)
        assert.equal(path.basename(refPath), ref.filename)
        const bytes = fs.readFileSync(refPath)
        const sha = createHash('sha256').update(bytes).digest('hex')
        assert.equal(sha, ref.sha256, `${ref.backend} reference digest must match committed capture`)

        const png = PNG.sync.read(bytes)
        assert.equal(png.width, 1024)
        assert.equal(png.height, 1024)
        const stats = mod.mirrorStats(png)
        assert.ok(stats.variance > 1, `${ref.backend} reference must be non-blank`)
        assert.equal(stats.mirrored, false, `${ref.backend} reference must not trigger mirror detector`)

        const comparison = mod.compareAgainstReference(png, png)
        assert.equal(comparison.rmse, 0)
        assert.equal(comparison.meanAbsError, 0)
        assert.equal(comparison.maxChannelDiff, 0)
        assert.equal(comparison.mismatchFraction, 0)
        mod.assertMatchesReference(png, png, { source: refPath, referencePath: refPath })
    }
})

test('the visual match accepts another run of the program and pixel jitter', async () => {
    const mod = await import('./test_spawnpoint_wgsl_vertical_mirror.mjs')
    const webgpuPath = mod.defaultReferencePath('WebGPU')
    const webgl2Path = mod.defaultReferencePath('WebGL2')
    const webgpu = PNG.sync.read(fs.readFileSync(webgpuPath))
    const webgl2 = PNG.sync.read(fs.readFileSync(webgl2Path))

    // The two backends' references are two separate runs of the stateful
    // simulation: decorrelated pixel for pixel, but the same effect. Each must
    // match the other, while their per-pixel difference is far beyond the old
    // pixel rule.
    const pixelStats = mod.compareAgainstReference(webgl2, webgpu)
    assert.ok(pixelStats.rmse > 40, `the two runs differ pixel for pixel (rmse ${pixelStats.rmse.toFixed(3)})`)
    mod.assertMatchesReference(webgl2, webgpu, { source: webgl2Path, referencePath: webgpuPath })
    mod.assertMatchesReference(webgpu, webgl2, { source: webgpuPath, referencePath: webgl2Path })

    // Small bounded jitter (+/- 2 per channel) matches too.
    const jittered = clonePng(webgpu)
    for (let i = 0; i < jittered.data.length; i += 4) {
        for (let c = 0; c < 3; c++) {
            const delta = ((i + c) % 2 === 0) ? 2 : -2
            jittered.data[i + c] = Math.max(0, Math.min(255, jittered.data[i + c] + delta))
        }
    }
    mod.assertMatchesReference(jittered, webgpu, { source: 'jittered', referencePath: webgpuPath })
})

test('the visual match rejects mirrored, wrong, blank, other-effect and wrong-size renders', async () => {
    const mod = await import('./test_spawnpoint_wgsl_vertical_mirror.mjs')
    const refPath = mod.defaultReferencePath('WebGPU')
    const reference = PNG.sync.read(fs.readFileSync(refPath))

    // Deliberately wrong render 1: vertically flipped output. The mirror
    // detector does not flag a flipped frame of this program, so the
    // reference check's orientation term must.
    const flipped = flipVertical(reference)
    assert.equal(mod.mirrorStats(flipped).mirrored, false, 'a flipped frame of this program passes the mirror detector')
    assert.throws(
        () => mod.assertMatchesReference(flipped, reference, { source: 'flipped', referencePath: refPath }),
        /reference mismatch.*orientation/is
    )
    const glReference = PNG.sync.read(fs.readFileSync(mod.defaultReferencePath('WebGL2')))
    assert.throws(
        () => mod.assertMatchesReference(flipVertical(glReference), reference, { source: 'flipped other run', referencePath: refPath }),
        /reference mismatch.*orientation/is
    )

    // Another effect's output: points/lenia alone, rendered by the same
    // emitter and renderer. It is nonblank and passes the mirror detector.
    const otherPath = path.join(__dirname, 'fixtures/spawnpoint/other-effect-lenia-webgpu-3600f.png')
    const other = PNG.sync.read(fs.readFileSync(otherPath))
    const otherMirror = mod.mirrorStats(other)
    assert.ok(otherMirror.variance > 1, 'the other-effect fixture is nonblank')
    assert.equal(otherMirror.mirrored, false, 'the other-effect fixture passes the mirror detector')
    assert.throws(
        () => mod.assertMatchesReference(other, reference, { source: otherPath, referencePath: refPath }),
        /reference mismatch/i
    )

    // Deliberately wrong render 2: collapsed sparse sun-ring (passes mirror/blank check, fails reference).
    const collapsed = makeCollapsedRingRender(reference.width, reference.height)
    const collapsedMirror = mod.mirrorStats(collapsed)
    assert.ok(collapsedMirror.variance > 1, 'wrong render fixture must be non-blank')
    assert.equal(collapsedMirror.mirrored, false, 'wrong render fixture must bypass the old mirror check')
    assert.throws(
        () => mod.assertMatchesReference(collapsed, reference, { source: 'collapsed', referencePath: refPath }),
        /reference mismatch/i
    )

    // Deliberately wrong render 3: blank frame.
    const blank = new PNG({ width: reference.width, height: reference.height })
    for (let i = 3; i < blank.data.length; i += 4) blank.data[i] = 255
    assert.throws(
        () => mod.assertMatchesReference(blank, reference, { source: 'blank', referencePath: refPath }),
        /reference mismatch/i
    )

    // Deliberately wrong render 4: dimension mismatch.
    const small = new PNG({ width: 64, height: 64 })
    assert.throws(
        () => mod.assertMatchesReference(small, reference, { source: 'small', referencePath: refPath }),
        /dimension/i
    )
})

test('CLI --compare-reference passes exact reference and fails deliberately wrong or missing renders', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-spawnpoint-ref-test-'))
    try {
        const refPath = path.join(__dirname, 'fixtures/spawnpoint/spawnpoint-webgpu-3600f.png')
        const refPng = PNG.sync.read(fs.readFileSync(refPath))

        const passRun = runCli(['--compare-reference', refPath])
        assert.equal(passRun.status, 0, `expected exit 0 for reference image:\n${passRun.stderr}`)
        assert.match(passRun.stdout, /PASS:.*reference/i)

        const glRefPath = path.join(__dirname, 'fixtures/spawnpoint/spawnpoint-webgl2-3600f.png')
        const glPassRun = runCli(['--compare-reference', glRefPath, '--webgl'])
        assert.equal(glPassRun.status, 0, `expected exit 0 for WebGL2 reference image:\n${glPassRun.stderr}`)
        assert.match(glPassRun.stdout, /PASS:.*reference/i)

        const wrongPath = path.join(tmpDir, 'collapsed-wrong.png')
        fs.writeFileSync(wrongPath, PNG.sync.write(makeCollapsedRingRender(refPng.width, refPng.height)))

        // Confirm the wrong render still slips past --analyze-image, proving the new check closes the gap.
        const oldCheck = runCli(['--analyze-image', wrongPath])
        assert.equal(oldCheck.status, 0, `fixture should pass legacy mirror-only check:\n${oldCheck.stderr}`)

        const failRun = runCli(['--compare-reference', wrongPath])
        assert.notEqual(failRun.status, 0, 'deliberately wrong render must fail --compare-reference')
        assert.match(failRun.stderr, /reference mismatch/i)

        const missingRefRun = runCli(['--compare-reference', refPath, '--reference', path.join(tmpDir, 'does-not-exist.png')])
        assert.notEqual(missingRefRun.status, 0, 'missing reference image must fail explicitly')

        const unknownFlagRun = runCli(['--unknown-flag'])
        assert.notEqual(unknownFlagRun.status, 0, 'unknown CLI flag must fail without launching a browser')
        assert.match(unknownFlagRun.stderr, /Unknown CLI argument/i)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('package.json visual and runtime gates invoke both spawnpoint backends and CPU reference checks', () => {
    const pkgPath = path.resolve(__dirname, '../../package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    const visualSteps = String(pkg.scripts?.['test:shaders:visual'] || '')
        .split('&&')
        .map((step) => step.trim())
    assert.ok(
        visualSteps.includes('node shaders/tests/test_spawnpoint_wgsl_vertical_mirror.mjs'),
        'test:shaders:visual must run the default WebGPU spawnpoint reference check'
    )
    assert.ok(
        visualSteps.includes('node shaders/tests/test_spawnpoint_wgsl_vertical_mirror.mjs --webgl'),
        'test:shaders:visual must run the WebGL2 spawnpoint reference check'
    )
    const runtimeSteps = String(pkg.scripts?.['test:shaders:runtime'] || '')
        .split('&&')
        .map((step) => step.trim())
    assert.ok(
        runtimeSteps.includes('node shaders/tests/test_spawnpoint_reference.mjs'),
        'test:shaders:runtime must run the CPU spawnpoint reference verification suite'
    )
})
