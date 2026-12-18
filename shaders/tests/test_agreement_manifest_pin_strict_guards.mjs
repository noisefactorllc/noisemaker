import test from 'node:test'
import assert from 'node:assert/strict'

import {
    parseCliArgs as parseAgreementCliArgs,
    parseCommaList,
} from '../../scripts/cross-backend-agreement.mjs'
import {
    buildManifest,
    parseGenerateShaderManifestArgs,
} from '../scripts/generate-shader-manifest.mjs'
import {
    collectPinCases,
    parseRunPinChecksArgs,
    runPinChecks,
} from '../scripts/run-pin-checks.mjs'

test('cross-backend-agreement rejects invalid flagName and leading-dash comma-list entries', () => {
    assert.throws(() => parseCommaList('synth/noise', ''), TypeError)
    assert.throws(() => parseCommaList('synth/noise', null), TypeError)
    assert.throws(() => parseCommaList('-x', '--effects'), /--effects|flag/i)
    assert.throws(() => parseCommaList('synth/noise, -bad', '--effects'), /--effects|flag/i)
    assert.throws(() => parseAgreementCliArgs(['--effects', '-']), /--effects|flag/i)
    assert.throws(() => parseAgreementCliArgs(['--cases', '-']), /--cases|flag/i)
})

test('generate-shader-manifest rejects non-string CLI entries, NUL-byte roots, and malformed options', async () => {
    assert.throws(() => parseGenerateShaderManifestArgs([123]), TypeError)
    assert.throws(() => parseGenerateShaderManifestArgs([null]), TypeError)

    await assert.rejects(() => buildManifest('/repo\0bad'), TypeError)
    await assert.rejects(() => buildManifest('/repo', { exportShapes: 'bad' }), TypeError)
    await assert.rejects(() => buildManifest('/repo', { exportShapes: {} }), TypeError)
    await assert.rejects(() => buildManifest('/repo', { allowLegacyCatalog: 'yes' }), TypeError)
})

test('run-pin-checks rejects non-string CLI entries and NUL bytes in case, baseline, or tool paths', () => {
    assert.throws(() => parseRunPinChecksArgs([123]), TypeError)
    assert.throws(() => parseRunPinChecksArgs([null]), TypeError)

    assert.throws(() => collectPinCases('/cases\0bad', '/baselines'), TypeError)
    assert.throws(() => collectPinCases('/cases', '/baselines\0bad'), TypeError)
    assert.throws(() => runPinChecks({ toolPath: '/tool\0bad.mjs' }), TypeError)
    assert.throws(() => runPinChecks({ casesRoot: '/cases\0bad' }), TypeError)
    assert.throws(() => runPinChecks({ baselinesRoot: '/baselines\0bad' }), TypeError)
})
