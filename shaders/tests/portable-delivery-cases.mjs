import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isAncestor, treeEffectIds } from '../../scripts/audit-portable-migration.mjs'

const EFFECT_ID_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return Object.prototype.toString.call(value)
    }
}

function assertExistingDirectory(root, caller) {
    let stat
    try {
        stat = fs.statSync(root)
    } catch {
        throw new Error(`${caller} root path does not exist: ${root}`)
    }
    if (!stat.isDirectory()) {
        throw new Error(`${caller} root path must be a directory: ${root}`)
    }
}

function assertEffectIdList(list, label, caller = 'pairMovedIds') {
    if (!Array.isArray(list)) {
        throw new TypeError(`${caller} requires an array of ${label}`)
    }
    for (let i = 0; i < list.length; i++) {
        if (!Object.hasOwn(list, i) || typeof list[i] !== 'string') {
            throw new TypeError(`${caller} ${label} entries must be strings`)
        }
        const id = list[i]
        if (!EFFECT_ID_RE.test(id)) {
            throw new RangeError(`${caller} ${label} entry must match namespace/name (got ${id})`)
        }
    }
}

/**
 * Pair each catalog ID that the 1.x delivery lacks with the 1.x ID of the same
 * effect function. Every ID that only one line has must be part of a pair.
 */
export function pairMovedIds(catalogIds, referenceIds, retiredIds = []) {
    assertEffectIdList(catalogIds, 'catalogIds')
    assertEffectIdList(referenceIds, 'referenceIds')
    assertEffectIdList(retiredIds, 'retiredIds')
    const catalog = new Set(catalogIds)
    const reference = new Set(referenceIds)
    assert.equal(catalog.size, catalogIds.length, 'duplicate catalog ID')
    assert.equal(reference.size, referenceIds.length, 'duplicate 1.x reference ID')
    assert.equal(new Set(retiredIds).size, retiredIds.length, 'duplicate retired 1.x ID')
    for (const id of retiredIds) {
        assert.ok(reference.has(id), `${id}: retired ID is not in the 1.x delivery`)
        assert.ok(!catalog.has(id), `${id}: retired 1.x ID is still in the 2.x catalog`)
    }
    const retired = new Set(retiredIds)
    const added = catalogIds.filter(id => !reference.has(id)).sort()
    const removed = referenceIds.filter(id => !catalog.has(id) && !retired.has(id)).sort()
    const name = id => id.split('/')[1]
    const moved = {}
    for (const id of added) {
        const matches = removed.filter(referenceId => name(referenceId) === name(id))
        assert.equal(matches.length, 1, `${id}: no single 1.x ID of the same effect`)
        moved[id] = matches[0]
    }
    assert.deepEqual(Object.values(moved).sort(), removed, '1.x IDs without a catalog counterpart')
    return moved
}

/** Verify the exact additions independently of the selected case list. */
export function collectionAdditions(root, commit, differences) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
        throw new TypeError('collectionAdditions requires a non-empty root path without NUL bytes')
    }
    if (!Array.isArray(differences)) {
        throw new TypeError('collectionAdditions requires an array of differences')
    }
    for (let i = 0; i < differences.length; i++) {
        if (!Object.hasOwn(differences, i) || !isPlainRecord(differences[i])) {
            throw new TypeError('collectionAdditions difference entries must be plain objects')
        }
    }
    assert.match(commit, /^[0-9a-f]{40}$/)
    assertExistingDirectory(root, 'collectionAdditions')
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: root, stdio: 'pipe' })
    const before = new Set(treeEffectIds(root, commit + '^'))
    const after = treeEffectIds(root, commit)
    const added = after.filter(id => !before.has(id))
    assert.deepEqual(after.filter(id => before.has(id)), [...before], 'the collection commit removed effects')
    assert.ok(added.length && added.every(id => /^(abstract|clouds|flows|fractals|materials|nano|retro|tiles|vj)\//.test(id)), 'expected only collection additions')
    const recorded = []
    for (let i = 0; i < differences.length; i++) {
        const item = differences[i]
        if (ownProp(item, 'commit') === commit && ownProp(item, 'change') === 'added') {
            recorded.push(ownProp(item, 'effectId'))
        }
    }
    assert.deepEqual(recorded.sort(), added, 'recorded additions differ from the introducing commit')
    return added
}

// Read committed definitions together so a collection move does not need a
// separate Git process per effect. Blob IDs compare exact bytes even when
// the program filenames change. Preserve language, stage and multiplicity.
function collectionMembers(root, rev, ids) {
    if (!ids.length) return []
    for (const id of ids) assert.match(id, EFFECT_ID_RE)
    const git = (args, input) => execFileSync('git', args, { cwd: root, input, maxBuffer: 64 * 1024 * 1024 })
    const members = new Map(ids.map(id => [id, { id, shaders: [] }]))
    const tree = git(['ls-tree', '-rz', rev, '--', 'shaders/effects']).toString()
    for (const entry of tree.split('\0')) {
        const match = entry.match(/^(\d+) (\w+) (\w+)\tshaders\/effects\/([^/]+\/[^/]+)\/(glsl|wgsl)\/(.+)$/s)
        if (!match || !members.has(match[4])) continue
        const [, mode, type, blob, id, language, filename] = match
        assert.ok(type === 'blob' && mode.startsWith('100'), `${id}: expected a regular shader file`)
        members.get(id).shaders.push(language + path.extname(filename) + ':' + blob)
    }
    const files = ids.map(id => `${rev}:shaders/effects/${id}/definition.json\n`).join('')
    const definitions = git(['cat-file', '--batch'], files)
    let offset = 0
    for (const member of members.values()) {
        const end = definitions.indexOf(10, offset)
        const header = definitions.toString('utf8', offset, end).match(/^[0-9a-f]+ blob (\d+)$/)
        assert.ok(header, `${member.id}: missing collection definition at ${rev}`)
        offset = end + 1
        const size = Number(header[1])
        const definition = JSON.parse(definitions.toString('utf8', offset, offset + size))
        offset += size + 1
        assert.equal(definition.namespace + '/' + definition.func, member.id, 'collection definition ID mismatch')
        member.name = definition.name
    }
    return [...members.values()]
}

/** Only introductions may change identity. Unchanged IDs retain their original provenance. */
export function renamedCollectionIds(introduced, removed, added) {
    if (!Array.isArray(introduced) || !Array.isArray(removed) || !Array.isArray(added)) {
        throw new TypeError('renamedCollectionIds requires introduced, removed, and added arrays')
    }
    assertEffectIdList(introduced, 'introduced', 'renamedCollectionIds')
    assert.equal(new Set(introduced).size, introduced.length, 'duplicate introduced collection ID')
    assert.ok(removed.length && removed.length === added.length, 'expected only collection renames')
    const byTitle = members => {
        const titles = new Map()
        for (let i = 0; i < members.length; i++) {
            if (!Object.hasOwn(members, i) || !isPlainRecord(members[i])) {
                throw new TypeError('renamedCollectionIds member must be a plain object')
            }
            const member = members[i]
            const id = ownProp(member, 'id')
            const name = ownProp(member, 'name')
            const shaders = ownProp(member, 'shaders')
            assert.ok(typeof id === 'string' && EFFECT_ID_RE.test(id), `${formatVal(id)}: missing collection ID`)
            assert.ok(typeof name === 'string' && name.trim() && !name.includes('\0'), `${id}: missing collection title`)
            assert.ok(Array.isArray(shaders) && shaders.length, `${id}: missing collection shaders`)
            for (let j = 0; j < shaders.length; j++) {
                assert.ok(Object.hasOwn(shaders, j) && typeof shaders[j] === 'string' && shaders[j].length > 0 && !shaders[j].includes('\0'), `${id}: missing collection shaders`)
            }
            const key = id.split('/')[0] + '/' + name
            assert.ok(!titles.has(key), `${key}: ambiguous collection title`)
            titles.set(key, { id, name, shaders })
        }
        return titles
    }
    const before = byTitle(removed)
    const after = byTitle(added)
    const renamed = new Map()
    for (const [key, old] of before) {
        const current = after.get(key)
        assert.ok(current, `${old.id}: no replacement with the same namespace and title`)
        assert.ok(introduced.includes(old.id), `${old.id}: removed effect is not a collection addition`)
        assert.deepEqual([...current.shaders].sort(), [...old.shaders].sort(), `${old.id}: renamed shader contents changed`)
        renamed.set(old.id, current.id)
    }
    return introduced.map(id => renamed.get(id) ?? id).sort()
}

function liveCollectionIds(root, policy, introduced) {
    if (!Object.hasOwn(policy, 'collectionRenameCommit')) return introduced
    const commit = policy.collectionRenameCommit
    assert.match(commit, /^[0-9a-f]{40}$/, 'collectionRenameCommit must be a full commit ID')
    assert.equal(execFileSync('git', ['cat-file', '-t', commit], { cwd: root, encoding: 'utf8' }).trim(),
        'commit', 'collectionRenameCommit must identify a commit')
    assert.ok(isAncestor(root, commit, 'HEAD'), 'collectionRenameCommit is not an ancestor of HEAD')
    const parent = commit + '^'
    for (const addition of policy.collectionCommits) {
        assert.ok(isAncestor(root, addition, parent), 'collectionRenameCommit must follow collection additions')
    }
    const before = new Set(treeEffectIds(root, parent))
    const after = new Set(treeEffectIds(root, commit))
    const removed = [...before].filter(id => !after.has(id))
    const added = [...after].filter(id => !before.has(id))
    return renamedCollectionIds(introduced, collectionMembers(root, parent, removed), collectionMembers(root, commit, added))
}

/** Historical programs are read from their immutable source, never reverse-migrated. */
export function prepareDeliveryCases(root, cases) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
        throw new TypeError('prepareDeliveryCases requires a non-empty root path without NUL bytes')
    }
    if (!cases || typeof cases !== 'object' || Array.isArray(cases)) {
        throw new TypeError('prepareDeliveryCases requires a plain cases object')
    }
    for (const value of Object.values(cases)) {
        if (!isPlainRecord(value)) {
            throw new TypeError('prepareDeliveryCases case entries must be plain objects')
        }
    }
    assertExistingDirectory(root, 'prepareDeliveryCases')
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
        assert.ok(Object.hasOwn(cases, id) && Object.hasOwn(historical, id) && cases[id] && historical[id], `${id}: missing delivery case`)
        assert.deepEqual(historical[id].effects, cases[id].effects, `${id}: migrated dependency set changed`)
        assert.deepEqual(historical[id].resolution, cases[id].resolution, `${id}: migrated dimensions changed`)
        assert.deepEqual(historical[id].timeline, cases[id].timeline, `${id}: migrated timeline changed`)
    }
    // An effect that 2.x moved to another namespace has its 1.x ID in the 1.x
    // delivery, so its 1.x effects line renders the frozen 1.x case of that ID.
    const baseline = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/catalog-baseline.json'), 'utf8'))
    const referenceIds = [...baseline.referenceEffectIds]
    const retiredIds = [...(policy.retiredReferenceIds ?? [])].sort()
    // Only recorded additions in new namespaces can lack a counterpart.
    // Keep the one-to-one move check for the entire shared catalog.
    const originalIds = policy.collectionCommits.flatMap(commit =>
        collectionAdditions(root, commit, baseline.explainedDifferences)).sort()
    const introducedIds = liveCollectionIds(root, policy, originalIds)
    assert.equal(new Set(introducedIds).size, introducedIds.length, 'duplicate catalog additions')
    assert.deepEqual(Object.keys(cases).sort(), baseline.effectIds, 'delivery cases differ from the catalog')
    for (const id of introducedIds) {
        assert.ok(Object.hasOwn(cases, id) && cases[id], `${id}: missing introduced delivery case`)
        assert.ok(!referenceIds.includes(id) && !Object.hasOwn(historical, id), `${id}: introduced effect has a historical delivery`)
    }
    const caseIds = { '1.x': Object.keys(cases).filter(id => !introducedIds.includes(id)), '2.x': Object.keys(cases) }
    const movedIds = pairMovedIds(caseIds['1.x'], referenceIds, retiredIds)
    const catalogIdOf = Object.fromEntries(Object.entries(movedIds).map(([id, referenceId]) => [referenceId, id]))
    for (const [id, referenceId] of Object.entries(movedIds)) {
        const frozen = Object.hasOwn(historical, referenceId) ? historical[referenceId] : undefined
        assert.ok(frozen, `${referenceId}: missing frozen 1.x case`)
        assert.ok(frozen.effects.includes(referenceId), `${referenceId}: the frozen 1.x case omits its target`)
        assert.ok(frozen.effects.every(dependency => referenceIds.includes(dependency)), `${referenceId}: unknown 1.x dependency`)
        assert.deepEqual(frozen.effects.map(dependency => (Object.hasOwn(catalogIdOf, dependency) ? catalogIdOf[dependency] : dependency)).sort(), [...cases[id].effects].sort(),
            `${id}: moved dependency set changed`)
        assert.deepEqual(frozen.resolution, cases[id].resolution, `${id}: moved dimensions changed`)
        assert.deepEqual(frozen.timeline, cases[id].timeline, `${id}: moved timeline changed`)
    }
    assert.deepEqual(policy.requiredCapability, { capability: 'noisemaker/program-camera', version: 1 })
    assert.deepEqual(policy.renderers, ['render/meshRender', 'render/pointsBillboardRender', 'render/pointsRender', 'render/renderLandscape3d', 'render/renderLit3d'])
    const declaresRequiredCapability = id => {
        const definition = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects', id, 'definition.json'), 'utf8'))
        return Boolean(definition.capabilities?.some(entry => entry.id === policy.requiredCapability.capability &&
            entry.version === policy.requiredCapability.version))
    }
    const referencedIds = [...new Set([...policy.renderers, ...Object.values(cases).flatMap(entry => entry.effects)])]
    const capableIds = new Set(referencedIds.filter(declaresRequiredCapability))
    for (const id of policy.renderers) {
        assert.ok(capableIds.has(id), `${id}: required camera capability is not declared`)
    }
    const dependentIds = Object.keys(cases).filter(id => cases[id].effects.some(dependency => capableIds.has(dependency))).sort()
    assert.deepEqual(policy.requiredRefusalCaseIds, dependentIds, 'required refusal IDs must equal the required camera capability dependency closure')
    const requiredRefusals = Object.fromEntries(dependentIds.map(id => [id, policy.requiredCapability]))
    const caseFor = (effectLine, effectId) => {
        assert.ok(['1.x', '2.x'].includes(effectLine), 'unknown effect delivery')
        assert.ok(caseIds[effectLine].includes(effectId), 'unknown delivery case')
        if (effectLine === '1.x' && Object.hasOwn(movedIds, effectId)) return historical[movedIds[effectId]]
        return effectLine === '1.x' && policy.historicalCaseIds.includes(effectId) ? historical[effectId] : cases[effectId]
    }
    // The ID of the case's target in the given effect delivery.
    const targetFor = (effectLine, effectId) => {
        assert.ok(['1.x', '2.x'].includes(effectLine), 'unknown effect delivery')
        assert.ok(caseIds[effectLine].includes(effectId), 'unknown delivery case')
        return effectLine === '1.x' && Object.hasOwn(movedIds, effectId) ? movedIds[effectId] : effectId
    }
    return {
        policy, caseFor, targetFor, movedIds, retiredIds, referenceIds, introducedIds, caseIds, requiredRefusals,
        optionsFor(coreLine, effectLine, effectId) {
            assert.ok(['1.x', '2.x'].includes(coreLine), 'unknown core delivery')
            const selected = caseFor(effectLine, effectId)
            const expectedRefusal = coreLine === '1.x' && effectLine === '2.x' && Object.hasOwn(requiredRefusals, effectId) ? requiredRefusals[effectId] : undefined
            // Reach execution-capability negotiation on a parser that predates
            // the camera syntax. This is a refusal probe only: it must never
            // render successfully or stand in for a supported program.
            const renderCase = expectedRefusal ? { ...selected, dsl: selected.dsl
                .replace(/^migration [0-9]+\n/gm, '').replace(/^camera\([^\n]*\)\n/gm, '') } : selected
            // The original core supports host-registered namespaces. Exercise
            // the published API with the unmodified 2.x program and bundle.
            const extensionNamespace = coreLine === '1.x' && introducedIds.includes(effectId)
                ? effectId.split('/')[0] : undefined
            return { renderCase, expectedRefusal, extensionNamespace }
        },
    }
}
