import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { parseBundleArgs } from '../../scripts/bundle.js'
import { parseBuildCliArgs, stripCliShebang } from '../../scripts/build-cli.js'
import { buildModuleBundles, parseBuildArgs } from '../../scripts/build.js'
import {
    collectPinCases,
    parseRunPinChecksArgs,
    runPinChecks,
} from '../scripts/run-pin-checks.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPTS = [
    path.join(REPO_ROOT, 'scripts/bundle.js'),
    path.join(REPO_ROOT, 'scripts/build-cli.js'),
    path.join(REPO_ROOT, 'scripts/build.js'),
    path.join(REPO_ROOT, 'shaders/scripts/run-pin-checks.mjs'),
]

test('bundle, build-cli, build, and run-pin-checks import cleanly without side effects and reject unknown CLI flags', () => {
    for (const scriptPath of SCRIPTS) {
        const importRes = spawnSync(
            process.execPath,
            [
                '--input-type=module',
                '-e',
                `await import(${JSON.stringify(pathToFileURL(scriptPath).href)}); console.log('IMPORT_OK')`,
            ],
            { encoding: 'utf8', timeout: 15000 }
        )
        assert.equal(importRes.status, 0, `${scriptPath}: ${importRes.stderr}`)
        assert.match(importRes.stdout, /IMPORT_OK/)

        const cliUnknown = spawnSync(process.execPath, [scriptPath, '--unknown-flag'], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(cliUnknown.status, 2, `${scriptPath}: expected exit 2 on unknown flag`)
        assert.match(cliUnknown.stderr, /Unknown argument: --unknown-flag/)
    }

    assert.deepEqual(parseBundleArgs([]), {})
    assert.throws(() => parseBundleArgs(['--check']), /Unknown argument/)
    assert.deepEqual(parseBuildCliArgs([]), {})
    assert.throws(() => parseBuildCliArgs(['--check']), /Unknown argument/)
    assert.deepEqual(parseBuildArgs([]), {})
    assert.throws(() => parseBuildArgs(['--check']), /Unknown argument/)
    assert.deepEqual(parseRunPinChecksArgs([]), {})
    assert.throws(() => parseRunPinChecksArgs(['--check']), /Unknown argument/)
})

test('build-cli stripCliShebang strips single-line and CRLF shebangs and build.js writes to target distDir', () => {
    assert.equal(stripCliShebang('#!/usr/bin/env node'), '')
    assert.equal(stripCliShebang('#!/usr/bin/env node\r\nconsole.log(1)\n'), 'console.log(1)\n')
    assert.equal(stripCliShebang('console.log(1)\n'), 'console.log(1)\n')
    assert.equal(stripCliShebang(null), '')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-build-modules-'))
    try {
        buildModuleBundles(tmp)
        const mjs = fs.readFileSync(path.join(tmp, 'noisemaker.mjs'), 'utf8')
        const umd = fs.readFileSync(path.join(tmp, 'noisemaker.umd.js'), 'utf8')
        assert.match(mjs, /export \* from '\.\.\/js\/noisemaker\/composer\.js';/)
        assert.match(umd, /import\('\.\/noisemaker\.mjs'\)/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('run-pin-checks collects cases deterministically and reports missing baselines cleanly', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pin-checks-'))
    try {
        const casesRoot = path.join(tmp, 'cases')
        const baselinesRoot = path.join(tmp, 'baselines')
        fs.mkdirSync(casesRoot, { recursive: true })
        fs.mkdirSync(baselinesRoot, { recursive: true })

        assert.throws(() => runPinChecks({ casesRoot, baselinesRoot }), /No pin cases found/)

        fs.writeFileSync(path.join(casesRoot, 'b-case.json'), '{}')
        fs.writeFileSync(path.join(casesRoot, 'a-case.json'), '{}')
        const collected = collectPinCases(casesRoot, baselinesRoot)
        assert.deepEqual(collected.map(c => c.name), ['a-case', 'b-case'])

        const summary = runPinChecks({ casesRoot, baselinesRoot })
        assert.deepEqual(summary, { total: 2, failed: 2 })
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
