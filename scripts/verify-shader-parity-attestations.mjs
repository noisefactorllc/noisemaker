#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    affectedParityEffectIds,
    computeFileHash,
    computeParitySourceHash,
    effectDirectory,
    registeredParityEffectIds,
    validateParityCase,
    validateWgslTextureBindings,
} from './lib/shader-parity.mjs'
import { readNearParityPolicy, validateRecordedParityAttestation } from './lib/shader-parity-near.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const USAGE = 'Usage: node scripts/verify-shader-parity-attestations.mjs [--files <comma-separated-paths>] [--help]'

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatDiagnostic(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

export function parseVerifierArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseVerifierArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    if (argv.includes('--help') || argv.includes('-h')) {
        return { help: true, files: null }
    }
    let files = null
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--files' || arg.startsWith('--files=')) {
            if (files !== null) {
                throw new Error('Duplicate flag: --files')
            }
            const raw = arg === '--files'
                ? (i + 1 < argv.length ? argv[++i] : undefined)
                : arg.slice('--files='.length)
            if (typeof raw !== 'string' || !raw.trim() || raw.startsWith('-')) {
                throw new Error('--files requires a comma-separated list of file paths')
            }
            if (raw.includes('\0')) {
                throw new Error('--files paths must be without NUL bytes')
            }
            const parts = raw.split(',').map((file) => file.trim())
            if (parts.length === 0 || parts.some((file) => file.length === 0)) {
                throw new Error('--files must be a non-empty comma-separated list without empty entries')
            }
            if (parts.some((file) => file.startsWith('-'))) {
                throw new Error('--files entries must not start with a flag prefix')
            }
            files = parts.map(file => path.relative(repoRoot, path.resolve(repoRoot, file.replaceAll('\\', '/'))).split(path.sep).join('/'))
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { help: false, files }
}

function git(args, required = true) {
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' })
    if (required && (result.error || result.status !== 0)) {
        const detail = result.error?.message || result.stderr || result.signal || String(result.status)
        throw new Error(`git ${args.join(' ')} failed:\n${detail}`)
    }
    return !result.error && result.status === 0 ? result.stdout.trim() : null
}

export function resolveBase(env = process.env) {
    if (!isPlainRecord(env)) {
        throw new TypeError('resolveBase requires an environment object')
    }
    const raw = env === process.env ? env.SHADER_PARITY_BASE : ownProp(env, 'SHADER_PARITY_BASE')
    const requested = typeof raw === 'string' ? raw.trim() : ''
    if (requested && !/^0+$/.test(requested)) {
        if (requested.startsWith('-') || requested.includes('\0') || /\s/.test(requested)) {
            throw new Error(`SHADER_PARITY_BASE commit is unavailable: ${requested}`)
        }
        if (git(['cat-file', '-e', `${requested}^{commit}`], false) === null) {
            throw new Error(`SHADER_PARITY_BASE commit is unavailable: ${requested}`)
        }
        return requested
    }
    const isCi = env === process.env ? Boolean(env.CI) : Boolean(ownProp(env, 'CI'))
    return isCi ? git(['rev-parse', 'HEAD^'], false) : null
}

function changedFiles(explicitFiles = null) {
    if (explicitFiles) return explicitFiles

    const base = resolveBase()
    const tracked = base
        ? git(['diff', '--name-only', base, 'HEAD', '--']).split('\n').filter(Boolean)
        : process.env.CI
            ? git(['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', 'HEAD']).split('\n').filter(Boolean)
            : git(['diff', '--name-only', 'HEAD']).split('\n').filter(Boolean)
    const untracked = git(['ls-files', '--others', '--exclude-standard'])
        .split('\n').filter(Boolean)
    return [...new Set([...tracked, ...untracked])]
}

export function isRegularFile(targetPath) {
    if (typeof targetPath !== 'string' || !targetPath || targetPath.includes('\0')) return false
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

export async function main(argv = process.argv.slice(2)) {
    let parsed
    try {
        parsed = parseVerifierArgs(argv)
    } catch (error) {
        console.error(typeof error?.message === 'string' && error.message ? error.message : formatDiagnostic(error))
        console.error(USAGE)
        process.exitCode = 2
        return 2
    }
    if (parsed.help) {
        console.log(USAGE)
        return 0
    }

    const verifyAll = /^(1|true)$/i.test(process.env.SHADER_PARITY_ALL || '')
    const files = verifyAll ? [] : changedFiles(parsed.files)
    const fullCatalog = verifyAll || files.includes('hub.json')
    const effectIds = fullCatalog
        ? registeredParityEffectIds(repoRoot)
        : affectedParityEffectIds(repoRoot, files)
    if (fullCatalog) {
        const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'shaders/effects/manifest.json'), 'utf8'))
        const expected = Object.keys(manifest).sort()
        if (!expected.length || expected.length !== effectIds.length || expected.some((id, i) => id !== effectIds[i])) {
            throw new Error('Full parity verification requires the complete prepared Hub catalog and every parity case')
        }
    }
    if (effectIds.length === 0) {
        console.log('No changed dual-language shader sources require parity evidence')
        return 0
    }

    let failed = false
    for (const effectId of effectIds) {
        const dir = effectDirectory(repoRoot, effectId)
        if (!fs.existsSync(dir)) {
            console.log(`${effectId}: effect deleted; no parity evidence required`)
            continue
        }

        const casePath = path.join(dir, 'parity-case.json')
        const attestationPath = path.join(dir, 'parity-attestation.json')
        const missing = [casePath, attestationPath].filter((file) => !isRegularFile(file))
        if (missing.length > 0) {
            failed = true
            console.error(`${effectId}: missing ${missing.map((file) => path.basename(file)).join(' and ')}`)
            continue
        }

        try {
            const parityCase = JSON.parse(fs.readFileSync(casePath, 'utf8'))
            const attestation = JSON.parse(fs.readFileSync(attestationPath, 'utf8'))
            if (!isPlainRecord(parityCase)) throw new Error('parity-case.json must be a JSON object')
            if (!isPlainRecord(attestation)) throw new Error('parity-attestation.json must be a JSON object')
            const caseErrors = validateParityCase(parityCase, effectId)
            if (caseErrors.length > 0) throw new Error(caseErrors.join('; '))
            const sourceHash = computeParitySourceHash(repoRoot, parityCase)
            const nearPolicy = readNearParityPolicy(repoRoot, effectId, parityCase)
            const errors = validateRecordedParityAttestation(attestation, {
                effectId,
                sourceHash,
                caseHash: computeFileHash(casePath),
                resolution: ownProp(parityCase, 'resolution'),
                epsilon: ownProp(parityCase, 'epsilon'),
                requireColorVariation: ownProp(parityCase, 'requireColorVariation') === true,
                timeline: ownProp(parityCase, 'timeline'),
                control: ownProp(parityCase, 'control'),
                parityCase,
            }, nearPolicy)
            const definitionUrl = pathToFileURL(path.join(dir, 'definition.js'))
            definitionUrl.searchParams.set('paritySource', sourceHash)
            const definition = (await import(definitionUrl.href)).default
            errors.push(...validateWgslTextureBindings(repoRoot, effectId, definition))
            if (errors.length > 0) {
                failed = true
                console.error(`${effectId}: ${errors.join('; ')}`)
            } else {
                console.log(`${effectId}: ${ownProp(attestation, 'near') ? 'NEAR evidence is current (reviewed channel exception, not exact parity)' : 'parity evidence is current'}`)
            }
        } catch (error) {
            failed = true
            console.error(`${effectId}: ${typeof error?.message === 'string' && error.message ? error.message : formatDiagnostic(error)}`)
        }
    }

    if (failed) {
        process.exitCode = 1
        return 1
    }
    return 0
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    await main(process.argv.slice(2))
}
