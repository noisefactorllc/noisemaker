import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.resolve(__dirname, '../../js/bin/noisemaker-js')

function runCli(args) {
    return spawnSync('node', [cliPath, ...args], { encoding: 'utf8' })
}

test('noisemaker-js rejects trailing garbage in integer/float options, non-finite --time, empty paths, and flag-like values', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-cli-guard-'))
    try {
        const outPng = path.join(tmpDir, 'out.png')
        const cases = [
            [['generate', 'basic', '--width', '128abc', '--height', '8', '--filename', outPng], /Width must be a positive integer/],
            [['generate', 'basic', '--width', '8', '--height', '64.5', '--filename', outPng], /Height must be a positive integer/],
            [['generate', 'basic', '--width', '8', '--height', '8', '--seed', '12xyz', '--filename', outPng], /Seed must be an integer/],
            [['generate', 'basic', '--width', '8', '--height', '8', '--time', '1.5foo', '--filename', outPng], /Time must be a finite number/],
            [['generate', 'basic', '--width', '8', '--height', '8', '--time', 'Infinity', '--filename', outPng], /Time must be a finite number/],
            [['generate', 'basic', '--width', '8', '--height', '8', '--speed', '0.5bar', '--filename', outPng], /Speed must be a finite number/],
            [['generate', 'basic', '--width', '8', '--height', '8', '--filename', ''], /filename/i],
            [['generate', 'basic', '--width', '8', '--height', '8', '--debug-out', ''], /debug-out/i],
            [['generate', 'basic', '--width', '8', '--height', '8', '--presets', ''], /presets/i],
            [['generate', 'basic', '--filename', '--with-alpha', '--width', '8', '--height', '8'], /requires a value/i],
            [['generate', '--bogus'], /Unknown option "--bogus"/],
            [['generate', '--bogus', 'basic'], /Unknown option "--bogus"/],
            [['apply', 'aberration', outPng, '--seed', '3.5'], /Seed must be an integer/],
            [['apply', 'aberration', outPng, '--time', 'Infinity'], /Time must be a finite number/],
            [['apply', 'aberration', outPng, '--filename', ''], /filename/i],
            [['apply', '--bogus'], /Unknown option "--bogus"/],
        ]

        for (const [args, pattern] of cases) {
            const res = runCli(args)
            assert.notEqual(res.status, 0, `expected failure for args ${JSON.stringify(args)}, got exit 0`)
            assert.match(
                res.stderr,
                pattern,
                `stderr for ${JSON.stringify(args)} did not match ${pattern}: ${res.stderr}`,
            )
            assert.equal(fs.existsSync(outPng), false, `must not write ${outPng} on invalid args ${JSON.stringify(args)}`)
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('noisemaker-js --debug-out creates missing parent directories cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-cli-debug-'))
    try {
        const outPng = path.join(tmpDir, 'out.png')
        const nestedDebug = path.join(tmpDir, 'nested', 'dir', 'debug.txt')
        const res = runCli([
            'generate', 'basic',
            '--width', '8',
            '--height', '8',
            '--seed', '1',
            '--filename', outPng,
            '--debug-out', nestedDebug,
        ])
        assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`)
        assert.equal(fs.existsSync(outPng), true)
        assert.equal(fs.existsSync(nestedDebug), true)
        assert.match(fs.readFileSync(nestedDebug, 'utf8'), /Lineage \(by newest\):/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('noisemaker-js renders 2-channel grayscale+alpha PNGs with equal RGB luminance and preserved alpha', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-cli-gray-alpha-'))
    try {
        const dslPath = path.join(tmpDir, 'gray.dsl')
        const outPng = path.join(tmpDir, 'gray-alpha.png')
        fs.writeFileSync(
            dslPath,
            `{
  "graytest": {
    "generator": {
      "color_space": ColorSpace.grayscale,
      "freq": 2
    }
  }
}
`,
            'utf8',
        )
        const res = runCli([
            'generate', 'graytest',
            '--presets', dslPath,
            '--width', '8',
            '--height', '8',
            '--with-alpha',
            '--seed', '1',
            '--filename', outPng,
        ])
        assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`)
        const png = PNG.sync.read(fs.readFileSync(outPng))
        assert.equal(png.width, 8)
        assert.equal(png.height, 8)
        let alphaDiffersFromGray = false
        for (let i = 0; i < png.width * png.height; i += 1) {
            const base = i * 4
            const r = png.data[base]
            const g = png.data[base + 1]
            const b = png.data[base + 2]
            const a = png.data[base + 3]
            assert.equal(g, r, `pixel ${i} green ${g} should match luminance ${r} (alpha=${a})`)
            assert.equal(b, r, `pixel ${i} blue ${b} should match luminance ${r} (alpha=${a})`)
            if (a !== r) {
                alphaDiffersFromGray = true
            }
        }
        assert.equal(alphaDiffersFromGray, true, 'expected independent alpha channel values in grayscale+alpha render')
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})

test('noisemaker-js --help succeeds before loading --presets or validating option values while --help-presets loads --presets', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-cli-help-'))
    try {
        const missingPresets = path.join(tmpDir, 'missing.dsl')
        const helpCases = [
            [['generate', '--help', '--presets', missingPresets], /Usage: noisemaker-js generate/],
            [['apply', '--help', '--presets', missingPresets], /Usage: noisemaker-js apply/],
            [['generate', '--help', '--width', 'bad'], /Usage: noisemaker-js generate/],
            [['apply', '--help', '--seed', 'bad'], /Usage: noisemaker-js apply/],
            [['generate', '--width', 'bad', '-h'], /Usage: noisemaker-js generate/],
            [['apply', '--seed', 'bad', '-h'], /Usage: noisemaker-js apply/],
        ]
        for (const [args, pattern] of helpCases) {
            const res = runCli(args)
            assert.equal(res.status, 0, `expected exit 0 for ${JSON.stringify(args)}, got ${res.status}: ${res.stderr}`)
            assert.match(res.stdout, pattern)
        }

        const customPresets = path.join(tmpDir, 'custom.dsl')
        fs.writeFileSync(
            customPresets,
            `{
  "custom-gen": {
    "generator": {
      "color_space": ColorSpace.grayscale,
      "freq": 2
    }
  }
}
`,
            'utf8',
        )
        const listRes = runCli(['generate', '--presets', customPresets, '--help-presets'])
        assert.equal(listRes.status, 0, `expected exit 0 for --help-presets, got ${listRes.status}: ${listRes.stderr}`)
        assert.match(listRes.stdout, /custom-gen/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})
