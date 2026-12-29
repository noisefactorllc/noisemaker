#!/usr/bin/env node
/**
 * Generate the documentation that depends on the stability registry.
 *
 * The registry (shaders/src/stability.js) says which features are experimental.
 * docs/shaders/experimental-features.json holds the prose for each feature.
 * From the two this script writes:
 *
 * - the callout regions on each feature's page and in the agent guides;
 * - the markers on experimental productions in the grammar of
 *   docs/shaders/language.rst, and the paragraph that explains them;
 * - docs/shaders/experimental.rst, whole;
 * - the "Experimental features" section of llms.txt and llms-full.txt.
 *
 * A region is the text between a begin marker and its end marker. The markers
 * stay in the file whatever the feature's stability; only the text between
 * them is generated. A feature that becomes stable empties its regions.
 *
 *   node shaders/scripts/generate-stability-docs.mjs          writes the files
 *   node shaders/scripts/generate-stability-docs.mjs --check  writes nothing, and
 *                                                             fails when a file differs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FEATURE_DETAILS, FEATURES, SURFACE } from '../src/stability.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The callout, held once. */
export const CALLOUT = 'Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set.'

/** What the Experimental features page and the guide sections open with. It is the only statement about 2.x. */
export const INTRODUCTION = 'These are new features that exist to seed the Noisemaker 2.x feature set. Node names, keywords, defaults, argument shapes, and rendered output may all change without a deprecation period. There is no flag to turn them on.'

export const GRAMMAR_MARKER = '(experimental)'
export const PROSE_FILE = 'docs/shaders/experimental-features.json'
export const PAGE_FILE = 'docs/shaders/experimental.rst'
export const PAGE_LABEL = 'shader-experimental'
export const PAGE_URL = 'https://docs.noisemaker.graphics/shaders/experimental/'
export const GRAMMAR_FILE = 'docs/shaders/language.rst'
export const GUIDE_FILES = Object.freeze(['llms.txt', 'llms-full.txt'])

/** Region keys that are not feature IDs. */
export const GRAMMAR_REGION = 'grammar'
export const SECTION_REGION = 'experimental-features'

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

/** The files that hold regions, relative to the repository. The generated page is not one of them. */
export function documentationFiles(root = repoRoot) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
        throw new TypeError('documentationFiles requires a non-empty root directory path without NUL bytes')
    }
    if (!isDirectory(root)) {
        throw new Error(`documentationFiles requires an existing root directory: ${root}`)
    }
    const docsDir = path.join(root, 'docs', 'shaders')
    if (!isDirectory(docsDir)) {
        throw new Error(`documentationFiles requires an existing docs/shaders directory: ${docsDir}`)
    }
    const pages = fs.readdirSync(docsDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.rst') && `docs/shaders/${entry.name}` !== PAGE_FILE)
        .map((entry) => entry.name)
        .sort()
        .map((name) => `docs/shaders/${name}`)
    return [...pages, 'README.md', ...GUIDE_FILES]
}

const isRst = (file) => file.endsWith('.rst')
const experimentalIds = (features) => Object.keys(features).filter((id) => features[id] === 'experimental')

/** Prose is written with single backticks; reStructuredText wants two. */
const rstInline = (text) => text.replace(/`([^`]+)`/g, '``$1``')

const MARKER = /^(?:\.\. stability:(begin|end) (\S+)|<!-- stability:(begin|end) (\S+) -->)$/

/**
 * The regions of a file, in order.
 * @param {string} text
 * @returns {Array<{key: string, begin: number, end: number, body: string[]}>} each region's marker lines and the lines between them
 */
export function findRegions(text) {
    if (typeof text !== 'string') throw new TypeError('findRegions requires string text')
    const lines = text.split(/\r?\n/)
    const regions = []
    let open = null
    lines.forEach((line, index) => {
        const match = line.match(MARKER)
        if (!match) return
        const edge = match[1] ?? match[3]
        const key = match[2] ?? match[4]
        if (edge === 'begin') {
            if (open) throw new Error(`stability region '${open.key}' is not closed before '${key}' begins`)
            open = { key, begin: index }
        } else {
            if (!open || open.key !== key) throw new Error(`stability region '${key}' ends without beginning`)
            regions.push({ ...open, end: index, body: lines.slice(open.begin + 1, index) })
            open = null
        }
    })
    if (open) throw new Error(`stability region '${open.key}' is not closed`)
    return regions
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

/** One feature's entry on the Experimental features page, or in a guide's section. */
export function featureEntry(file, id, prose) {
    if (typeof file !== 'string' || !file.trim() || file.includes('\0')) {
        throw new TypeError('featureEntry requires a non-empty file string without NUL bytes')
    }
    if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
        throw new TypeError(`${file}: featureEntry requires a non-empty id string without NUL bytes`)
    }
    if (!isRecord(prose)) {
        throw new TypeError(`${file}: experimental prose must be a plain object`)
    }
    if (!Object.hasOwn(prose, id)) {
        throw new Error(`${file}: missing experimental prose entry for '${id}'`)
    }
    const entry = prose[id]
    if (!isRecord(entry)) {
        throw new TypeError(`${file}: experimental prose entry for '${id}' must be a plain object`)
    }
    const title = ownProp(entry, 'title')
    const does = ownProp(entry, 'does')
    if (typeof title !== 'string' || !title.trim() || typeof does !== 'string' || !does.trim()) {
        throw new TypeError(`${file}: experimental prose entry for '${id}' requires non-empty string title and does`)
    }
    const page = ownProp(entry, 'page')
    if (!isRecord(page)) {
        throw new TypeError(`${file}: experimental prose entry for '${id}' requires a page object`)
    }
    const limits = ownProp(entry, 'limits')
    if (limits !== undefined && typeof limits !== 'string') {
        throw new TypeError(`${file}: experimental prose entry for '${id}' limits must be a string`)
    }
    if (isRst(file)) {
        const pageLabel = ownProp(page, 'label')
        if (typeof pageLabel !== 'string' || !pageLabel.trim()) {
            throw new TypeError(`${file}: experimental prose entry for '${id}' requires a non-empty string page.label`)
        }
        const lines = [title, '-'.repeat(title.length), '', `\`\`${id}\`\``, '', rstInline(does)]
        if (limits && limits.trim()) lines.push('', `Current limits: ${rstInline(limits)}`)
        lines.push('', `See :ref:\`${title} <${pageLabel}>\`.`)
        return lines
    }
    const pageUrl = ownProp(page, 'url')
    if (typeof pageUrl !== 'string' || !pageUrl.trim()) {
        throw new TypeError(`${file}: experimental prose entry for '${id}' requires a non-empty string page.url`)
    }
    const guideLimits = ownProp(entry, 'guideLimits')
    if (guideLimits !== undefined && typeof guideLimits !== 'string') {
        throw new TypeError(`${file}: experimental prose entry for '${id}' guideLimits must be a string`)
    }
    const parts = [`- **${title}** (\`${id}\`): ${does}`]
    // The agent guides summarize the limits an agent must plan around, so a
    // feature may state one guide-specific sentence; the site page keeps the
    // page prose.
    const effectiveLimits = guideLimits ?? limits
    if (effectiveLimits && effectiveLimits.trim()) parts.push(`Current limits: ${effectiveLimits}`)
    parts.push(`[Documentation](${pageUrl})`)
    return [parts.join(' ')]
}

/** The text between the markers of one region. */
export function regionBody(file, key, prose, features = FEATURES) {
    if (typeof file !== 'string' || !file.trim() || file.includes('\0')) {
        throw new TypeError('regionBody requires a non-empty file string without NUL bytes')
    }
    if (typeof key !== 'string' || !key.trim() || key.includes('\0')) {
        throw new TypeError(`${file}: regionBody requires a non-empty key string without NUL bytes`)
    }
    if (!features || typeof features !== 'object' || Array.isArray(features)) {
        throw new TypeError(`${file}: stability features map must be a plain object`)
    }
    if (key === SECTION_REGION) {
        const ids = experimentalIds(features)
        if (!ids.length) return []
        return ['## Experimental features', '', INTRODUCTION, '', ...ids.flatMap((id) => featureEntry(file, id, prose))]
    }
    if (key === GRAMMAR_REGION) {
        const marked = Object.values(SURFACE.grammar).some((id) => Object.hasOwn(features, id) && features[id] === 'experimental')
        return marked ? [`Productions marked \`\`${GRAMMAR_MARKER}\`\` are experimental. See :ref:\`${PAGE_LABEL}\`.`] : []
    }
    if (!Object.hasOwn(features, key)) throw new Error(`${file}: stability region names '${key}', which the registry does not hold`)
    if (features[key] !== 'experimental' || !Object.hasOwn(FEATURE_DETAILS, key) || !FEATURE_DETAILS[key]?.onMain) return []
    return isRst(file)
        ? ['.. note::', '', `   ${CALLOUT} See :ref:\`${PAGE_LABEL}\`.`]
        : [`> ${CALLOUT} See [Experimental features](${PAGE_URL}).`]
}

/** A file's text with every region filled from the registry. */
export function fillRegions(file, text, prose, features = FEATURES) {
    if (typeof file !== 'string' || !file.trim() || file.includes('\0')) {
        throw new TypeError('fillRegions requires a non-empty file string without NUL bytes')
    }
    if (typeof text !== 'string') throw new TypeError(`${file}: fillRegions requires string text`)
    const lines = text.split(/\r?\n/)
    const out = []
    let cursor = 0
    for (const region of findRegions(text)) {
        out.push(...lines.slice(cursor, region.begin + 1))
        const body = regionBody(file, region.key, prose, features)
        out.push(...(body.length ? ['', ...body, ''] : ['']))
        cursor = region.end
    }
    out.push(...lines.slice(cursor))
    return out.join('\n')
}

/** The production a grammar line defines, or null. */
export function grammarProduction(line) {
    if (typeof line !== 'string') return null
    return line.match(/^ {3}([A-Za-z]+)\s+::=/)?.[1] ?? null
}

const MARKER_SUFFIX = new RegExp(`\\s*${GRAMMAR_MARKER.replace(/[()]/g, '\\$&')}$`)

/** A grammar line without its marker. */
export function unmarked(line) {
    return typeof line === 'string' ? line.replace(MARKER_SUFFIX, '') : ''
}

/** The grammar with each registered production marked, or not, by its feature's stability. */
export function markGrammar(text, features = FEATURES) {
    if (typeof text !== 'string') throw new TypeError(`${GRAMMAR_FILE}: markGrammar requires string text`)
    if (!features || typeof features !== 'object' || Array.isArray(features)) throw new TypeError(`${GRAMMAR_FILE}: stability features map must be a plain object`)
    const seen = new Set()
    const lines = text.split(/\r?\n/).map((line) => {
        const production = grammarProduction(line)
        if (!production || !Object.hasOwn(SURFACE.grammar, production)) return line
        seen.add(production)
        const featureId = SURFACE.grammar[production]
        return Object.hasOwn(features, featureId) && features[featureId] === 'experimental' ? `${unmarked(line)}  ${GRAMMAR_MARKER}` : unmarked(line)
    })
    const missing = Object.keys(SURFACE.grammar).filter((production) => !seen.has(production))
    if (missing.length) throw new Error(`${GRAMMAR_FILE}: the grammar has no production named ${missing.join(', ')}`)
    return lines.join('\n')
}

/** docs/shaders/experimental.rst, whole. */
export function experimentalPage(prose, features = FEATURES) {
    if (!features || typeof features !== 'object' || Array.isArray(features)) {
        throw new TypeError('experimentalPage requires a stability features object')
    }
    const ids = experimentalIds(features)
    const title = 'Experimental Features'
    const lines = [
        `.. _${PAGE_LABEL}:`,
        '',
        title,
        '='.repeat(title.length),
        '',
        '.. This page is generated by shaders/scripts/generate-stability-docs.mjs from',
        '   the stability registry and docs/shaders/experimental-features.json.',
    ]
    if (ids.length) lines.push('', INTRODUCTION)
    for (const id of ids) lines.push('', ...featureEntry(PAGE_FILE, id, prose))
    return `${lines.join('\n')}\n`
}

/**
 * Every generated file and its text, from the files as they are.
 * @param {Map<string, string>} texts - The documentation files, by path
 * @param {object} prose - docs/shaders/experimental-features.json, parsed
 * @param {object} [features] - Feature ID to stability
 * @returns {Map<string, string>}
 */
export function generateFrom(texts, prose, features = FEATURES) {
    if (!texts || typeof texts === 'string' || typeof texts[Symbol.iterator] !== 'function') {
        throw new TypeError('generateFrom requires an iterable of [file, text] entries')
    }
    if (Array.isArray(texts)) {
        for (let i = 0; i < texts.length; i++) {
            if (!Object.hasOwn(texts, i)) throw new TypeError('generateFrom requires a dense array of [file, text] entries')
        }
    }
    const files = new Map()
    for (const item of texts) {
        if (!Array.isArray(item) || item.length < 2 || !Object.hasOwn(item, 0) || !Object.hasOwn(item, 1) || typeof item[0] !== 'string' || typeof item[1] !== 'string') {
            throw new TypeError('generateFrom requires [file, text] string tuples')
        }
        const [file, text] = item
        if (file === PAGE_FILE) continue
        const filled = fillRegions(file, text, prose, features)
        files.set(file, file === GRAMMAR_FILE ? markGrammar(filled, features) : filled)
    }
    files.set(PAGE_FILE, experimentalPage(prose, features))
    return files
}

/** The documentation files and the generated page, as they are on disk. */
export function readDocumentation(root = repoRoot) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
        throw new TypeError('readDocumentation requires a non-empty root directory path without NUL bytes')
    }
    if (!isDirectory(root)) {
        throw new Error(`readDocumentation requires an existing root directory: ${root}`)
    }
    const texts = new Map(documentationFiles(root).map((file) => {
        const full = path.join(root, file)
        if (!isRegularFile(full)) {
            throw new Error(`${file} must be a regular file`)
        }
        return [file, fs.readFileSync(full, 'utf8').replaceAll('\r\n', '\n')]
    }))
    const page = path.join(root, PAGE_FILE)
    let pageStat = null
    try {
        pageStat = fs.statSync(page)
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error
    }
    if (pageStat) {
        if (!pageStat.isFile()) {
            throw new Error(`${PAGE_FILE} must be a regular file`)
        }
        texts.set(PAGE_FILE, fs.readFileSync(page, 'utf8').replaceAll('\r\n', '\n'))
    } else {
        texts.set(PAGE_FILE, '')
    }
    return texts
}

/** The keys one feature entry may hold. `limits` is the site page's limits sentence; `guideLimits` is the agent guides' own limits sentence, and the page keeps `limits`. */
export const PROSE_KEYS = Object.freeze(['title', 'does', 'limits', 'guideLimits', 'page'])

export function readProse(root = repoRoot) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
        throw new TypeError('readProse requires a non-empty root directory path without NUL bytes')
    }
    if (!isDirectory(root)) {
        throw new Error(`readProse requires an existing root directory: ${root}`)
    }
    const prosePath = path.join(root, PROSE_FILE)
    if (!isRegularFile(prosePath)) {
        throw new Error(`${PROSE_FILE}: must be a regular file`)
    }
    const prose = JSON.parse(fs.readFileSync(prosePath, 'utf8'))
    if (!prose || typeof prose !== 'object' || Array.isArray(prose)) {
        throw new Error(`${PROSE_FILE}: root must be a JSON object`)
    }
    for (const [id, entry] of Object.entries(prose)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`${PROSE_FILE}: '${id}' must be a JSON object`)
        }
        for (const key of Object.keys(entry)) {
            if (!PROSE_KEYS.includes(key)) throw new Error(`${PROSE_FILE}: '${id}' holds '${key}', which is not one of ${PROSE_KEYS.join(', ')}`)
        }
        for (const key of PROSE_KEYS.filter((name) => name !== 'page')) {
            if (Object.hasOwn(entry, key) && entry[key] !== undefined && typeof entry[key] !== 'string') throw new Error(`${PROSE_FILE}: '${id}.${key}' must be a string`)
        }
        const title = ownProp(entry, 'title')
        const does = ownProp(entry, 'does')
        if (typeof title !== 'string' || !title.trim()) {
            throw new Error(`${PROSE_FILE}: '${id}.title' must be a non-empty string`)
        }
        if (typeof does !== 'string' || !does.trim()) {
            throw new Error(`${PROSE_FILE}: '${id}.does' must be a non-empty string`)
        }
        const page = ownProp(entry, 'page')
        if (!isRecord(page)) {
            throw new Error(`${PROSE_FILE}: '${id}.page' must be a JSON object`)
        }
        const pageLabel = ownProp(page, 'label')
        const pageUrl = ownProp(page, 'url')
        if (typeof pageLabel !== 'string' || !pageLabel.trim()) {
            throw new Error(`${PROSE_FILE}: '${id}.page.label' must be a non-empty string`)
        }
        if (typeof pageUrl !== 'string' || !pageUrl.trim()) {
            throw new Error(`${PROSE_FILE}: '${id}.page.url' must be a non-empty string`)
        }
    }
    return prose
}

export function parseGenerateStabilityDocsArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseGenerateStabilityDocsArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseGenerateStabilityDocsArgs entries must be strings')
        }
    }
    let check = false
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--check') {
            if (check) {
                throw new Error('Duplicate argument: --check')
            }
            check = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { check }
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
    let parsed
    try {
        parsed = parseGenerateStabilityDocsArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error?.message || String(error))
        process.exit(2)
    }
    const { check } = parsed
    const current = readDocumentation()
    const stale = []
    for (const [file, text] of generateFrom(current, readProse())) {
        if (current.get(file) === text) continue
        stale.push(file)
        if (!check) fs.writeFileSync(path.join(repoRoot, file), text)
    }
    if (check && stale.length) {
        console.error(`Generated stability documentation is out of date:\n  ${stale.join('\n  ')}\nRun node shaders/scripts/generate-stability-docs.mjs`)
        process.exit(1)
    }
    console.log(check
        ? 'Generated stability documentation is current'
        : `Wrote ${stale.length ? stale.join(', ') : 'nothing: every file is current'}`)
}
