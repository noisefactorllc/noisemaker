import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

test('performance transfer evidence binds exact published payload bytes to their checksum manifest and source', async () => {
    const { verifyPerformanceArtifacts, performanceTransfer } = await import('./portable-performance-artifacts.mjs')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-performance-artifacts-'))
    const source = '1'.repeat(40)
    const entries = {
        'deployment-meta.json': JSON.stringify({ git_hash: source, version: '2.0.0-pre.4' }),
        'effects/manifest.json': JSON.stringify({ 'synth/noise': {} }),
        'noisemaker-shaders-core.esm.js': 'export const core = true\n',
        'noisemaker-shaders-core.esm.min.js': 'export const c=1;',
        'effects/synth/noise.js': 'export const noise = true\n',
    }
    try {
        const sums = []
        for (const [name, body] of Object.entries(entries)) {
            const file = path.join(root, name.startsWith('effects/synth/') ? name : 'shaders/' + name)
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, body)
            sums.push(crypto.createHash('sha256').update(body).digest('hex') + '  ' + name)
        }
        fs.writeFileSync(path.join(root, 'SHA256SUMS'), sums.join('\n') + '\n')
        const result = verifyPerformanceArtifacts(root, source, ['synth/noise'])
        assert.equal(result.files.length, 5)
        assert.equal(result.files.find(file => file.path === 'noisemaker-shaders-core.esm.js').bytes, 25)
        const transfer = performanceTransfer(result, ['synth/noise', 'synth/noise'])
        assert.equal(transfer.coreBytes, 17)
        assert.equal(transfer.effectsBytes, 26)
        assert.equal(transfer.totalBytes, 43)
        assert.deepEqual(transfer.files.map(file => file.path), ['noisemaker-shaders-core.esm.min.js', 'effects/synth/noise.js'])
        assert.throws(() => performanceTransfer(result, ['synth/missing']), /Missing transfer artifact/)
        const withoutMinified = sums.filter(line => !line.endsWith('noisemaker-shaders-core.esm.min.js'))
        fs.writeFileSync(path.join(root, 'SHA256SUMS'), withoutMinified.join('\n') + '\n')
        assert.throws(() => verifyPerformanceArtifacts(root, source, ['synth/noise']), /lacks.*esm.min.js/)
        fs.writeFileSync(path.join(root, 'SHA256SUMS'), sums.join('\n') + '\n')
        assert.throws(() => verifyPerformanceArtifacts(root, '2'.repeat(40), ['synth/noise']), /source/)
        assert.throws(() => verifyPerformanceArtifacts(root, source, ['synth/noise', 'synth/other']), /ID set/)
        fs.appendFileSync(path.join(root, 'effects/synth/noise.js'), 'changed')
        assert.throws(() => verifyPerformanceArtifacts(root, source, ['synth/noise']), /digest/)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
