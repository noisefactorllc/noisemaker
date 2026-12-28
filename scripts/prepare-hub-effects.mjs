// Populate the development and CI catalog from the same immutable Hub revision.
// A local clone can supply the Git objects. Its working files are never inputs.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { extractTarArchive } from './audit-portable-migration.mjs'
import { computeDirectoryGitTreeId, hashGitBlobEntry, verifyEffectsTree } from './lib/effects-tree.mjs'
import { baselineExportShapes } from './lib/portable-catalog.mjs'
import { EFFECT_ID_PATTERN, writeWrappers } from './migrate-portable-effects.mjs'
import { KERNEL_PATH, LIGHT_KERNEL, writeLightKernel } from '../shaders/scripts/generate-light-kernel.mjs'
import { buildManifest } from '../shaders/scripts/generate-shader-manifest.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const hub = 'https://github.com/noisefactorllc/hub.git'
const effects = 'shaders/effects'
const sharedShaders = 'shaders/shared'
const baseline = 'shaders/tests/fixtures/portable/catalog-baseline.json'
export const inputs = [
    effects,
    sharedShaders,
    baseline,
    'shaders/tests/fixtures/portable/render-cases.json',
    'shaders/tests/fixtures/portable/consumers/layers-source.json',
    'shaders/tests/fixtures/portable/consumers/shade-projection.json',
    'shaders/tests/fixtures/portable/pins',
    'shaders/tests/fixtures/portable/provider-pins',
    'shaders/tests/fixtures/portable/waves.json',
    'shaders/tests/fixtures/w25/waves.json',
    'shaders/tests/pin-baselines',
    'shaders/tests/pin-cases',
]

export function pinnedCommit(pin) {
    const commit = pin && typeof pin === 'object' && !Array.isArray(pin) && Object.hasOwn(pin, 'commit')
        ? pin.commit : undefined
    if (typeof commit !== 'string' || !/^(?!0{40}$)[0-9a-f]{40}$/.test(commit) || Object.keys(pin).length !== 1) {
        throw new Error('hub.json must name a single full Hub commit')
    }
    return commit
}

function git(cwd, ...args) {
    return execFileSync('git', ['--no-replace-objects', ...args], {
        cwd, maxBuffer: 256 * 1024 * 1024, timeout: 60000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
}

async function fetchCommit(repo, commit) {
    if (!fs.existsSync(repo)) git(root, 'init', '--quiet', '--bare', repo)
    // The engine and catalog pushes can reach CI in either order.
    for (let attempt = 1; ; attempt++) {
        try {
            git(repo, '-c', 'fetch.fsckObjects=true', 'fetch', '--no-tags', '--depth=1', '--quiet', hub, commit)
            return
        } catch (error) {
            if (attempt >= 6) throw error
            await delay(10000)
        }
    }
}

export async function hubRepository(temp, commit) {
    if (process.env.NOISEMAKER_HUB_REPO) return process.env.NOISEMAKER_HUB_REPO
    const repo = path.join(temp, 'objects.git')
    await fetchCommit(repo, commit)
    return repo
}

function extractInputs(repo, commit, stage, names = inputs) {
    if (git(repo, 'rev-parse', '--verify', `${commit}^{commit}`).toString().trim() !== commit) {
        throw new Error('The Hub pin must identify a commit')
    }
    const objects = new Map(git(repo, 'ls-tree', commit, '--', ...names).toString().trimEnd().split('\n').map(line => {
        const [entry, name] = line.split('\t')
        return [name, entry]
    }))
    extractTarArchive(git(repo, 'archive', '--format=tar', commit, '--', ...names), stage)
    for (const name of names) verifyHubInput(stage, name, objects.get(name), repo)
}

export function verifyHubInput(stage, name, entry, repo) {
    const file = path.join(stage, name)
    const [mode, type, id] = entry?.split(' ') ?? []
    if (type === 'tree') {
        verifyEffectsTree(file, id, { gitCwd: repo })
    } else if (type !== 'blob' || hashGitBlobEntry(file) !== `${mode} ${id}`) {
        throw new Error(`Missing or mismatched Hub input: ${name}`)
    }
}

export async function generateCatalog(stage) {
    const effectsRoot = path.join(stage, effects)
    const { effectIds, shapes } = baselineExportShapes(path.join(stage, baseline))
    const ids = new Set(effectIds)
    if (!ids.size || ids.size !== effectIds.length) throw new Error('Invalid Hub catalog membership')
    for (const file of fs.readdirSync(effectsRoot, { recursive: true })) {
        if (path.basename(file) === 'definition.js' || file === 'manifest.json') {
            throw new Error(`Unexpected generated Hub input: ${file}`)
        }
        if (path.basename(file) !== 'definition.json') continue
        const def = JSON.parse(fs.readFileSync(path.join(effectsRoot, file), 'utf8'))
        const id = path.dirname(file).split(path.sep).join('/')
        if (def.format !== 'noisemaker-portable-effect' || def.version !== 2 || !ids.has(id)) {
            throw new Error(`Expected a catalogued 2.x Portable definition: ${file}`)
        }
    }
    const written = writeWrappers({ effectsRoot, shapes })
    const manifest = await buildManifest(effectsRoot, { exportShapes: shapes })
    if (written.length !== ids.size || Object.keys(manifest).length !== ids.size || effectIds.some(id => !Object.hasOwn(manifest, id))) {
        throw new Error('Generated catalog differs from the Hub baseline')
    }
    fs.writeFileSync(path.join(effectsRoot, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx' })
}

function planInputs(stage, destination, names = inputs) {
    const missing = []
    const changed = []
    for (const name of names) {
        const source = path.join(stage, name)
        const target = path.join(destination, name)
        let parent = destination
        for (const component of name.split('/').slice(0, -1)) {
            parent = path.join(parent, component)
            const stat = fs.lstatSync(parent, { throwIfNoEntry: false })
            if (stat && !stat.isDirectory()) throw new Error(`Unsafe Hub input directory: ${parent}`)
        }
        if (!fs.lstatSync(target, { throwIfNoEntry: false })) {
            missing.push({ source, target })
        } else {
            const identity = fs.lstatSync(source).isDirectory()
                ? file => computeDirectoryGitTreeId(file).treeId
                : hashGitBlobEntry
            if (identity(target) !== identity(source)) changed.push(name)
        }
    }
    return { missing, changed }
}

function installMissing({ missing, changed }) {
    if (changed.length) throw new Error(`Refusing to overwrite a different Hub input: ${changed[0]}`)
    for (const { source, target } of missing) {
        fs.cpSync(source, target, { recursive: true, force: false, errorOnExist: true, mode: fs.constants.COPYFILE_EXCL })
    }
}

export function installInputs(stage, destination, names = inputs) {
    installMissing(planInputs(stage, destination, names))
}

function verifyInstalled(stage, destination, names) {
    const { missing, changed } = planInputs(stage, destination, names)
    if (missing.length || changed.length) {
        throw new Error(`Refusing to overwrite an unverified Hub input: ${changed[0] ?? missing[0].target}`)
    }
}

function* previousPins(commit) {
    const seen = new Set([commit])
    const history = git(root, 'log', '--first-parent', '--format=%H', '--', 'hub.json').toString().trim()
    for (const revision of history.split('\n').filter(Boolean)) {
        const pin = pinnedCommit(JSON.parse(git(root, 'show', `${revision}:hub.json`)))
        if (seen.has(pin)) continue
        seen.add(pin)
        yield pin
    }
}

function placeInput(source, target) {
    if (fs.lstatSync(source).isFile()) {
        fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
        fs.unlinkSync(source)
    } else {
        if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error(`Hub input already exists: ${target}`)
        fs.renameSync(source, target)
    }
}

export async function installCatalog(stage, destination, loadPrevious) {
    // The Portable loader resolves shared includes from the engine directory.
    const shared = [sharedShaders]
    const sharedPlan = planInputs(stage, destination, shared)
    if (!sharedPlan.changed.length) {
        installMissing(sharedPlan)
        try {
            await generateCatalog(stage)
            const plan = planInputs(stage, destination)
            if (!plan.changed.length || sharedPlan.missing.length) return installMissing(plan)
        } catch (error) {
            // Shared includes are provisional until the rest of the catalog matches.
            if (sharedPlan.missing.length) {
                verifyInstalled(stage, destination, shared)
                const temp = fs.mkdtempSync(path.join(destination, 'shaders', '.hub-refresh-'))
                fs.mkdirSync(path.join(temp, 'shaders'))
                fs.renameSync(sharedPlan.missing[0].target, path.join(temp, shared[0]))
                verifyInstalled(stage, temp, shared)
                fs.rmSync(temp, { recursive: true, force: true })
            }
            throw error
        }
    }

    // A developer may have skipped several pins. Only replace a complete
    // catalog that matches one revision, including its generated wrappers.
    let previous
    for await (const candidate of loadPrevious()) {
        const includes = planInputs(candidate, destination, shared)
        if (includes.changed.length || includes.missing.length) continue
        await generateCatalog(candidate)
        const plan = planInputs(candidate, destination)
        if (plan.changed.length || plan.missing.length) continue
        previous = candidate
        break
    }
    if (!previous) throw new Error('Refusing to overwrite Hub inputs without a matching previous Hub pin')

    // Keep the originals on the same filesystem until every replacement verifies.
    const temp = fs.mkdtempSync(path.join(destination, 'shaders', '.hub-refresh-'))
    const saved = path.join(temp, 'saved')
    const swaps = []
    function replace(name) {
        const target = path.join(destination, name)
        const backup = path.join(saved, name)
        const next = path.join(temp, 'next', name)
        fs.cpSync(path.join(stage, name), next, { recursive: true, force: false, errorOnExist: true })
        fs.mkdirSync(path.dirname(backup), { recursive: true })
        fs.renameSync(target, backup)
        const swap = { name, target, backup, next, installed: null }
        swaps.push(swap)
        placeInput(next, target)
        swap.installed = fs.lstatSync(target)
    }
    let done = false
    try {
        if (sharedPlan.changed.length) {
            replace(shared[0])
            await generateCatalog(stage)
        }
        for (const name of planInputs(stage, destination).changed) replace(name)
        verifyInstalled(previous, saved, swaps.map(swap => swap.name))
        verifyInstalled(stage, destination)
        done = true
    } finally {
        if (!done) {
            const conflicts = []
            for (const { name, target, backup, next, installed } of swaps.reverse()) {
                try {
                    const current = fs.lstatSync(target, { throwIfNoEntry: false })
                    if (current) {
                        if (!installed || current.dev !== installed.dev || current.ino !== installed.ino) {
                            throw new Error(`Hub input was recreated during refresh: ${name}`)
                        }
                        verifyInstalled(stage, destination, [name])
                        fs.renameSync(target, next)
                    }
                    placeInput(backup, target)
                } catch (error) {
                    conflicts.push(error)
                }
            }
            if (conflicts.length) throw new AggregateError(conflicts, `Hub refresh retained a backup at ${saved}`)
            // Never discard a concurrent edit to a freshly installed input.
            verifyInstalled(stage, path.join(temp, 'next'), swaps.map(swap => swap.name))
        }
        fs.rmSync(temp, { recursive: true, force: true })
    }
}

// The parity source collector checks Git membership, including imports outside
// the catalog. Give only this gate a private index with the engine's entries
// and the independently verified Hub files. No working files are staged.
function parityEnvironment(stage, temp) {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index') }
    const { files, blobs } = computeDirectoryGitTreeId(path.join(stage, 'shaders'))
    const records = files.map(name => `${blobs.get(name)} 0\tshaders/${name}\0`).join('')
    const input = Buffer.concat([git(root, 'ls-files', '--stage', '-z'), Buffer.from(records)])
    execFileSync('git', ['-c', 'core.splitIndex=false', 'update-index', '-z', '--index-info'], { cwd: root, env, input })
    const restored = execFileSync('git', ['ls-files', '--stage', '-z', '--', ...inputs], {
        cwd: root, env, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    })
    if (restored !== records) throw new Error('Private parity index differs from the verified catalog')
    return env
}

function checkParity(stage, temp, attest) {
    const env = parityEnvironment(stage, temp)
    const run = (...args) => execFileSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
    if (attest) {
        for (const id of attest) run('scripts/attest-shader-parity.mjs', id)
        return
    }
    run('scripts/verify-shader-parity-attestations.mjs')
}

export function validateCatalogCommand(mode, ids) {
    if (![null, '--check', '--parity', '--pins', '--attest', '--kernel'].includes(mode)) throw new Error('Unexpected catalog command')
    if (!Array.isArray(ids) || (mode === '--attest' ? !ids.length : ids.length)) {
        throw new Error('Only --attest takes a list of catalog IDs')
    }
    for (const id of ids) {
        if (typeof id !== 'string' || id.startsWith('-') || !EFFECT_ID_PATTERN.test(id)) {
            throw new Error('Invalid --attest catalog IDs')
        }
    }
}

export async function prepareHubEffects(mode = null, ids = [], { parityDirectory, log = console.log } = {}) {
    validateCatalogCommand(mode, ids)
    const commit = pinnedCommit(JSON.parse(fs.readFileSync(path.join(root, 'hub.json'), 'utf8')))
    const tracked = git(root, 'ls-files', '--', ...inputs, LIGHT_KERNEL).toString().split('\n')[0]
    if (tracked) throw new Error(`Hub inputs must not be tracked by the engine. Remove ${tracked} from the index with git rm --cached`)
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-hub-'))
    try {
        const repo = await hubRepository(temp, commit)
        const stage = path.join(temp, 'catalog')
        if (mode === '--kernel') {
            // A build of the engine core alone needs no effects.
            extractInputs(repo, commit, stage, [sharedShaders])
            writeLightKernel(path.join(stage, sharedShaders), KERNEL_PATH)
            log(`Prepared the light kernel from Hub ${commit}`)
            return null
        }
        extractInputs(repo, commit, stage)
        await installCatalog(stage, root, async function* () {
            for (const prior of previousPins(commit)) {
                await hubRepository(temp, prior)
                const previous = path.join(temp, prior)
                extractInputs(repo, prior, previous)
                yield previous
                fs.rmSync(previous, { recursive: true })
            }
        })
        writeLightKernel(path.join(stage, sharedShaders), KERNEL_PATH)
        log(`Prepared effects from Hub ${commit}`)
        const effectsRoot = path.join(root, effects)
        const { treeId: effectsTreeId } = computeDirectoryGitTreeId(path.join(stage, effects))
        verifyEffectsTree(effectsRoot, effectsTreeId)
        if (parityDirectory) return parityEnvironment(stage, parityDirectory)
        if (mode === '--check' || mode === '--pins') {
            const command = mode === '--pins' ? ['--pins', '--check'] : ['--check']
            execFileSync(process.execPath, ['scripts/audit-portable-migration.mjs', ...command,
                '--effects-root', effectsRoot, '--effects-tree', effectsTreeId], { cwd: root, stdio: 'inherit' })
        }
        if (mode === '--parity' || mode === '--attest') checkParity(stage, temp, mode === '--attest' ? ids : null)
        return { effectsRoot, effectsTreeId }
    } finally {
        fs.rmSync(temp, { recursive: true, force: true })
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    await prepareHubEffects(process.argv[2], process.argv.slice(3))
}
