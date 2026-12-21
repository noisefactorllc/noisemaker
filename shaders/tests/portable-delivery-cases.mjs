import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { hubRepository, pinnedCommit } from '../../scripts/prepare-hub-effects.mjs'
import { execFileSync } from 'node:child_process'
import { isAncestor, treeEffectFileIds, treeEffectIds } from '../../scripts/audit-portable-migration.mjs'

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
 * Pair each catalog ID that the reference delivery lacks with the reference ID of the same
 * effect function. Every ID that only one line has must be part of a pair.
 */
export function pairMovedIds(catalogIds, referenceIds, retiredIds = []) {
    assertEffectIdList(catalogIds, 'catalogIds')
    assertEffectIdList(referenceIds, 'referenceIds')
    assertEffectIdList(retiredIds, 'retiredIds')
    const catalog = new Set(catalogIds)
    const reference = new Set(referenceIds)
    assert.equal(catalog.size, catalogIds.length, 'duplicate catalog ID')
    assert.equal(reference.size, referenceIds.length, 'duplicate reference ID')
    assert.equal(new Set(retiredIds).size, retiredIds.length, 'duplicate retired reference ID')
    for (const id of retiredIds) {
        assert.ok(reference.has(id), `${id}: retired ID is not in the reference delivery`)
        assert.ok(!catalog.has(id), `${id}: retired reference ID is still in the 2.x catalog`)
    }
    const retired = new Set(retiredIds)
    const added = catalogIds.filter(id => !reference.has(id)).sort()
    const removed = referenceIds.filter(id => !catalog.has(id) && !retired.has(id)).sort()
    const name = id => id.split('/')[1]
    const moved = {}
    for (const id of added) {
        const matches = removed.filter(referenceId => name(referenceId) === name(id))
        assert.equal(matches.length, 1, `${id}: no single reference ID of the same effect`)
        moved[id] = matches[0]
    }
    assert.deepEqual(Object.values(moved).sort(), removed, 'reference IDs without a catalog counterpart')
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
    const renamed = collectionMoves(introduced, removed, added)
    return introduced.map(id => renamed.get(id) ?? id).sort()
}

function collectionMoves(introduced, removed, added) {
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
    return renamed
}

function liveCollectionIds(root, policy, introduced) {
    if (!Object.hasOwn(policy, 'collectionRenameCommit')) return new Map()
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
    return collectionMoves(introduced, collectionMembers(root, parent, removed), collectionMembers(root, commit, added))
}

/** Historical programs are read from their immutable source, never reverse-migrated. */
export async function prepareDeliveryCases(root, cases) {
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
    const pin = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/delivery-reference.json'), 'utf8'))
    assert.match(pin.source, /^[0-9a-f]{40}$/)
    assert.ok(isAncestor(root, pin.source, 'HEAD'), 'reference must be in the candidate history')
    policy.historicalSource.commit = pin.source
    assert.equal(policy.historicalSource.path, 'shaders/tests/fixtures/portable/render-cases.json')
    const git = (cwd, ...args) => execFileSync('git', ['--no-replace-objects', ...args],
        { cwd, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' })
    const split = git(root, 'ls-tree', '--name-only', pin.source, '--', 'hub.json').trim() === 'hub.json'
    const temp = split && fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-reference-'))
    let historical, referenceIds
    try {
        const revision = split ? pinnedCommit(JSON.parse(git(root, 'show', pin.source + ':hub.json'))) : pin.source
        const repo = split ? await hubRepository(temp, revision) : root
        if (split) policy.historicalSource.hub = revision
        const original = git(repo, 'show', revision + ':' + policy.historicalSource.path)
        assert.equal(crypto.createHash('sha256').update(original).digest('hex'), policy.historicalSource.sha256, 'historical case source changed')
        historical = JSON.parse(original).cases
        referenceIds = Object.keys(historical).sort()
        const sourceIds = split ? treeEffectFileIds(repo, 'definition.json', revision) : treeEffectIds(repo, revision)
        assert.deepEqual(referenceIds, sourceIds, 'reference cases differ from the published catalog')
    } finally {
        if (temp) fs.rmSync(temp, { recursive: true, force: true })
    }
    const baseline = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/catalog-baseline.json'), 'utf8'))
    const ids = Object.keys(cases).sort()
    assert.deepEqual(ids, baseline.effectIds, 'delivery cases differ from the catalog')
    const originalIds = policy.collectionCommits.flatMap(commit =>
        collectionAdditions(root, commit, baseline.explainedDifferences)).sort()
    const moves = liveCollectionIds(root, policy, originalIds)
    const introducedIds = originalIds.filter(id => !Object.hasOwn(historical, id) && !Object.hasOwn(historical, moves.get(id) ?? id))
        .map(id => moves.get(id) ?? id).sort()
    assert.equal(new Set(introducedIds).size, introducedIds.length, 'duplicate catalog additions')
    const introduced = new Set(introducedIds)
    for (const id of introduced) {
        assert.ok(Object.hasOwn(cases, id) && !Object.hasOwn(historical, id), id + ': invalid introduction')
    }
    const caseIds = { reference: ids.filter(id => !introduced.has(id)), candidate: ids }
    const retiredIds = []
    const fromTitle = Object.fromEntries([...moves].filter(([id]) => Object.hasOwn(historical, id))
        .map(([before, after]) => [after, before]))
    const prior = id => fromTitle[id] ?? id
    const movedIds = { ...fromTitle, ...pairMovedIds(caseIds.reference.map(prior), referenceIds, retiredIds) }
    const referenceTarget = id => movedIds[id] ?? id
    assert.deepEqual(caseIds.reference.map(referenceTarget).sort(), referenceIds, 'incomplete reference mapping')
    for (const id of caseIds.reference) {
        const entry = historical[referenceTarget(id)]
        assert.ok(entry.effects.includes(referenceTarget(id)), id + ': missing reference target')
        assert.deepEqual([...entry.effects].sort(), cases[id].effects.map(referenceTarget).sort(), id + ': migrated dependency set changed')
        assert.deepEqual(entry.resolution, cases[id].resolution, id + ': migrated dimensions changed')
        assert.deepEqual(entry.timeline, cases[id].timeline, id + ': migrated timeline changed')
    }
    // Both 2.x cores implement the program camera provider. Require a real
    // presentation for each pairing, including the new namespaces.
    for (const id of policy.renderers) {
        const def = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects', id, 'definition.json')))
        assert.ok(def.capabilities?.some(entry => entry.id === policy.requiredCapability.capability &&
            entry.version === policy.requiredCapability.version), id + ': required camera capability is not declared')
    }
    const targetFor = (line, id) => {
        assert.ok(Object.hasOwn(caseIds, line), 'unknown effect delivery')
        assert.ok(caseIds[line].includes(id), 'unknown delivery case')
        return line === 'reference' ? referenceTarget(id) : id
    }
    const caseFor = (line, id) => (line === 'reference' ? historical : cases)[targetFor(line, id)]
    return {
        policy, caseFor, targetFor, movedIds, retiredIds, referenceIds, introducedIds, caseIds, requiredRefusals: {},
        optionsFor(coreLine, effectLine, effectId) {
            assert.ok(Object.hasOwn(caseIds, coreLine), 'unknown core delivery')
            const extensionNamespace = coreLine === 'reference' && introduced.has(effectId) ? effectId.split('/')[0] : undefined
            return { renderCase: caseFor(effectLine, effectId), extensionNamespace }
        },
    }
}
