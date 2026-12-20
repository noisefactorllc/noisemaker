#!/usr/bin/env node
/**
 * Discrete-parameter integer check for the Portable effect catalog.
 *
 * Verifies that every approved discrete parameter is declared as `type: "int"`
 * (never `float`) and that every `type: "int"` global across the catalog has
 * finite integer `default`, `min`, `max`, and positive integer `step` strictly
 * inside the exact f32 integer range (`|x| < 2^24`).
 *
 *   node scripts/check-w25-discrete-ints.mjs
 *   node scripts/check-w25-discrete-ints.mjs --fixture <path>
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readPortableCatalog } from './lib/portable-catalog.mjs'
import { REPO_ROOT } from './lib/w25-waves.mjs'
import { DISCRETE_INT_LIMIT, isValidDiscreteIntBound } from '../shaders/src/lang/discrete-int.js'

export const APPROVED_DISCRETE_INT_PARAMS = Object.freeze([
    Object.freeze({ effectId: 'filter/bloom', param: 'radius' }),
    Object.freeze({ effectId: 'filter/blur', param: 'radiusX' }),
    Object.freeze({ effectId: 'filter/blur', param: 'radiusY' }),
    Object.freeze({ effectId: 'filter/historicPalette', param: 'offset' }),
    Object.freeze({ effectId: 'filter/lighting', param: 'shininess' }),
    Object.freeze({ effectId: 'filter/palette', param: 'offset' }),
    Object.freeze({ effectId: 'filter/pixelSort', param: 'angled' }),
    Object.freeze({ effectId: 'filter/seamless', param: 'repeat' }),
    Object.freeze({ effectId: 'filter/tetraColorArray', param: 'repeat' }),
    Object.freeze({ effectId: 'filter/tetraCosine', param: 'repeat' }),
    Object.freeze({ effectId: 'filter/text', param: 'rotation' }),
    Object.freeze({ effectId: 'filter/tile', param: 'angle' }),
    Object.freeze({ effectId: 'filter/tile', param: 'repeat' }),
    Object.freeze({ effectId: 'filter/wormhole', param: 'rotation' }),
    Object.freeze({ effectId: 'filter3d/flow3d', param: 'density' }),
    Object.freeze({ effectId: 'filter3d/flow3d', param: 'inputIntensity' }),
    Object.freeze({ effectId: 'filter3d/flow3d', param: 'intensity' }),
    Object.freeze({ effectId: 'filter3d/flow3d', param: 'lifetime' }),
    Object.freeze({ effectId: 'filter3d/palette3d', param: 'offset' }),
    Object.freeze({ effectId: 'points/dla', param: 'inputWeight' }),
    Object.freeze({ effectId: 'points/dla', param: 'stride' }),
    Object.freeze({ effectId: 'points/flock', param: 'perceptionRadius' }),
    Object.freeze({ effectId: 'points/flock', param: 'separationRadius' }),
    Object.freeze({ effectId: 'points/flock', param: 'wallMargin' }),
    Object.freeze({ effectId: 'points/flow', param: 'inputWeight' }),
    Object.freeze({ effectId: 'points/flow', param: 'stride' }),
    Object.freeze({ effectId: 'points/heightGrid', param: 'gridScale' }),
    Object.freeze({ effectId: 'points/hydraulic', param: 'inputWeight' }),
    Object.freeze({ effectId: 'points/hydraulic', param: 'stride' }),
    Object.freeze({ effectId: 'points/lenia', param: 'searchRadius' }),
    Object.freeze({ effectId: 'points/life', param: 'matrixSeed' }),
    Object.freeze({ effectId: 'points/physarum', param: 'inputWeight' }),
    Object.freeze({ effectId: 'render/meshRender', param: 'shininess' }),
    Object.freeze({ effectId: 'render/renderLit3d', param: 'shininess' }),
    Object.freeze({ effectId: 'synth/modPattern', param: 'repeat1' }),
    Object.freeze({ effectId: 'synth/modPattern', param: 'repeat2' }),
    Object.freeze({ effectId: 'synth/modPattern', param: 'repeat3' }),
    Object.freeze({ effectId: 'synth/osc2d', param: 'rotation' }),
])

/**
 * Audit a single effect's globals for discrete-int metadata compliance.
 *
 * @param {string} effectId
 * @param {object} definition
 * @param {{ requiredIntParams?: string[] }} [options]
 * @returns {{ effectId: string, intParams: string[], violations: Array<{ effectId: string, param: string, reason: string }> }}
 */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function formatValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
    if (typeof value === 'bigint') return `${value}n`
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable]'
        }
    }
}

export function auditEffectDiscreteInts(effectId, definition, options = {}) {
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('auditEffectDiscreteInts requires a non-empty effectId string without NUL bytes')
    }
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('auditEffectDiscreteInts options must be a plain object')
    }
    const requiredIntParams = ownOrDefault(options, 'requiredIntParams', [])
    if (!Array.isArray(requiredIntParams)) {
        throw new TypeError('auditEffectDiscreteInts requiredIntParams must be an array')
    }
    for (let i = 0; i < requiredIntParams.length; i++) {
        if (
            !Object.hasOwn(requiredIntParams, i) ||
            typeof requiredIntParams[i] !== 'string' ||
            !requiredIntParams[i].trim() ||
            requiredIntParams[i].includes('\0')
        ) {
            throw new TypeError('auditEffectDiscreteInts requiredIntParams entries must be non-empty strings without NUL bytes')
        }
    }
    const rawGlobals = ownProp(definition, 'globals')
    const globals = isRecord(rawGlobals) ? rawGlobals : {}
    const required = requiredIntParams
    const intParams = []
    const violations = []

    for (const requiredParam of required) {
        const spec = Object.hasOwn(globals, requiredParam) ? globals[requiredParam] : undefined
        const specType = ownProp(spec, 'type')
        if (!isRecord(spec)) {
            violations.push({
                effectId,
                param: requiredParam,
                reason: `approved discrete parameter '${requiredParam}' is missing from globals`,
            })
        } else if (specType !== 'int') {
            violations.push({
                effectId,
                param: requiredParam,
                reason: `approved discrete parameter '${requiredParam}' has type '${formatValue(specType)}' instead of 'int'`,
            })
        }
    }

    for (const [param, spec] of Object.entries(globals)) {
        if (!isRecord(spec) || ownProp(spec, 'type') !== 'int') continue
        intParams.push(param)
        const specDefault = ownProp(spec, 'default')
        const hasValidDefault = specDefault !== undefined && isValidDiscreteIntBound(specDefault)
        if (specDefault !== undefined && !hasValidDefault) {
            violations.push({
                effectId,
                param,
                reason: `int parameter '${param}' default ${formatValue(specDefault)} is not an exact integer with |x| < ${DISCRETE_INT_LIMIT}`,
            })
        }
        const specMin = ownProp(spec, 'min')
        const specMax = ownProp(spec, 'max')
        const hasValidMin = specMin !== undefined && isValidDiscreteIntBound(specMin)
        const hasValidMax = specMax !== undefined && isValidDiscreteIntBound(specMax)
        if (specMin !== undefined && !hasValidMin) {
            violations.push({
                effectId,
                param,
                reason: `int parameter '${param}' min ${formatValue(specMin)} is not an exact integer with |x| < ${DISCRETE_INT_LIMIT}`,
            })
        }
        if (specMax !== undefined && !hasValidMax) {
            violations.push({
                effectId,
                param,
                reason: `int parameter '${param}' max ${formatValue(specMax)} is not an exact integer with |x| < ${DISCRETE_INT_LIMIT}`,
            })
        }
        if (hasValidMin && hasValidMax && specMin > specMax) {
            violations.push({
                effectId,
                param,
                reason: `int parameter '${param}' min ${specMin} exceeds max ${specMax}`,
            })
        }
        if (hasValidDefault && hasValidMin && specDefault < specMin) {
            violations.push({
                effectId,
                param,
                reason: `int parameter '${param}' default ${specDefault} is below min ${specMin}`,
            })
        }
        if (hasValidDefault && hasValidMax && specDefault > specMax) {
            violations.push({
                effectId,
                param,
                reason: `int parameter '${param}' default ${specDefault} exceeds max ${specMax}`,
            })
        }
        const specStep = ownProp(spec, 'step')
        if (specStep !== undefined && (!isValidDiscreteIntBound(specStep) || specStep <= 0)) {
            violations.push({
                effectId,
                param,
                reason: `int parameter '${param}' step ${formatValue(specStep)} is not a positive integer with x < ${DISCRETE_INT_LIMIT}`,
            })
        }
    }

    return { effectId, intParams, violations }
}

/**
 * Check all effects in the Portable catalog against the discrete-int rules.
 *
 * @param {string} [repoRoot]
 * @param {{ approvedParams?: ReadonlyArray<{ effectId: string, param: string }> }} [options]
 */
export async function checkW25DiscreteInts(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('checkW25DiscreteInts requires a non-empty repoRoot path without NUL bytes')
    }
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('checkW25DiscreteInts options must be a plain object')
    }
    const approvedParams = ownOrDefault(options, 'approvedParams', APPROVED_DISCRETE_INT_PARAMS)
    if (!Array.isArray(approvedParams)) {
        throw new TypeError('checkW25DiscreteInts approvedParams must be an array')
    }
    for (let i = 0; i < approvedParams.length; i++) {
        const entry = Object.hasOwn(approvedParams, i) ? approvedParams[i] : undefined
        const entryEffectId = ownProp(entry, 'effectId')
        const entryParam = ownProp(entry, 'param')
        if (
            !isRecord(entry)
            || typeof entryEffectId !== 'string'
            || !entryEffectId.trim()
            || entryEffectId.includes('\0')
            || typeof entryParam !== 'string'
            || !entryParam.trim()
            || entryParam.includes('\0')
        ) {
            throw new TypeError('checkW25DiscreteInts approvedParams entries must be objects with non-empty string effectId and param without NUL bytes')
        }
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkW25DiscreteInts requires an existing repoRoot directory: ${repoRoot}`)
    }
    const catalog = await readPortableCatalog({ effectsRoot: path.join(repoRoot, 'shaders/effects') })
    const requiredByEffect = new Map()
    for (const entry of approvedParams) {
        if (!requiredByEffect.has(entry.effectId)) requiredByEffect.set(entry.effectId, [])
        requiredByEffect.get(entry.effectId).push(entry.param)
    }

    const violations = []
    let intParamCount = 0
    const seenEffects = new Set()

    for (const effect of catalog) {
        seenEffects.add(effect.effectId)
        const audit = auditEffectDiscreteInts(effect.effectId, effect.definition, {
            requiredIntParams: requiredByEffect.get(effect.effectId) || [],
        })
        intParamCount += audit.intParams.length
        violations.push(...audit.violations)
    }

    for (const entry of approvedParams) {
        if (!seenEffects.has(entry.effectId)) {
            violations.push({
                effectId: entry.effectId,
                param: entry.param,
                reason: `approved discrete-int effect '${entry.effectId}' was not found in the catalog`,
            })
        }
    }

    return {
        ok: violations.length === 0,
        effectCount: catalog.length,
        intParamCount,
        approvedCount: approvedParams.length,
        violations,
    }
}

export function parseDiscreteIntArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseDiscreteIntArgs requires an argument array')
    }
    const args = { fixture: null }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('parseDiscreteIntArgs entries must be strings')
        }
        if (argv[i] === '--fixture') {
            if (args.fixture !== null) {
                throw new Error('--fixture may only be passed once')
            }
            const hasValue = Object.hasOwn(argv, i + 1)
            if (hasValue && typeof argv[i + 1] !== 'string') {
                throw new TypeError('parseDiscreteIntArgs entries must be strings')
            }
            const value = hasValue ? argv[i + 1] : undefined
            if (value === undefined || !value.trim() || value.startsWith('-')) {
                throw new Error('--fixture requires a path')
            }
            if (value.includes('\0')) {
                throw new Error('--fixture path must be without NUL bytes')
            }
            args.fixture = value
            i++
        } else {
            throw new Error(`Unknown argument: ${argv[i]}`)
        }
    }
    return args
}

async function main() {
    const args = parseDiscreteIntArgs(process.argv.slice(2))
    if (args.fixture) {
        const fixturePath = path.resolve(args.fixture)
        if (!isRegularFile(fixturePath)) {
            console.error(`FAIL: ${fixturePath} must be a regular file`)
            process.exit(1)
        }
        const def = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
        if (!isRecord(def)) {
            console.error(`FAIL: ${fixturePath} must contain a JSON object`)
            process.exit(1)
        }
        const defNs = ownProp(def, 'namespace')
        const defFunc = ownProp(def, 'func')
        const effectId = typeof defNs === 'string' && defNs && typeof defFunc === 'string' && defFunc
            ? `${defNs}/${defFunc}`
            : path.basename(fixturePath)
        const requiredIntParams = APPROVED_DISCRETE_INT_PARAMS
            .filter((entry) => entry.effectId === effectId)
            .map((entry) => entry.param)
        const audit = auditEffectDiscreteInts(effectId, def, { requiredIntParams })
        if (audit.violations.length > 0) {
            for (const v of audit.violations) {
                console.error(`FAIL ${v.effectId}.${v.param}: ${v.reason}`)
            }
            process.exit(1)
        }
        console.log(`PASS: fixture ${effectId} (${audit.intParams.length} int parameters)`)
        return
    }

    const result = await checkW25DiscreteInts(REPO_ROOT)
    if (!result.ok) {
        for (const v of result.violations) {
            console.error(`FAIL ${v.effectId}.${v.param}: ${v.reason}`)
        }
        process.exit(1)
    }
    console.log(
        `PASS: checked ${result.intParamCount} int parameters across ${result.effectCount} effects (${result.approvedCount} approved discrete parameters verified)`
    )
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(argv1))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    main().catch((err) => {
        console.error(err?.stack || err)
        process.exit(1)
    })
}
