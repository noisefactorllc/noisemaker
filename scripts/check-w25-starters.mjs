#!/usr/bin/env node
/**
 * Inline starters and per-instance state check for the Portable effect catalog.
 *
 * Verifies that every starter in `scopeSets.starters` passes DSL validation and
 * expansion both at the start of a chain and inline after an upstream effect,
 * and that two instances of any stateful starter in one chain keep separate
 * state textures and size parameters.
 *
 *   node scripts/check-w25-starters.mjs                  checks catalog against expectedFailures.starters
 *   node scripts/check-w25-starters.mjs --write-expected writes failing IDs into expectedFailures.starters
 *   node scripts/check-w25-starters.mjs --skip-git-check skips full-history git ratchet check
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { readPortableCatalog } from './lib/portable-catalog.mjs'
import {
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    readW25Waves,
    validateW25Ratchet,
} from './lib/w25-waves.mjs'
import { CanvasRenderer, compile, isStarterEffect, registerStarterOps } from '../shaders/src/index.js'
import { mergeIntoEnums } from '../shaders/src/lang/enums.js'
import { expand } from '../shaders/src/runtime/expander.js'

const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function is3dStarter(def) {
    return Boolean(def?.outputTex3d || def?.outputGeo || def?.textures3d)
}

export function isStatefulStarter(def) {
    if (!def || typeof def !== 'object' || Array.isArray(def)) return false
    if (def.textures && typeof def.textures === 'object' && !Array.isArray(def.textures) && Object.keys(def.textures).length > 0) return true
    if (def.textures3d && typeof def.textures3d === 'object' && !Array.isArray(def.textures3d) && Object.keys(def.textures3d).length > 0) return true
    const rawPasses = def.passes
    const passes = Array.isArray(rawPasses)
        ? rawPasses
        : (rawPasses && typeof rawPasses === 'object' ? Object.values(rawPasses) : [])
    for (const pass of passes) {
        if (!pass || typeof pass !== 'object' || Array.isArray(pass)) continue
        if (!pass.outputs || typeof pass.outputs !== 'object' || Array.isArray(pass.outputs)) continue
        for (const v of Object.values(pass.outputs)) {
            if (typeof v === 'string' && v.startsWith('global_')) return true
        }
    }
    return false
}

async function registerCatalogForCheck(repoRoot) {
    const catalog = await readPortableCatalog({ root: repoRoot })
    const renderer = new CanvasRenderer()
    const starterOps = []
    const byId = new Map()

    for (const entry of catalog) {
        const modPath = path.join(repoRoot, 'shaders/effects', entry.effectId, 'definition.js')
        if (!fs.existsSync(modPath)) continue
        const { default: exported } = await import(pathToFileURL(modPath).href)
        const instance = typeof exported === 'function' ? new exported() : exported
        const [namespace] = entry.effectId.split('/')
        const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (isStarterEffect({ instance })) {
            starterOps.push(`${namespace}.${instance.func}`)
            if (namespace === 'synth' || namespace === 'synth3d') starterOps.push(instance.func)
        }
        byId.set(entry.effectId, { ...entry, instance, namespace, func: instance.func })
    }
    registerStarterOps(starterOps)
    return { catalog, byId, renderer }
}

function compileAndExpand(dsl) {
    const compiled = compile(dsl)
    const compileErrors = (compiled.diagnostics || []).filter(d => d.severity === 'error')
    if (compileErrors.length > 0) {
        return { ok: false, errors: compileErrors.map(d => `${d.code}: ${d.message}`) }
    }
    const graph = expand(compiled)
    if (graph.errors.length > 0) {
        return { ok: false, errors: graph.errors.map(e => e.message || String(e)) }
    }
    return { ok: true, compiled, graph }
}

/**
 * Audit all starters in `scopeSets.starters` for start-of-chain, inline, and
 * repeated stateful isolation contracts.
 */
export async function checkCatalogStarters(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('checkCatalogStarters requires a non-empty repoRoot path without NUL bytes')
    }
    const waves = readW25Waves(repoRoot)
    const starterIds = [...(waves.scopeSets?.starters || [])].sort(compareIds)
    const { byId } = await registerCatalogForCheck(repoRoot)

    const failuresByEffect = {}
    const checkedEffects = []

    for (const id of starterIds) {
        const entry = byId.get(id)
        if (!entry) {
            failuresByEffect[id] = [`starter '${id}' missing from catalog`]
            continue
        }
        checkedEffects.push(id)
        const problems = []
        const { namespace, func, instance } = entry
        const is3d = is3dStarter(instance)
        const searchNs = [...new Set([namespace, 'synth', 'synth3d'])].join(', ')
        const call = namespace === 'render' ? `${func}()` : `from(${namespace}, ${func}())`
        const sink = is3d ? '.write3d(vol0, geo0)' : '.write(o0)'
        const renderLine = is3d ? 'read(o0).write(o0)\nrender(o0)' : 'render(o0)'

        // 1. Chain-start validation & expansion
        const startDsl = `search ${searchNs}\n${call}${sink}\n${renderLine}`
        const startRes = compileAndExpand(startDsl)
        if (!startRes.ok) {
            problems.push(`chain-start failed: ${startRes.errors.join('; ')}`)
        }

        // 2. Inline validation & expansion after an upstream starter
        const upstream = is3d ? 'from(synth3d, noise3d())' : 'from(synth, solid())'
        const inlineDsl = `search ${searchNs}\n${upstream}.${call}${sink}\n${renderLine}`
        const inlineRes = compileAndExpand(inlineDsl)
        if (!inlineRes.ok) {
            problems.push(`inline failed: ${inlineRes.errors.join('; ')}`)
        }

        // 3. Two instances of a stateful starter in one chain must isolate state & sizes
        if (isStatefulStarter(instance)) {
            const callA = namespace === 'render' ? `${func}(_id: "first")` : `from(${namespace}, ${func}(_id: "first"))`
            const callB = namespace === 'render' ? `${func}(_id: "second")` : `from(${namespace}, ${func}(_id: "second"))`
            const dupDsl = `search ${searchNs}\n${callA}.${callB}${sink}\n${renderLine}`
            const dupRes = compileAndExpand(dupDsl)
            if (!dupRes.ok) {
                problems.push(`repeated stateful inline failed: ${dupRes.errors.join('; ')}`)
            } else {
                const stateA = dupRes.graph.elementKeys.first?.state || {}
                const stateB = dupRes.graph.elementKeys.second?.state || {}
                const valuesA = new Set(Object.values(stateA))
                for (const [k, v] of Object.entries(stateB)) {
                    if (valuesA.has(v)) {
                        problems.push(`repeated stateful starter shares '${k}' (${v}) across two instances`)
                    }
                }
            }
        }

        if (problems.length > 0) {
            failuresByEffect[id] = problems
        }
    }

    const failingEffects = Object.keys(failuresByEffect).sort(compareIds)
    return {
        checkedEffects,
        failingEffects,
        failuresByEffect,
    }
}

export function parseStarterArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseStarterArgs requires an argument array')
    }
    const args = { writeExpected: false, skipGitCheck: false }
    for (const arg of argv) {
        if (typeof arg !== 'string') {
            throw new TypeError('parseStarterArgs entries must be strings')
        }
        if (arg === '--write-expected') {
            if (args.writeExpected) {
                throw new Error('Duplicate argument: --write-expected')
            }
            args.writeExpected = true
        } else if (arg === '--skip-git-check') {
            if (args.skipGitCheck) {
                throw new Error('Duplicate argument: --skip-git-check')
            }
            args.skipGitCheck = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return args
}

async function main() {
    const args = parseStarterArgs(process.argv.slice(2))
    const report = await checkCatalogStarters(REPO_ROOT)

    if (args.writeExpected) {
        const wavePath = path.join(REPO_ROOT, W25_WAVES_RELATIVE)
        const waveFile = readW25Waves(REPO_ROOT)
        waveFile.expectedFailures = waveFile.expectedFailures || {}
        waveFile.expectedFailures.starters = report.failingEffects
        fs.writeFileSync(wavePath, JSON.stringify(waveFile, null, 2) + '\n')
        console.log(`Wrote expectedFailures.starters (${report.failingEffects.length} IDs) to ${W25_WAVES_RELATIVE}`)
        return
    }

    const problems = await validateW25Ratchet(REPO_ROOT, {
        skipGitCheck: args.skipGitCheck,
        checkFailures: { starters: report.failingEffects },
    })

    if (problems.length > 0) {
        for (const p of problems) console.error(`FAIL: ${p}`)
        process.exit(1)
    }

    console.log(
        `PASS: checked ${report.checkedEffects.length} starters (${report.failingEffects.length} in expectedFailures.starters)`
    )
}

function isDirectEntry() {
    if (!process.argv[1]) return false
    try {
        return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]))
    } catch {
        return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    main().catch(err => {
        console.error(err?.stack || err)
        process.exit(1)
    })
}
