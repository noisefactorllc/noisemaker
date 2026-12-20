#!/usr/bin/env node
/**
 * Dropdown display-order check for the Portable effect catalog.
 *
 * Verifies that every dropdown parameter with more than 8 selectable choices
 * (inline `choices` or standard `enum`) carries a valid `displayOrder` array
 * whose presentation order is alphabetically sorted (after any leading `none`,
 * `manual`, or `input` sentinel), grouped with non-empty `:`-suffixed section
 * headers, or an approved semantic-order exception — while keeping choice
 * names, stored numeric values, and choice key insertion order unchanged.
 *
 *   node scripts/check-w25-dropdowns.mjs                 checks catalog against expectedFailures.dropdowns
 *   node scripts/check-w25-dropdowns.mjs --write-expected writes failing IDs into expectedFailures.dropdowns
 *   node scripts/check-w25-dropdowns.mjs --fixture <path> checks a single definition.json fixture
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { readPortableCatalog } from './lib/portable-catalog.mjs'
import {
    BASELINE_RELATIVE,
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    readW25Waves,
    validateW25Ratchet,
} from './lib/w25-waves.mjs'
import { stdEnums } from '../shaders/src/lang/std_enums.js'

export const LONG_DROPDOWN_THRESHOLD = 8
export const LEADING_SENTINELS = Object.freeze(new Set(['none', 'manual', 'input']))

// Approved dropdowns whose natural semantic order is preserved rather than
// sorted alphabetically.
export const APPROVED_DROPDOWN_EXCEPTIONS = Object.freeze(new Set([
    'synth/noise.type',
    'synth/media.position',
    'synth/media.flip',
    'filter/flipMirror.mode',
]))

const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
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

function formatChoiceName(value) {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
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

function formatLabelPart(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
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

function ownElements(arr) {
    const out = new Array(arr.length)
    for (let i = 0; i < arr.length; i += 1) {
        out[i] = Object.hasOwn(arr, i) ? arr[i] : undefined
    }
    return out
}

export function compareChoiceName(a, b) {
    const sa = formatChoiceName(a)
    const sb = formatChoiceName(b)
    const la = sa.toLowerCase()
    const lb = sb.toLowerCase()
    if (la < lb) return -1
    if (la > lb) return 1
    return sa < sb ? -1 : sa > sb ? 1 : 0
}

export function sortChoiceNames(selectableKeys) {
    if (!Array.isArray(selectableKeys) || selectableKeys.length === 0) return []
    const items = ownElements(selectableKeys)
    const hasLeading = LEADING_SENTINELS.has(items[0])
    const head = hasLeading ? [items[0]] : []
    const tail = hasLeading ? items.slice(1) : items
    tail.sort(compareChoiceName)
    return [...head, ...tail]
}

export function isAlphabeticalOrder(selectableKeys) {
    if (!Array.isArray(selectableKeys) || selectableKeys.length <= 1) return true
    const items = ownElements(selectableKeys)
    const start = LEADING_SENTINELS.has(items[0]) ? 1 : 0
    for (let i = start + 1; i < items.length; i += 1) {
        if (compareChoiceName(items[i - 1], items[i]) > 0) {
            return false
        }
    }
    return true
}

export function firstOutOfOrderPair(selectableKeys) {
    if (!Array.isArray(selectableKeys) || selectableKeys.length <= 1) return null
    const items = ownElements(selectableKeys)
    const start = LEADING_SENTINELS.has(items[0]) ? 1 : 0
    for (let i = start + 1; i < items.length; i += 1) {
        if (compareChoiceName(items[i - 1], items[i]) > 0) {
            return [items[i - 1], items[i]]
        }
    }
    return null
}

function resolveStdEnumTable(enumPath) {
    if (typeof enumPath !== 'string' || !enumPath) return null
    let node = stdEnums
    for (const part of enumPath.split('.')) {
        if (node && typeof node === 'object' && Object.prototype.hasOwnProperty.call(node, part)) {
            node = node[part]
        } else {
            return null
        }
    }
    if (isRecord(node) && !Object.hasOwn(node, 'value')) {
        return node
    }
    return null
}

export function resolveDropdownChoices(spec) {
    if (!isRecord(spec)) return null
    const rawChoices = ownProp(spec, 'choices')
    if (isRecord(rawChoices)) {
        const selectableKeys = []
        const headers = []
        const valueMap = {}
        for (const [key, value] of Object.entries(rawChoices)) {
            if (value === null) {
                headers.push(key)
            } else {
                selectableKeys.push(key)
                Object.defineProperty(valueMap, key, { value, enumerable: true, configurable: true, writable: true })
            }
        }
        return {
            source: 'choices',
            selectableKeys,
            headers,
            rawKeys: Object.keys(rawChoices),
            valueMap,
        }
    }
    const rawEnum = ownProp(spec, 'enum')
    if (typeof rawEnum === 'string' && rawEnum) {
        const table = resolveStdEnumTable(rawEnum)
        if (!table) return null
        const selectableKeys = Object.keys(table)
        const valueMap = {}
        for (const key of selectableKeys) {
            Object.defineProperty(valueMap, key, { value: ownProp(table[key], 'value'), enumerable: true, configurable: true, writable: true })
        }
        return {
            source: 'enum',
            enumName: rawEnum,
            selectableKeys,
            headers: [],
            rawKeys: selectableKeys,
            valueMap,
        }
    }
    return null
}

/**
 * Evaluate a single global parameter specification against the long-dropdown
 * display-order contract.
 */
export function checkDropdownSpec(effectId, paramName, spec, options = {}) {
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('checkDropdownSpec options must be a plain object')
    }
    const baselineSpec = ownOrDefault(options, 'baselineSpec', null)
    if (baselineSpec !== null && baselineSpec !== undefined && !isRecord(baselineSpec)) {
        throw new TypeError('checkDropdownSpec baselineSpec must be a plain object')
    }
    const resolved = resolveDropdownChoices(spec)
    if (!resolved || resolved.selectableKeys.length <= LONG_DROPDOWN_THRESHOLD) {
        return { checked: false, problems: [] }
    }

    const label = `${formatLabelPart(effectId)}.${formatLabelPart(paramName)}`
    const problems = []

    if (baselineSpec) {
        const baselineResolved = resolveDropdownChoices(baselineSpec)
        if (baselineResolved) {
            if (!isDeepStrictEqual(resolved.valueMap, baselineResolved.valueMap)) {
                problems.push(`${label}: choice name-to-value map changed relative to baseline`)
            }
            if (!isDeepStrictEqual(resolved.rawKeys, baselineResolved.rawKeys)) {
                problems.push(`${label}: choice key insertion order changed relative to baseline`)
            }
        }
    }

    const order = ownProp(spec, 'displayOrder')
    if (!Array.isArray(order) || order.length === 0) {
        problems.push(`${label}: missing displayOrder for ${resolved.selectableKeys.length}-choice dropdown`)
        return { checked: true, problems, resolved }
    }

    const selectableSet = new Set(resolved.selectableKeys)
    const seenChoices = new Set()
    const seenHeaders = new Set()
    const orderedChoices = []
    let openHeader = null
    let itemsUnderHeader = 0

    for (let i = 0; i < order.length; i++) {
        const entry = Object.hasOwn(order, i) ? order[i] : undefined
        if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0')) {
            problems.push(`${label}: displayOrder entries must be non-empty strings without NUL bytes`)
            continue
        }
        if (entry.endsWith(':')) {
            if (entry.slice(0, -1).trim().length === 0) {
                problems.push(`${label}: displayOrder header '${entry}' must have a non-empty label`)
                continue
            }
            if (seenHeaders.has(entry)) {
                problems.push(`${label}: displayOrder contains duplicate header '${entry}'`)
                continue
            }
            if (openHeader !== null && itemsUnderHeader === 0) {
                problems.push(`${label}: displayOrder section '${openHeader}' has no choices`)
            }
            seenHeaders.add(entry)
            openHeader = entry
            itemsUnderHeader = 0
            continue
        }
        if (!selectableSet.has(entry)) {
            problems.push(`${label}: displayOrder references unknown choice '${entry}'`)
            continue
        }
        if (seenChoices.has(entry)) {
            problems.push(`${label}: displayOrder contains duplicate choice '${entry}'`)
            continue
        }
        seenChoices.add(entry)
        orderedChoices.push(entry)
        if (openHeader !== null) itemsUnderHeader += 1
    }

    if (openHeader !== null && itemsUnderHeader === 0) {
        problems.push(`${label}: displayOrder section '${openHeader}' has no choices`)
    }

    for (const choiceName of resolved.selectableKeys) {
        if (!seenChoices.has(choiceName)) {
            problems.push(`${label}: displayOrder is missing choice '${choiceName}'`)
        }
    }

    if (problems.length > 0) {
        return { checked: true, problems, resolved }
    }

    if (APPROVED_DROPDOWN_EXCEPTIONS.has(label)) {
        if (!isDeepStrictEqual(order, resolved.rawKeys)) {
            problems.push(`${label}: approved semantic-order exception displayOrder must match choices key order`)
        }
        return { checked: true, problems, resolved }
    }

    if (resolved.headers.length > 0) {
        // Grouped dropdown: displayOrder must match the declared group and choice order.
        if (!isDeepStrictEqual(order, resolved.rawKeys)) {
            problems.push(`${label}: grouped displayOrder must preserve declared section headers and choice order`)
        }
        return { checked: true, problems, resolved }
    }

    if (seenHeaders.size > 0) {
        problems.push(`${label}: displayOrder declares section headers not present in choices`)
        return { checked: true, problems, resolved }
    }

    const pair = firstOutOfOrderPair(orderedChoices)
    if (pair) {
        problems.push(`${label}: displayOrder is not sorted alphabetically ('${pair[0]}' precedes '${pair[1]}')`)
    }

    return { checked: true, problems, resolved }
}

/**
 * Evaluate a single definition object (e.g. a mutation fixture).
 */
export function checkDefinitionDropdowns(effectId, definition, options = {}) {
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('checkDefinitionDropdowns options must be a plain object')
    }
    const baselineDefinition = ownOrDefault(options, 'baselineDefinition', null)
    if (baselineDefinition !== null && baselineDefinition !== undefined && !isRecord(baselineDefinition)) {
        throw new TypeError('checkDefinitionDropdowns baselineDefinition must be a plain object')
    }
    const rawGlobals = ownProp(definition, 'globals')
    const globals = isRecord(rawGlobals) ? rawGlobals : {}
    const rawBaselineGlobals = ownProp(baselineDefinition, 'globals')
    const baselineGlobals = isRecord(rawBaselineGlobals) ? rawBaselineGlobals : {}
    let checkedParams = 0
    const problems = []

    for (const paramName of Object.keys(globals).sort(compareIds)) {
        const result = checkDropdownSpec(effectId, paramName, globals[paramName], {
            baselineSpec: Object.hasOwn(baselineGlobals, paramName) ? baselineGlobals[paramName] : null,
        })
        if (result.checked) checkedParams += 1
        problems.push(...result.problems)
    }

    return { effectId, checkedParams, problems }
}

/**
 * Check every long dropdown across the catalog against the display-order
 * policy and the recorded baseline's choice-value maps and key order.
 */
export async function checkCatalogDropdowns(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string')
    }
    if (options !== undefined && options !== null && !isRecord(options)) {
        throw new TypeError('checkCatalogDropdowns options must be a plain object')
    }
    const baseline = ownOrDefault(options, 'baseline', null)
    if (baseline !== null && baseline !== undefined && (typeof baseline !== 'object' || Array.isArray(baseline))) {
        throw new TypeError('checkCatalogDropdowns baseline must be a plain object')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`checkCatalogDropdowns requires an existing repoRoot directory: ${repoRoot}`)
    }
    const catalog = await readPortableCatalog({ effectsRoot: path.join(repoRoot, 'shaders/effects') })
    let baselineDoc = baseline
    if (baselineDoc === null) {
        const baselinePath = path.join(repoRoot, BASELINE_RELATIVE)
        if (isRegularFile(baselinePath)) {
            const parsed = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
            if (!isRecord(parsed)) {
                throw new TypeError(`Baseline file ${baselinePath} must contain a JSON object`)
            }
            baselineDoc = parsed
        }
    }

    let checkedParams = 0
    const checkedEffects = []
    const failingEffects = []
    const failuresByEffect = {}

    for (const entry of catalog) {
        const id = entry.effectId
        const rawMeta = ownProp(baselineDoc, 'metadata')
        const metadata = isRecord(rawMeta) ? rawMeta : null
        const baselineEntry = metadata && Object.hasOwn(metadata, id) ? metadata[id] : null
        const baselineDef = ownProp(baselineEntry, 'definition') ?? null
        const result = checkDefinitionDropdowns(id, entry.definition, { baselineDefinition: baselineDef })
        if (result.checkedParams > 0) {
            checkedParams += result.checkedParams
            checkedEffects.push(id)
        }
        if (result.problems.length > 0) {
            failingEffects.push(id)
            Object.defineProperty(failuresByEffect, id, {
                value: result.problems,
                enumerable: true,
                configurable: true,
                writable: true,
            })
        }
    }

    checkedEffects.sort(compareIds)
    failingEffects.sort(compareIds)

    return {
        checkedParams,
        checkedEffects,
        failingEffects,
        failuresByEffect,
    }
}

export function parseDropdownArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseDropdownArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    const out = { writeExpected: false, skipGitCheck: false, fixture: null }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--write-expected') {
            if (out.writeExpected) {
                throw new Error('--write-expected may only be passed once')
            }
            out.writeExpected = true
        } else if (arg === '--skip-git-check') {
            if (out.skipGitCheck) {
                throw new Error('--skip-git-check may only be passed once')
            }
            out.skipGitCheck = true
        } else if (arg === '--fixture' || (typeof arg === 'string' && arg.startsWith('--fixture='))) {
            if (out.fixture !== null) {
                throw new Error('--fixture may only be passed once')
            }
            const value = arg === '--fixture'
                ? (i + 1 < argv.length ? argv[++i] : undefined)
                : arg.slice('--fixture='.length)
            if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
                throw new Error('--fixture requires a path to a definition JSON file')
            }
            if (value.includes('\0')) {
                throw new Error('--fixture path must not contain NUL bytes')
            }
            out.fixture = value
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (out.fixture !== null && out.writeExpected) {
        throw new Error('--fixture and --write-expected cannot be combined')
    }
    if (out.fixture !== null && out.skipGitCheck) {
        throw new Error('--fixture and --skip-git-check cannot be combined')
    }
    return out
}

async function main() {
    let parsed
    try {
        parsed = parseDropdownArgs(process.argv.slice(2))
    } catch (error) {
        console.error(typeof error?.message === 'string' && error.message ? error.message : formatLabelPart(error))
        process.exit(2)
    }
    const { writeExpected, skipGitCheck, fixture } = parsed

    if (fixture !== null) {
        const resolvedPath = path.resolve(REPO_ROOT, fixture)
        if (!isRegularFile(resolvedPath)) {
            console.error(`FAIL: ${resolvedPath} must be a regular file`)
            process.exit(1)
        }
        const def = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'))
        if (!def || typeof def !== 'object' || Array.isArray(def)) {
            console.error(`FAIL: ${resolvedPath} must contain a JSON object`)
            process.exit(1)
        }
        const defNs = ownProp(def, 'namespace')
        const defFn = ownProp(def, 'func') || ownProp(def, 'name')
        const id = typeof defNs === 'string' && defNs && typeof defFn === 'string' && defFn
            ? `${defNs}/${defFn}`
            : path.basename(resolvedPath)
        const result = checkDefinitionDropdowns(id, def)
        if (result.problems.length > 0) {
            for (const problem of result.problems) console.error(`FAIL: ${problem}`)
            process.exit(1)
        }
        console.log(`PASS: ${id} (${result.checkedParams} long dropdown(s) checked)`)
        return
    }

    const report = await checkCatalogDropdowns(REPO_ROOT)

    if (writeExpected) {
        const wavePath = path.join(REPO_ROOT, W25_WAVES_RELATIVE)
        const waveFile = readW25Waves(REPO_ROOT)
        if (!isRecord(waveFile)) {
            console.error(`Missing or invalid wave file: ${W25_WAVES_RELATIVE}`)
            process.exit(1)
        }
        const existingExpected = ownProp(waveFile, 'expectedFailures')
        waveFile.expectedFailures = {
            ...(isRecord(existingExpected) ? existingExpected : {}),
            dropdowns: report.failingEffects,
        }
        fs.writeFileSync(wavePath, `${JSON.stringify(waveFile, null, 2)}\n`)
        console.log(`Wrote expectedFailures.dropdowns (${report.failingEffects.length} effect(s)) to ${W25_WAVES_RELATIVE}`)
        return
    }

    const ratchetProblems = await validateW25Ratchet(REPO_ROOT, {
        checkFailures: { dropdowns: report.failingEffects },
        skipGitCheck,
    })

    if (ratchetProblems.length > 0) {
        for (const problem of ratchetProblems) {
            console.error(`FAIL: ${problem}`)
            const idMatch = /^dropdowns: (\S+) failed/.exec(problem)
            if (idMatch && Object.hasOwn(report.failuresByEffect, idMatch[1])) {
                for (const detail of report.failuresByEffect[idMatch[1]]) {
                    console.error(`  - ${detail}`)
                }
            }
        }
        process.exit(1)
    }

    console.log(`PASS: checked ${report.checkedParams} long dropdowns across ${report.checkedEffects.length} effects (${report.failingEffects.length} in expectedFailures.dropdowns)`)
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    main().catch((error) => {
        console.error(error?.stack || (typeof error?.message === 'string' && error.message ? error.message : formatLabelPart(error)))
        process.exit(1)
    })
}
