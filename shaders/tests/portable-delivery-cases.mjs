import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

/** Historical programs are read from their immutable source, never reverse-migrated. */
export function prepareDeliveryCases(root, cases) {
    const policy = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/delivery-migrations.json'), 'utf8'))
    assert.equal(policy.schemaVersion, 1)
    assert.match(policy.historicalSource.commit, /^[0-9a-f]{40}$/)
    assert.equal(policy.historicalSource.path, 'shaders/tests/fixtures/portable/render-cases.json')
    const original = execFileSync('git', ['show', `${policy.historicalSource.commit}:${policy.historicalSource.path}`],
        { cwd: root, maxBuffer: 16 * 1024 * 1024 })
    assert.equal(crypto.createHash('sha256').update(original).digest('hex'), policy.historicalSource.sha256, 'historical case source changed')
    for (const commit of policy.cameraChanges) {
        assert.match(commit, /^[0-9a-f]{40}$/)
        execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: root, stdio: 'pipe' })
    }
    const historical = JSON.parse(original).cases
    assert.equal(new Set(policy.historicalCaseIds).size, policy.historicalCaseIds.length, 'duplicate historical case ID')
    for (const id of policy.historicalCaseIds) {
        assert.ok(cases[id] && historical[id], `${id}: missing delivery case`)
        assert.deepEqual(historical[id].effects, cases[id].effects, `${id}: migrated dependency set changed`)
        assert.deepEqual(historical[id].resolution, cases[id].resolution, `${id}: migrated dimensions changed`)
        assert.deepEqual(historical[id].timeline, cases[id].timeline, `${id}: migrated timeline changed`)
    }
    assert.deepEqual(policy.requiredCapability, { capability: 'noisemaker/program-camera', version: 1 })
    assert.deepEqual(policy.renderers, ['render/pointsBillboardRender', 'render/pointsRender', 'render/renderLandscape3d'])
    for (const id of policy.renderers) {
        const definition = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects', id, 'definition.json'), 'utf8'))
        assert.ok(definition.capabilities?.some(entry => entry.id === policy.requiredCapability.capability &&
            entry.version === policy.requiredCapability.version), `${id}: required camera capability is not declared`)
    }
    const dependentIds = Object.keys(cases).filter(id => cases[id].effects.some(dependency => policy.renderers.includes(dependency))).sort()
    assert.deepEqual(policy.requiredRefusalCaseIds, dependentIds, 'required refusal IDs must equal the camera renderer dependency closure')
    const requiredRefusals = Object.fromEntries(dependentIds.map(id => [id, policy.requiredCapability]))
    const caseFor = (effectLine, effectId) => {
        assert.ok(['1.x', '2.x'].includes(effectLine), 'unknown effect delivery')
        assert.ok(cases[effectId], 'unknown delivery case')
        return effectLine === '1.x' && policy.historicalCaseIds.includes(effectId) ? historical[effectId] : cases[effectId]
    }
    return {
        policy, caseFor, requiredRefusals,
        optionsFor(coreLine, effectLine, effectId) {
            assert.ok(['1.x', '2.x'].includes(coreLine), 'unknown core delivery')
            const selected = caseFor(effectLine, effectId)
            const expectedRefusal = coreLine === '1.x' && effectLine === '2.x' ? requiredRefusals[effectId] : undefined
            // Reach execution-capability negotiation on a parser that predates
            // the camera syntax. This is a refusal probe only: it must never
            // render successfully or stand in for a supported program.
            const renderCase = expectedRefusal ? { ...selected, dsl: selected.dsl
                .replace(/^migration [0-9]+\n/gm, '').replace(/^camera\([^\n]*\)\n/gm, '') } : selected
            return { renderCase, expectedRefusal }
        },
    }
}
