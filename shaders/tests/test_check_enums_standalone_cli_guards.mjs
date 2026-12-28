import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripCliShebang } from '../../scripts/build-cli.js'
import * as checkEnumsMod from '../../scripts/checkEnums.js'

const { compare, compareMasks } = checkEnumsMod
import { createSEAConfig, isDirectEntry as isStandaloneDirectEntry, parseBuildStandaloneCliArgs, resolvePostjectCliPath, stripShebang } from '../../scripts/build-standalone-cli.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('CLI shebang handling accepts each line ending without consuming the bundle', () => {
    for (const strip of [stripCliShebang, stripShebang]) {
        for (const ending of ['\r', '\n', '\r\n']) {
            const code = 'const value = 1;' + ending + 'console.log(value)'
            assert.equal(strip('#!/usr/bin/env node' + ending + code), code)
        }
    }
})

test('checkEnums and build-standalone-cli import cleanly without executing main', () => {
    for (const rel of ['scripts/checkEnums.js', 'scripts/build-standalone-cli.js']) {
        const res = spawnSync(process.execPath, ['--input-type=module', '-e', `await import('./${rel}')`], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(res.status, 0, `${rel} failed clean import: ${res.stderr}`)
    }
})

test('checkEnums compare and compareMasks use own-property lookups and report Python masks missing in JS', () => {
    const enumMismatches = compare(
        { toString: { a: 1 }, RealEnum: { a: 1 } },
        { RealEnum: { a: 1, toString: 2 } }
    )
    assert.ok(enumMismatches.some(m => m.includes('Missing enum toString in JS')), enumMismatches.join('\n'))
    assert.ok(enumMismatches.some(m => m.includes('Extra member RealEnum.toString in JS')), enumMismatches.join('\n'))

    const maskMismatches = compareMasks(
        { onlyInPython: [4, 4, 1], shared: [2, 2, 1] },
        { shared: [2, 2, 1], toString: [1, 1, 1] }
    )
    assert.ok(maskMismatches.some(m => m.includes('Missing mask onlyInPython in JS')), maskMismatches.join('\n'))
    assert.ok(maskMismatches.some(m => m.includes('Missing mask toString in Python')), maskMismatches.join('\n'))
})

test('build-standalone-cli stripShebang and createSEAConfig strip single-line and multiline shebangs cleanly', async () => {
    assert.equal(stripShebang('#!/usr/bin/env node'), '')
    assert.equal(stripShebang('#!/usr/bin/env node\nconsole.log(1)\n'), 'console.log(1)\n')
    assert.equal(stripShebang('console.log(1)\n'), 'console.log(1)\n')
    assert.equal(stripShebang(null), '')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-sea-config-'))
    try {
        const entry = path.join(tmp, 'bundle.cjs')
        const blob = path.join(tmp, 'sea.blob')
        const cfg = path.join(tmp, 'sea-config.json')
        fs.writeFileSync(entry, '#!/usr/bin/env node')
        await createSEAConfig(entry, blob, cfg)
        assert.equal(fs.readFileSync(entry, 'utf8'), '')
        const parsed = JSON.parse(fs.readFileSync(cfg, 'utf8'))
        assert.equal(parsed.main, entry)
        assert.equal(parsed.output, blob)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('build-standalone-cli resolves and executes postject CLI via process.execPath without a shell', () => {
    const cliPath = resolvePostjectCliPath()
    assert.equal(fs.existsSync(cliPath), true, cliPath)
    const res = spawnSync(process.execPath, [cliPath, '--help'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /postject/i)
})

test('checkEnums reports present falsy Python mask shapes as mismatches and guards isDirectEntry argv1', () => {
    for (const badShape of [0, '', null, false]) {
        const diffs = compareMasks({ M: badShape }, { M: [1, 1, 1] })
        assert.equal(diffs.length, 1)
        assert.match(diffs[0], /Mask M shape differs:/)
    }

    assert.equal(typeof checkEnumsMod.isDirectEntry, 'function')
    assert.equal(checkEnumsMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'checkEnums.js')), true)
    assert.equal(checkEnumsMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'build-standalone-cli.js')), false)
    assert.equal(checkEnumsMod.isDirectEntry(''), false)
    assert.equal(checkEnumsMod.isDirectEntry(null), false)
    assert.equal(checkEnumsMod.isDirectEntry({}), false)
    assert.equal(checkEnumsMod.isDirectEntry(123), false)
})

test('build-standalone-cli validates dense string CLI args upfront and guards isDirectEntry NUL bytes', () => {
    assert.throws(() => parseBuildStandaloneCliArgs(['--unknown', 123]), TypeError)
    const sparse = ['--unknown', 'drop']
    delete sparse[1]
    assert.throws(() => parseBuildStandaloneCliArgs(sparse), TypeError)
    assert.throws(() => parseBuildStandaloneCliArgs(['--unknown']), /Unknown argument: --unknown/)

    assert.equal(isStandaloneDirectEntry('/tmp/build-standalone-cli\0.js'), false)
    assert.equal(isStandaloneDirectEntry(Buffer.from('scripts/build-standalone-cli.js')), false)
    assert.equal(isStandaloneDirectEntry(path.join(REPO_ROOT, 'scripts', 'build-standalone-cli.js')), true)
})
