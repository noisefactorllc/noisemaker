#!/usr/bin/env node
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { launchShaderTestBrowser } from './lib/shader-test-browser.mjs'
import { createAgreementPage, agreementSize } from './lib/agreement-browser.mjs'
import { effectCases, compareFrames } from '../shaders/tests/agreement-cases.mjs'
import { agreementFingerprint } from './lib/agreement-source.mjs'
import { prepareHubEffects } from './prepare-hub-effects.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const USAGE = 'Usage: node scripts/cross-backend-agreement.mjs [--effects <patterns>] [--cases <names>] [--list] [--help]'

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function formatErrorMessage(error) {
    if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
        try {
            if (typeof error.message === 'string' && error.message.length > 0) {
                return error.message
            }
        } catch {
            // Fall through when message getter throws.
        }
    }
    if (typeof error === 'symbol') return error.toString()
    try {
        return String(error)
    } catch {
        try {
            return Object.prototype.toString.call(error)
        } catch {
            return '[unprintable error]'
        }
    }
}

export function parseCommaList(raw, flagName) {
    if (typeof flagName !== 'string' || !flagName.trim() || flagName.includes('\0')) {
        throw new TypeError('flagName must be a non-empty string without NUL bytes')
    }
    if (typeof raw !== 'string') {
        throw new Error(`${flagName} must be a non-empty comma-separated list`)
    }
    if (raw.includes('\0')) {
        throw new Error(`${flagName} must not contain NUL bytes`)
    }
    const parts = raw.split(',').map((entry) => entry.trim())
    if (parts.length === 0 || parts.some((entry) => entry.length === 0)) {
        throw new Error(`${flagName} must be a non-empty comma-separated list without empty entries`)
    }
    if (parts.some((entry) => entry.startsWith('-'))) {
        throw new Error(`${flagName} entries must not start with a flag prefix`)
    }
    return parts
}

export function parseCliArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('argv must be an array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
        if (argv[i].includes('\0')) {
            throw new Error('CLI arguments must not contain NUL bytes')
        }
    }
    const { values } = parseArgs({
        args: argv,
        options: {
            effects: { type: 'string', multiple: true },
            cases: { type: 'string', multiple: true },
            list: { type: 'boolean', multiple: true },
            help: { type: 'boolean', short: 'h', default: false },
        },
        strict: true,
        allowPositionals: false,
    })
    if (values.help) {
        return { help: true, effects: null, cases: null, list: false }
    }
    for (const flag of ['effects', 'cases', 'list']) {
        if (values[flag] && values[flag].length > 1) {
            throw new Error(`--${flag} may only be passed once`)
        }
    }
    const effects = values.effects?.length ? parseCommaList(values.effects[0], '--effects') : null
    const cases = values.cases?.length ? parseCommaList(values.cases[0], '--cases') : null
    return { help: false, effects, cases, list: Boolean(values.list?.length) }
}

export async function observeAgreementSource(repoRoot, { effectsRoot, effectsTreeId }) {
    if (!effectsRoot || !effectsTreeId) throw new Error('Agreement requires a verified Hub catalog')
    const fingerprint = () => agreementFingerprint(repoRoot, { effectsRoot, effectsTreeId })
    const candidateHash = await fingerprint()
    return { candidateHash, sourceUnchanged: async () => candidateHash === await fingerprint() }
}

export async function main(argv = process.argv.slice(2)) {
    let options
    try {
        options = parseCliArgs(argv)
    } catch (error) {
        console.error(formatErrorMessage(error))
        console.error(USAGE)
        process.exitCode = 2
        return
    }
    if (options.help) {
        console.log(USAGE)
        return
    }
    // Keep stdout reserved for the agreement JSONL stream.
    const catalog = await prepareHubEffects(null, [], { log: console.error })
    const observation = await observeAgreementSource(root, catalog)
    process.env.SHADE_PROJECT_ROOT = root
    process.env.SHADE_EFFECTS_DIR = catalog.effectsRoot
    const { acquireServer, releaseServer, matchEffects } = await import('../vendor/shade-mcp/harness/index.js')
    const manifest = JSON.parse(await fs.readFile(path.join(catalog.effectsRoot, 'manifest.json'), 'utf8'))
    if (!isPlainRecord(manifest)) {
        throw new Error('shaders/effects/manifest.json must be a JSON object')
    }
    const ids = Object.keys(manifest).sort()
    const selected = options.effects ? [...new Set(options.effects.flatMap(pattern => {
        const matches = matchEffects(ids, pattern)
        if (!matches.length) throw new Error(`No effects match ${pattern}`)
        return matches
    }))] : ids
    const cases = []
    const unbounded = []
    for (const id of selected) {
        let definition = (await import(pathToFileURL(path.join(catalog.effectsRoot, id, 'definition.js')))).default
        if (typeof definition === 'function') definition = new definition()
        const planned = effectCases({ namespace: id.split('/')[0], instance: definition })
        const sampled = new Set(planned.flatMap(c => {
            const params = ownProp(c, 'params')
            return isPlainRecord(params) ? Object.keys(params) : []
        }))
        const rawGlobals = ownProp(definition, 'globals')
        const globals = isPlainRecord(rawGlobals) ? rawGlobals : {}
        for (const [name, spec] of Object.entries(globals)) {
            const specType = ownProp(spec, 'type')
            if (typeof specType === 'string' && (['int', 'float'].includes(specType) || /^vec[234]$/.test(specType)) && !sampled.has(name)) unbounded.push(`${id}/${name}`)
        }
        for (const c of planned) {
            if (options.cases && !options.cases.includes(c.name)) continue
            cases.push({ effect: id, ...c })
        }
    }
    for (const requested of options.cases || []) {
        if (!cases.some(c => c.name === requested)) throw new Error(`No cases match ${requested}`)
    }
    if (!cases.length) throw new Error('No cases selected')
    const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
    const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() !== ''
    const { candidateHash } = observation
    const started = Date.now()
    emit({ type: 'run', source, dirty, candidateHash, size: agreementSize, time: 0, frames: 3, channelTolerance: 2, effects: selected.length, cases: cases.length, unbounded })
    if (options.list) {
        for (const c of cases) emit({ type: 'case-plan', ...c })
    } else {
        let browser
        let reference
        let candidate
        let failed = 0
        let errors = 0
        let completed = 0
        let stopped = false
        const stop = () => { stopped = true; void browser?.close() }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
        try {
            const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
            browser = await launchShaderTestBrowser()
            reference = await createAgreementPage(browser, baseUrl, 'webgl2')
            candidate = await createAgreementPage(browser, baseUrl, 'webgpu')
            const browserBuild = browser.version()
            for (const c of cases) {
                if (stopped) break
                try {
                    const a = await reference.render(c.dsl, c.effect)
                    const b = await candidate.render(c.dsl, c.effect)
                    const metrics = compareFrames(a.frame, b.frame)
                    if (!metrics.pass) failed++
                    emit({ type: 'case', ...c, browser: browserBuild, gpu: { webgl2: a.gpu, webgpu: b.gpu }, ...metrics })
                } catch (error) {
                    errors++
                    emit({ type: 'case', ...c, browser: browserBuild, pass: false, error: formatErrorMessage(error) })
                }
                completed++
                if (reference.page.isClosed() || candidate.page.isClosed()) break
            }
            let sourceUnchanged = false
            try {
                sourceUnchanged = await observation.sourceUnchanged()
            } catch (error) {
                console.error(formatErrorMessage(error))
            }
            const complete = completed === cases.length && !stopped && sourceUnchanged
            const pass = complete && failed + errors === 0
            emit({ type: 'summary', cases: cases.length, completed, complete, sourceUnchanged, divergent: failed, errors, elapsedSeconds: (Date.now() - started) / 1000, pass })
            if (!pass) process.exitCode = 1
        } finally {
            process.removeListener('SIGINT', stop)
            process.removeListener('SIGTERM', stop)
            try { await browser?.close() } finally { await releaseServer() }
        }
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    const selfPath = fileURLToPath(import.meta.url)
    const entryPath = path.resolve(argv1)
    if (entryPath === selfPath) return true
    try {
        return fsSync.realpathSync(entryPath) === fsSync.realpathSync(selfPath)
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    await main(process.argv.slice(2))
}
