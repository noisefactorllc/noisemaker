/**
 * Forward migration for the 2.x line.
 *
 * A host calls migrate() where it imports a program written for an earlier
 * revision. It takes the program's text and returns a new text and a report;
 * the original is never changed. The new text carries the migration directive,
 * `migration <revision>`, after `search`.
 *
 * - A program with no migration directive takes every rule.
 * - A program at revision N takes only the rules added after N.
 * - A program at the current revision comes back byte for byte, so migrating
 *   a migrated program changes nothing.
 * - A program that declares the 1.x shader pragma (`shaders 1`, `shaders 1.0`
 *   or `shaders 1.0.353`) runs on the 1.x shaders and is not migrated. A rule
 *   that gives a program the pragma stops every later rule.
 *
 * The module reads a program with the lexer and the parser, never the
 * validator, because a program written for an earlier revision need not
 * validate against the current effects. It rewrites only the spans that a rule
 * changes, at the lexer's source offsets, so every other byte stays as written,
 * comments included.
 *
 * Revision 1 holds the camera rules. The landscape and particle renderers'
 * per-axis camera inputs become model and image transforms against one program
 * camera: `rotation`, `translation` and `zoom`, with the camera written once
 * per program. What the rules cannot keep exactly is named in the report,
 * which is plain data for the host to show or keep.
 */

import { lex } from './lexer.js'
import { parse } from './parser.js'
import { ops } from './ops.js'
import { evaluateOscillator } from '../runtime/pipeline.js'
import { cameraPointsCoincide, viewMatrix } from '../scene/camera-contract.js'
import { numericViewLength } from '../scene/linalg.js'
import { MIGRATION_ENTRIES, MIGRATION_REVISION, TILE_TURN_OPS, TILE_TURN_INPUTS, drawKeyEffectName, drawKeyParamName, isValidMigrationRevision, revisionOf } from './migration-entries.js'
import { coerceDiscreteInt } from './discrete-int.js'
import { enumArguments, bareMemberName } from './enumPaths.js'
import { stdEnums } from './std_enums.js'

export { MIGRATION_ENTRIES, MIGRATION_REVISION, drawKeyEffectName, drawKeyParamName }

const DEG = 180 / Math.PI

/** f(x) = 1 / tan(x / 2): the focal length of a vertical field of view in degrees. */
export function focalLength(fovDegrees) {
    return 1 / Math.tan(fovDegrees * Math.PI / 360)
}

/** A 1.x renderer's field of view, which its shaders clamp to 10 to 150 degrees. */
const legacyFov = fov => Math.min(150, Math.max(10, fov))

const freezeTable = (obj) => Object.freeze(Object.assign(Object.create(null), obj))

// The 1.x inputs that the camera rules read. They are fixed here because a
// program for an earlier revision is read against the effects it was written
// for, not the current ones.
const ROTATE = { min: 0, max: 6.283185 }
const POS_XY = { min: -50, max: 50 }
const POS_Z = { min: -200, max: 200 }
const LEGACY = freezeTable({
    rotateX: { default: 0.3, ...ROTATE },
    rotateY: { default: 0, ...ROTATE },
    rotateZ: { default: 0, ...ROTATE },
    posX: { default: 0, ...POS_XY },
    posY: { default: 0, ...POS_XY },
    posZ: { default: 0, ...POS_Z },
    viewScale: { default: 0.8, min: 0.1, max: 10 },
    fieldOfView: { default: 60, min: 10, max: 150 },
    zoom: { default: 1, min: 0.25, max: 4 },
    focalDistance: { default: 80, min: 1, max: 500 },
    sizeDistance: { default: 0, min: 0, max: 500 },
    brightnessDistance: { default: 0, min: 0, max: 500 },
    pointsViewMode: { default: 0, min: 0, max: 2 },
    lightDirection: { default: [-0.4, 0.85, 0.6] }
})

// The current inputs' ranges.
const RANGE = freezeTable({
    rotation: { min: 0, max: 360 },
    translation: { min: -100, max: 100 },
    zoom: { min: 0.01, max: 100 },
    distance: { min: 0, max: 12.5 },
    fov: { min: 1, max: 179 }
})

const RENDERERS = freezeTable({
    renderLandscape3d: { kind: 'landscape', id: 'render/renderLandscape3d' },
    pointsRender: { kind: 'points', id: 'render/pointsRender' },
    pointsBillboardRender: { kind: 'billboard', id: 'render/pointsBillboardRender' }
})

// Positional arguments bind in definition order. These are the 1.x inputs
// before the first one that the camera rules read.
const POSITIONAL_LIMIT = freezeTable({ landscape: 3, points: 3, billboard: 11 })

const CAMERA_INPUTS = ['rotateX', 'rotateY', 'rotateZ', 'posX', 'posY', 'posZ', 'viewScale', 'fieldOfView']
const DISTANCES = ['focalDistance', 'sizeDistance', 'brightnessDistance']
const VIEW_MODES = freezeTable({ flat: 0, ortho: 1, perspective: 2 })
const MODE_NAMES = ['flat', 'ortho', 'perspective']

/**
 * The landscape's isometric view as a model rotation: it turns the direction
 * toward 1.x's isometric camera, (1, 1, 1)/√3, to +Z and the isometric up,
 * (-1, 2, -1)/√6, to +Y.
 */
const ISO_MATRIX = (() => {
    const back = mapOwnArray([1, 1, 1], v => v / Math.sqrt(3))
    const up = mapOwnArray([-1, 2, -1], v => v / Math.sqrt(6))
    const right = cross(up, back)
    return [right, up, back]
})()
/** The isometric rotation in X, then Y, then Z degrees, each from 0 to 360. */
export const ISOMETRIC_ROTATION = Object.freeze(eulerDegrees(ISO_MATRIX))
/**
 * The isometric fit: the camera's height of 2 over 1.x's isometric vertical
 * extent, 1.6329931619 × 1.08 × 2 world units at aspect 0.866 and wider.
 */
export const ISOMETRIC_ZOOM = 2 / (1.6329931619 * 1.08 * 2)

/** The camera that every migrated program without a scene declares, apart from its fov. */
export const MIGRATED_CAMERA = Object.freeze({ pos: Object.freeze([0, 0, 2]), target: Object.freeze([0, 0, 0]), up: Object.freeze([0, 1, 0]), height: 2 })

/** The orthographic camera that a migrated meshRender-only program declares, apart from its height. */
export const MESH_MIGRATED_CAMERA = Object.freeze({ pos: Object.freeze([0, 0, 10]), target: Object.freeze([0, 0, 0]), up: Object.freeze([0, 1, 0]), fov: 60, height: 2 })

const MESH_LEGACY = freezeTable({
    offsetX: { default: 0, min: -5, max: 5 },
    offsetY: { default: 0, min: -5, max: 5 },
    offsetZ: { default: 0, min: -5, max: 5 },
    rotateX: { default: 0, min: -180, max: 180 },
    rotateY: { default: 0, min: -180, max: 180 },
    rotateZ: { default: 0, min: -180, max: 180 },
    posX: { default: 0, min: -10, max: 10 },
    posY: { default: 0, min: -10, max: 10 },
    viewScale: { default: 1, min: 0.1, max: 10 }
})

const MESH_RANGE = freezeTable({
    offset: { min: -5, max: 5 },
    rotation: { min: -180, max: 180 },
    translation: { min: -100, max: 100 },
    zoom: { min: 0.01, max: 100 }
})

const MESH_LEGACY_INPUTS = ['offsetX', 'offsetY', 'offsetZ', 'rotateX', 'rotateY', 'rotateZ', 'posX', 'posY', 'viewScale']
const LIT3D_LEGACY = freezeTable({
    cameraPosition: Object.freeze({ default: Object.freeze([0, 0.1425, 1]), min: -1, max: 1, scale: 3.5 }),
    lightDirection: Object.freeze({ default: Object.freeze([0.5, 0.5, 1]) })
})

// ------------------------------------------------------------------ the rules

/**
 * The rules, by the name their entries give. A rule takes a program's text
 * and returns `{ source, report, pragma }`; `pragma: true` means the rule gave
 * the program the 1.x shader pragma, and no later rule runs.
 */
const RULES = freezeTable({
    camera: (text) => migrateCamera(text),
    moveEffects: (text, context) => migrateMoveEffects(text, context),
    discreteInts: (text) => migrateDiscreteInts(text),
    inputTextures: (text, context) => migrateInputTextures(text, context),
    meshAndLitCamera: (text) => migrateMeshAndLitCamera(text),
    mergeClassicNoise: (text) => migrateMergeClassicNoise(text),
    retireClassicEffects: (text, context) => migrateRetireClassicEffects(text, context),
    mergeClassicShapes: (text) => migrateMergeClassicShapes(text),
    mergeClassicCellNoise: (text) => migrateMergeClassicCellNoise(text),
    bareEnumMembers: migrateBareEnumMembers,
    collectionInputs: migrateCollectionInputs
})

function formatDiagnosticValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
        return String(value)
    }
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable object]'
        }
    }
}

// ------------------------------------------------------------------ migrate

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

const ARRAY_SORT = Array.prototype.sort
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_DELETE = Set.prototype.delete
const SET_FOR_EACH = Set.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_FOR_EACH = Map.prototype.forEach

function setFromOwnArray(items) {
    const out = new Set()
    for (let i = 0, count = safeArrayLength(items); i < count; i++) {
        if (Object.hasOwn(items, i)) SET_ADD.call(out, items[i])
    }
    return out
}

function mapFromOwnEntries(entries) {
    const out = new Map()
    for (let i = 0, count = safeArrayLength(entries); i < count; i++) {
        if (!Object.hasOwn(entries, i)) continue
        const pair = entries[i]
        MAP_SET.call(out, pair[0], pair[1])
    }
    return out
}

function cloneSet(set) {
    const out = new Set()
    if (set) SET_FOR_EACH.call(set, item => SET_ADD.call(out, item))
    return out
}

function cloneSetWith(set, extra) {
    const out = cloneSet(set)
    SET_ADD.call(out, extra)
    return out
}

function cloneMap(map) {
    const out = new Map()
    if (map) MAP_FOR_EACH.call(map, (value, key) => MAP_SET.call(out, key, value))
    return out
}

function setToOwnArray(set) {
    const out = []
    if (set) SET_FOR_EACH.call(set, item => appendOwnArrayItem(out, item))
    return out
}

function mapEntriesToOwnArray(map) {
    const out = []
    if (map) MAP_FOR_EACH.call(map, (value, key) => appendOwnArrayItem(out, [key, value]))
    return out
}

function mapValuesToOwnArray(map) {
    const out = []
    if (map) MAP_FOR_EACH.call(map, value => appendOwnArrayItem(out, value))
    return out
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return 0
    const length = value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null, value: item, writable: true, enumerable: true, configurable: true
    })
}

function* ownArrayItems(list) {
    for (let i = 0, count = safeArrayLength(list); i < count; i++) {
        if (Object.hasOwn(list, i)) yield list[i]
    }
}

function appendOwnArrayItems(list, items) {
    for (const item of ownArrayItems(items)) appendOwnArrayItem(list, item)
}

function mapOwnArray(array, transform) {
    const count = safeArrayLength(array)
    const out = new Array(count)
    for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(array, i)) continue
        Object.defineProperty(out, i, {
            __proto__: null, value: transform(array[i], i), writable: true, enumerable: true, configurable: true
        })
    }
    return out
}

function forEachOwnArray(array, visit) {
    for (let i = 0, count = safeArrayLength(array); i < count; i++) {
        if (Object.hasOwn(array, i)) visit(array[i], i)
    }
}

function filterOwnArray(array, test) {
    const out = []
    for (const item of ownArrayItems(array)) {
        if (test(item)) appendOwnArrayItem(out, item)
    }
    return out
}

function someOwnArray(array, test) {
    for (let i = 0, count = safeArrayLength(array); i < count; i++) {
        if (Object.hasOwn(array, i) && test(array[i], i)) return true
    }
    return false
}

function everyOwnArray(array, test) {
    return !someOwnArray(array, (value, i) => !test(value, i))
}

function findOwnItem(array, test) {
    for (const item of ownArrayItems(array)) {
        if (test(item)) return item
    }
}

function ownIndexOf(array, value) {
    for (let i = 0, count = safeArrayLength(array); i < count; i++) {
        if (Object.hasOwn(array, i) && array[i] === value) return i
    }
    return -1
}

function includesOwnItem(array, value) {
    return ownIndexOf(array, value) !== -1
}

function joinOwnArray(array, separator) {
    let text = ''
    for (let i = 0, count = safeArrayLength(array); i < count; i++) {
        if (i > 0) text += separator
        const value = Object.hasOwn(array, i) ? array[i] : undefined
        if (value != null) text += String(value)
    }
    return text
}

function copyArrayRange(array, start, end = Infinity) {
    const count = safeArrayLength(array)
    const limit = end < 0 ? count + end : Math.min(count, end)
    const out = []
    for (let i = start; i < limit; i++) {
        appendOwnArrayItem(out, Object.hasOwn(array, i) ? array[i] : undefined)
    }
    return out
}

// These working lists are dense and internal. Keep the relative order of survivors.
function removeItem(list, item) {
    const index = ownIndexOf(list, item)
    if (index === -1) return
    for (let i = index + 1; i < list.length; i++) list[i - 1] = list[i]
    list.length--
}

function programLists(program) {
    const list = key => {
        const value = ownProp(program, key)
        return Array.isArray(value) ? value : []
    }
    const plans = list('plans')
    const vars = list('vars')
    const parts = list('parts')
    const cameraStatements = list('cameraStatements')
    return {
        plans, vars, parts, cameraStatements,
        planCount: safeArrayLength(plans), varCount: safeArrayLength(vars),
        partCount: safeArrayLength(parts), cameraCount: safeArrayLength(cameraStatements),
    }
}

function ownOrSubclassProp(obj, key) {
    if (!isRecord(obj)) return undefined
    let cur = obj
    while (cur && cur !== Object.prototype) {
        if (Object.hasOwn(cur, key)) return obj[key]
        cur = Object.getPrototypeOf(cur)
    }
    return undefined
}

/**
 * Migrate a program to the current revision.
 *
 * @param {string} source - The program's text
 * @param {object} [options]
 * @param {object[]} [options.entries] - The migration entries (MIGRATION_ENTRIES).
 *   A rule entry may carry its own `apply` in place of a rule name.
 * @returns {{source: string, report: object[], revision: {from: number, to: number}, changed: boolean}}
 *   The migrated text, the report entries, the revision the program was at
 *   (0 without a directive) and the one it is at now, and whether the text
 *   changed.
 */
export function migrate(source, options = {}) {
    if (typeof source !== 'string') throw new TypeError('migrate() takes the program text')
    const opts = isRecord(options) ? options : {}
    const rawEntries = Object.hasOwn(opts, 'entries') ? (opts.entries ?? MIGRATION_ENTRIES) : MIGRATION_ENTRIES
    if (!Array.isArray(rawEntries)) throw new TypeError('migrate() options.entries must be an array')
    const entries = []
    const entryCount = safeArrayLength(rawEntries)
    for (let i = 0; i < entryCount; i++) {
        if (!Object.hasOwn(rawEntries, i)) continue
        const entry = rawEntries[i]
        if (isRecord(entry)) appendOwnArrayItem(entries, entry)
    }
    // Keep the original entries for custom rules, including their receivers.
    // Revision selection and dispatch must agree even for accessor properties.
    const candidates = []
    for (const entry of ownArrayItems(entries)) {
        appendOwnArrayItem(candidates, { entry, revision: ownProp(entry, 'revision') })
    }
    const current = revisionOf(candidates)
    const header = readHeader(source)
    const from = header.migration ? header.migration.value : 0
    const unchanged = (report) => ({ source, report, revision: { from, to: from }, changed: false })

    if (header.pragma?.legacy) {
        return unchanged([{ kind: 'pragma', version: header.pragma.version, note: 'The program declares the 1.x shader pragma, so it is not migrated.' }])
    }
    if (from === null || from >= current) {
        if (from === null || from > current) {
            const revision = from === null ? header.migration.raw : from
            return unchanged([{ kind: 'newer', revision, note: `The program is at migration revision ${revision}, after this engine's ${current}.` }])
        }
        return unchanged([])
    }

    let text = source
    const report = []
    const rules = []
    const renames = []
    for (const { entry, revision } of ownArrayItems(candidates)) {
        if (!isValidMigrationRevision(revision)) continue
        const kind = ownProp(entry, 'kind')
        if (kind === 'rule' && revision > from) {
            appendOwnArrayItem(rules, { entry, revision, pragmaFirst: ownProp(entry, 'pragmaFirst') === true })
        } else if (kind === 'renameEffect' || kind === 'renameParam') {
            // A later rule can consult a move from an earlier revision.
            appendOwnArrayItem(renames, { entry, kind, revision, fields: null })
        }
    }
    const renamesFor = (kind, revision) => {
        const matches = []
        for (const row of ownArrayItems(renames)) {
            if (row.kind !== kind || row.revision !== revision) continue
            // Resolve only the fields requested by a built-in rule.
            row.fields ??= {
                from: ownProp(row.entry, 'from'),
                to: ownProp(row.entry, 'to'),
                op: kind === 'renameParam' ? ownProp(row.entry, 'op') : undefined
            }
            const fields = row.fields
            if (typeof fields.from !== 'string' || typeof fields.to !== 'string') continue
            if (kind === 'renameParam' && typeof fields.op !== 'string') continue
            appendOwnArrayItem(matches, fields)
        }
        return matches
    }
    ARRAY_SORT.call(rules, (a, b) => Number(b.pragmaFirst) - Number(a.pragmaFirst) || a.revision - b.revision)
    for (const { entry: rule, revision: ruleRevision } of ownArrayItems(rules)) {
        const ruleName = ownProp(rule, 'name')
        const ruleApply = ownOrSubclassProp(rule, 'apply')
        if (ruleApply != null && typeof ruleApply !== 'function') {
            throw new TypeError(`migration rule '${formatDiagnosticValue(ruleName)}' apply must be a function`)
        }
        const builtinApply = typeof ruleName === 'string' && Object.hasOwn(RULES, ruleName) ? RULES[ruleName] : undefined
        if (typeof ruleApply !== 'function' && !builtinApply) {
            throw new Error(`no migration rule named '${formatDiagnosticValue(ruleName)}'`)
        }
        const result = typeof ruleApply === 'function'
            ? ruleApply.call(rule, text, { entries, revision: ruleRevision, from })
            : builtinApply(text, { renamesFor, revision: ruleRevision, from })
        const resultSource = ownProp(result, 'source')
        const resultReport = ownProp(result, 'report')
        if (!isRecord(result) || typeof resultSource !== 'string' || (resultReport !== undefined && !Array.isArray(resultReport))) {
            throw new TypeError(`migration rule '${formatDiagnosticValue(ruleName)}' apply must return an object with string source and optional array report`)
        }
        if (Array.isArray(resultReport)) {
            const reportCount = safeArrayLength(resultReport)
            for (let i = 0; i < reportCount; i++) {
                if (Object.hasOwn(resultReport, i)) appendOwnArrayItem(report, resultReport[i])
            }
        }
        text = resultSource
        if (ownProp(result, 'pragma')) {
            return { source: text, report, revision: { from, to: from }, changed: text !== source }
        }
        if (ownProp(result, 'failed')) {
            return { source, report, revision: { from, to: from }, changed: false }
        }
    }
    text = writeMigrationDirective(text, current)
    return { source: text, report, revision: { from, to: current }, changed: text !== source }
}

function tryParseMigration(text) {
    try {
        return parse(lex(text))
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        return null
    }
}

function unparsedMigration(text, header) {
    // The initial camera rule owns syntax errors for unversioned programs.
    if (!header.migration?.value) return { source: text, report: [] }
    return {
        source: text,
        failed: true,
        report: [{ kind: 'failed', note: 'The program could not be parsed. Its migration revision is unchanged.' }]
    }
}

// ------------------------------------------------------------------ the header

// The header directives: search, then gamut, seed, migration and the shader
// pragma. Only their tokens are read here; the pragma is not yet part of the
// grammar, so a program that declares it is read with that line blanked.
function readHeader(source) {
    let tokens
    try {
        tokens = lex(source)
    } catch {
        return {}
    }
    const header = { tokens }
    let i = 0
    const skip = () => { while (tokens[i] && (tokens[i].type === 'COMMENT' || tokens[i].type === 'SEMICOLON')) i++ }
    skip()
    if (tokens[i]?.type !== 'SEARCH') return header
    header.search = { index: i }
    i++
    // The namespaces: one, then one after each comma. A namespace may be a
    // keyword, such as `render`.
    const isNamespace = t => t && t.type !== 'EOF' && t.type !== 'COMMA' && t.type !== 'COMMENT' &&
        t.type !== 'SEMICOLON' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(t.lexeme)
    while (tokens[i]?.type === 'COMMENT') i++
    if (isNamespace(tokens[i])) {
        i++
        for (;;) {
            let j = i
            while (tokens[j]?.type === 'COMMENT') j++
            if (tokens[j]?.type !== 'COMMA') break
            j++
            while (tokens[j]?.type === 'COMMENT') j++
            if (!isNamespace(tokens[j])) break
            i = j + 1
        }
    }
    header.search.last = previousSignificant(tokens, i, true)
    for (;;) {
        skip()
        const t = tokens[i]
        let valueIndex = i + 1
        while (tokens[valueIndex]?.type === 'COMMENT') valueIndex++
        const next = tokens[valueIndex]
        if (t?.type !== 'IDENT' || next?.type === 'LPAREN' || next?.type === 'DOT') break
        if (t.lexeme === 'gamut' || t.lexeme === 'seed') {
            header.last = valueIndex
            i = valueIndex + 1
        } else if (t.lexeme === 'migration' && next?.type === 'NUMBER' && /^[0-9]+$/.test(next.lexeme)) {
            const parsed = Number(next.lexeme)
            header.migration = Number.isSafeInteger(parsed)
                ? { index: i, valueIndex, value: parsed, raw: next.lexeme }
                : { index: i, valueIndex, value: null, raw: next.lexeme }
            header.last = valueIndex
            i = valueIndex + 1
        } else if (t.lexeme === 'shaders' && next?.type === 'NUMBER') {
            // `shaders 1.0.353` lexes as `1.0` and `.353`.
            let j = valueIndex
            while (tokens[j + 1]?.type === 'NUMBER' && tokens[j + 1].lexeme.startsWith('.') &&
                tokens[j + 1].position.start === tokens[j].position.end) j++
            const version = source.slice(tokens[valueIndex].position.start, tokens[j].position.end)
            header.pragma = { index: i, last: j, version, legacy: /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/.test(version) }
            header.last = j
            i = j + 1
        } else {
            break
        }
    }
    if (header.last === undefined) header.last = header.search.last
    return header
}

function previousSignificant(tokens, i, index = false) {
    for (let j = i - 1; j >= 0; j--) {
        if (tokens[j].type !== 'COMMENT') return index ? j : tokens[j]
    }
    return index ? -1 : null
}

// The text with the pragma line blanked, for the parser. Offsets are kept.
function parseableText(source, header) {
    if (!header.pragma) return source
    const start = header.tokens[header.pragma.index].position.start
    const end = header.tokens[header.pragma.last].position.end
    return source.slice(0, start) + ' '.repeat(end - start) + source.slice(end)
}

// Insert a header directive cleanly after `tokens[anchorIndex]`.
// Handles single-line semicolon-separated statements, same-line followers,
// and multiline block comments that span the anchor's newline without ever
// placing the directive after a non-header statement or inside a comment.
function headerInsertion(source, tokens, anchorIndex, directiveText) {
    const insert = (at, text) => ({ start: at, end: at, text })
    if (anchorIndex === undefined) return insert(0, `${directiveText}\n`)
    const anchorEnd = tokens[anchorIndex].position.end
    const newline = source.indexOf('\n', anchorEnd)
    let lastSemi = null
    let newlineInComment = false
    let nextIdx = anchorIndex + 1
    while (tokens[nextIdx] && (tokens[nextIdx].type === 'COMMENT' || tokens[nextIdx].type === 'SEMICOLON')) {
        const tok = tokens[nextIdx]
        if (tok.type === 'SEMICOLON') lastSemi = tok
        if (tok.type === 'COMMENT' && newline !== -1 && tok.position.start < newline && newline < tok.position.end) {
            newlineInComment = true
        }
        nextIdx++
    }
    const nextTok = tokens[nextIdx]
    const mustInsertBeforeNextLine = newlineInComment
        || (nextTok && nextTok.type !== 'EOF' && (newline === -1 || nextTok.position.start < newline))
    if (mustInsertBeforeNextLine) {
        if (lastSemi) return insert(lastSemi.position.end, ` ${directiveText};`)
        return insert(anchorEnd, `\n${directiveText}\n`)
    }
    if (newline === -1) return insert(source.length, `\n${directiveText}\n`)
    return insert(newline + 1, `${directiveText}\n`)
}

function insertDirectiveAfterToken(source, tokens, anchorIndex, directiveText) {
    const { start, text } = headerInsertion(source, tokens, anchorIndex, directiveText)
    return source.slice(0, start) + text + source.slice(start)
}

function bindingIndent(source, start) {
    let at = start
    while (at > 0 && (source[at - 1] === ' ' || source[at - 1] === '\t')) at--
    return source.slice(at, start)
}

/**
 * The text with the migration directive at a revision, after `search` (and
 * after the shader pragma when the program declares one), or with an existing
 * directive's revision replaced. A host writes it into a program it creates
 * on the 2.x line, so that migrate() leaves that program as it is. A program
 * with no search directive comes back unchanged, because the directive
 * follows search.
 * @param {string} source - The program's text
 * @param {number} [revision] - The revision (MIGRATION_REVISION)
 * @returns {string}
 */
export function writeMigrationDirective(source, revision = MIGRATION_REVISION) {
    if (typeof source !== 'string') {
        throw new TypeError('writeMigrationDirective() takes the program text')
    }
    if (!isValidMigrationRevision(revision)) {
        throw new RangeError(`migration revision must be a whole number from 1 to 4294967295, got ${formatDiagnosticValue(revision)}`)
    }
    const header = readHeader(source)
    if (!header.search) return source
    const { tokens } = header
    if (header.migration) {
        const value = tokens[header.migration.valueIndex]
        return source.slice(0, value.position.start) + String(revision) + source.slice(value.position.end)
    }
    // After search, and after the pragma when there is one.
    const anchor = header.pragma ? header.pragma.last : header.search.last
    return insertDirectiveAfterToken(source, tokens, anchor, `migration ${revision}`)
}

function writeShadersPragma(source, version = '1') {
    const header = readHeader(source)
    if (!header.search) return `shaders ${version}\n${source}`
    return insertDirectiveAfterToken(source, header.tokens, header.search.last, `shaders ${version}`)
}

// ------------------------------------------------------------ source spans

class Source {
    constructor(text) {
        this.text = text
        this.tokens = lex(text)
        this.byLoc = new Map()
        forEachOwnArray(this.tokens, (t, i) => {
            if (t.type !== 'COMMENT') MAP_SET.call(this.byLoc, `${t.line}:${t.col}`, i)
        })
    }

    start(i) { return this.tokens[i].position.start }
    end(i) { return this.tokens[i].position.end }
    slice(a, b) { return this.text.slice(this.start(a), this.end(b)) }
    indexAt(loc) { return loc ? MAP_GET.call(this.byLoc, `${loc.line}:${loc.col}`) : undefined }

    next(i) {
        let j = i + 1
        while (this.tokens[j]?.type === 'COMMENT') j++
        return j
    }

    /**
     * The argument list of the call whose name is token `i`: the parentheses
     * and each item, with its leading comments, its keyword and its value.
     */
    args(i) {
        const toks = this.tokens
        const open = this.next(i)
        if (toks[open]?.type !== 'LPAREN') return null
        const items = []
        let depth = 0
        let item = null
        for (let j = open + 1, end = safeArrayLength(toks); j < end; j++) {
            const t = toks[j]
            if (t.type === 'EOF') return null
            if (depth === 0 && (t.type === 'COMMA' || t.type === 'RPAREN')) {
                if (item && item.first !== undefined) appendOwnArrayItem(items, this._finish(item))
                item = null
                if (t.type === 'RPAREN') return { name: i, open, close: j, items }
                continue
            }
            if (t.type === 'LPAREN' || t.type === 'LBRACKET' || t.type === 'LBRACE') depth++
            else if (t.type === 'RPAREN' || t.type === 'RBRACKET' || t.type === 'RBRACE') depth--
            if (!item) item = { lead: j }
            if (t.type !== 'COMMENT') {
                if (item.first === undefined) item.first = j
                item.last = j
            }
        }
        return null
    }

    _finish(item) {
        const toks = this.tokens
        const second = this.next(item.first)
        if (toks[item.first].type === 'IDENT' && toks[second]?.type === 'COLON' && second < item.last + 1) {
            item.name = toks[item.first].lexeme
            item.value = this.next(second)
        } else {
            item.value = item.first
        }
        return item
    }

    valueText(item) { return this.slice(item.value, item.last) }
    leadText(item) { return this.text.slice(this.start(item.lead), this.start(item.first)) }
}

// Rebuild a call's argument list: items in `remove` go, the first removed
// item's place takes the `add` items, an item in `set` takes a new value, and
// every other item stays as written. The list keeps its layout.
function rebuildArgs(src, span, { remove = new Set(), set = new Map(), add = [] }) {
    const texts = []
    let inserted = false
    const appendAdditions = () => {
        for (let i = 0, count = safeArrayLength(add); i < count; i++) {
            if (!Object.hasOwn(add, i)) continue
            const { 0: name, 1: value } = add[i]
            appendOwnArrayItem(texts, `${name}: ${value}`)
        }
    }
    const itemCount = safeArrayLength(span.items)
    for (let i = 0; i < itemCount; i++) {
        if (!Object.hasOwn(span.items, i)) continue
        const item = span.items[i]
        if (item.name && remove.has(item.name)) {
            if (!inserted) { appendAdditions(); inserted = true }
            continue
        }
        if (item.name && set.has(item.name)) {
            appendOwnArrayItem(texts, `${src.leadText(item)}${item.name}: ${set.get(item.name)}`)
        } else {
            appendOwnArrayItem(texts, src.slice(item.lead, item.last))
        }
    }
    if (!inserted) appendAdditions()
    const { text } = src
    const openEnd = src.end(span.open)
    const closeStart = src.start(span.close)
    if (texts.length === 0) return '()'
    if (itemCount === 0) return `(${joinOwnArray(texts, ', ')})`
    const first = span.items[0]
    const last = span.items[itemCount - 1]
    const prefix = text.slice(openEnd, src.start(first.lead))
    const suffix = text.slice(src.end(last.last), closeStart)
    let separator = ', '
    if (itemCount > 1) {
        const between = text.slice(src.end(first.last), src.start(span.items[1].lead))
        separator = between.trim() === ',' ? between : (prefix.includes('\n') ? `,\n${indentOf(prefix)}` : ', ')
    } else if (prefix.includes('\n')) {
        separator = `,\n${indentOf(prefix)}`
    }
    return `(${prefix}${joinOwnArray(texts, separator)}${suffix})`
}

function indentOf(whitespace) {
    const at = whitespace.lastIndexOf('\n')
    return at === -1 ? '' : whitespace.slice(at + 1)
}

// ----------------------------------------------------------------- numbers

/** A number as the migration writes it: at most six decimals, no exponent. */
export function formatNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`cannot write ${formatDiagnosticValue(value)}`)
    }
    if (Math.abs(value) >= 1e21) return BigInt(value).toString()
    let text = Math.abs(value) >= 1e15 ? value.toFixed(0) : value.toFixed(6)
    if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '')
    return text === '-0' ? '0' : text
}

/**
 * A remapped binding endpoint as the migration writes it: the number's own
 * value, as the shortest decimal without an exponent, of at most 100 places,
 * that reads back as that number. Six decimals are kept where they already
 * read back.
 */
export function formatEndpoint(value) {
    const six = formatNumber(value)
    if (Number(six) === value) return six
    let text = six
    for (let places = 7; places <= 100; places++) {
        text = value.toFixed(places).replace(/0+$/, '').replace(/\.$/, '')
        if (Number(text) === value) break
    }
    return text === '-0' ? '0' : text
}

const vec3Text = (parts) => `vec3(${joinOwnArray(parts, ', ')})`
const arrayText = (v) => `[${joinOwnArray(mapOwnArray(v, formatNumber), ', ')}]`

function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalize(v) {
    const length = Math.hypot(v[0], v[1], v[2])
    return mapOwnArray(v, c => c / length)
}

// Rows of R = Rz·Ry·Rx, from X, then Y, then Z degrees.
export function rotationMatrix(degrees) {
    const length = Array.isArray(degrees) ? safeArrayLength(degrees) : numericViewLength(degrees)
    if (length !== 3) {
        throw new TypeError(`rotationMatrix() requires a 3-element numeric vector, got ${Array.isArray(degrees) ? 'an invalid array' : formatDiagnosticValue(degrees)}`)
    }
    const dx = Object.hasOwn(degrees, 0) ? degrees[0] : undefined
    const dy = Object.hasOwn(degrees, 1) ? degrees[1] : undefined
    const dz = Object.hasOwn(degrees, 2) ? degrees[2] : undefined
    if (
        typeof dx !== 'number' || !Number.isFinite(dx)
        || typeof dy !== 'number' || !Number.isFinite(dy)
        || typeof dz !== 'number' || !Number.isFinite(dz)
    ) {
        throw new RangeError('rotationMatrix() degrees components must be finite numbers')
    }
    const x = dx * Math.PI / 180
    const y = dy * Math.PI / 180
    const z = dz * Math.PI / 180
    const cx = Math.cos(x), sx = Math.sin(x)
    const cy = Math.cos(y), sy = Math.sin(y)
    const cz = Math.cos(z), sz = Math.sin(z)
    return [
        [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
        [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
        [-sy, cy * sx, cy * cx]
    ]
}

// X, then Y, then Z degrees of a rotation R = Rz·Ry·Rx, each from 0 to 360.
function eulerDegrees(m) {
    const sy = Math.min(1, Math.max(-1, -m[2][0]))
    const y = Math.asin(sy)
    let x
    let z
    if (Math.abs(Math.cos(y)) > 1e-9) {
        x = Math.atan2(m[2][1], m[2][2])
        z = Math.atan2(m[1][0], m[0][0])
    } else {
        x = Math.atan2(-m[1][2], m[1][1])
        z = 0
    }
    return mapOwnArray([x, y, z], r => {
        const d = r * DEG
        const wrapped = ((d % 360) + 360) % 360
        return Math.abs(wrapped - 360) < 1e-9 ? 0 : wrapped
    })
}

const apply3 = (m, v) => mapOwnArray(m, row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
const matmul3 = (a, b) => mapOwnArray(a, row => mapOwnArray([0, 1, 2], c => row[0] * b[0][c] + row[1] * b[1][c] + row[2] * b[2][c]))

// ------------------------------------------------------- values and bindings

const DESCRIPTORS = setFromOwnArray(['Oscillator', 'Midi', 'Audio'])
const OSC_KINDS = freezeTable({
    sine: 0, tri: 1, saw: 2, sawInv: 3, square: 4, noise: 5, noise1d: 5, noise2d: 6
})

function oscKind(node) {
    const name = enumIdentifierOf(node)
    if (typeof name === 'string' && Object.hasOwn(OSC_KINDS, name)) return OSC_KINDS[name]
    if (node?.type === 'Number') return node.value
    return 0
}

// A value's runtime form, for its value at time 0. A value is a number or a
// descriptor whose fields are values, as migrateCamera reads it.
function configOf(v) {
    if (v.kind === 'number') return v.value
    const { node, fields } = v
    const field = name => fields[name] ? configOf(fields[name])
        : node[name]?.type === 'Number' ? node[name].value : undefined
    if (node.type === 'Oscillator') {
        return {
            type: 'Oscillator', oscType: oscKind(node.oscType),
            min: field('min'), max: field('max'), speed: field('speed'), offset: field('offset'), seed: field('seed')
        }
    }
    return { type: node.type, min: field('min'), max: field('max') }
}

// A descriptor's value in its unit range at time 0, with no external input: an
// oscillator at phase 0, and a midi() or audio() with no input, which gives its
// minimum.
function unitAtTimeZero(config) {
    if (typeof config === 'number') return config
    if (!config) return 0
    if (config.type === 'Oscillator') return evaluateOscillator(config, 0, null)
    return unitAtTimeZero(config.min ?? 0)
}

// The interval a value's unit value can reach.
function intervalOf(v) {
    if (v.kind === 'number') return [v.value, v.value]
    const end = (name, fallback) => v.fields[name] ? intervalOf(v.fields[name])
        : v.node[name]?.type === 'Number' ? [v.node[name].value, v.node[name].value] : [fallback, fallback]
    const a = end('min', 0)
    const b = end('max', 1)
    return [Math.min(a[0], b[0]), Math.max(a[1], b[1])]
}

// The affine remap of a binding's unit range for a conversion c(x) = a·x + b
// from the 1.x range [L, H] to the current range [L', H']:
// min' = (c(L + min·(H − L)) − L') / (H' − L'), and the same for max.
function remapOf(a, b, from, to) {
    const span = to.max - to.min
    return {
        alpha: (a * from.min + b - to.min) / span,
        beta: a * (from.max - from.min) / span
    }
}

// ------------------------------------------------------------------- report

function entry(caseNumber, renderer, input, value, note) {
    return {
        kind: 'case', case: caseNumber,
        renderer: renderer?.id, line: renderer?.line, input, value, note
    }
}

// ------------------------------------------------------------- camera rules

/**
 * The camera rules (revision 1).
 * @param {string} text
 * @returns {{source: string, report: object[]}}
 */
export function migrateCamera(text) {
    if (typeof text !== 'string') throw new TypeError('migrateCamera() takes the program text')
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const src = new Source(parseable)
    const ast = parse(lex(parseable))
    const report = []
    const edits = []

    // Every node, in source order where it has a location.
    const calls = []
    const scenes = []
    const idents = []
    const letDefs = []
    walk(ast, node => {
        if (node.type === 'Call' && RENDERERS[node.name]) appendOwnArrayItem(calls, node)
        else if (node.type === 'Call' && node.name === 'scene') appendOwnArrayItem(scenes, node)
        else if (node.type === 'Ident') appendOwnArrayItem(idents, node)
        else if (node.type === 'VarAssign') appendOwnArrayItem(letDefs, node)
    })
    const cameraStatements = ast.cameraStatements ?? []

    // The lets. A let has no location, so its `let` token is paired with the
    // definition whose value starts at the token's value, or, for a value
    // with no location, with the next definition of that name in the same
    // scope: the top level, whose lets the parser keeps in `vars`, or a block.
    const pairs = bracePairs(src.tokens)
    const blockOf = i => {
        let inner = null
        for (const pair of ownArrayItems(pairs)) if (pair.open < i && i < pair.close && (!inner || pair.open > inner.open)) inner = pair
        return inner
    }
    const topLevel = setFromOwnArray(ast.vars ?? [])
    const unpaired = [...ownArrayItems(letDefs)]
    const lets = []
    forEachOwnArray(src.tokens, (t, index) => {
        if (t.type !== 'LET') return
        const nameIndex = src.next(index)
        const name = src.tokens[nameIndex]?.lexeme
        const exprIndex = src.next(src.next(nameIndex))
        const block = blockOf(index)
        // In a part's body, a `.` that starts a line ends the value.
        const partName = block && previousSignificant(src.tokens, block.open, true)
        const partBody = Boolean(block) && src.tokens[previousSignificant(src.tokens, partName, true)]?.lexeme === 'part'
        const last = expressionLast(src, exprIndex, partBody)
        // The parser gives a value the place of its first number or call, so
        // a sign or a parenthesis can come before it.
        const within = d => {
            const at = src.indexAt(d.expr?.loc)
            return at !== undefined && at >= exprIndex && at <= last
        }
        const candidates = filterOwnArray(unpaired, d => d.name === name && topLevel.has(d) === (block === null))
        const def = findOwnItem(candidates, within) ?? findOwnItem(candidates, d => !d.expr?.loc)
        if (!def) return
        removeItem(unpaired, def)
        appendOwnArrayItem(lets, { def, name, index, exprIndex, last, start: src.start(index), end: src.end(last), block })
    })
    // Whether a let is defined before an offset, outside its own value.
    const before = (l, offset) => l.start < offset && !(offset >= src.start(l.exprIndex) && offset < l.end)
    // The let that a name at token `at` reads. At the top level, it is the
    // last top-level let of that name before it. A part's body is read where
    // the part is used, and a branch may not run, so a name inside a block,
    // or after a block that declares it, is read only when the program
    // declares it once, before it. AMBIGUOUS when the rules cannot tell which
    // let it reads, null when no let has that name.
    const letFor = (name, offset, inBlock) => {
        const named = filterOwnArray(lets, l => l.name === name)
        if (!named.length) return null
        if (inBlock) return named.length === 1 && before(named[0], offset) ? named[0] : AMBIGUOUS
        const visible = filterOwnArray(named, l => before(l, offset))
        if (someOwnArray(visible, l => l.block)) return AMBIGUOUS
        return visible.length ? visible[visible.length - 1] : null
    }
    const letAtToken = (name, at) => letFor(name, src.start(at), blockOf(at) !== null)

    // A value as the rules read it, through the lets it names: a number, or a
    // descriptor whose min, max, speed, offset and seed are values. null for a
    // value they cannot read: an expression, a random call, a list, a
    // positional argument, a name that is not one let, or a let that reads
    // itself. `lets` holds each let read on the way. A descriptor that a min
    // or max reads through a let is written in that min or max, so each let
    // it names must be the same one there.
    const readValue = (node, at, seen = new Set(), inline = false) => {
        if (!node) return null
        if (node.type === 'Number') return { kind: 'number', value: node.value, lets: [] }
        if (node.type === 'Unary' && node.arg?.type === 'Number') return { kind: 'number', value: -node.arg.value, lets: [] }
        if (node.type === 'Ident') {
            const l = letAtToken(node.name, at)
            if (!l || l === AMBIGUOUS || seen.has(l)) return null
            const value = readValue(l.def.expr, l.exprIndex, cloneSetWith(seen, l))
            if (!value) return null
            if (inline && value.kind === 'descriptor' && someOwnArray(value.lets, k => letAtToken(k.name, at) !== k)) return null
            return { ...value, via: l, lets: [l, ...ownArrayItems(value.lets)] }
        }
        if (!DESCRIPTORS.has(node.type)) return null
        const span = src.args(at)
        if (!span || someOwnArray(span.items, item => !item.name)) return null
        const typeItem = findOwnItem(span.items, item => item.name === 'type')
        if (typeItem && node.oscType?.type === 'Ident' && !Object.hasOwn(OSC_KINDS, node.oscType.name) &&
            letAtToken(node.oscType.name, typeItem.value) !== null) return null
        if (node.oscType && !includesOwnItem(['Ident', 'Member', 'Number'], node.oscType.type)) return null
        const fields = {}
        const read = []
        for (const field of ownArrayItems(['min', 'max', 'speed', 'offset', 'seed'])) {
            const item = findOwnItem(span.items, i => i.name === field)
            if (!item) continue
            const value = readValue(node[field], item.value, seen, field === 'min' || field === 'max')
            if (!value) return null
            fields[field] = value
            appendOwnArrayItems(read, value.lets)
        }
        return { kind: 'descriptor', node, index: at, span, fields, lets: read }
    }

    const renderers = []
    for (const call of ownArrayItems(calls)) {
        const index = src.indexAt(call.loc)
        if (index === undefined) continue
        const span = src.args(index)
        if (!span) continue
        const meta = RENDERERS[call.name]
        const r = { call, span, index, start: src.start(index), line: call.loc.line, ...meta }
        r.items = mapFromOwnEntries(mapOwnArray(filterOwnArray(span.items, i => i.name), i => [i.name, i]))
        const positional = filterOwnArray(span.items, i => !i.name).length
        if (r.items.has('rotation') || r.items.has('translation')) {
            appendOwnArrayItem(report, { kind: 'skipped', renderer: r.id, line: r.line, note: 'The renderer already takes rotation and translation, so the camera rules leave it as written.' })
            continue
        }
        if (positional > POSITIONAL_LIMIT[r.kind]) {
            appendOwnArrayItem(report, { kind: 'unsupported', renderer: r.id, line: r.line, note: 'A camera input is written as a positional argument, so the camera rules leave the renderer as written.' })
            continue
        }
        appendOwnArrayItem(renderers, r)
    }
    ARRAY_SORT.call(renderers, (a, b) => a.start - b.start)

    // The scene camera, if the program has a scene.
    const scene = sceneCamera(scenes, src, report, edits, (name, at) => {
        const l = at === undefined ? AMBIGUOUS : letAtToken(name, at)
        return l && l !== AMBIGUOUS ? l.def.expr : null
    })
    if (scene?.unreadable) {
        for (const r of ownArrayItems(renderers)) {
            appendOwnArrayItem(report, { kind: 'unsupported', renderer: r.id, line: r.line, input: scene.unreadable, value: scene.text, note: "The rules cannot read this value of the scene's camera, so the renderer is not composed with it and is left as written." })
        }
        return { source: applyEdits(parseable, edits, text, header), report }
    }

    if (!renderers.length) {
        return { source: applyEdits(parseable, edits, text, header), report }
    }

    // An input as written: its default, a literal, an enum name, or a binding.
    const input = (r, name) => {
        const item = r.items.get(name)
        const node = r.call.kwargs?.[name]
        if (!item || !node) return { kind: 'default', name }
        const base = { name, item, node }
        if (node.type === 'Number') return { ...base, kind: 'literal', value: node.value }
        if (node.type === 'Ident' || node.type === 'Member') {
            const bound = node.type === 'Ident' ? letAtToken(node.name, item.value) : null
            if (bound === AMBIGUOUS) return { ...base, kind: 'other' }
            if (bound) {
                const expr = bound.def.expr
                if (expr?.type === 'Number') return { ...base, kind: 'literal', value: expr.value }
                const value = DESCRIPTORS.has(expr?.type) ? readValue(expr, bound.exprIndex, setFromOwnArray([bound])) : null
                return value ? { ...base, kind: 'let', let: bound, value } : { ...base, kind: 'other' }
            }
            const enumName = enumIdentifierOf(node)
            return { ...base, kind: 'enum', value: enumName }
        }
        if (DESCRIPTORS.has(node.type)) {
            const value = readValue(node, item.value)
            return value ? { ...base, kind: 'descriptor', value } : { ...base, kind: 'other' }
        }
        if (node.type === 'Unary' && node.arg?.type === 'Number') return { ...base, kind: 'literal', value: -node.arg.value }
        return { ...base, kind: 'other' }
    }
    const isBound = i => i.kind === 'descriptor' || i.kind === 'let'
    // A literal takes its 1.x range, as the validator clamps it.
    const valueOf = (i, spec) => {
        if (i.kind === 'default') return spec.default
        if (i.kind !== 'literal') return null
        return spec.min === undefined ? i.value : Math.min(spec.max, Math.max(spec.min, i.value))
    }
    const atTimeZero = (i, spec) => {
        if (!isBound(i)) return valueOf(i, spec)
        const u = unitAtTimeZero(configOf(i.value))
        return spec.min + u * (spec.max - spec.min)
    }

    // The view mode, and whether the renderer can draw in perspective.
    for (const r of ownArrayItems(renderers)) {
        const vm = input(r, 'viewMode')
        r.viewModeInput = vm
        if (r.kind === 'landscape') {
            if (vm.kind === 'default') r.mode = 'ortho'
            else if (vm.kind === 'enum' && (vm.value === 'ortho' || vm.value === 'perspective')) r.mode = vm.value
            else if (vm.kind === 'literal' && (vm.value === 1 || vm.value === 2)) r.mode = MODE_NAMES[vm.value]
            else r.mode = 'bound'
            r.canPerspective = r.mode === 'perspective'
            r.canOrtho = r.mode !== 'perspective'
        } else {
            if (vm.kind === 'default') r.mode = 'flat'
            else if (vm.kind === 'enum' && vm.value in VIEW_MODES) r.mode = vm.value
            else if (vm.kind === 'literal' && includesOwnItem([0, 1, 2], Math.round(vm.value))) r.mode = MODE_NAMES[Math.round(vm.value)]
            else if (isBound(vm)) {
                r.mode = 'bound'
                const { 0: lo, 1: hi } = intervalOf(vm.value)
                const reach = [LEGACY.pointsViewMode.min + lo * 2, LEGACY.pointsViewMode.min + hi * 2]
                const rounds = k => reach[1] >= k - 0.5 && reach[0] < k + 0.5
                r.reach = { flat: rounds(0), ortho: rounds(1), perspective: rounds(2) }
            } else r.mode = 'flat'
            r.canPerspective = r.mode === 'perspective' || (r.mode === 'bound' && r.reach.perspective)
            r.canOrtho = r.mode === 'ortho' || (r.mode === 'bound' && r.reach.ortho)
        }
        r.fov = input(r, 'fieldOfView')
    }

    // An input that the rules cannot read (an expression, a draw, a name that
    // is not a let) leaves its renderer as written.
    for (const r of ownArrayItems([...ownArrayItems(renderers)])) {
        const isometric = r.kind === 'landscape' && r.mode !== 'perspective'
        const read = isometric ? ['zoom'] : r.kind === 'landscape' ? [...ownArrayItems(CAMERA_INPUTS), 'zoom']
            : r.kind === 'billboard' ? [...ownArrayItems(CAMERA_INPUTS), ...ownArrayItems(DISTANCES)] : CAMERA_INPUTS
        const unreadable = findOwnItem(read, name => includesOwnItem(['other', 'enum'], input(r, name).kind)) ??
            (r.kind !== 'landscape' && r.viewModeInput.kind === 'other' ? 'viewMode' : null) ??
            (r.kind !== 'landscape' && r.viewModeInput.kind === 'enum' && !(r.viewModeInput.value in VIEW_MODES) ? 'viewMode' : null)
        if (unreadable) {
            appendOwnArrayItem(report, { kind: 'unsupported', renderer: r.id, line: r.line, input: unreadable, value: src.valueText(r.items.get(unreadable)), note: 'The camera rules cannot read this value, so the renderer is left as written.' })
            removeItem(renderers, r)
        }
    }
    if (!renderers.length) {
        return { source: applyEdits(parseable, edits, text, header), report }
    }

    // The lets that the camera statement follows to read a bound field of
    // view, or null when the top level cannot read the binding: a let in a
    // block, or a name that reads another let where the camera is written.
    const cameraLets = (i) => {
        if (i.kind === 'let') return i.let.block ? null : [i.let]
        const read = i.value.lets
        if (someOwnArray(read, l => l.block)) return null
        const after = Math.max(-1, ...ownArrayItems(mapOwnArray(read, l => l.end)))
        return everyOwnArray(read, l => letFor(l.name, after, false) === l) ? read : null
    }
    // The renderer that sets F gives its binding to the camera statement,
    // which is written at the top level. A binding the top level cannot read
    // leaves that renderer as written, and F comes from the next one.
    if (!scene && !cameraStatements.length) {
        for (;;) {
            const first = findOwnItem(renderers, r => r.canPerspective)
            if (!first || !isBound(first.fov) || cameraLets(first.fov)) break
            appendOwnArrayItem(report, { kind: 'unsupported', renderer: first.id, line: first.line, input: 'fieldOfView', value: src.valueText(first.fov.item), note: 'The field of view reads a let that the program camera, at the top level, cannot read, so the renderer is left as written.' })
            removeItem(renderers, first)
        }
        if (!renderers.length) {
            return { source: applyEdits(parseable, edits, text, header), report }
        }
    }

    // F: the field of view of the first renderer that can draw in perspective,
    // in program order, or 60.
    const fRenderer = findOwnItem(renderers, r => r.canPerspective) ?? null
    const fInput = fRenderer ? fRenderer.fov : { kind: 'default' }
    const F0 = legacyFov(atTimeZero(fInput, LEGACY.fieldOfView))
    const perspectiveCount = filterOwnArray(renderers, r => r.canPerspective).length

    // Bindings that a rule converts: each use records the remap it needs.
    const letUses = new Map()
    const bindingText = (i, remap, target, suffix, r) => {
        if (i.kind === 'descriptor') return remapText(src, i.value, remap, target, r, report)
        const use = { input: i, remap, target, suffix, renderer: r }
        const list = letUses.get(i.let) ?? []
        appendOwnArrayItem(list, use)
        letUses.set(i.let, list)
        return use
    }

    const writes = new Map()
    const removedNodes = new Set()
    // The program camera's fov: F, or the binding of the renderer that sets
    // F. A program with a scene keeps its scene's camera.
    let cameraFov = null
    if (!scene && !cameraStatements.length) {
        cameraFov = formatNumber(F0)
        if (fRenderer && isBound(fInput)) {
            cameraFov = bindingText(fInput, remapOf(1, 0, LEGACY.fieldOfView, RANGE.fov), 'fov', 'Fov', fRenderer)
        }
    }
    for (const r of ownArrayItems(renderers)) {
        const w = { remove: new Set(), add: [], set: new Map() }
        writes.set(r, w)
        const written = name => r.items.has(name)
        const drop = (name, note) => {
            if (!written(name)) return
            w.remove.add(name)
            const i = input(r, name)
            appendOwnArrayItem(report, { kind: 'dropped', renderer: r.id, line: r.line, input: name, value: isBound(i) ? src.valueText(i.item) : valueOf(i, LEGACY[name] ?? {}), note })
        }
        for (const name of ownArrayItems(CAMERA_INPUTS)) if (written(name)) w.remove.add(name)
        for (const name of ownArrayItems([...ownArrayItems(CAMERA_INPUTS), 'zoom', 'lightDirection', ...ownArrayItems(DISTANCES)])) {
            if (r.call.kwargs?.[name]) removedNodes.add(r.call.kwargs[name])
        }

        const isometric = r.kind === 'landscape' && r.mode !== 'perspective'
        let rotation
        let translation
        let zoom
        let light = null

        if (isometric) {
            if (r.mode === 'bound') {
                w.set.set('viewMode', 'ortho')
                appendOwnArrayItem(report, { kind: 'dropped', renderer: r.id, line: r.line, input: 'viewMode', value: src.valueText(r.viewModeInput.item), note: 'A bound landscape view mode does not compile in 1.x, so the program takes the isometric view.' })
            }
            for (const name of ownArrayItems(CAMERA_INPUTS)) drop(name, 'The input has no effect in the isometric view.')
            rotation = mapOwnArray(ISOMETRIC_ROTATION, formatNumber)
            translation = ['0', '0', '0']
            const zl = input(r, 'zoom')
            if (written('zoom')) w.remove.add('zoom')
            zoom = zoomOf(r, [{ input: zl, spec: LEGACY.zoom }], ISOMETRIC_ZOOM)
            light = lightOf(r, input(r, 'lightDirection'), ISO_MATRIX)
            appendOwnArrayItem(report, entry(2, r, 'viewMode', 'ortho', 'The isometric view keeps 1.x framing at aspect 0.866 and wider, and is narrower than 1.x on narrower outputs.'))
        } else {
            rotation = mapOwnArray(['rotateX', 'rotateY', 'rotateZ'], name => {
                const i = input(r, name)
                if (!isBound(i)) return formatNumber(valueOf(i, LEGACY[name]) * DEG)
                return bindingText(i, remapOf(DEG, 0, LEGACY[name], RANGE.rotation), 'rotation', 'Rotation', r)
            })
            translation = mapOwnArray(['posX', 'posY', 'posZ'], name => {
                const i = input(r, name)
                if (!isBound(i)) return formatNumber(valueOf(i, LEGACY[name]) / 40)
                return bindingText(i, remapOf(1 / 40, 0, LEGACY[name], RANGE.translation), 'translation', 'Translation', r)
            })
            // The fold: f(fieldOfView) / f(F) for a renderer that can draw in
            // perspective, 1 for one that cannot.
            let fold = 1
            if (r.canPerspective) {
                if (r === fRenderer && !scene) {
                    fold = 1
                } else {
                    const fov = legacyFov(atTimeZero(r.fov, LEGACY.fieldOfView))
                    const against = scene ? scene.fov : F0
                    fold = focalLength(fov) / focalLength(against)
                }
                if (isBound(r.fov) && (perspectiveCount > 1 || scene)) {
                    appendOwnArrayItem(report, entry(3, r, 'fieldOfView', atTimeZero(r.fov, LEGACY.fieldOfView),
                        r === fRenderer && !scene
                            ? "The binding goes to the camera's fov. Every other renderer is folded against its value at time 0."
                            : 'The renderer is folded at its field of view at time 0.'))
                }
                if (r.mode === 'bound') {
                    // Exact when the field of view it is folded against is its own.
                    const ownFov = isBound(r.fov) ? null : legacyFov(valueOf(r.fov, LEGACY.fieldOfView))
                    const exact = scene
                        ? ownFov !== null && ownFov === scene.fov
                        : r === fRenderer || (ownFov !== null && !isBound(fInput) && ownFov === F0)
                    if (!exact) {
                        appendOwnArrayItem(report, entry(9, r, 'viewMode', src.valueText(r.viewModeInput.item),
                            `The perspective zoom is written. Its orthographic frames are scaled by ${formatNumber(fold)}.`))
                    }
                }
            } else if (written('fieldOfView')) {
                drop('fieldOfView', 'The renderer never draws in perspective, so its field of view has no effect.')
            }
            const factors = [{ input: input(r, 'viewScale'), spec: LEGACY.viewScale }]
            if (r.kind === 'landscape') {
                appendOwnArrayItem(factors, { input: input(r, 'zoom'), spec: LEGACY.zoom })
                if (written('zoom')) w.remove.add('zoom')
            }
            zoom = zoomOf(r, factors, fold)
            if (r.kind === 'landscape') {
                light = lightOf(r, input(r, 'lightDirection'), null)
            }
            if (r.kind !== 'landscape' && r.canOrtho) {
                appendOwnArrayItem(report, entry(1, r, 'viewMode', r.mode === 'bound' ? src.valueText(r.viewModeInput.item) : r.mode, 'On a non-square output the orthographic view is aspect-correct, so the horizontal framing changes by the aspect.'))
            }
        }
        if (r.kind !== 'landscape') {
            appendOwnArrayItem(report, entry(8, r, 'viewMode', r.mode === 'bound' ? src.valueText(r.viewModeInput.item) : r.mode, 'In a tiled export the particles take the sub-frustum of their tile, so the tiles join.'))
        }

        // Under a scene's camera: the content transform composes with it.
        if (scene) {
            const bound = isometric ? [] : filterOwnArray(mapOwnArray([['rotation', ['rotateX', 'rotateY', 'rotateZ']], ['translation', ['posX', 'posY', 'posZ']]],
                ({ 0: target, 1: names }) => [target, filterOwnArray(names, name => isBound(input(r, name)))]),
                ({ 1: names }) => names.length)
            if (bound.length) {
                for (const { 0: target, 1: names } of ownArrayItems(bound)) {
                    appendOwnArrayItem(report, entry(5, r, target, joinOwnArray(mapOwnArray(names, name => `${name}: ${src.valueText(r.items.get(name))}`), ', '),
                        "The renderer keeps its own bindings, and its framing follows the scene's camera."))
                }
            } else {
                const R = rotationMatrix(mapOwnArray(rotation, Number))
                const composed = matmul3(scene.basis, R)
                const t = mapOwnArray(translation, Number)
                const moved = mapOwnArray(apply3(scene.basis, [t[0], t[1], t[2] - MIGRATED_CAMERA.pos[2]]), (v, k) => v + scene.pos[k])
                rotation = mapOwnArray(eulerDegrees(composed), formatNumber)
                translation = mapOwnArray(moved, v => {
                    if (v < RANGE.translation.min || v > RANGE.translation.max) {
                        appendOwnArrayItem(report, entry(6, r, 'translation', v, 'The composed translation is outside ±100 world units, so it is clamped.'))
                        return formatNumber(Math.min(RANGE.translation.max, Math.max(RANGE.translation.min, v)))
                    }
                    return formatNumber(v)
                })
                if (light?.literal) light = lightOf(r, input(r, 'lightDirection'), isometric ? matmul3(scene.basis, ISO_MATRIX) : scene.basis)
                else if (light && !isometric) appendOwnArrayItem(report, { kind: 'unsupported', renderer: r.id, line: r.line, input: 'lightDirection', note: 'The light direction is not a literal, so it is written unchanged.' })
            }
        }
        if (r.kind === 'landscape' && (isometric || scene)) {
            const notes = []
            if (isometric) appendOwnArrayItem(notes, "The isometric view's geometry output changes: its depth scale and origin, and the frame of its normals.")
            if (scene) appendOwnArrayItem(notes, "In a scene program the landscape's geometry normals are in the world frame.")
            appendOwnArrayItem(report, entry(7, r, 'viewMode', isometric ? 'ortho' : 'perspective', joinOwnArray(notes, ' ')))
        }

        appendOwnArrayItems(w.add, [['rotation', rotation], ['translation', translation], ['zoom', zoom]])
        if (light) {
            w.remove.add('lightDirection')
            appendOwnArrayItem(w.add, ['lightDirection', light.text])
        }
        if (r.kind === 'billboard') {
            for (const name of ownArrayItems(DISTANCES)) {
                const i = input(r, name)
                if (written(name)) w.remove.add(name)
                const value = isBound(i)
                    ? bindingText(i, remapOf(1 / 40, 0, LEGACY[name], RANGE.distance), name, name[0].toUpperCase() + name.slice(1), r)
                    : formatNumber(valueOf(i, LEGACY[name]) / 40)
                appendOwnArrayItem(w.add, [name, value])
            }
        }
        r.write = w
    }

    // The zoom of a renderer: the product of its 1.x factors and a constant
    // fold. One bound factor becomes a binding on zoom; with two, the second
    // is folded at its value at time 0.
    function zoomOf(r, factors, fold) {
        let k = fold
        const bound = filterOwnArray(factors, f => isBound(f.input))
        for (const f of ownArrayItems(factors)) if (!isBound(f.input)) k *= valueOf(f.input, f.spec)
        if (bound.length === 0) {
            if (k < RANGE.zoom.min || k > RANGE.zoom.max) {
                appendOwnArrayItem(report, entry(6, r, 'zoom', k, 'The folded zoom is outside 0.01 to 100, so it is clamped.'))
                k = Math.min(RANGE.zoom.max, Math.max(RANGE.zoom.min, k))
            }
            return formatNumber(k)
        }
        // A perspective landscape with both bound: zoom keeps its binding.
        let keep = bound[bound.length - 1]
        if (bound.length > 1) {
            for (const f of ownArrayItems(copyArrayRange(bound, 0, -1))) {
                const v = atTimeZero(f.input, f.spec)
                k *= v
                appendOwnArrayItem(report, entry(4, r, f.input.name, v, `Both zoom and viewScale are bound, so viewScale is folded at its value at time 0, ${formatNumber(v)}.`))
            }
        }
        const remap = remapOf(k, 0, keep.spec, RANGE.zoom)
        return bindingText(keep.input, remap, 'zoom', 'Zoom', r)
    }

    // The landscape's light, normalized and rotated with the content.
    function lightOf(r, i, rotate) {
        const literalOf = (node) => {
            if (!node) return null
            const parts = node.type === 'ArrayLiteral' ? node.elements
                : node.type === 'Call' && node.name === 'vec3' ? node.args : null
            if (!parts || parts.length !== 3 || someOwnArray(parts, p => p.type !== 'Number' && !(p.type === 'Unary' && p.arg?.type === 'Number'))) return null
            return mapOwnArray(parts, p => p.type === 'Number' ? p.value : -p.arg.value)
        }
        const value = i.kind === 'default' ? [...ownArrayItems(LEGACY.lightDirection.default)] : literalOf(i.node)
        if (!value) {
            if (rotate) appendOwnArrayItem(report, { kind: 'unsupported', renderer: r.id, line: r.line, input: 'lightDirection', note: 'The light direction is not a literal, so it is written unchanged.' })
            return { text: src.valueText(i.item), literal: false }
        }
        if (!rotate) return { text: vec3Text(mapOwnArray(value, formatNumber)), literal: true }
        // The shader replaces a near-zero vector with (0, 1, 0), at binary32.
        const f32 = Math.fround
        const squared = f32(f32(f32(value[0]) * f32(value[0])) + f32(f32(value[1]) * f32(value[1])) + f32(f32(value[2]) * f32(value[2])))
        const direction = squared <= f32(1e-6) ? [0, 1, 0] : normalize(value)
        return { text: vec3Text(mapOwnArray(apply3(rotate, direction), formatNumber)), literal: true }
    }

    // The lets that a converted input reads. A let read with one conversion
    // is remapped in place; a let read with different conversions, or also
    // read as written, is copied into one let for each conversion.
    const letNames = new Set()
    for (const ident of ownArrayItems(idents)) letNames.add(ident.name)
    for (const binding of ownArrayItems(lets)) letNames.add(binding.name)
    for (const t of ownArrayItems(src.tokens)) if (t.type === 'IDENT') letNames.add(t.lexeme)
    for (const { 0: bound, 1: uses } of ownArrayItems(mapEntriesToOwnArray(letUses))) {
        const descriptorIndex = bound.exprIndex
        const original = src.slice(descriptorIndex, bound.last)
        const groups = new Map()
        for (const use of ownArrayItems(uses)) {
            const textOf = remapText(src, use.input.value, use.remap, use.target, use.renderer, report)
            const list = MAP_GET.call(groups, textOf) ?? []
            appendOwnArrayItem(list, use)
            MAP_SET.call(groups, textOf, list)
        }
        const convertedIdents = setFromOwnArray(mapOwnArray(uses, u => u.input.node))
        const readAsWritten = someOwnArray(idents, n => n.name === bound.name && !SET_HAS.call(convertedIdents, n) && !SET_HAS.call(removedNodes, n))
        const inPlace = !readAsWritten && groups.size === 1
        for (const { 0: textOf, 1: list } of ownArrayItems(mapEntriesToOwnArray(groups))) {
            if (textOf === original) {
                for (const use of ownArrayItems(list)) use.name = bound.name
                continue
            }
            if (inPlace) {
                appendOwnArrayItem(edits, { start: src.start(descriptorIndex), end: bound.end, text: textOf })
                for (const use of ownArrayItems(list)) use.name = bound.name
                continue
            }
            let name = `${bound.name}${list[0].suffix}`
            for (let n = 2; letNames.has(name); n++) name = `${bound.name}${list[0].suffix}${n}`
            letNames.add(name)
            const indent = bindingIndent(parseable, bound.start)
            appendOwnArrayItem(edits, { start: bound.end, end: bound.end, text: `\n${indent}let ${name} = ${textOf}` })
            for (const use of ownArrayItems(list)) use.name = name
        }
    }
    const resolve = v => typeof v === 'string' ? v : v.name
    let cameraAfter = null
    if (cameraFov && typeof cameraFov !== 'string') {
        // After the let the camera reads, or after its copy.
        cameraAfter = cameraFov.input.let.end
    }

    for (const r of ownArrayItems(renderers)) {
        const w = r.write
        const add = mapOwnArray(w.add, ({ 0: name, 1: value }) => [name, Array.isArray(value) ? vec3Text(mapOwnArray(value, resolve)) : resolve(value)])
        const text = rebuildArgs(src, r.span, { remove: w.remove, set: w.set, add })
        appendOwnArrayItem(edits, { start: src.start(r.span.open), end: src.end(r.span.close), text })
    }

    // The program camera: one statement, written once, at the top level of a
    // program without a scene: after the header, or after the lets its fov
    // reads.
    if (cameraFov !== null) {
        const fov = resolve(cameraFov)
        const statement = `camera(pos: ${arrayText(MIGRATED_CAMERA.pos)}, target: ${arrayText(MIGRATED_CAMERA.target)}, up: ${arrayText(MIGRATED_CAMERA.up)}, fov: ${fov}, height: ${MIGRATED_CAMERA.height})`
        const read = typeof cameraFov === 'string' && fRenderer && isBound(fInput) ? cameraLets(fInput) : []
        let latest = null
        for (const binding of ownArrayItems(read)) {
            if (!latest || binding.end > latest.end) latest = binding
        }
        if (cameraAfter !== null || latest) {
            const at = cameraAfter ?? latest.end
            appendOwnArrayItem(edits, { start: at, end: at, text: `\n${statement}` })
        } else {
            appendOwnArrayItem(edits, headerInsertion(parseable, header.tokens, header.last, statement))
        }
    } else if (cameraStatements.length && !scene) {
        appendOwnArrayItem(report, { kind: 'skipped', note: 'The program already declares its camera, so no camera statement is written.' })
    }

    return { source: applyEdits(parseable, edits, text, header), report }
}

// Built-in namespaces at revision 1, before port-to-core namespace moves. None
// of the other seven built-in namespaces holds any of the five moved leaf names.
const BUILTIN_PRE_MOVE_NAMESPACES = setFromOwnArray([
    'synth', 'filter', 'mixer', 'render', 'points', 'synth3d', 'filter3d', 'classicNoisedeck'
])

// Keep earlier migrations' search order frozen at their own catalog.
function migrationBuiltin(ns, revision) {
    return BUILTIN_PRE_MOVE_NAMESPACES.has(ns) ||
        (revision >= 11 && (ns === 'tiles' || ns === 'vj'))
}

// Collect part names referenced by a `use(...)` target (direct Ident or pick(...)).
function collectUseTargetNames(target, out) {
    if (!target || typeof target !== 'object') return
    if (Array.isArray(target)) {
        for (const item of ownArrayItems(target)) collectUseTargetNames(item, out)
        return
    }
    if (target.type === 'Ident' && typeof target.name === 'string') {
        out.add(target.name)
        return
    }
    if (target.type === 'Random' && Array.isArray(target.args)) {
        for (const arg of ownArrayItems(target.args)) collectUseTargetNames(arg, out)
    }
}

// Walk an AST while tracking the enclosing `let` names visible at each node,
// matching validator.js's statement-order, block-level, and part-use `let`
// scoping so a chain head calling a `let`-bound value is not mistaken for an effect.
function walkBlockWithLets(statements, visit, outerLets, onUse = null) {
    if (!Array.isArray(statements)) return
    const lets = cloneSet(outerLets)
    for (let i = 0, count = safeArrayLength(statements); i < count; i++) {
        if (!Object.hasOwn(statements, i)) continue
        const stmt = statements[i]
        if (!stmt || typeof stmt !== 'object') continue
        if (stmt.type === 'VarAssign') {
            visit(stmt, lets)
            walkWithLets(stmt.expr, visit, lets, onUse)
            if (typeof stmt.name === 'string') SET_ADD.call(lets, stmt.name)
            continue
        }
        walkWithLets(stmt, visit, lets, onUse)
    }
}

function walkWithLets(node, visit, outerLets = new Set(), onUse = null) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
        for (let i = 0, count = safeArrayLength(node); i < count; i++) {
            if (Object.hasOwn(node, i)) walkWithLets(node[i], visit, outerLets, onUse)
        }
        return
    }
    if (node.type === 'Program') {
        const lets = cloneSet(outerLets)
        const { plans, vars, parts, cameraStatements, planCount, varCount, partCount, cameraCount } = programLists(node)
        const partDeclLets = new Map()
        const partUseLets = new Map()
        let nextVar = 0
        let nextPart = 0
        let nextCamera = 0

        const recordUse = (useNode, useLets) => {
            const names = new Set()
            collectUseTargetNames(useNode.target, names)
            let changed = false
            for (const name of ownArrayItems(setToOwnArray(names))) {
                let targetSet = MAP_GET.call(partUseLets, name)
                if (!targetSet) {
                    targetSet = new Set()
                    MAP_SET.call(partUseLets, name, targetSet)
                    changed = true
                }
                for (const letName of ownArrayItems(setToOwnArray(useLets))) {
                    if (!SET_HAS.call(targetSet, letName)) {
                        SET_ADD.call(targetSet, letName)
                        changed = true
                    }
                }
            }
            return changed
        }

        const walkVar = (v) => {
            if (!v || typeof v !== 'object') return
            if (v.type === 'VarAssign') {
                visit(v, lets)
                walkWithLets(v.expr, visit, lets, recordUse)
                if (typeof v.name === 'string') SET_ADD.call(lets, v.name)
            } else {
                walkWithLets(v, visit, lets, recordUse)
            }
        }
        const walkVarsToCount = (count) => {
            while (nextVar < varCount && nextVar < count) {
                walkVar(vars[nextVar++])
            }
        }
        const walkVarsBefore = (planIndex) => {
            while (nextVar < varCount && (vars[nextVar]?.planIndex ?? 0) <= planIndex) {
                walkVar(vars[nextVar++])
            }
        }
        const snapshotPartsBefore = (planIndex) => {
            while (nextPart < partCount && (parts[nextPart]?.planIndex ?? 0) <= planIndex) {
                MAP_SET.call(partDeclLets, parts[nextPart++], cloneSet(lets))
            }
        }
        const walkCamerasBefore = (planIndex) => {
            while (nextCamera < cameraCount &&
                (cameraStatements[nextCamera]?.planIndex ?? 0) <= planIndex) {
                const stmt = cameraStatements[nextCamera++]
                walkVarsToCount(stmt.varsBefore ?? 0)
                walkWithLets(stmt, visit, lets, recordUse)
            }
        }

        for (let index = 0; index < planCount; index++) {
            walkCamerasBefore(index)
            walkVarsBefore(index)
            snapshotPartsBefore(index)
            walkWithLets(plans[index], visit, lets, recordUse)
        }
        walkCamerasBefore(Infinity)
        walkVarsBefore(Infinity)
        snapshotPartsBefore(Infinity)
        if (node.render) walkWithLets(node.render, visit, lets, recordUse)

        // Propagate caller-site let scopes through nested use() calls in parts
        // (matching validator.js withPart() use-time expansion, bounded on cycles).
        const noop = () => {}
        let changed = true
        while (changed) {
            changed = false
            for (const part of ownArrayItems(parts)) {
                const partLets = partUseLets.get(part?.name)
                if (!partLets) continue
                walkWithLets(part, noop, partLets, (useNode, useLets) => {
                    if (recordUse(useNode, useLets)) changed = true
                })
            }
        }

        for (const part of ownArrayItems(parts)) {
            const partLets = partUseLets.get(part?.name) ?? partDeclLets.get(part) ?? outerLets
            walkWithLets(part, visit, partLets)
        }
        return
    }
    if (node.type === 'PartDecl') {
        walkBlockWithLets(node.body, visit, outerLets, onUse)
        return
    }
    if (node.type === 'IfStmt') {
        visit(node, outerLets)
        walkWithLets(node.condition, visit, outerLets, onUse)
        walkBlockWithLets(node.then, visit, outerLets, onUse)
        for (const branch of ownArrayItems(node.elif ?? [])) {
            if (!branch || typeof branch !== 'object') continue
            walkWithLets(branch.condition, visit, outerLets, onUse)
            walkBlockWithLets(branch.then, visit, outerLets, onUse)
        }
        if (node.else) {
            walkBlockWithLets(node.else, visit, outerLets, onUse)
        }
        return
    }
    if (node.type === 'MaybeStmt') {
        visit(node, outerLets)
        walkWithLets(node.probability, visit, outerLets, onUse)
        walkBlockWithLets(node.body, visit, outerLets, onUse)
        return
    }
    if (node.type === 'Use' && onUse) {
        onUse(node, outerLets)
    }
    if (typeof node.type === 'string') visit(node, outerLets)
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(node))) {
        if (key === 'loc') continue
        walkWithLets(value, visit, outerLets, onUse)
    }
}

// Locate the namespace token span `[nsStart, nsEnd]` inside `from(ns, call())`
// working backwards from the call-name token `callIndex`.
function fromNamespaceSpan(tokens, callIndex) {
    const comma = previousSignificant(tokens, callIndex, true)
    if (comma < 0 || tokens[comma]?.type !== 'COMMA') return null
    const nsEnd = previousSignificant(tokens, comma, true)
    if (nsEnd < 0) return null
    let nsStart = nsEnd
    for (;;) {
        const prev = previousSignificant(tokens, nsStart, true)
        if (prev >= 0 && tokens[prev]?.type === 'DOT') {
            const seg = previousSignificant(tokens, prev, true)
            if (seg < 0) return null
            nsStart = seg
        } else {
            break
        }
    }
    const open = previousSignificant(tokens, nsStart, true)
    const fromTok = open >= 0 ? previousSignificant(tokens, open, true) : -1
    if (open < 0 || tokens[open]?.type !== 'LPAREN' || fromTok < 0 || tokens[fromTok]?.lexeme !== 'from') return null
    return { nsStart, nsEnd }
}

/**
 * Migrate calls whose pre-move resolution targets an effect renamed by
 * `renameEffect` entries at `revision`.
 *
 * - Explicit `from(oldNs, call(...))` rewrites the namespace (and leaf name if
 *   renamed) in place.
 * - A bare call that resolved to `oldNs.leaf` via `search` keeps the same
 *   effect without disturbing other calls: when no non-built-in namespace
 *   precedes `oldNs`, the call wraps in `from(newNs, ...)` unless `newNs` is
 *   already unambiguously reached through `search`; when a non-built-in
 *   namespace precedes `oldNs` (so that namespace might shadow `leaf`), `newNs`
 *   is appended to `search` if absent so both custom and built-in calls keep
 *   their prior resolution.
 */
function migrateMoveEffects(text, { renamesFor, revision }) {
    const rawMoves = renamesFor('renameEffect', revision)
    if (!rawMoves.length) return { source: text, report: [] }

    const movesByLeaf = new Map()
    for (const entry of ownArrayItems(rawMoves)) {
        const fromDot = entry.from.lastIndexOf('.')
        const toDot = entry.to.lastIndexOf('.')
        if (fromDot <= 0 || toDot <= 0) continue
        const move = {
            from: entry.from,
            to: entry.to,
            fromNs: entry.from.slice(0, fromDot),
            fromLeaf: entry.from.slice(fromDot + 1),
            toNs: entry.to.slice(0, toDot),
            toLeaf: entry.to.slice(toDot + 1)
        }
        if (!movesByLeaf.has(move.fromLeaf)) movesByLeaf.set(move.fromLeaf, [])
        appendOwnArrayItem(movesByLeaf.get(move.fromLeaf), move)
    }
    if (!movesByLeaf.size) return { source: text, report: [] }

    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const edits = []
    const report = []
    const appendNamespaces = []

    walkWithLets(ast, (node, lets) => {
        if (node.type !== 'Call') return
        const candidates = movesByLeaf.get(node.name)
        if (!candidates?.length) return

        const callIndex = src.indexAt(node.loc)
        if (callIndex === undefined) return
        const span = src.args(callIndex)
        if (!span) return

        if (node.namespace?.fromOverride) {
            const move = findOwnItem(candidates, m => m.fromNs === node.namespace.name)
            if (!move) return
            const nsSpan = fromNamespaceSpan(src.tokens, callIndex)
            if (!nsSpan) return
            appendOwnArrayItem(edits, { start: src.start(nsSpan.nsStart), end: src.end(nsSpan.nsEnd), text: move.toNs })
            if (move.fromLeaf !== move.toLeaf) {
                appendOwnArrayItem(edits, { start: src.start(callIndex), end: src.end(callIndex), text: move.toLeaf })
            }
            appendOwnArrayItem(report, {
                kind: 'renameEffect',
                line: node.loc.line,
                from: move.from,
                to: move.to,
                note: `Migrated ${move.from} to ${move.to}.`
            })
            return
        }

        const prevTok = previousSignificant(src.tokens, callIndex)
        const isChainHead = prevTok?.type !== 'DOT'
        if (isChainHead && lets.has(node.name)) return

        let matched = null
        let fromIdx = Infinity
        for (const move of ownArrayItems(candidates)) {
            const idx = ownIndexOf(searchOrder, move.fromNs)
            if (idx !== -1 && idx < fromIdx) {
                fromIdx = idx
                matched = move
            }
        }
        if (!matched) return

        const hasCustomBeforeFrom = someOwnArray(copyArrayRange(searchOrder, 0, fromIdx), ns => !migrationBuiltin(ns, revision))
        const toIdx = ownIndexOf(searchOrder, matched.toNs)
        const hasCustomBeforeTo = toIdx !== -1 && someOwnArray(copyArrayRange(searchOrder, 0, toIdx), ns => !migrationBuiltin(ns, revision))

        if (!hasCustomBeforeFrom) {
            if (toIdx !== -1 && !hasCustomBeforeTo && matched.fromLeaf === matched.toLeaf) {
                return
            }
            if (matched.fromLeaf === matched.toLeaf) {
                appendOwnArrayItem(edits, { start: src.start(callIndex), end: src.start(callIndex), text: `from(${matched.toNs}, ` })
            } else {
                appendOwnArrayItem(edits, { start: src.start(callIndex), end: src.end(callIndex), text: `from(${matched.toNs}, ${matched.toLeaf}` })
            }
            appendOwnArrayItem(edits, { start: src.end(span.close), end: src.end(span.close), text: ')' })
            appendOwnArrayItem(report, {
                kind: 'renameEffect',
                line: node.loc.line,
                from: matched.from,
                to: matched.to,
                note: `Migrated ${matched.from} to ${matched.to}.`
            })
        } else if (toIdx === -1 && matched.fromLeaf === matched.toLeaf) {
            if (!includesOwnItem(appendNamespaces, matched.toNs)) {
                appendOwnArrayItem(appendNamespaces, matched.toNs)
            }
            appendOwnArrayItem(report, {
                kind: 'renameEffect',
                line: node.loc.line,
                from: matched.from,
                to: matched.to,
                note: `Added ${matched.toNs} to search so ${matched.from} resolves to ${matched.to} when not shadowed.`
            })
        }
    })

    if (appendNamespaces.length && header.search?.last !== undefined && header.search.last >= 0) {
        const at = src.end(header.search.last)
        appendOwnArrayItem(edits, { start: at, end: at, text: `, ${joinOwnArray(appendNamespaces, ', ')}` })
    }

    return { source: applyEdits(parseable, edits, text, header), report }
}

// Discrete parameters converted from float to int at migration revision 3.
const DISCRETE_INT_TARGETS = freezeTable({
    bloom: Object.freeze({
        ns: 'filter',
        effect: 'filter.bloom',
        argNames: Object.freeze(['threshold', 'softKnee', 'intensity', 'radius', 'taps', 'tint']),
        params: Object.freeze([
            Object.freeze({ param: 'radius', positionalIndex: 3, min: 1, max: 128 })
        ])
    }),
    blur: Object.freeze({
        ns: 'filter',
        effect: 'filter.blur',
        argNames: Object.freeze(['radiusX', 'radiusY']),
        params: Object.freeze([
            Object.freeze({ param: 'radiusX', positionalIndex: 0, min: 0, max: 50 }),
            Object.freeze({ param: 'radiusY', positionalIndex: 1, min: 0, max: 50 })
        ])
    }),
    historicPalette: Object.freeze({
        ns: 'filter',
        effect: 'filter.historicPalette',
        argNames: Object.freeze(['index', 'rotation', 'offset', 'repeat', 'alpha', 'smoothness']),
        params: Object.freeze([
            Object.freeze({ param: 'offset', positionalIndex: 2, min: 0, max: 100 })
        ])
    }),
    lighting: Object.freeze({
        ns: 'filter',
        effect: 'filter.lighting',
        argNames: Object.freeze(['normalStrength', 'smoothing', 'diffuseColor', 'specularColor', 'specularIntensity', 'shininess', 'ambientColor', 'lightDirection', 'reflection', 'refraction', 'aberration', 'heightMap']),
        params: Object.freeze([
            Object.freeze({ param: 'shininess', positionalIndex: 5, min: 8, max: 256 })
        ])
    }),
    palette: Object.freeze({
        ns: 'filter',
        effect: 'filter.palette',
        argNames: Object.freeze(['index', 'rotation', 'offset', 'repeat', 'alpha']),
        params: Object.freeze([
            Object.freeze({ param: 'offset', positionalIndex: 2, min: 0, max: 100 })
        ])
    }),
    pixelSort: Object.freeze({
        ns: 'filter',
        effect: 'filter.pixelSort',
        argNames: Object.freeze(['angled', 'darkest', 'wrap', 'alpha']),
        params: Object.freeze([
            Object.freeze({ param: 'angled', positionalIndex: 0, min: -180, max: 180 })
        ])
    }),
    seamless: Object.freeze({
        ns: 'filter',
        effect: 'filter.seamless',
        argNames: Object.freeze(['blend', 'repeat', 'curve']),
        params: Object.freeze([
            Object.freeze({ param: 'repeat', positionalIndex: 1, min: 1, max: 10 })
        ])
    }),
    tetraColorArray: Object.freeze({
        ns: 'filter',
        effect: 'filter.tetraColorArray',
        argNames: Object.freeze(['colorMode', 'colorCount', 'positionMode', 'color0', 'color1', 'color2', 'color3', 'color4', 'color5', 'color6', 'color7', 'pos0', 'pos1', 'pos2', 'pos3', 'pos4', 'pos5', 'pos6', 'pos7', 'rotation', 'repeat', 'offset', 'alpha', 'smoothness']),
        params: Object.freeze([
            Object.freeze({ param: 'repeat', positionalIndex: 20, min: 0, max: 10 })
        ])
    }),
    tetraCosine: Object.freeze({
        ns: 'filter',
        effect: 'filter.tetraCosine',
        argNames: Object.freeze(['colorMode', 'offsetR', 'offsetG', 'offsetB', 'ampR', 'ampG', 'ampB', 'freqR', 'freqG', 'freqB', 'phaseR', 'phaseG', 'phaseB', 'rotation', 'repeat', 'offset', 'alpha']),
        params: Object.freeze([
            Object.freeze({ param: 'repeat', positionalIndex: 14, min: 0, max: 10 })
        ])
    }),
    text: Object.freeze({
        ns: 'filter',
        effect: 'filter.text',
        argNames: Object.freeze(['text', 'font', 'size', 'posX', 'posY', 'rotation', 'color', 'matteColor', 'matteOpacity', 'justify', 'style']),
        params: Object.freeze([
            Object.freeze({ param: 'rotation', positionalIndex: 5, min: -180, max: 180 })
        ])
    }),
    tile: Object.freeze({
        ns: 'filter',
        effect: 'filter.tile',
        argNames: Object.freeze(['symmetry', 'scale', 'offsetX', 'offsetY', 'angle', 'repeat', 'aspectLens']),
        params: Object.freeze([
            Object.freeze({ param: 'angle', positionalIndex: 4, min: 0, max: 360 }),
            Object.freeze({ param: 'repeat', positionalIndex: 5, min: 1, max: 10 })
        ])
    }),
    wormhole: Object.freeze({
        ns: 'filter',
        effect: 'filter.wormhole',
        argNames: Object.freeze(['kink', 'stride', 'rotation', 'wrap', 'alpha']),
        params: Object.freeze([
            Object.freeze({ param: 'rotation', positionalIndex: 2, min: -180, max: 180 })
        ])
    }),
    flow3d: Object.freeze({
        ns: 'filter3d',
        effect: 'filter3d.flow3d',
        argNames: Object.freeze(['volumeSize', 'behavior', 'density', 'stride', 'strideDeviation', 'kink', 'intensity', 'inputIntensity', 'lifetime']),
        params: Object.freeze([
            Object.freeze({ param: 'density', positionalIndex: 2, min: 1, max: 100 }),
            Object.freeze({ param: 'intensity', positionalIndex: 6, min: 0, max: 100 }),
            Object.freeze({ param: 'inputIntensity', positionalIndex: 7, min: 0, max: 100 }),
            Object.freeze({ param: 'lifetime', positionalIndex: 8, min: 0, max: 60 })
        ])
    }),
    palette3d: Object.freeze({
        ns: 'filter3d',
        effect: 'filter3d.palette3d',
        argNames: Object.freeze(['volumeSize', 'index', 'rotation', 'offset', 'repeat', 'alpha']),
        params: Object.freeze([
            Object.freeze({ param: 'offset', positionalIndex: 3, min: 0, max: 100 })
        ])
    }),
    dla: Object.freeze({
        ns: 'points',
        effect: 'points.dla',
        argNames: Object.freeze(['heightTex', 'diffuseTex', 'stateSize', 'anchorDensity', 'stride', 'inputWeight', 'decay', 'deposit', 'attrition', 'matteOpacity']),
        aliases: Object.freeze({'fieldTex':'heightTex'}),
        params: Object.freeze([
            Object.freeze({ param: 'stride', positionalIndex: 4, min: 1, max: 50 }),
            Object.freeze({ param: 'inputWeight', positionalIndex: 5, min: 0, max: 100 })
        ])
    }),
    flock: Object.freeze({
        ns: 'points',
        effect: 'points.flock',
        argNames: Object.freeze(['diffuseTex', 'separation', 'alignment', 'cohesion', 'perceptionRadius', 'separationRadius', 'maxSpeed', 'maxForce', 'boundaryMode', 'wallMargin', 'noiseWeight']),
        params: Object.freeze([
            Object.freeze({ param: 'perceptionRadius', positionalIndex: 4, min: 10, max: 200 }),
            Object.freeze({ param: 'separationRadius', positionalIndex: 5, min: 5, max: 100 }),
            Object.freeze({ param: 'wallMargin', positionalIndex: 9, min: 10, max: 200 })
        ])
    }),
    flow: Object.freeze({
        ns: 'points',
        effect: 'points.flow',
        argNames: Object.freeze(['heightTex', 'diffuseTex', 'stateSize', 'behavior', 'stride', 'strideDeviation', 'kink', 'quantize', 'inputWeight']),
        aliases: Object.freeze({'fieldTex':'heightTex'}),
        params: Object.freeze([
            Object.freeze({ param: 'stride', positionalIndex: 4, min: 1, max: 1000 }),
            Object.freeze({ param: 'inputWeight', positionalIndex: 8, min: 0, max: 100 })
        ])
    }),
    heightGrid: Object.freeze({
        ns: 'points',
        effect: 'points.heightGrid',
        argNames: Object.freeze(['heightTex', 'diffuseTex', 'gridScale', 'heightScale', 'heightOffset']),
        params: Object.freeze([
            Object.freeze({ param: 'gridScale', positionalIndex: 2, min: 1, max: 400 })
        ])
    }),
    hydraulic: Object.freeze({
        ns: 'points',
        effect: 'points.hydraulic',
        argNames: Object.freeze(['heightTex', 'diffuseTex', 'stride', 'quantize', 'inverse', 'inputWeight']),
        params: Object.freeze([
            Object.freeze({ param: 'stride', positionalIndex: 2, min: 1, max: 1000 }),
            Object.freeze({ param: 'inputWeight', positionalIndex: 5, min: 0, max: 100 })
        ])
    }),
    lenia: Object.freeze({
        ns: 'points',
        effect: 'points.lenia',
        argNames: Object.freeze(['diffuseTex', 'muK', 'sigmaK', 'muG', 'sigmaG', 'repulsion', 'dt', 'searchRadius', 'depositAmount']),
        params: Object.freeze([
            Object.freeze({ param: 'searchRadius', positionalIndex: 7, min: 5, max: 40 })
        ])
    }),
    life: Object.freeze({
        ns: 'points',
        effect: 'points.life',
        argNames: Object.freeze(['diffuseTex', 'stateSize', 'typeCount', 'attractionScale', 'repulsionScale', 'minRadius', 'maxRadius', 'maxSpeed', 'friction', 'boundaryMode', 'matrixSeed', 'symmetricForces', 'useTypeColor']),
        params: Object.freeze([
            Object.freeze({ param: 'matrixSeed', positionalIndex: 10, min: 0, max: 1000 })
        ])
    }),
    physarum: Object.freeze({
        ns: 'points',
        effect: 'points.physarum',
        argNames: Object.freeze(['heightTex', 'diffuseTex', 'moveSpeed', 'turnSpeed', 'sensorAngle', 'sensorDistance', 'inputWeight', 'deposit', 'decay', 'resetState']),
        aliases: Object.freeze({'fieldTex':'heightTex'}),
        params: Object.freeze([
            Object.freeze({ param: 'inputWeight', positionalIndex: 6, min: 0, max: 100 })
        ])
    }),
    meshRender: Object.freeze({
        ns: 'render',
        effect: 'render.meshRender',
        argNames: Object.freeze(['scale', 'offsetX', 'offsetY', 'offsetZ', 'rotateX', 'rotateY', 'rotateZ', 'viewScale', 'posX', 'posY', 'lightDirection', 'diffuseColor', 'diffuseIntensity', 'specularColor', 'specularIntensity', 'shininess', 'ambientColor', 'rimIntensity', 'rimPower', 'meshColor', 'bgColor', 'bgAlpha', 'wireframe']),
        params: Object.freeze([
            Object.freeze({ param: 'shininess', positionalIndex: 15, min: 1, max: 256 })
        ])
    }),
    renderLit3d: Object.freeze({
        ns: 'render',
        effect: 'render.renderLit3d',
        argNames: Object.freeze(['volumeSize', 'shape', 'threshold', 'invert', 'orbitSpeed', 'cameraPosition', 'bgColor', 'bgAlpha', 'lightDirection', 'diffuseColor', 'diffuseIntensity', 'specularColor', 'specularIntensity', 'shininess', 'rimIntensity', 'rimPower', 'ambientColor']),
        params: Object.freeze([
            Object.freeze({ param: 'shininess', positionalIndex: 13, min: 1, max: 256 })
        ])
    }),
    modPattern: Object.freeze({
        ns: 'synth',
        effect: 'synth.modPattern',
        argNames: Object.freeze(['shape1', 'scale1', 'repeat1', 'shape2', 'scale2', 'repeat2', 'shape3', 'scale3', 'repeat3', 'blend', 'smoothing', 'animMode', 'speed']),
        params: Object.freeze([
            Object.freeze({ param: 'repeat1', positionalIndex: 2, min: 0, max: 20 }),
            Object.freeze({ param: 'repeat2', positionalIndex: 5, min: 0, max: 10 }),
            Object.freeze({ param: 'repeat3', positionalIndex: 8, min: 0, max: 5 })
        ])
    }),
    osc2d: Object.freeze({
        ns: 'synth',
        effect: 'synth.osc2d',
        argNames: Object.freeze(['oscType', 'freq', 'speed', 'rotation', 'seed']),
        params: Object.freeze([
            Object.freeze({ param: 'rotation', positionalIndex: 3, min: -180, max: 180 })
        ])
    })
})

// Import can precede effect registration. Keep positional argument names
// through each standard enum slot. Registered signatures take precedence.
// The value of color.hsv is 2, which means srgb on noise and hsv on bitwise.
function colorSlots(preceding, choices = { mono: 0, rgb: 1 }) {
    return [...ownArrayItems(mapOwnArray(preceding, name => ({ name }))), { name: 'colorMode', choices }]
}

const STANDARD_SLOTS = freezeTable({
    'filter.channel': [{ name: 'channel', enum: 'channel' }],
    'filter.palette': [{ name: 'index', enum: 'palette' }],
    'filter3d.palette3d': [{ name: 'volumeSize' }, { name: 'index', enum: 'palette' }],
    'synth.osc2d': [{ name: 'oscType', enum: 'oscType' }],
    'synth.noise': colorSlots(
        ['type', 'octaves', 'scaleX', 'scaleY', 'seed', 'wrap', 'ridges', 'loopOffset', 'loopScale', 'speed'],
        { mono: 0, rgb: 1, srgb: 2, oklab: 3, hsv: 4 }),
    'synth.bitwise': colorSlots(
        ['operation', 'mask', 'scale', 'rotation', 'offsetX', 'offsetY', 'seed', 'speed'],
        { mono: 0, rgb: 1, hsv: 2 }),
    'synth.perlin': colorSlots(['scale', 'octaves']),
    'filter.glyphMap': colorSlots(['cellSize', 'seed']),
    'filter.sine': colorSlots(['amount']),
    'synth3d.cell3d': colorSlots(['volumeSize', 'metric', 'scale', 'variation', 'seed']),
    'synth3d.noise3d': colorSlots(['volumeSize', 'scale', 'octaves']),
    'synth3d.shape3d': colorSlots(['volumeSize'])
})

function migrateBareEnumMembers(text) {
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)
    const edits = new Map()
    let src
    walkWithLets(ast, (call, lets) => {
        if (call.type === 'Call' && !call.namespace?.fromOverride && lets.has(call.name)) {
            src ??= new Source(parseable)
            if (previousSignificant(src.tokens, src.indexAt(call.loc))?.type !== 'DOT') return
        }
        for (const { 0: node, 1: spec } of ownArrayItems(mapEntriesToOwnArray(enumArguments(call, ast.namespace.searchOrder, STANDARD_SLOTS)))) {
            const bare = bareMemberName(node, spec)
            if (bare === undefined || !node.position) continue
            const { start, end } = node.position
            MAP_SET.call(edits, start, { start, end, text: bare })
        }
    })
    return { source: applyEdits(parseable, mapValuesToOwnArray(edits), text, header), report: [] }
}

function isPlainNumberSpan(tokens, startIndex, endIndex) {
    let seenNumber = false
    for (let i = startIndex; i <= endIndex; i++) {
        const tok = tokens[i]
        if (!tok || tok.type === 'COMMENT') continue
        if (!seenNumber && (tok.type === 'PLUS' || tok.type === 'MINUS')) continue
        if (!seenNumber && tok.type === 'NUMBER') {
            seenNumber = true
            continue
        }
        return false
    }
    return seenNumber
}

/**
 * Rewrite saved float literals on parameters promoted from `float` to `int`
 * at revision 3 using the same binary64 Math.round + range clamp + +0 rule as
 * the validator. Non-literal expressions (rand, pick, osc, midi, audio, vars)
 * and non-representable numbers (|round(x)| >= 2^24) are left untouched.
 */
function migrateDiscreteInts(text) {
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const edits = []
    const report = []

    walkWithLets(ast, (node, lets) => {
        if (node.type !== 'Call') return
        const target = DISCRETE_INT_TARGETS[node.name]
        if (!target) return

        const callIndex = src.indexAt(node.loc)
        if (callIndex === undefined) return
        const span = src.args(callIndex)
        if (!span) return

        if (node.namespace?.fromOverride) {
            if (node.namespace.name !== target.ns) return
        } else {
            const prevTok = previousSignificant(src.tokens, callIndex)
            const isChainHead = prevTok?.type !== 'DOT'
            if (isChainHead && lets.has(node.name)) return
            if (!includesOwnItem(searchOrder, target.ns)) return
        }

        // Mirror validator.js bindArguments: collect keyword-filled canonical slots first,
        // then consume positional arguments in source order against unfilled slots.
        const kwSlots = new Set()
        const aliasMap = target.aliases || null
        for (const item of ownArrayItems(span.items)) {
            if (!item.name) continue
            const canonical = (aliasMap && Object.hasOwn(aliasMap, item.name) && aliasMap[item.name]) || item.name
            kwSlots.add(canonical)
        }
        const unfilledSlots = filterOwnArray(target.argNames, (name) => !kwSlots.has(name))

        let posIndex = 0
        for (const item of ownArrayItems(span.items)) {
            let paramName = null
            let astArg = null
            if (item.name) {
                paramName = (aliasMap && aliasMap[item.name]) || item.name
                astArg = node.kwargs?.[item.name] ?? node.kwargs?.[paramName]
            } else {
                const currentPos = posIndex++
                paramName = unfilledSlots[currentPos] ?? null
                astArg = node.args?.[currentPos]
            }
            if (!paramName) continue
            const paramSpec = findOwnItem(target.params, (p) => p.param === paramName) || null
            if (!paramSpec) continue

            if (!astArg || astArg.type !== 'Number') continue
            if (!isPlainNumberSpan(src.tokens, item.value, item.last)) continue

            const raw = astArg.value
            const coerced = coerceDiscreteInt(raw, { min: paramSpec.min, max: paramSpec.max })
            if (!coerced.ok) {
                appendOwnArrayItem(report, {
                    kind: 'discreteInt',
                    line: node.loc.line,
                    effect: target.effect,
                    param: paramSpec.param,
                    value: raw,
                    note: `${target.effect}.${paramSpec.param} value ${raw} cannot be represented as an exact integer and was left unchanged.`
                })
                continue
            }

            const replacement = String(coerced.value)
            const currentText = src.slice(item.value, item.last)
            if (currentText === replacement) continue

            appendOwnArrayItem(edits, { start: src.start(item.value), end: src.end(item.last), text: replacement })
            appendOwnArrayItem(report, {
                kind: 'discreteInt',
                line: node.loc.line,
                effect: target.effect,
                param: paramSpec.param,
                from: raw,
                to: coerced.value,
                note: `Migrated ${target.effect}.${paramSpec.param} from ${raw} to ${coerced.value}.`
            })
        }
    })

    return { source: applyEdits(parseable, edits, text, header), report }
}

function removeArgumentRuns(src, span, removed, edits) {
    // Delete a run of adjacent arguments together so its separators
    // cannot overlap. Keep untouched arguments and their comments.
    const items = span.items
    const itemCount = safeArrayLength(items)
    for (let i = 0; i < itemCount; i++) {
        const first = items[i]
        if (!removed.has(first)) continue
        const prev = i > 0 ? items[i - 1] : undefined
        while (i + 1 < itemCount && removed.has(items[i + 1])) i++
        const next = i + 1 < itemCount ? items[i + 1] : undefined
        if (next) appendOwnArrayItem(edits, { start: src.start(first.lead), end: src.start(next.lead), text: '' })
        else if (prev) {
            const start = src.start(previousSignificant(src.tokens, first.lead, true))
            appendOwnArrayItem(edits, { start, end: src.end(items[i].last), text: '' })
        } else appendOwnArrayItem(edits, { start: src.end(span.open), end: src.start(span.close), text: '' })
    }
    return filterOwnArray(span.items, item => !removed.has(item))
}

/**
 * Rename input-texture keyword arguments declared as `renameParam` entries at
 * this revision. Rewrites only keyword identifier tokens so all formatting,
 * comments, and other arguments stay byte-identical.
 */
function migrateInputTextures(text, { renamesFor, revision }) {
    const rawRenames = renamesFor('renameParam', revision)
    if (!rawRenames.length) return { source: text, report: [] }

    const renamesByLeaf = new Map()
    for (const entry of ownArrayItems(rawRenames)) {
        const dot = entry.op.lastIndexOf('.')
        if (dot <= 0) continue
        const ns = entry.op.slice(0, dot)
        const leaf = entry.op.slice(dot + 1)
        if (!renamesByLeaf.has(leaf)) renamesByLeaf.set(leaf, new Map())
        const nsMap = renamesByLeaf.get(leaf)
        if (!nsMap.has(ns)) nsMap.set(ns, new Map())
        nsMap.get(ns).set(entry.from, entry.to)
    }
    if (!renamesByLeaf.size) return { source: text, report: [] }

    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const edits = []
    const report = []

    walkWithLets(ast, (node, lets) => {
        if (node.type !== 'Call') return
        const nsMap = renamesByLeaf.get(node.name)
        if (!nsMap?.size) return

        const callIndex = src.indexAt(node.loc)
        if (callIndex === undefined) return
        const span = src.args(callIndex)
        if (!span?.items.length) return

        let matchedNs = null
        if (node.namespace?.fromOverride) {
            if (nsMap.has(node.namespace.name)) matchedNs = node.namespace.name
        } else {
            const prevTok = previousSignificant(src.tokens, callIndex)
            const isChainHead = prevTok?.type !== 'DOT'
            if (isChainHead && lets.has(node.name)) return
            const hasRegisteredOps = Object.keys(ops).length > 0
            for (const ns of ownArrayItems(searchOrder)) {
                if (hasRegisteredOps && ops[`${ns}.${node.name}`]) {
                    if (nsMap.has(ns)) matchedNs = ns
                    break
                }
                if (!BUILTIN_PRE_MOVE_NAMESPACES.has(ns)) {
                    if (!hasRegisteredOps) break
                    continue
                }
                if (nsMap.has(ns)) {
                    matchedNs = ns
                    break
                }
            }
        }
        if (!matchedNs) return

        const paramMap = nsMap.get(matchedNs)
        const presentNames = setFromOwnArray(mapOwnArray(filterOwnArray(span.items, item => item.name), item => item.name))

        const removed = new Set()
        for (const item of ownArrayItems(span.items)) {
            if (!item.name) continue
            const to = paramMap.get(item.name)
            if (!to) continue
            if (presentNames.has(to)) {
                removed.add(item)
            } else {
                appendOwnArrayItem(edits, { start: src.start(item.first), end: src.end(item.first), text: to })
                presentNames.add(to)
            }
            appendOwnArrayItem(report, {
                kind: 'renameParam',
                line: node.loc.line,
                op: `${matchedNs}.${node.name}`,
                from: item.name,
                to,
                note: `Renamed '${item.name}' to '${to}' on ${matchedNs}.${node.name}.`
            })
        }
        removeArgumentRuns(src, span, removed, edits)
    })

    return { source: applyEdits(parseable, edits, text, header), report }
}

// The parser binds positionals to the slots that no keyword filled, even
// when a keyword lies between two positionals. Use the saved call's layout.
function positionalNames(span, order, renames = new Map()) {
    const filled = setFromOwnArray(mapOwnArray(span.items, i => MAP_GET.call(renames, i.name) ?? i.name))
    return filterOwnArray(order, key => !SET_HAS.call(filled, MAP_GET.call(renames, key) ?? key))
}

// Tiles stored turns. Literal values become degrees. Automation endpoints
// select fractions of the consumer range, so hue keeps its binding verbatim.
// A signed rotation binding can shift by half a turn only if its entire
// interval lies on one side of the discontinuity. Never clip it to fit.
function tileDegrees(src, item, node, target, resolveLet, report) {
    const signed = target === 'rotation'
    const degrees = v => {
        const d = 360 * Math.min(1, Math.max(0, v))
        return formatNumber(signed && d > 180 ? d - 360 : d)
    }
    const read = value => {
        if (value?.type === 'Ident') value = resolveLet(value)
        if (value?.type === 'Number' && Number.isFinite(value.value)) {
            return { kind: 'number', value: Math.min(1, Math.max(0, value.value)) }
        }
        if (!DESCRIPTORS.has(value?.type)) return null
        const index = src.indexAt(value.loc)
        const span = index === undefined ? null : src.args(index)
        if (!span) return null
        // Only the output endpoints change. Preserve device selectors,
        // oscillator phase offsets, speed and seeds.
        const order = value.type === 'Oscillator' ? ['type', 'min', 'max', 'speed', 'offset', 'seed']
            : value.type === 'Midi' ? ['channel', 'mode', 'min', 'max', 'sensitivity'] : ['band', 'min', 'max']
        const open = positionalNames(span, order)
        let nextPosition = 0
        const fields = {}
        for (const arg of ownArrayItems(span.items)) {
            const name = arg.name ?? (nextPosition < open.length ? open[nextPosition++] : undefined)
            if (name !== 'min' && name !== 'max') continue
            arg.name = name
            fields[name] = read(value[name])
            if (!fields[name]) return null
        }
        return { kind: 'descriptor', node: value, index, span, fields }
    }
    const value = node?.type === 'Ident' ? resolveLet(node) : node
    if (!value) return null
    if (value.type === 'Number' && Number.isFinite(value.value)) return degrees(value.value)
    if (DESCRIPTORS.has(value.type)) {
        if (!signed) return src.valueText(item)
        const binding = read(value)
        if (!binding) return null
        const { 0: lo, 1: hi } = intervalOf(binding)
        if (lo < 0.5 && hi > 0.5) return null
        const remap = remapOf(360, hi > 0.5 ? -360 : 0, { min: 0, max: 1 }, { min: -180, max: 180 })
        return remapText(src, binding, remap, target, { id: 'tiles', line: value.loc.line }, report)
    }
    // Preserve the random call and its position in the draw tree. Wrapping
    // it in multiplication would give the draw a different operand key.
    if (node.type === 'Random' && (node.fn === 'rand' || node.fn === 'pick')) {
        const at = src.indexAt(node.loc)
        const span = at === undefined ? null : src.args(at)
        if (!span) return null
        const edits = []
        const numbers = []
        let pos = 0
        for (const arg of ownArrayItems(span.items)) {
            if (arg.name === 'seed') continue
            const n = arg.name ? node.kwargs?.[arg.name] : node.args[pos++]
            if (n?.type !== 'Number' || !Number.isFinite(n.value) || n.value < 0 || n.value > 1) return null
            appendOwnArrayItem(numbers, n.value)
            appendOwnArrayItem(edits, { start: src.start(arg.value) - src.start(item.value), end: src.end(arg.last) - src.start(item.value), text: degrees(n.value) })
        }
        if (node.fn === 'rand') {
            if (!numbers.length && !signed) {
                const point = src.end(span.open) - src.start(item.value)
                appendOwnArrayItem(edits, { start: point, end: point, text: span.items.length ? '0, 360, ' : '0, 360' })
            } else if (numbers.length !== 2) return null
            else if (signed && Math.max(...ownArrayItems(numbers)) > 0.5) {
                if (Math.min(...ownArrayItems(numbers)) < 0.5) return null
                // At half a turn either sign is exact. Keep this interval
                // continuous on the negative side of the signed range.
                forEachOwnArray(numbers, (n, i) => {
                    if (n === 0.5) edits[i].text = '-180'
                })
            }
        }
        return applyEdits(src.valueText(item), edits, '', {})
    }
    return null
}

// Revision 12 converts Tiles' turn inputs to degrees and retires the
// VJ band controls. Only backdrop is a direct input rename.
function migrateCollectionInputs(text, { renamesFor, revision }) {
    const tileInputs = mapFromOwnEntries(mapOwnArray(Object.entries(TILE_TURN_INPUTS), ({ 0: to, 1: from }) => [from, to]))
    const moved = mapFromOwnEntries(mapOwnArray(renamesFor('renameEffect', 11), e => [e.from, e.to]))
    const targets = new Map()
    for (const original of ownArrayItems(TILE_TURN_OPS)) {
        const op = MAP_GET.call(moved, original) ?? original
        MAP_SET.call(targets, op, tileInputs)
    }
    for (const e of ownArrayItems(renamesFor('renameParam', revision))) {
        if (e.op.startsWith('vj.')) {
            MAP_SET.call(targets, e.op, mapFromOwnEntries([[e.from, e.to]]))
        }
    }

    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const edits = []
    const report = []
    let bindings
    const letBindings = () => bindings ??= analyzeClassicLetBindings(ast, src)
    const resolveLet = node => {
        const { infoByDecl } = letBindings()
        const seen = new Set()
        while (node?.type === 'Ident') {
            if (seen.has(node)) return null
            seen.add(node)
            const owners = filterOwnArray(mapValuesToOwnArray(infoByDecl), info => includesOwnItem(info.identUses, node) ||
                someOwnArray(info.aliases, alias => alias.expr === node))
            if (owners.length !== 1 || owners[0].overriddenByUse) return null
            node = owners[0].node.expr
        }
        return node
    }

    // resolveCall only substitutes effect bindings. Calls that share a
    // name with a scalar or another value still resolve through the catalog.
    let valueCalls
    const callsThroughValue = node => {
        if (!valueCalls) {
            valueCalls = new Set()
            const { infoByDecl, collectTransitiveAliases } = letBindings()
            for (const { 0: decl, 1: info } of ownArrayItems(mapEntriesToOwnArray(infoByDecl))) {
                if (decl.expr?.type === 'Ident' || decl.expr?.type === 'Call') continue
                for (const call of ownArrayItems(info.calls)) SET_ADD.call(valueCalls, call.node)
                for (const alias of ownArrayItems(collectTransitiveAliases(decl))) {
                    for (const call of ownArrayItems(MAP_GET.call(infoByDecl, alias).calls)) SET_ADD.call(valueCalls, call.node)
                }
            }
        }
        return valueCalls.has(node)
    }

    const retired = (ns, key) => ns === 'vj' && includesOwnItem(['bass', 'mid', 'treble'], key)
    const rewriteArguments = (node, span, matchedNs, name, paramMap, slots) => {
        const presentNames = setFromOwnArray(mapOwnArray(filterOwnArray(span.items, item => item.name), item => item.name))
        const removed = new Set()
        let pos = 0

        for (const item of ownArrayItems(span.items)) {
            const from = item.name ?? slots[pos]
            const value = item.name ? node.kwargs?.[from] : node.args?.[pos++]
            if (retired(matchedNs, from)) {
                removed.add(item)
                appendOwnArrayItem(report, {
                    kind: 'droppedParam', line: node.loc.line, effect: `vj/${name}`,
                    input: from, value: src.valueText(item),
                    note: `Dropped the retired ${from} input of vj/${name}.`
                })
                continue
            }
            const to = paramMap.get(from)
            if (!to) continue
            if (presentNames.has(to)) {
                removed.add(item)
            } else {
                if (item.name) appendOwnArrayItem(edits, { start: src.start(item.first), end: src.end(item.first), text: to })
                if (matchedNs === 'tiles') {
                    const replacement = tileDegrees(src, item, value, to, resolveLet, report)
                    if (replacement === null) {
                        appendOwnArrayItem(report, {
                            kind: 'failed', effect: matchedNs + '/' + name, line: node.loc.line,
                            input: from, value: src.valueText(item), conversion: from + ' in turns to ' + to + ' in degrees',
                            note: 'This input cannot be converted to degrees without changing its values. The original program is preserved.'
                        })
                        continue
                    }
                    if (replacement !== src.valueText(item)) {
                        appendOwnArrayItem(edits, { start: src.start(item.value), end: src.end(item.last), text: replacement })
                    }
                }
                presentNames.add(to)
            }
            if (matchedNs === 'vj') appendOwnArrayItem(report, {
                kind: 'renameParam',
                line: node.loc.line,
                op: `${matchedNs}.${name}`,
                from,
                to,
                note: `Renamed '${from}' to '${to}' on ${matchedNs}.${name}.`
            })
        }
        return removeArgumentRuns(src, span, removed, edits)
    }

    walkWithLets(ast, (statement, lets) => {
        // A bare effect binding supplies no arguments until its name is called.
        const bare = statement.type === 'VarAssign' && statement.expr?.type === 'Ident'
        const node = bare ? statement.expr : statement
        if (!bare && node.type !== 'Call') return
        const matches = ns => targets.has(ns + '.' + node.name)
        if (!matches('tiles') && !matches('vj')) return

        const loc = bare ? { line: node.position.line, col: node.position.column } : node.loc
        const callIndex = src.indexAt(loc)
        if (callIndex === undefined) return
        const span = bare ? { items: [] } : src.args(callIndex)
        if (!span) return

        let matchedNs = null
        if (node.namespace?.fromOverride) {
            if (matches(node.namespace.name)) matchedNs = node.namespace.name
        } else {
            if (lets.has(node.name) && !callsThroughValue(node)) return
            for (const ns of ownArrayItems(searchOrder)) {
                if (ops[`${ns}.${node.name}`]) {
                    if (matches(ns)) matchedNs = ns
                    break
                }
                if (!migrationBuiltin(ns, revision)) break
                if (matches(ns)) {
                    matchedNs = ns
                    break
                }
            }
        }
        if (!matchedNs) return

        const paramMap = targets.get(matchedNs + '.' + node.name)
        const order = matchedNs === 'tiles'
            ? ['zoom', 'angle', 'phase', 'shape', 'relief', 'motion', 'hue']
            : ['zoom', 'phase', 'bass', 'mid', 'treble', 'hue', 'glow', 'backdrop']
        const slots = positionalNames(span, order, paramMap)
        const kept = rewriteArguments(node, span, matchedNs, node.name, paramMap, slots)

        // Keyword overrides and positionals can be supplied later, where a
        // let holding this effect is called. As in validator.resolveCall,
        // positionals append and use their own index unless one of the
        // written calls mixed positional arguments and keywords.
        const analysis = letBindings()
        const mixed = items => someOwnArray(items, item => item.name) && someOwnArray(items, item => !item.name)
        const uses = [{ node, span, slots, mixed: mixed(span.items), stillMixed: mixed(kept) }]
        // Each partial binding can enqueue further calls in this local worklist.
        for (let index = 0; index < uses.length; index++) {
            const use = uses[index]
            const decl = analysis.bindingOfExpr.get(use.node)
            if (!decl || !analysis.hasAnyCalls(decl)) continue
            const count = filterOwnArray(use.span.items, arg => !arg.name).length
            for (const alias of ownArrayItems([decl, ...ownArrayItems(analysis.collectTransitiveAliases(decl))])) {
                const info = analysis.infoByDecl.get(alias)
                const fail = () => appendOwnArrayItem(report, {
                    kind: 'failed', effect: matchedNs + '/' + node.name, line: alias.expr?.loc?.line ?? loc.line,
                    input: alias.name, value: 'let ' + alias.name, conversion: 'effect input migration',
                    note: 'The saved arguments bind to different inputs at different call sites. The original program is preserved.'
                })
                if (info.ambiguousCall || info.overriddenByUse) {
                    fail()
                    continue
                }
                for (const call of ownArrayItems(info.calls)) {
                    if (!call.span || call.node.namespace?.fromOverride) continue
                    const combined = { items: [...ownArrayItems(use.span.items), ...ownArrayItems(call.span.items)] }
                    const isMixed = use.mixed || mixed(call.span.items)
                    const merged = isMixed ? positionalNames(combined, order, paramMap) : order
                    if (someOwnArray(copyArrayRange(use.slots, 0, count), (slot, i) => slot !== merged[i])) {
                        fail()
                        continue
                    }
                    const retained = rewriteArguments(call.node, call.span, matchedNs, node.name, paramMap, copyArrayRange(merged, count))
                    const stillMixed = use.stillMixed || mixed(retained)
                    // Removing the only keyword from one side of a partial
                    // application can switch the compiler back to indexing.
                    if (isMixed && !stillMixed) {
                        const keep = key => !retired(matchedNs, key)
                        const indexed = filterOwnArray(order, keep)
                        const occupied = filterOwnArray(copyArrayRange(merged, 0, count + call.node.args.length), keep)
                        if (someOwnArray(occupied, (slot, i) => slot !== indexed[i])) {
                            fail()
                            continue
                        }
                    }
                    if (call.enclosingVarAssign) appendOwnArrayItem(uses, { node: call.node, span: combined, slots: merged, mixed: isMixed, stillMixed })
                }
            }
        }
    })

    if (someOwnArray(report, item => item.kind === 'failed')) return { source: text, report, failed: true }
    return { source: applyEdits(parseable, edits, text, header), report }
}

function signedEulerDegrees(m) {
    return mapOwnArray(eulerDegrees(m), d => {
        const s = d > 180 ? d - 360 : d
        return Math.abs(s) < 1e-9 ? 0 : s
    })
}

function isIdentityBasis(basis) {
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
            if (Math.abs(basis[r][c] - (r === c ? 1 : 0)) > 1e-6) return false
        }
    }
    return true
}

function lit3dViewBasis(ro) {
    const d = Math.hypot(ro[0], ro[1], ro[2])
    const forward = [-ro[0] / d, -ro[1] / d, -ro[2] / d]
    let worldUp = [0, 1, 0]
    if (Math.abs(forward[1]) > 0.999) {
        worldUp = [0, 0, Math.sign(forward[1])]
    }
    const right = normalize(cross(forward, worldUp))
    const up = cross(right, forward)
    const back = [-forward[0], -forward[1], -forward[2]]
    return { d, basis: [right, up, back] }
}

function readTopLevelCamera(cameraStatements, src, letValue) {
    if (!cameraStatements.length) return null
    const node = cameraStatements[0]?.chain?.[0] ?? null
    if (!node || node.type !== 'Call' || node.name !== 'camera') return null
    const kw = node.kwargs ?? {}
    const nodeIndex = src.indexAt(node.loc)
    const nodeSpan = nodeIndex === undefined ? null : src.args(nodeIndex)
    const items = mapFromOwnEntries(mapOwnArray(filterOwnArray((nodeSpan?.items ?? []), i => i.name), i => [i.name, i]))
    let unreadable = !nodeSpan || someOwnArray(nodeSpan.items, i => !i.name) ? 'camera' : null
    const valueOf = name => {
        const v = kw[name]
        return v?.type === 'Ident' ? letValue(v.name, items.get(name)?.value) : v
    }
    const number = p => p?.type === 'Number' ? p.value : p?.type === 'Unary' && p.arg?.type === 'Number' ? -p.arg.value : NaN
    const vec = (name, fallback) => {
        if (kw[name] === undefined) return fallback
        const v = valueOf(name)
        const parts = v?.type === 'ArrayLiteral' ? v.elements : v?.type === 'Call' && v.name === 'vec3' ? v.args : null
        const values = parts?.length === 3 ? mapOwnArray(parts, number) : null
        if (!values || someOwnArray(values, Number.isNaN)) {
            unreadable ??= name
            return fallback
        }
        return values
    }
    const pos = vec('pos', [0, 0, 5])
    const target = vec('target', [0, 0, 0])
    const up = vec('up', [0, 1, 0])
    let fov = 60
    let fovBound = false
    if (kw.fov !== undefined) {
        const fv = valueOf('fov')
        const n = number(fv)
        if (!Number.isNaN(n)) fov = n
        else if (fv && DESCRIPTORS.has(fv.type)) fovBound = true
        else unreadable ??= 'fov'
    }
    let height = 2
    if (kw.height !== undefined) {
        height = number(valueOf('height'))
        if (Number.isNaN(height)) unreadable ??= 'height'
    }
    if (unreadable) {
        const item = items.get(unreadable)
        return { node, unreadable, text: item ? src.valueText(item) : undefined }
    }
    if (cameraPointsCoincide(pos, target)) {
        return { node, unreadable: 'target', text: target, coincident: true }
    }
    const m = viewMatrix(new Float64Array(16), { pos, target, up })
    const axes = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]]
    const basis = mapOwnArray([0, 1, 2], row => [axes[0][row], axes[1][row], axes[2][row]])
    return { node, pos, target, up, fov, fovBound, height, basis, items }
}

/**
 * The camera rules for render/meshRender and render/renderLit3d (revision 5).
 *
 * - render/renderLit3d: converts literal `cameraPosition` to a rigid model
 *   transform (`rotation`, `translation`) and image `zoom` against the program
 *   camera, rotates `lightDirection` with the same model rotation, and keeps
 *   `orbitSpeed`. A bound or origin-interior `cameraPosition` fails under M3,
 *   preserving the original program and naming the conversion.
 * - render/meshRender: consolidates `offsetX/Y/Z` -> `offset`, `rotateX/Y/Z`
 *   (negated from 1.x's transposed matrices into right-handed degrees) ->
 *   `rotation`, `posX/Y` -> `translation`, and `viewScale` -> orthographic
 *   camera `height` (for mesh-only programs with literal `viewScale`) and
 *   `zoom`. Conflicts with any perspective renderer in the program fail under
 *   M3, preserving the original program and naming the conflicting renderer.
 *
 * @param {string} text
 * @returns {{source: string, report: object[], failed?: boolean}}
 */
export function migrateMeshAndLitCamera(text) {
    if (typeof text !== 'string') throw new TypeError('migrateMeshAndLitCamera() takes the program text')
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)
    const src = new Source(parseable)
    const report = []
    const edits = []

    const meshCalls = []
    const litCalls = []
    const other3dCalls = []
    const scenes = []
    const idents = []
    const letDefs = []
    walk(ast, node => {
        if (node.type === 'Call' && node.name === 'meshRender') appendOwnArrayItem(meshCalls, node)
        else if (node.type === 'Call' && node.name === 'renderLit3d') appendOwnArrayItem(litCalls, node)
        else if (node.type === 'Call' && RENDERERS[node.name]) appendOwnArrayItem(other3dCalls, node)
        else if (node.type === 'Call' && node.name === 'scene') appendOwnArrayItem(scenes, node)
        else if (node.type === 'Ident') appendOwnArrayItem(idents, node)
        else if (node.type === 'VarAssign') appendOwnArrayItem(letDefs, node)
    })

    if (!meshCalls.length && !litCalls.length) {
        return { source: text, report }
    }

    const cameraStatements = ast.cameraStatements ?? []

    // Build the same lexical let scope as migrateCamera.
    const pairs = bracePairs(src.tokens)
    const blockOf = i => {
        let inner = null
        for (const pair of ownArrayItems(pairs)) if (pair.open < i && i < pair.close && (!inner || pair.open > inner.open)) inner = pair
        return inner
    }
    const topLevel = setFromOwnArray(ast.vars ?? [])
    const unpaired = [...ownArrayItems(letDefs)]
    const lets = []
    forEachOwnArray(src.tokens, (t, index) => {
        if (t.type !== 'LET') return
        const nameIndex = src.next(index)
        const name = src.tokens[nameIndex]?.lexeme
        const exprIndex = src.next(src.next(nameIndex))
        const block = blockOf(index)
        const partName = block && previousSignificant(src.tokens, block.open, true)
        const partBody = Boolean(block) && src.tokens[previousSignificant(src.tokens, partName, true)]?.lexeme === 'part'
        const last = expressionLast(src, exprIndex, partBody)
        const within = d => {
            const at = src.indexAt(d.expr?.loc)
            return at !== undefined && at >= exprIndex && at <= last
        }
        const candidates = filterOwnArray(unpaired, d => d.name === name && topLevel.has(d) === (block === null))
        const def = findOwnItem(candidates, within) ?? findOwnItem(candidates, d => !d.expr?.loc)
        if (!def) return
        removeItem(unpaired, def)
        appendOwnArrayItem(lets, { def, name, index, exprIndex, last, start: src.start(index), end: src.end(last), block })
    })
    const before = (l, offset) => l.start < offset && !(offset >= src.start(l.exprIndex) && offset < l.end)
    const letFor = (name, offset, inBlock) => {
        const named = filterOwnArray(lets, l => l.name === name)
        if (!named.length) return null
        if (inBlock) return named.length === 1 && before(named[0], offset) ? named[0] : AMBIGUOUS
        const visible = filterOwnArray(named, l => before(l, offset))
        if (someOwnArray(visible, l => l.block)) return AMBIGUOUS
        return visible.length ? visible[visible.length - 1] : null
    }
    const letAtToken = (name, at) => letFor(name, src.start(at), blockOf(at) !== null)

    const readValue = (node, at, seen = new Set(), inline = false) => {
        if (!node) return null
        if (node.type === 'Number') return { kind: 'number', value: node.value, lets: [] }
        if (node.type === 'Unary' && node.arg?.type === 'Number') return { kind: 'number', value: -node.arg.value, lets: [] }
        if (node.type === 'Ident') {
            const l = letAtToken(node.name, at)
            if (!l || l === AMBIGUOUS || seen.has(l)) return null
            const value = readValue(l.def.expr, l.exprIndex, cloneSetWith(seen, l))
            if (!value) return null
            if (inline && value.kind === 'descriptor' && someOwnArray(value.lets, k => letAtToken(k.name, at) !== k)) return null
            return { ...value, via: l, lets: [l, ...ownArrayItems(value.lets)] }
        }
        if (!DESCRIPTORS.has(node.type)) return null
        const span = src.args(at)
        if (!span || someOwnArray(span.items, item => !item.name)) return null
        const typeItem = findOwnItem(span.items, item => item.name === 'type')
        if (typeItem && node.oscType?.type === 'Ident' && !Object.hasOwn(OSC_KINDS, node.oscType.name) &&
            letAtToken(node.oscType.name, typeItem.value) !== null) return null
        if (node.oscType && !includesOwnItem(['Ident', 'Member', 'Number'], node.oscType.type)) return null
        const fields = {}
        const read = []
        for (const field of ownArrayItems(['min', 'max', 'speed', 'offset', 'seed'])) {
            const item = findOwnItem(span.items, i => i.name === field)
            if (!item) continue
            const value = readValue(node[field], item.value, seen, field === 'min' || field === 'max')
            if (!value) return null
            fields[field] = value
            appendOwnArrayItems(read, value.lets)
        }
        return { kind: 'descriptor', node, index: at, span, fields, lets: read }
    }

    const input = (r, name) => {
        const item = r.items.get(name)
        const node = r.call.kwargs?.[name]
        if (!item || !node) return { kind: 'default', name }
        const base = { name, item, node }
        if (node.type === 'Number') return { ...base, kind: 'literal', value: node.value }
        if (node.type === 'Ident' || node.type === 'Member') {
            const bound = node.type === 'Ident' ? letAtToken(node.name, item.value) : null
            if (bound === AMBIGUOUS) return { ...base, kind: 'other' }
            if (bound) {
                const expr = bound.def.expr
                if (expr?.type === 'Number') return { ...base, kind: 'literal', value: expr.value }
                if (expr?.type === 'Unary' && expr.arg?.type === 'Number') return { ...base, kind: 'literal', value: -expr.arg.value }
                const value = DESCRIPTORS.has(expr?.type) ? readValue(expr, bound.exprIndex, setFromOwnArray([bound])) : null
                return value ? { ...base, kind: 'let', let: bound, value } : { ...base, kind: 'other' }
            }
            const enumName = enumIdentifierOf(node)
            return { ...base, kind: 'enum', value: enumName }
        }
        if (DESCRIPTORS.has(node.type)) {
            const value = readValue(node, item.value)
            return value ? { ...base, kind: 'descriptor', value } : { ...base, kind: 'other' }
        }
        if (node.type === 'Unary' && node.arg?.type === 'Number') return { ...base, kind: 'literal', value: -node.arg.value }
        return { ...base, kind: 'other' }
    }
    const isBound = i => i.kind === 'descriptor' || i.kind === 'let'
    const valueOf = (i, spec) => {
        if (i.kind === 'default') return spec.default
        if (i.kind !== 'literal') return null
        return spec.min === undefined ? i.value : Math.min(spec.max, Math.max(spec.min, i.value))
    }

    const resolveLiteralNumber = (node, at, seen = new Set()) => {
        if (!node) return null
        if (node.type === 'Number') return node.value
        if (node.type === 'Unary' && node.arg?.type === 'Number') return -node.arg.value
        if (node.type === 'Ident' && at !== undefined) {
            const l = letAtToken(node.name, at)
            if (!l || l === AMBIGUOUS || seen.has(l)) return null
            return resolveLiteralNumber(l.def.expr, l.exprIndex, cloneSetWith(seen, l))
        }
        return null
    }

    const resolveLiteralVec3 = (node, at, seen = new Set()) => {
        if (!node) return null
        if (node.type === 'Ident' && at !== undefined) {
            const l = letAtToken(node.name, at)
            if (!l || l === AMBIGUOUS || seen.has(l)) return null
            return resolveLiteralVec3(l.def.expr, l.exprIndex, cloneSetWith(seen, l))
        }
        const parts = node.type === 'ArrayLiteral' ? node.elements
            : node.type === 'Call' && node.name === 'vec3' ? node.args : null
        if (!parts || parts.length !== 3) return null
        const values = []
        for (const p of ownArrayItems(parts)) {
            const pAt = src.indexAt(p.loc) ?? at
            const n = resolveLiteralNumber(p, pAt, seen)
            if (n === null) return null
            appendOwnArrayItem(values, n)
        }
        return values
    }

    const failM3 = (rendererId, line, inputName, value, conversion, note) => ({
        source: text,
        failed: true,
        report: [...ownArrayItems(report), { kind: 'failed', renderer: rendererId, line, input: inputName, value, conversion, note }]
    })

    // Partition meshRender and renderLit3d calls into unmigrated vs already-migrated.
    const meshRenderers = []
    for (const call of ownArrayItems(meshCalls)) {
        const index = src.indexAt(call.loc)
        if (index === undefined) continue
        const span = src.args(index)
        if (!span) continue
        const items = mapFromOwnEntries(mapOwnArray(filterOwnArray(span.items, i => i.name), i => [i.name, i]))
        const hasNew = someOwnArray(['offset', 'rotation', 'translation', 'zoom'], k => items.has(k))
        const hasLegacy = someOwnArray(MESH_LEGACY_INPUTS, k => items.has(k))
        if (hasNew && !hasLegacy) {
            appendOwnArrayItem(report, { kind: 'skipped', renderer: 'render/meshRender', line: call.loc.line, note: 'The renderer already takes the program camera transform inputs, so the rule leaves it as written.' })
            continue
        }
        const positional = filterOwnArray(span.items, i => !i.name).length
        if (positional > 1) {
            return failM3('render/meshRender', call.loc.line, 'positional', String(positional),
                'meshRender positional camera/transform argument',
                'A meshRender camera or transform input is written positionally, so migration cannot rewrite it safely; the original program is preserved.')
        }
        appendOwnArrayItem(meshRenderers, { call, span, index, start: src.start(index), line: call.loc.line, items, id: 'render/meshRender', kind: 'mesh' })
    }
    ARRAY_SORT.call(meshRenderers, (a, b) => a.start - b.start)

    const litRenderers = []
    for (const call of ownArrayItems(litCalls)) {
        const index = src.indexAt(call.loc)
        if (index === undefined) continue
        const span = src.args(index)
        if (!span) continue
        const items = mapFromOwnEntries(mapOwnArray(filterOwnArray(span.items, i => i.name), i => [i.name, i]))
        const hasNew = someOwnArray(['rotation', 'translation', 'zoom'], k => items.has(k))
        const hasLegacy = items.has('cameraPosition')
        if (hasNew && !hasLegacy) {
            appendOwnArrayItem(report, { kind: 'skipped', renderer: 'render/renderLit3d', line: call.loc.line, note: 'The renderer already takes the program camera transform inputs, so the rule leaves it as written.' })
            continue
        }
        const positional = filterOwnArray(span.items, i => !i.name).length
        if (positional > 5) {
            return failM3('render/renderLit3d', call.loc.line, 'cameraPosition', String(positional),
                'cameraPosition -> rigid model transform and image zoom',
                'render/renderLit3d cameraPosition is written positionally, so migration cannot convert it safely; the original program is preserved.')
        }
        appendOwnArrayItem(litRenderers, { call, span, index, start: src.start(index), line: call.loc.line, items, id: 'render/renderLit3d', kind: 'lit3d' })
    }
    ARRAY_SORT.call(litRenderers, (a, b) => a.start - b.start)

    if (!meshRenderers.length && !litRenderers.length) {
        return { source: text, report }
    }

    // M3 Preflight 1: If any meshRender is migrated, check the WHOLE program
    // (including branches, parts, scenes, renderLit3d, landscape, particles)
    // for any renderer that needs perspective.
    if (meshRenderers.length > 0) {
        let perspectiveConflict = null
        if (scenes.length > 0) {
            perspectiveConflict = { id: 'scene', line: scenes[0].loc?.line ?? 1 }
        } else if (litCalls.length > 0) {
            perspectiveConflict = { id: 'render/renderLit3d', line: litCalls[0].loc?.line ?? 1 }
        } else {
            for (const call of ownArrayItems(other3dCalls)) {
                const index = src.indexAt(call.loc)
                if (index === undefined) continue
                const span = src.args(index)
                if (!span) continue
                const items = mapFromOwnEntries(mapOwnArray(filterOwnArray(span.items, i => i.name), i => [i.name, i]))
                const meta = RENDERERS[call.name]
                const r = { call, span, items, ...meta }
                const vm = input(r, 'viewMode')
                let needsPerspective = false
                if (meta.kind === 'landscape') {
                    needsPerspective = (vm.kind === 'enum' && vm.value === 'perspective') ||
                        (vm.kind === 'literal' && vm.value === 2)
                } else {
                    if ((vm.kind === 'enum' && vm.value === 'perspective') ||
                        (vm.kind === 'literal' && Math.round(vm.value) === 2)) {
                        needsPerspective = true
                    } else if (isBound(vm)) {
                        const { 0: lo, 1: hi } = intervalOf(vm.value)
                        const reach = [LEGACY.pointsViewMode.min + lo * 2, LEGACY.pointsViewMode.min + hi * 2]
                        needsPerspective = reach[1] >= 1.5 && reach[0] < 2.5
                    }
                }
                if (needsPerspective) {
                    perspectiveConflict = { id: meta.id, line: call.loc?.line ?? 1 }
                    break
                }
            }
        }
        if (perspectiveConflict) {
            return failM3(
                'render/meshRender',
                meshRenderers[0].line,
                'projection',
                perspectiveConflict.id,
                'meshRender orthographic program camera vs perspective renderer',
                `render/meshRender projects orthographically and conflicts with perspective renderer ${perspectiveConflict.id} on line ${perspectiveConflict.line}; the original program is preserved.`
            )
        }
    }

    // M3 Preflight 2: Validate every renderLit3d cameraPosition directly from
    // the raw parsed AST before any conversion.
    for (const r of ownArrayItems(litRenderers)) {
        const item = r.items.get('cameraPosition')
        const node = r.call.kwargs?.cameraPosition
        let camPos = [...ownArrayItems(LIT3D_LEGACY.cameraPosition.default)]
        if (item && node) {
            const literal = resolveLiteralVec3(node, item.value)
            if (!literal) {
                return failM3(
                    'render/renderLit3d',
                    r.line,
                    'cameraPosition',
                    src.valueText(item),
                    'cameraPosition -> rigid model transform and image zoom',
                    'A binding or non-literal cameraPosition on render/renderLit3d cannot migrate into a rigid model transform and image zoom; the original program is preserved.'
                )
            }
            camPos = literal
        }
        const ro = mapOwnArray(camPos, v => v * LIT3D_LEGACY.cameraPosition.scale)
        const dist = Math.hypot(ro[0], ro[1], ro[2])
        if (dist < 0.001) {
            return failM3(
                'render/renderLit3d',
                r.line,
                'cameraPosition',
                item ? src.valueText(item) : '[0, 0, 0]',
                'cameraPosition -> rigid model transform and image zoom',
                'render/renderLit3d cameraPosition is at the volume origin (|cameraPosition * 3.5| < 0.001) and has no rigid exterior view; the original program is preserved.'
            )
        }
        r.ro = ro
        r.view = lit3dViewBasis(ro)
    }

    // M3 Preflight 3: Validate all meshRender legacy inputs are readable
    // literals or bindings before writing any edit.
    for (const r of ownArrayItems(meshRenderers)) {
        for (const name of ownArrayItems(MESH_LEGACY_INPUTS)) {
            const i = input(r, name)
            if (i.kind === 'other' || i.kind === 'enum') {
                return failM3(
                    'render/meshRender',
                    r.line,
                    name,
                    src.valueText(r.items.get(name)),
                    `meshRender ${name} conversion`,
                    `render/meshRender input '${name}' cannot be read as a literal or supported binding; the original program is preserved.`
                )
            }
        }
    }

    // Read existing scene camera or top-level camera statement if present.
    const letExprAt = (name, at) => {
        const l = at === undefined ? AMBIGUOUS : letAtToken(name, at)
        return l && l !== AMBIGUOUS ? l.def.expr : null
    }
    const scene = sceneCamera(scenes, src, report, edits, letExprAt)
    if (scene?.unreadable) {
        const first = litRenderers[0] ?? meshRenderers[0]
        return failM3(first.id, first.line, scene.unreadable, scene.text,
            'program camera composition',
            "The migration cannot read the scene's camera, so the original program is preserved.")
    }
    const topCam = !scene ? readTopLevelCamera(cameraStatements, src, letExprAt) : null
    if (topCam?.unreadable) {
        const first = litRenderers[0] ?? meshRenderers[0]
        return failM3(first.id, first.line, topCam.unreadable, topCam.text,
            'program camera composition',
            topCam.coincident
                ? 'The program camera position and target coincide at float32 precision, so the original program is preserved.'
                : 'The migration cannot read the program camera statement, so the original program is preserved.')
    }
    if (topCam?.fovBound && litRenderers.length > 0) {
        const fovItem = topCam.items.get('fov')
        const fovVal = fovItem ? readValue(topCam.node.kwargs.fov, fovItem.value) : null
        if (!fovVal) {
            return failM3(litRenderers[0].id, litRenderers[0].line, 'fov', fovItem ? src.valueText(fovItem) : undefined,
                'renderLit3d zoom against bound camera fov',
                'The migration cannot read the bound camera fov at time 0, so the original program is preserved.')
        }
        const u0 = unitAtTimeZero(configOf(fovVal))
        topCam.fov = RANGE.fov.min + u0 * (RANGE.fov.max - RANGE.fov.min)
        for (const r of ownArrayItems(litRenderers)) {
            appendOwnArrayItem(report, entry(3, r, 'fov', topCam.fov, 'render/renderLit3d zoom is folded against the program camera fov at time 0.'))
        }
    }

    // Bindings remapping table (shared across meshRender inputs).
    const letUses = new Map()
    const bindingText = (i, remap, target, suffix, r) => {
        if (i.kind === 'descriptor') return remapText(src, i.value, remap, target, r, report)
        const use = { input: i, remap, target, suffix, renderer: r }
        const list = letUses.get(i.let) ?? []
        appendOwnArrayItem(list, use)
        letUses.set(i.let, list)
        return use
    }

    const removedNodes = new Set()
    let newCameraStatement = null

    // Convert render/renderLit3d calls.
    if (litRenderers.length > 0) {
        const cam = scene
            ? { pos: scene.pos, basis: scene.basis, fov: scene.fov }
            : topCam
                ? { pos: topCam.pos, basis: topCam.basis, fov: topCam.fov }
                : { pos: [...ownArrayItems(MIGRATED_CAMERA.pos)], basis: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], fov: 60 }

        if (!scene && !topCam) {
            newCameraStatement = `camera(pos: ${arrayText(MIGRATED_CAMERA.pos)}, target: ${arrayText(MIGRATED_CAMERA.target)}, up: ${arrayText(MIGRATED_CAMERA.up)}, fov: 60, height: ${MIGRATED_CAMERA.height})`
        }

        const rawZoom = 2 * Math.tan(cam.fov * Math.PI / 360)
        for (const r of ownArrayItems(litRenderers)) {
            const w = { remove: new Set(), add: [], set: new Map() }
            if (r.items.has('cameraPosition')) w.remove.add('cameraPosition')
            if (r.items.has('lightDirection')) w.remove.add('lightDirection')

            const composed = matmul3(cam.basis, r.view.basis)
            const rotation = mapOwnArray(eulerDegrees(composed), formatNumber)
            const moved = mapOwnArray(apply3(cam.basis, [0, 0, -r.view.d]), (v, k) => v + cam.pos[k])
            const translation = mapOwnArray(moved, v => {
                if (v < RANGE.translation.min || v > RANGE.translation.max) {
                    appendOwnArrayItem(report, entry(6, r, 'translation', v, 'The migrated translation is outside ±100 world units, so it is clamped.'))
                    return formatNumber(Math.min(RANGE.translation.max, Math.max(RANGE.translation.min, v)))
                }
                return formatNumber(v)
            })
            let zoomNum = rawZoom
            if (zoomNum < RANGE.zoom.min || zoomNum > RANGE.zoom.max) {
                appendOwnArrayItem(report, entry(6, r, 'zoom', zoomNum, 'The migrated zoom is outside 0.01 to 100, so it is clamped.'))
                zoomNum = Math.min(RANGE.zoom.max, Math.max(RANGE.zoom.min, zoomNum))
            }

            // Light direction rotates by the same model rotation so shading keeps
            // its exact relationship to the volume.
            const lightItem = r.items.get('lightDirection')
            const lightNode = r.call.kwargs?.lightDirection
            const rawLight = lightItem && lightNode
                ? resolveLiteralVec3(lightNode, lightItem.value)
                : [...ownArrayItems(LIT3D_LEGACY.lightDirection.default)]
            let lightText
            if (rawLight) {
                const f32 = Math.fround
                const sq = f32(f32(f32(rawLight[0]) * f32(rawLight[0])) + f32(f32(rawLight[1]) * f32(rawLight[1])) + f32(f32(rawLight[2]) * f32(rawLight[2])))
                const dir = sq <= f32(1e-6) ? [0, 1, 0] : normalize(rawLight)
                lightText = vec3Text(mapOwnArray(apply3(composed, dir), formatNumber))
            } else {
                appendOwnArrayItem(report, { kind: 'unsupported', renderer: r.id, line: r.line, input: 'lightDirection', note: 'The light direction is not a literal, so it is written unchanged.' })
                lightText = src.valueText(lightItem)
            }

            appendOwnArrayItems(w.add, [
                ['rotation', rotation],
                ['translation', translation],
                ['zoom', formatNumber(zoomNum)],
                ['lightDirection', lightText]
            ])
            r.write = w
        }
    }

    // Convert render/meshRender calls.
    if (meshRenderers.length > 0) {
        const isMeshOnly = other3dCalls.length === 0 && !topCam && !scene && litCalls.length === 0
        const firstMesh = meshRenderers[0]
        const firstVs = input(firstMesh, 'viewScale')
        let camHeight
        let camPos
        let camBasis
        let firstMeshUsesCameraHeight = false

        if (isMeshOnly) {
            if (!isBound(firstVs)) {
                const v0 = valueOf(firstVs, MESH_LEGACY.viewScale)
                camHeight = 2 / v0
                firstMeshUsesCameraHeight = true
            } else {
                camHeight = MESH_MIGRATED_CAMERA.height
            }
            camPos = [...ownArrayItems(MESH_MIGRATED_CAMERA.pos)]
            camBasis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
            newCameraStatement = `camera(pos: ${arrayText(MESH_MIGRATED_CAMERA.pos)}, target: ${arrayText(MESH_MIGRATED_CAMERA.target)}, up: ${arrayText(MESH_MIGRATED_CAMERA.up)}, fov: ${MESH_MIGRATED_CAMERA.fov}, height: ${formatNumber(camHeight)})`
        } else if (topCam) {
            camHeight = topCam.height
            camPos = topCam.pos
            camBasis = topCam.basis
        } else {
            camHeight = MESH_MIGRATED_CAMERA.height
            camPos = [...ownArrayItems(MESH_MIGRATED_CAMERA.pos)]
            camBasis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
            newCameraStatement = `camera(pos: ${arrayText(MESH_MIGRATED_CAMERA.pos)}, target: ${arrayText(MESH_MIGRATED_CAMERA.target)}, up: ${arrayText(MESH_MIGRATED_CAMERA.up)}, fov: ${MESH_MIGRATED_CAMERA.fov}, height: ${formatNumber(camHeight)})`
        }

        const composeWithCamera = Boolean(topCam)
        const isOnAxisCamera = topCam && isIdentityBasis(camBasis) && Math.abs(camPos[0]) <= 1e-6 && Math.abs(camPos[1]) <= 1e-6

        for (const r of ownArrayItems(meshRenderers)) {
            const w = { remove: new Set(), add: [], set: new Map() }
            for (const name of ownArrayItems(MESH_LEGACY_INPUTS)) {
                if (r.items.has(name)) w.remove.add(name)
                if (r.call.kwargs?.[name]) removedNodes.add(r.call.kwargs[name])
            }

            const offset = mapOwnArray(['offsetX', 'offsetY', 'offsetZ'], name => {
                const i = input(r, name)
                if (!isBound(i)) return formatNumber(valueOf(i, MESH_LEGACY[name]))
                return bindingText(i, remapOf(1, 0, MESH_LEGACY[name], MESH_RANGE.offset), 'offset', 'Offset', r)
            })

            let rotation = mapOwnArray(['rotateX', 'rotateY', 'rotateZ'], name => {
                const i = input(r, name)
                if (!isBound(i)) return formatNumber(-valueOf(i, MESH_LEGACY[name]))
                return bindingText(i, remapOf(-1, 0, MESH_LEGACY[name], MESH_RANGE.rotation), 'rotation', 'Rotation', r)
            })

            let translation = [
                ...ownArrayItems(mapOwnArray(['posX', 'posY'], name => {
                    const i = input(r, name)
                    if (!isBound(i)) return formatNumber(valueOf(i, MESH_LEGACY[name]))
                    return bindingText(i, remapOf(1, 0, MESH_LEGACY[name], MESH_RANGE.translation), 'translation', 'Translation', r)
                })),
                '0'
            ]

            let zoom
            if (firstMeshUsesCameraHeight && r === firstMesh) {
                zoom = '1'
            } else {
                const vs = input(r, 'viewScale')
                const fold = camHeight / 2
                if (!isBound(vs)) {
                    let k = valueOf(vs, MESH_LEGACY.viewScale) * fold
                    if (k < MESH_RANGE.zoom.min || k > MESH_RANGE.zoom.max) {
                        appendOwnArrayItem(report, entry(6, r, 'zoom', k, 'The folded zoom is outside 0.01 to 100, so it is clamped.'))
                        k = Math.min(MESH_RANGE.zoom.max, Math.max(MESH_RANGE.zoom.min, k))
                    }
                    zoom = formatNumber(k)
                } else {
                    zoom = bindingText(vs, remapOf(fold, 0, MESH_LEGACY.viewScale, MESH_RANGE.zoom), 'zoom', 'Zoom', r)
                }
            }

            if (composeWithCamera) {
                const boundRot = filterOwnArray(['rotateX', 'rotateY', 'rotateZ'], name => isBound(input(r, name)))
                const boundPos = filterOwnArray(['posX', 'posY'], name => isBound(input(r, name)))
                if (boundRot.length || boundPos.length) {
                    if (isOnAxisCamera) {
                        let z = camPos[2] - 10
                        if (z < MESH_RANGE.translation.min || z > MESH_RANGE.translation.max) {
                            appendOwnArrayItem(report, entry(6, r, 'translation', z, 'The composed translation is outside ±100 world units, so it is clamped.'))
                            z = Math.min(MESH_RANGE.translation.max, Math.max(MESH_RANGE.translation.min, z))
                        }
                        translation[2] = formatNumber(z)
                        appendOwnArrayItem(report, entry(7, r, 'translation', `vec3(${joinOwnArray(translation, ', ')})`,
                            'render/meshRender is composed 10 units in front of the existing program camera to preserve 1.x orthographic framing and depth range.'))
                    } else {
                        if (boundRot.length) {
                            appendOwnArrayItem(report, entry(5, r, 'rotation', joinOwnArray(mapOwnArray(boundRot, name => `${name}: ${src.valueText(r.items.get(name))}`), ', '),
                                'The renderer keeps its own bindings, and its framing follows the program camera.'))
                        }
                        if (boundPos.length) {
                            appendOwnArrayItem(report, entry(5, r, 'translation', joinOwnArray(mapOwnArray(boundPos, name => `${name}: ${src.valueText(r.items.get(name))}`), ', '),
                                'The renderer keeps its own bindings, and its framing follows the program camera.'))
                        }
                    }
                } else {
                    const R = rotationMatrix(mapOwnArray(rotation, Number))
                    const composed = matmul3(camBasis, R)
                    const t = mapOwnArray(translation, Number)
                    const moved = mapOwnArray(apply3(camBasis, [t[0], t[1], t[2] - 10]), (v, k) => v + camPos[k])
                    rotation = mapOwnArray(signedEulerDegrees(composed), formatNumber)
                    translation = mapOwnArray(moved, v => {
                        if (v < MESH_RANGE.translation.min || v > MESH_RANGE.translation.max) {
                            appendOwnArrayItem(report, entry(6, r, 'translation', v, 'The composed translation is outside ±100 world units, so it is clamped.'))
                            return formatNumber(Math.min(MESH_RANGE.translation.max, Math.max(MESH_RANGE.translation.min, v)))
                        }
                        return formatNumber(v)
                    })
                    appendOwnArrayItem(report, entry(7, r, 'translation', `vec3(${joinOwnArray(translation, ', ')})`,
                        'render/meshRender is composed 10 units in front of the existing program camera to preserve 1.x orthographic framing and depth range.'))
                }
            }

            appendOwnArrayItems(w.add, [['offset', offset], ['rotation', rotation], ['translation', translation], ['zoom', zoom]])
            r.write = w
        }
    }

    // Remap or copy shared lets by the program-camera migration rules.
    const letNames = new Set()
    for (const ident of ownArrayItems(idents)) letNames.add(ident.name)
    for (const binding of ownArrayItems(lets)) letNames.add(binding.name)
    for (const t of ownArrayItems(src.tokens)) if (t.type === 'IDENT') letNames.add(t.lexeme)
    for (const { 0: bound, 1: uses } of ownArrayItems(mapEntriesToOwnArray(letUses))) {
        const descriptorIndex = bound.exprIndex
        const original = src.slice(descriptorIndex, bound.last)
        const groups = new Map()
        for (const use of ownArrayItems(uses)) {
            const textOf = remapText(src, use.input.value, use.remap, use.target, use.renderer, report)
            const list = MAP_GET.call(groups, textOf) ?? []
            appendOwnArrayItem(list, use)
            MAP_SET.call(groups, textOf, list)
        }
        const convertedIdents = setFromOwnArray(mapOwnArray(uses, u => u.input.node))
        const readAsWritten = someOwnArray(idents, n => n.name === bound.name && !SET_HAS.call(convertedIdents, n) && !SET_HAS.call(removedNodes, n))
        const inPlace = !readAsWritten && groups.size === 1
        for (const { 0: textOf, 1: list } of ownArrayItems(mapEntriesToOwnArray(groups))) {
            if (textOf === original) {
                for (const use of ownArrayItems(list)) use.name = bound.name
                continue
            }
            if (inPlace) {
                appendOwnArrayItem(edits, { start: src.start(descriptorIndex), end: bound.end, text: textOf })
                for (const use of ownArrayItems(list)) use.name = bound.name
                continue
            }
            let name = `${bound.name}${list[0].suffix}`
            for (let n = 2; letNames.has(name); n++) name = `${bound.name}${list[0].suffix}${n}`
            letNames.add(name)
            const indent = bindingIndent(parseable, bound.start)
            appendOwnArrayItem(edits, { start: bound.end, end: bound.end, text: `\n${indent}let ${name} = ${textOf}` })
            for (const use of ownArrayItems(list)) use.name = name
        }
    }
    const resolve = v => typeof v === 'string' ? v : v.name

    for (const r of ownArrayItems([...ownArrayItems(litRenderers), ...ownArrayItems(meshRenderers)])) {
        const w = r.write
        const add = mapOwnArray(w.add, ({ 0: name, 1: value }) => [name, Array.isArray(value) ? vec3Text(mapOwnArray(value, resolve)) : resolve(value)])
        const rewritten = rebuildArgs(src, r.span, { remove: w.remove, set: w.set, add })
        appendOwnArrayItem(edits, { start: src.start(r.span.open), end: src.end(r.span.close), text: rewritten })
    }

    if (newCameraStatement) {
        appendOwnArrayItem(edits, headerInsertion(parseable, header.tokens, header.last, newCameraStatement))
    } else if (cameraStatements.length && !scene) {
        appendOwnArrayItem(report, { kind: 'skipped', note: 'The program already declares its camera, so no camera statement is written.' })
    }

    return { source: applyEdits(parseable, edits, text, header), report }
}

// ---------------------------------------------- Revision 6: classic noise merge

const CLASSIC_NOISE_ARG_NAMES = Object.freeze([
    'type', 'octaves', 'xScale', 'yScale', 'ridges', 'wrap', 'seed',
    'refractMode', 'refractAmt', 'loopOffset', 'loopScale', 'speed',
    'kaleido', 'metric', 'colorMode', 'paletteMode', 'hueRotation', 'hueRange',
    'palette', 'cyclePalette', 'rotatePalette', 'repeatPalette',
    'paletteOffset', 'paletteAmp', 'paletteFreq', 'palettePhase'
])

const CLASSIC_NOISE_METRIC_NAMES = Object.freeze({
    0: 'circle',
    1: 'diamond',
    2: 'hexagon',
    3: 'octagon',
    4: 'square',
    5: 'triangle'
})

const CLASSIC_NOISE_UNSUPPORTED_PALETTE_PARAMS = Object.freeze([
    'paletteOffset', 'paletteAmp', 'paletteFreq', 'palettePhase'
])

const CLASSIC_NOISE_PALETTE_PARAMS = setFromOwnArray([
    'palette', 'cyclePalette', 'rotatePalette', 'repeatPalette',
    'paletteMode', 'paletteOffset', 'paletteAmp', 'paletteFreq', 'palettePhase'
])

const PALETTE_NAME_BY_INDEX = (() => {
    const map = new Map()
    for (const { 0: name, 1: entry } of ownArrayItems(Object.entries(stdEnums.palette ?? {}))) {
        if (entry && typeof entry.value === 'number') map.set(entry.value, name)
    }
    return map
})()

function plainNumberValue(src, astArg, item) {
    if (!astArg || !item) return null
    if (!isPlainNumberSpan(src.tokens, item.value, item.last)) return null
    if (astArg.type === 'Number') return astArg.value
    if (astArg.type === 'Unary' && astArg.arg?.type === 'Number') {
        return astArg.op === '-' ? -astArg.arg.value : astArg.arg.value
    }
    return null
}

function enumIdentifierOf(node) {
    const type = ownProp(node, 'type')
    if (type === 'Ident') return ownProp(node, 'name')
    if (type !== 'Member') return null
    const path = ownProp(node, 'path')
    const length = safeArrayLength(path)
    return length && Object.hasOwn(path, length - 1) ? path[length - 1] : null
}

function programMayDraw(ast) {
    if (ast?.seed !== undefined) return true
    let found = false
    walk(ast, node => {
        if (found) return
        if (node.type === 'Random' || node.kwargs?._seed !== undefined) {
            found = true
        }
    })
    return found
}

function isCallSkipped(bound) {
    const skipEntry = bound.get('_skip')
    return skipEntry?.astArg?.type === 'Boolean' && skipEntry.astArg.value === true
}

const CLASSIC_NOISE_UNSAFE_CALL_PARAMS = setFromOwnArray([
    'xScale', 'yScale', 'refractMode', 'refractAmt', 'kaleido', 'metric',
    'colorMode', ...ownArrayItems(setToOwnArray(CLASSIC_NOISE_PALETTE_PARAMS))
])
const CLASSIC_NOISE_INT_CALL_PARAMS = mapFromOwnEntries([['speed', { min: -100, max: 100 }]])
const CLASSIC_SHAPES_UNSAFE_CALL_PARAMS = cloneSet(CLASSIC_NOISE_PALETTE_PARAMS)
const CLASSIC_SHAPES_INT_CALL_PARAMS = mapFromOwnEntries([
    ['speedA', { min: -100, max: 100 }],
    ['speedB', { min: -100, max: 100 }]
])
const CLASSIC_CELL_NOISE_UNSAFE_CALL_PARAMS = setFromOwnArray([
    'smooth', 'colorMode', 'tex', 'texInfluence', 'texIntensity',
    ...ownArrayItems(setToOwnArray(CLASSIC_NOISE_PALETTE_PARAMS))
])
const CLASSIC_CELL_NOISE_INT_CALL_PARAMS = mapFromOwnEntries([
    ['speed', { min: 0, max: 5 }],
    ['seed', { min: 1, max: 100 }]
])

function bindingsOfEnvEntry(entry) {
    if (!entry) return []
    if (entry.kind === 'ambiguous') return setToOwnArray(entry.bindings)
    return [entry]
}

function mergeEnvIntoPartState(state, snapEnv) {
    if (!state.initialized) {
        state.initialized = true
        for (const { 0: k, 1: v } of ownArrayItems(mapEntriesToOwnArray(snapEnv))) {
            MAP_SET.call(state.map, k, v?.kind === 'ambiguous'
                ? { kind: 'ambiguous', bindings: cloneSet(v.bindings) }
                : v)
        }
        return true
    }
    let changed = false
    for (const { 0: k, 1: prev } of ownArrayItems(mapEntriesToOwnArray(state.map))) {
        if (!MAP_HAS.call(snapEnv, k)) {
            if (prev?.kind !== 'ambiguous') {
                MAP_SET.call(state.map, k, { kind: 'ambiguous', bindings: setFromOwnArray(bindingsOfEnvEntry(prev)) })
                changed = true
            }
            continue
        }
        const next = MAP_GET.call(snapEnv, k)
        if (prev === next) continue
        const merged = setFromOwnArray(bindingsOfEnvEntry(prev))
        const beforeSize = merged.size
        for (const b of ownArrayItems(bindingsOfEnvEntry(next))) SET_ADD.call(merged, b)
        if (prev?.kind !== 'ambiguous' || merged.size > beforeSize) {
            MAP_SET.call(state.map, k, { kind: 'ambiguous', bindings: merged })
            changed = true
        }
    }
    for (const { 0: k, 1: next } of ownArrayItems(mapEntriesToOwnArray(snapEnv))) {
        if (!MAP_HAS.call(state.map, k)) {
            MAP_SET.call(state.map, k, { kind: 'ambiguous', bindings: setFromOwnArray(bindingsOfEnvEntry(next)) })
            changed = true
        }
    }
    return changed
}

/**
 * Resolve each `VarAssign` binding in `ast` to its lexical `Call`, alias
 * (`let m = n`), bare `Ident`, and `part`-scope uses so the Classic merge rules
 * can preserve call sites when splitting filters or fail cleanly under M3.
 */
function analyzeClassicLetBindings(ast, src) {
    const infoByDecl = new Map()
    const bindingOfExpr = new Map()
    const getInfo = (decl) => {
        let info = infoByDecl.get(decl)
        if (!info) {
            info = {
                node: decl,
                name: decl.name,
                calls: [],
                aliases: [],
                identUses: [],
                ambiguousCall: false,
                overriddenByUse: false
            }
            infoByDecl.set(decl, info)
        }
        return info
    }

    const recordUseSnapshot = (partStates, partOverrides, useNode, env) => {
        const names = new Set()
        collectUseTargetNames(useNode.target, names)
        let changed = false
        for (const name of ownArrayItems(setToOwnArray(names))) {
            let state = MAP_GET.call(partStates, name)
            if (!state) {
                state = { initialized: false, map: new Map() }
                partStates.set(name, state)
                changed = true
            }
            if (mergeEnvIntoPartState(state, env)) changed = true
            if (useNode.kwargs) {
                let overrides = partOverrides.get(name)
                if (!overrides) {
                    overrides = new Set()
                    partOverrides.set(name, overrides)
                }
                for (const key of ownArrayItems(Object.keys(useNode.kwargs))) {
                    if (!overrides.has(key)) {
                        overrides.add(key)
                        changed = true
                    }
                }
            }
        }
        return changed
    }

    const walkExpr = (node, env, record, onUse, enclosingVarAssign = null, inUseOverride = false) => {
        if (!node || typeof node !== 'object') return
        if (Array.isArray(node)) {
            for (const item of ownArrayItems(node)) walkExpr(item, env, record, onUse, null, false)
            return
        }
        if (node.type === 'VarAssign') {
            if (record) {
                getInfo(node)
                if (node.expr && typeof node.expr === 'object') {
                    bindingOfExpr.set(node.expr, node)
                }
            }
            walkExpr(node.expr, env, record, onUse, node, false)
            return
        }
        if (node.type === 'Call') {
            if (record && typeof node.name === 'string' && env.has(node.name)) {
                const entry = env.get(node.name)
                if (entry?.kind === 'ambiguous') {
                    for (const decl of ownArrayItems(setToOwnArray(entry.bindings))) getInfo(decl).ambiguousCall = true
                } else if (entry) {
                    const callIndex = src.indexAt(node.loc)
                    const span = callIndex !== undefined ? src.args(callIndex) : null
                    appendOwnArrayItem(getInfo(entry).calls, { node, callIndex, span, enclosingVarAssign, inUseOverride })
                }
            }
            if (Array.isArray(node.args)) {
                for (const arg of ownArrayItems(node.args)) walkExpr(arg, env, record, onUse, null, false)
            }
            if (node.kwargs && typeof node.kwargs === 'object') {
                for (const val of ownArrayItems(Object.values(node.kwargs))) walkExpr(val, env, record, onUse, null, false)
            }
            return
        }
        if (node.type === 'Ident') {
            if (record && typeof node.name === 'string' && env.has(node.name)) {
                const entry = env.get(node.name)
                if (entry?.kind === 'ambiguous') {
                    for (const decl of ownArrayItems(setToOwnArray(entry.bindings))) appendOwnArrayItem(getInfo(decl).identUses, node)
                } else if (entry) {
                    if (enclosingVarAssign) {
                        appendOwnArrayItem(getInfo(entry).aliases, enclosingVarAssign)
                    } else {
                        appendOwnArrayItem(getInfo(entry).identUses, node)
                    }
                }
            }
            return
        }
        if (node.type === 'Use') {
            if (onUse) onUse(node, env)
            if (node.kwargs && typeof node.kwargs === 'object') {
                for (const val of ownArrayItems(Object.values(node.kwargs))) walkExpr(val, env, record, onUse, null, true)
            }
            return
        }
        if (node.type === 'IfStmt') {
            walkExpr(node.condition, env, record, onUse, null)
            walkBlock(node.then, env, record, onUse)
            for (const branch of ownArrayItems(node.elif ?? [])) {
                if (!branch || typeof branch !== 'object') continue
                walkExpr(branch.condition, env, record, onUse, null)
                walkBlock(branch.then, env, record, onUse)
            }
            if (node.else) walkBlock(node.else, env, record, onUse)
            return
        }
        if (node.type === 'MaybeStmt') {
            walkExpr(node.probability, env, record, onUse, null)
            walkBlock(node.body, env, record, onUse)
            return
        }
        if (node.type === 'PartDecl') {
            walkBlock(node.body, env, record, onUse)
            return
        }
        if (node.type === 'Member' || node.type === 'Render') return
        if (node.type === 'Read' || node.type === 'Write' || node.type === 'Read3D' || node.type === 'Write3D') {
            return
        }
        for (const { 0: key, 1: value } of ownArrayItems(Object.entries(node))) {
            if (key === 'loc' || key === 'namespace') continue
            walkExpr(value, env, record, onUse, null)
        }
    }

    const walkBlock = (statements, outerEnv, record, onUse, overrideNames = null) => {
        if (!Array.isArray(statements)) return
        const env = cloneMap(outerEnv)
        for (const stmt of ownArrayItems(statements)) {
            if (!stmt || typeof stmt !== 'object') continue
            if (stmt.type === 'VarAssign') {
                walkExpr(stmt, env, record, onUse, null)
                if (typeof stmt.name === 'string') {
                    if (record && overrideNames?.has(stmt.name)) {
                        getInfo(stmt).overriddenByUse = true
                    }
                    env.set(stmt.name, stmt)
                }
                continue
            }
            walkExpr(stmt, env, record, onUse, null)
        }
    }

    if (ast?.type === 'Program') {
        const env = new Map()
        const { plans, vars, parts, cameraStatements, planCount, varCount, partCount, cameraCount } = programLists(ast)
        const partDeclEnvs = new Map()
        const partStates = new Map()
        const partOverrides = new Map()
        let nextVar = 0
        let nextPart = 0
        let nextCamera = 0

        const onUse = (useNode, useEnv) => recordUseSnapshot(partStates, partOverrides, useNode, useEnv)

        const walkVar = (v) => {
            if (!v || typeof v !== 'object') return
            if (v.type === 'VarAssign') {
                walkExpr(v, env, true, onUse, null)
                if (typeof v.name === 'string') env.set(v.name, v)
            } else {
                walkExpr(v, env, true, onUse, null)
            }
        }
        const walkVarsToCount = (count) => {
            while (nextVar < varCount && nextVar < count) walkVar(vars[nextVar++])
        }
        const walkVarsBefore = (planIndex) => {
            while (nextVar < varCount && (vars[nextVar]?.planIndex ?? 0) <= planIndex) walkVar(vars[nextVar++])
        }
        const snapshotPartsBefore = (planIndex) => {
            while (nextPart < partCount && (parts[nextPart]?.planIndex ?? 0) <= planIndex) {
                MAP_SET.call(partDeclEnvs, parts[nextPart++], cloneMap(env))
            }
        }
        const walkCamerasBefore = (planIndex) => {
            while (nextCamera < cameraCount &&
                (cameraStatements[nextCamera]?.planIndex ?? 0) <= planIndex) {
                const stmt = cameraStatements[nextCamera++]
                walkVarsToCount(stmt.varsBefore ?? 0)
                walkExpr(stmt, env, true, onUse, null)
            }
        }

        for (let index = 0; index < planCount; index++) {
            walkCamerasBefore(index)
            walkVarsBefore(index)
            snapshotPartsBefore(index)
            walkExpr(plans[index], env, true, onUse, null)
        }
        walkCamerasBefore(Infinity)
        walkVarsBefore(Infinity)
        snapshotPartsBefore(Infinity)
        if (ast.render) walkExpr(ast.render, env, true, onUse, null)

        let changed = true
        while (changed) {
            changed = false
            for (const part of ownArrayItems(parts)) {
                const state = partStates.get(part?.name)
                if (!state?.initialized) continue
                walkBlock(part.body, state.map, false, (useNode, useEnv) => {
                    if (recordUseSnapshot(partStates, partOverrides, useNode, useEnv)) changed = true
                })
            }
        }

        for (const part of ownArrayItems(parts)) {
            const state = partStates.get(part?.name)
            const partEnv = state?.initialized ? state.map : (partDeclEnvs.get(part) ?? new Map())
            walkBlock(part.body, partEnv, true, null, partOverrides.get(part?.name) ?? null)
        }
    }

    const collectTransitiveAliases = (decl) => {
        const visited = setFromOwnArray([decl])
        const queue = [...ownArrayItems(MAP_GET.call(infoByDecl, decl)?.aliases ?? [])]
        for (let head = 0; head < queue.length; head++) {
            const alias = queue[head]
            if (SET_HAS.call(visited, alias)) continue
            SET_ADD.call(visited, alias)
            for (const next of ownArrayItems(MAP_GET.call(infoByDecl, alias)?.aliases ?? [])) appendOwnArrayItem(queue, next)
        }
        SET_DELETE.call(visited, decl)
        return setToOwnArray(visited)
    }

    const hasAnyCalls = (decl) => {
        const info = infoByDecl.get(decl)
        if (!info) return false
        if (info.calls.length > 0 || info.ambiguousCall) return true
        for (const alias of ownArrayItems(collectTransitiveAliases(decl))) {
            const aInfo = infoByDecl.get(alias)
            if (aInfo && (aInfo.calls.length > 0 || aInfo.ambiguousCall)) return true
        }
        return false
    }

    return { infoByDecl, bindingOfExpr, collectTransitiveAliases, hasAnyCalls }
}

/**
 * Decide how a Classic merge handles a target that is the direct RHS of a `let`
 * binding (`let name = classicCall(...)`).
 *
 * - Non-called bindings migrate in place (preserving surface uses like
 *   `blendMode(blendTex: s)`).
 * - Called split bindings keep the `let` as a single core `Call` and append
 *   `chainSuffix` at each safe call site `name(...)`.
 * - Unsafe call sites (classic-only/renamed/positional/float-coerced/split-skip
 *   arguments, mixed call+surface uses on a split let, called aliases, chained
 *   called lets, or ambiguous part scopes) fail under M3 preserving source bytes.
 */
function planClassicLetTarget(analysis, src, targetNode, chainSteps, {
    effectName,
    unsafeParams,
    intParams,
    extraUnsafeParams = null
}) {
    const letDecl = analysis.bindingOfExpr.get(targetNode)
    if (!letDecl) return { mode: 'inline' }
    const info = analysis.infoByDecl.get(letDecl)
    if (!info) return { mode: 'inline' }

    const isSplit = chainSteps.length > 0
    const aliases = analysis.collectTransitiveAliases(letDecl)
    const aliasCalls = []
    let aliasAmbiguous = false
    for (const alias of ownArrayItems(aliases)) {
        const aInfo = analysis.infoByDecl.get(alias)
        if (!aInfo) continue
        if (aInfo.ambiguousCall) aliasAmbiguous = true
        appendOwnArrayItems(aliasCalls, aInfo.calls)
    }

    const called = info.calls.length > 0 || info.ambiguousCall || aliasCalls.length > 0 || aliasAmbiguous
    if (!called) return { mode: 'inline' }

    const fail = (note) => ({
        mode: 'fail',
        inputName: letDecl.name,
        value: `let ${letDecl.name}`,
        conversion: `${effectName} let binding -> split call sites`,
        note
    })

    if (info.ambiguousCall || aliasAmbiguous || info.overriddenByUse) {
        return fail(`let '${letDecl.name}' binds ${effectName} across an ambiguous or overridden part scope and cannot be safely rewritten at its call sites; the original program is preserved.`)
    }

    if (isSplit) {
        if (aliasCalls.length > 0 || aliases.length > 0) {
            return fail(`let '${letDecl.name}' binds ${effectName} with chained filters and is aliased by another let; the original program is preserved.`)
        }
        if (info.identUses.length > 0) {
            return fail(`let '${letDecl.name}' binds ${effectName} with chained filters and is used both as a call and as a surface value; the original program is preserved.`)
        }
    }

    const allCalls = isSplit ? info.calls : [...ownArrayItems(info.calls), ...ownArrayItems(aliasCalls)]
    for (const call of ownArrayItems(allCalls)) {
        if (call.callIndex === undefined || !call.span) {
            return fail(`Call site of let '${letDecl.name}' (${effectName}) could not be located in source; the original program is preserved.`)
        }
        if (call.node.namespace?.fromOverride) {
            return fail(`Call site of let '${letDecl.name}' (${effectName}) uses an explicit from(...) namespace override; the original program is preserved.`)
        }
        if (isSplit && call.inUseOverride) {
            return fail(`Call site of split ${effectName} let '${letDecl.name}' is passed as a use(...) let override; the original program is preserved.`)
        }
        if (isSplit && call.enclosingVarAssign && analysis.hasAnyCalls(call.enclosingVarAssign)) {
            return fail(`let '${call.enclosingVarAssign.name}' wraps a call to split ${effectName} let '${letDecl.name}' and is itself called; the original program is preserved.`)
        }
        for (const item of ownArrayItems(call.span.items)) {
            if (!item.name) {
                return fail(`Call site of let '${letDecl.name}' (${effectName}) passes a positional argument '${src.valueText(item)}' whose slot does not match the merged core effect; the original program is preserved.`)
            }
            if (isSplit && item.name === '_skip') {
                return fail(`Call site of let '${letDecl.name}' (${effectName}) overrides '_skip' on a split filter chain; the original program is preserved.`)
            }
            if (unsafeParams.has(item.name) || extraUnsafeParams?.has(item.name)) {
                return fail(`Call site of let '${letDecl.name}' (${effectName}) passes classic-specific parameter '${item.name}'; the original program is preserved.`)
            }
            const intRange = intParams.get(item.name)
            if (intRange) {
                const num = plainNumberValue(src, call.node.kwargs?.[item.name], item)
                if (num !== null) {
                    const coerced = coerceDiscreteInt(num, intRange)
                    if (!coerced.ok || coerced.value !== num || String(coerced.value) !== src.valueText(item)) {
                        return fail(`Call site of let '${letDecl.name}' (${effectName}) passes discrete-int '${item.name}: ${src.valueText(item)}' requiring coercion; the original program is preserved.`)
                    }
                }
            }
        }
    }

    if (!isSplit) return { mode: 'inline' }
    return { mode: 'splitAtCalls', calls: info.calls, letName: letDecl.name }
}

function editsOverlap(edits) {
    const sorted = ARRAY_SORT.call(mapOwnArray(edits, (e, k) => ({ ...e, k })), (a, b) => b.start - a.start || b.k - a.k)
    let last = Infinity
    for (const e of ownArrayItems(sorted)) {
        if (e.end > last) return true
        last = e.start
    }
    return false
}

/**
 * Migrate `classicNoisedeck/noise` calls into `synth/noise` with chained
 * `filter/refract`, `filter/kaleido` (static `speed: 0`), and `filter/palette`
 * where those features were used (revision 6).
 *
 * - Calls resolving to `synth/noise` (or shadowed by a custom namespace) are
 *   left untouched.
 * - Omitted `colorMode` becomes explicit `colorMode: hsv` (classic default) so
 *   it does not inherit `synth/noise`'s `rgb` default.
 * - `xScale`/`yScale` become `scaleX`/`scaleY`; fractional numeric `speed`,
 *   `kaleido`, `rotatePalette`, and `repeatPalette` coerce with the F11 integer
 *   rule.
 * - Unsupported dynamic `colorMode` or explicit non-default `paletteMode` /
 *   palette coefficient overrides fail under M3, preserving the original
 *   program byte-for-byte.
 *
 * @param {string} text
 * @returns {{source: string, report: object[], failed?: boolean}}
 */
function migrateMergeClassicNoise(text) {
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const classicIdx = ownIndexOf(searchOrder, 'classicNoisedeck')
    const synthIdx = ownIndexOf(searchOrder, 'synth')
    const filterIdx = ownIndexOf(searchOrder, 'filter')
    const hasCustomBefore = (idx) => idx !== -1 && someOwnArray(copyArrayRange(searchOrder, 0, idx), ns => !BUILTIN_PRE_MOVE_NAMESPACES.has(ns))
    const canBareSynth = synthIdx !== -1 && !hasCustomBefore(synthIdx)
    const canBareFilter = filterIdx !== -1 && !hasCustomBefore(filterIdx)

    const edits = []
    const report = []
    const failM3 = (line, inputName, value, conversion, note) => ({
        source: text,
        failed: true,
        report: [...ownArrayItems(report), { kind: 'failed', effect: 'classicNoisedeck/noise', line, input: inputName, value, conversion, note }]
    })

    const targets = []
    walkWithLets(ast, (node, lets) => {
        if (node.type !== 'Call' || node.name !== 'noise') return
        const callIndex = src.indexAt(node.loc)
        if (callIndex === undefined) return
        const span = src.args(callIndex)
        if (!span) return

        if (node.namespace?.fromOverride) {
            if (node.namespace.name !== 'classicNoisedeck') return
            const nsSpan = fromNamespaceSpan(src.tokens, callIndex)
            if (!nsSpan) return
            const fromClose = src.next(span.close)
            if (src.tokens[fromClose]?.type !== 'RPAREN') return
            appendOwnArrayItem(targets, { node, callIndex, span, fromOverride: true, nsSpan, fromClose })
            return
        }

        const prevTok = previousSignificant(src.tokens, callIndex)
        const isChainHead = prevTok?.type !== 'DOT'
        if (isChainHead && lets.has('noise')) return
        if (classicIdx === -1) return
        if (synthIdx !== -1 && synthIdx < classicIdx) return
        if (hasCustomBefore(classicIdx)) return

        appendOwnArrayItem(targets, { node, callIndex, span, fromOverride: false })
    })

    if (!targets.length) return { source: text, report }
    const mayDraw = programMayDraw(ast)
    const letAnalysis = analyzeClassicLetBindings(ast, src)

    const formatFilterStep = (name, argsList, skipped = false) => {
        const finalArgs = skipped ? [...ownArrayItems(argsList), '_skip: true'] : argsList
        const callText = `${name}(${joinOwnArray(finalArgs, ', ')})`
        return canBareFilter ? `.${callText}` : `.from(filter, ${callText})`
    }

    for (const target of ownArrayItems(targets)) {
        const { node, callIndex, span, fromOverride, nsSpan, fromClose } = target
        const line = node.loc?.line ?? 1

        // Bind both keyword and positional arguments to classicNoisedeck/noise's
        // canonical parameter slots.
        const kwNames = setFromOwnArray(mapOwnArray(filterOwnArray(span.items, i => i.name), i => i.name))
        const unfilled = filterOwnArray(CLASSIC_NOISE_ARG_NAMES, name => !kwNames.has(name))
        const bound = new Map()
        const itemParamNames = new Map()
        let posIdx = 0
        for (const item of ownArrayItems(span.items)) {
            let paramName
            let astArg
            if (item.name) {
                paramName = item.name
                astArg = node.kwargs?.[item.name]
            } else {
                const idx = posIdx++
                paramName = unfilled[idx] ?? null
                astArg = node.args?.[idx]
            }
            if (!paramName) {
                return failM3(line, 'positional', src.valueText(item),
                    'classicNoisedeck/noise positional argument',
                    'classicNoisedeck/noise has an unrecognized positional argument; the original program is preserved.')
            }
            itemParamNames.set(item, paramName)
            bound.set(paramName, { item, astArg, valueText: src.valueText(item), positional: !item.name })
        }

        // Resolve colorMode.
        const cmEntry = bound.get('colorMode')
        let resolvedColorMode = 'hsv' // classic default (6)
        let isPaletteMode = false
        let isLegacyColorMode5 = false
        let rewrittenHueRotationText = null
        if (cmEntry) {
            const num = plainNumberValue(src, cmEntry.astArg, cmEntry.item)
            const ident = num === null ? enumIdentifierOf(cmEntry.astArg) : null
            if (num === 0 || ident === 'mono') {
                resolvedColorMode = 'mono'
            } else if (num === 1 || ident === 'linearRgb') {
                return failM3(line, 'colorMode', cmEntry.valueText,
                    'classicNoisedeck/noise colorMode linearRgb -> synth/noise',
                    `classicNoisedeck/noise colorMode '${cmEntry.valueText}' applies an srgbToLinear conversion and hue rotation with no synth/noise equivalent; the original program is preserved.`)
            } else if (num === 2 || ident === 'srgb') {
                resolvedColorMode = 'srgb'
            } else if (num === 3 || ident === 'oklab') {
                resolvedColorMode = 'oklab'
            } else if (num === 4 || ident === 'palette') {
                resolvedColorMode = 'mono'
                isPaletteMode = true
            } else if (num === 5) {
                const hrEntry = bound.get('hueRotation')
                let doubledHue = 358 // classic default hueRotation is 179 -> (2 * 179) mod 360 = 358
                if (hrEntry) {
                    const hrNum = plainNumberValue(src, hrEntry.astArg, hrEntry.item)
                    if (hrNum === null || !Number.isFinite(hrNum)) {
                        return failM3(line, 'hueRotation', hrEntry.valueText,
                            'classicNoisedeck/noise colorMode 5 hueRotation -> synth/noise hsv hueRotation',
                            `classicNoisedeck/noise colorMode 5 hueRotation '${hrEntry.valueText}' is not a literal number and cannot be statically doubled; the original program is preserved.`)
                    }
                    const clampedHr = Math.min(360, Math.max(0, hrNum))
                    const wrapped = (2 * clampedHr) % 360
                    const rounded = Number(wrapped.toFixed(10))
                    doubledHue = (rounded === 360 || Object.is(rounded, -0)) ? 0 : rounded
                }
                rewrittenHueRotationText = formatEndpoint(doubledHue)
                resolvedColorMode = 'hsv'
                isLegacyColorMode5 = true
                appendOwnArrayItem(report, {
                    kind: 'colorMode',
                    line,
                    effect: 'classicNoisedeck/noise',
                    input: 'colorMode',
                    from: '5',
                    to: 'hsv',
                    note: `Mapped legacy unlisted classicNoisedeck/noise colorMode 5 to synth/noise hsv with hueRotation ${rewrittenHueRotationText} ((2 * hueRotation) mod 360) and ridges removed to match classic shader behavior.`
                })
            } else if (num === 6 || ident === 'hsv') {
                resolvedColorMode = 'hsv'
            } else {
                return failM3(line, 'colorMode', cmEntry.valueText,
                    'classicNoisedeck/noise colorMode -> synth/noise colorMode / palette chain',
                    `classicNoisedeck/noise colorMode '${cmEntry.valueText}' is dynamic or unknown and cannot statically determine whether to chain filter/palette; the original program is preserved.`)
            }
        }

        const chainSteps = []
        const isSkipped = isCallSkipped(bound)

        // 1. Refraction -> .refract(amount: ...)
        const refractModeEntry = bound.get('refractMode')
        const refractAmtEntry = bound.get('refractAmt')
        if (refractAmtEntry) {
            const amtNum = plainNumberValue(src, refractAmtEntry.astArg, refractAmtEntry.item)
            if (amtNum === null || amtNum !== 0) {
                const refractArgs = [`amount: ${refractAmtEntry.valueText}`]
                if (mayDraw) appendOwnArrayItem(refractArgs, '_drawOp: "classicNoisedeck.noise"')
                appendOwnArrayItem(chainSteps, formatFilterStep('refract', refractArgs, isSkipped))
                if (refractModeEntry) {
                    appendOwnArrayItem(report, {
                        kind: 'droppedParam',
                        line,
                        effect: 'classicNoisedeck/noise',
                        input: 'refractMode',
                        value: refractModeEntry.valueText,
                        note: 'Dropped classicNoisedeck/noise refractMode when chaining filter/refract.'
                    })
                }
            }
        }

        // 2. Kaleidoscope -> .kaleido(sides: ..., [metric: ...,] speed: 0)
        const kaleidoEntry = bound.get('kaleido')
        const metricEntry = bound.get('metric')
        if (kaleidoEntry) {
            const kNum = plainNumberValue(src, kaleidoEntry.astArg, kaleidoEntry.item)
            if (kNum === null || kNum > 1) {
                let sidesText = kaleidoEntry.valueText
                if (kNum !== null) {
                    const coerced = coerceDiscreteInt(kNum, { min: 2, max: 32 })
                    if (!coerced.ok) {
                        return failM3(line, 'kaleido', kaleidoEntry.valueText,
                            'classicNoisedeck/noise kaleido -> filter/kaleido sides',
                            `classicNoisedeck/noise kaleido '${kaleidoEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                    }
                    sidesText = String(coerced.value)
                }
                const kaleidoArgs = [`sides: ${sidesText}`]
                if (metricEntry) {
                    const mNum = plainNumberValue(src, metricEntry.astArg, metricEntry.item)
                    const mText = mNum !== null && Object.prototype.hasOwnProperty.call(CLASSIC_NOISE_METRIC_NAMES, mNum)
                        ? CLASSIC_NOISE_METRIC_NAMES[mNum]
                        : metricEntry.valueText
                    appendOwnArrayItem(kaleidoArgs, `metric: ${mText}`)
                }
                appendOwnArrayItem(kaleidoArgs, 'speed: 0')
                if (mayDraw) appendOwnArrayItem(kaleidoArgs, '_drawOp: "classicNoisedeck.noise"')
                appendOwnArrayItem(chainSteps, formatFilterStep('kaleido', kaleidoArgs, isSkipped))
            }
        }

        // 3. Palette -> .palette(index: ..., rotation: ..., [offset: ...,] [repeat: ...])
        if (isPaletteMode) {
            const paletteModeEntry = bound.get('paletteMode')
            if (paletteModeEntry) {
                const pmNum = plainNumberValue(src, paletteModeEntry.astArg, paletteModeEntry.item)
                if (pmNum !== 3) {
                    return failM3(line, 'paletteMode', paletteModeEntry.valueText,
                        'classicNoisedeck/noise paletteMode -> filter/palette',
                        `classicNoisedeck/noise explicit paletteMode '${paletteModeEntry.valueText}' has no filter/palette equivalent; the original program is preserved.`)
                }
            }
            for (const coeff of ownArrayItems(CLASSIC_NOISE_UNSUPPORTED_PALETTE_PARAMS)) {
                const cEntry = bound.get(coeff)
                if (cEntry) {
                    return failM3(line, coeff, cEntry.valueText,
                        `classicNoisedeck/noise ${coeff} -> filter/palette`,
                        `classicNoisedeck/noise explicit ${coeff} has no filter/palette equivalent; the original program is preserved.`)
                }
            }

            const paletteArgs = []
            const palEntry = bound.get('palette')
            if (!palEntry) {
                appendOwnArrayItem(paletteArgs, 'index: fiveG')
            } else {
                const pNum = plainNumberValue(src, palEntry.astArg, palEntry.item)
                if (pNum !== null) {
                    const pName = PALETTE_NAME_BY_INDEX.get(pNum)
                    if (!pName) {
                        return failM3(line, 'palette', palEntry.valueText,
                            'classicNoisedeck/noise palette -> filter/palette index',
                            `classicNoisedeck/noise palette index '${palEntry.valueText}' is out of range; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `index: ${pName}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `index: ${palEntry.valueText}`)
                }
            }

            const cycleEntry = bound.get('cyclePalette')
            if (!cycleEntry) {
                appendOwnArrayItem(paletteArgs, 'rotation: fwd')
            } else {
                const cNum = plainNumberValue(src, cycleEntry.astArg, cycleEntry.item)
                const cIdent = cNum === null ? enumIdentifierOf(cycleEntry.astArg) : null
                if (cNum === 0 || cIdent === 'off') appendOwnArrayItem(paletteArgs, 'rotation: none')
                else if (cNum === 1 || cIdent === 'forward') appendOwnArrayItem(paletteArgs, 'rotation: fwd')
                else if (cNum === -1 || cIdent === 'backward') appendOwnArrayItem(paletteArgs, 'rotation: back')
                else appendOwnArrayItem(paletteArgs, `rotation: ${cycleEntry.valueText}`)
            }

            const rotPalEntry = bound.get('rotatePalette')
            if (rotPalEntry) {
                const rNum = plainNumberValue(src, rotPalEntry.astArg, rotPalEntry.item)
                if (rNum !== null) {
                    const coerced = coerceDiscreteInt(rNum, { min: 0, max: 100 })
                    if (!coerced.ok) {
                        return failM3(line, 'rotatePalette', rotPalEntry.valueText,
                            'classicNoisedeck/noise rotatePalette -> filter/palette offset',
                            `classicNoisedeck/noise rotatePalette '${rotPalEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `offset: ${coerced.value}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `offset: ${rotPalEntry.valueText}`)
                }
            }

            const repPalEntry = bound.get('repeatPalette')
            if (repPalEntry) {
                const rpNum = plainNumberValue(src, repPalEntry.astArg, repPalEntry.item)
                if (rpNum !== null) {
                    const coerced = coerceDiscreteInt(rpNum, { min: 1, max: 10 })
                    if (!coerced.ok) {
                        return failM3(line, 'repeatPalette', repPalEntry.valueText,
                            'classicNoisedeck/noise repeatPalette -> filter/palette repeat',
                            `classicNoisedeck/noise repeatPalette '${repPalEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `repeat: ${coerced.value}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `repeat: ${repPalEntry.valueText}`)
                }
            }

            if (mayDraw) appendOwnArrayItem(paletteArgs, '_drawOp: "classicNoisedeck.noise"')
            appendOwnArrayItem(chainSteps, formatFilterStep('palette', paletteArgs, isSkipped))
        }

        // Validate/coerce speed if literal float.
        let coercedSpeedText = null
        const speedEntry = bound.get('speed')
        if (speedEntry) {
            const sNum = plainNumberValue(src, speedEntry.astArg, speedEntry.item)
            if (sNum !== null) {
                const coerced = coerceDiscreteInt(sNum, { min: -100, max: 100 })
                if (!coerced.ok) {
                    return failM3(line, 'speed', speedEntry.valueText,
                        'classicNoisedeck/noise speed -> synth/noise speed (int)',
                        `classicNoisedeck/noise speed '${speedEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                }
                const nextText = String(coerced.value)
                if (nextText !== speedEntry.valueText) {
                    coercedSpeedText = nextText
                    appendOwnArrayItem(report, {
                        kind: 'discreteInt',
                        line,
                        effect: 'synth.noise',
                        param: 'speed',
                        from: sNum,
                        to: coerced.value,
                        note: `Migrated classicNoisedeck.noise speed from ${sNum} to ${coerced.value}.`
                    })
                }
            }
        }

        // Rebuild noise(...) argument list preserving original formatting/comments.
        const droppedParams = setFromOwnArray([
            'refractMode', 'refractAmt', 'kaleido', 'metric',
            ...ownArrayItems(setToOwnArray(CLASSIC_NOISE_PALETTE_PARAMS))
        ])
        if (isLegacyColorMode5) {
            droppedParams.add('ridges')
        }
        const argTexts = []
        let wroteColorMode = false
        let wroteHueRotation = false
        for (const item of ownArrayItems(span.items)) {
            const paramName = itemParamNames.get(item)
            if (droppedParams.has(paramName)) continue
            const lead = src.leadText(item)
            if (paramName === 'xScale') {
                appendOwnArrayItem(argTexts, `${lead}scaleX: ${src.valueText(item)}`)
                appendOwnArrayItem(report, {
                    kind: 'renameParam',
                    line,
                    op: 'classicNoisedeck.noise',
                    from: 'xScale',
                    to: 'scaleX',
                    note: "Renamed 'xScale' to 'scaleX' on classicNoisedeck.noise."
                })
            } else if (paramName === 'yScale') {
                appendOwnArrayItem(argTexts, `${lead}scaleY: ${src.valueText(item)}`)
                appendOwnArrayItem(report, {
                    kind: 'renameParam',
                    line,
                    op: 'classicNoisedeck.noise',
                    from: 'yScale',
                    to: 'scaleY',
                    note: "Renamed 'yScale' to 'scaleY' on classicNoisedeck.noise."
                })
            } else if (paramName === 'colorMode') {
                appendOwnArrayItem(argTexts, `${lead}colorMode: ${resolvedColorMode}`)
                wroteColorMode = true
            } else if (paramName === 'hueRotation' && rewrittenHueRotationText !== null) {
                appendOwnArrayItem(argTexts, `${lead}hueRotation: ${rewrittenHueRotationText}`)
                wroteHueRotation = true
            } else if (paramName === 'speed' && coercedSpeedText !== null) {
                appendOwnArrayItem(argTexts, `${lead}speed: ${coercedSpeedText}`)
            } else if (!item.name) {
                appendOwnArrayItem(argTexts, `${lead}${paramName}: ${src.valueText(item)}`)
            } else {
                appendOwnArrayItem(argTexts, src.slice(item.lead, item.last))
            }
        }
        if (!wroteColorMode) {
            appendOwnArrayItem(argTexts, `colorMode: ${resolvedColorMode}`)
        }
        if (rewrittenHueRotationText !== null && !wroteHueRotation) {
            appendOwnArrayItem(argTexts, `hueRotation: ${rewrittenHueRotationText}`)
        }
        if (mayDraw && !bound.has('_drawOp')) {
            appendOwnArrayItem(argTexts, '_drawOp: "classicNoisedeck.noise"')
        }

        const openEnd = src.end(span.open)
        const closeStart = src.start(span.close)
        let rebuiltArgs
        if (argTexts.length === 0) {
            rebuiltArgs = '()'
        } else if (span.items.length === 0) {
            rebuiltArgs = `(${joinOwnArray(argTexts, ', ')})`
        } else {
            const first = span.items[0]
            const last = span.items[span.items.length - 1]
            const prefix = parseable.slice(openEnd, src.start(first.lead))
            const suffix = parseable.slice(src.end(last.last), closeStart)
            let separator = ', '
            if (span.items.length > 1) {
                const between = parseable.slice(src.end(first.last), src.start(span.items[1].lead))
                separator = between.trim() === ',' ? between : (prefix.includes('\n') ? `,\n${indentOf(prefix)}` : ', ')
            } else if (prefix.includes('\n')) {
                separator = `,\n${indentOf(prefix)}`
            }
            rebuiltArgs = `(${prefix}${joinOwnArray(argTexts, separator)}${suffix})`
        }

        const chainSuffix = joinOwnArray(chainSteps, '')
        const letPlan = planClassicLetTarget(letAnalysis, src, node, chainSteps, {
            effectName: 'classicNoisedeck/noise',
            unsafeParams: CLASSIC_NOISE_UNSAFE_CALL_PARAMS,
            intParams: CLASSIC_NOISE_INT_CALL_PARAMS,
            extraUnsafeParams: isLegacyColorMode5 ? setFromOwnArray(['ridges', 'hueRotation']) : null
        })
        if (letPlan.mode === 'fail') {
            return failM3(line, letPlan.inputName, letPlan.value, letPlan.conversion, letPlan.note)
        }
        const targetSuffix = letPlan.mode === 'splitAtCalls' ? '' : chainSuffix

        if (fromOverride) {
            const nsBefore = parseable.slice(src.end(nsSpan.nsEnd), src.start(callIndex))
            const afterNoise = parseable.slice(src.end(span.close), src.end(fromClose))
            appendOwnArrayItem(edits, {
                start: src.start(nsSpan.nsStart),
                end: src.end(fromClose),
                text: `synth${nsBefore}noise${rebuiltArgs}${afterNoise}${targetSuffix}`
            })
        } else if (canBareSynth) {
            appendOwnArrayItem(edits, {
                start: src.start(callIndex),
                end: src.end(span.close),
                text: `noise${rebuiltArgs}${targetSuffix}`
            })
        } else {
            appendOwnArrayItem(edits, {
                start: src.start(callIndex),
                end: src.end(span.close),
                text: `from(synth, noise${rebuiltArgs})${targetSuffix}`
            })
        }

        if (letPlan.mode === 'splitAtCalls') {
            for (const call of ownArrayItems(letPlan.calls)) {
                const pos = src.end(call.span.close)
                appendOwnArrayItem(edits, { start: pos, end: pos, text: chainSuffix })
            }
        }

        appendOwnArrayItem(report, {
            kind: 'mergeEffect',
            line,
            from: 'classicNoisedeck.noise',
            to: 'synth.noise',
            note: chainSteps.length
                ? `Merged classicNoisedeck.noise into synth.noise with chained ${joinOwnArray(chainSteps, '')}.`
                : 'Merged classicNoisedeck.noise into synth.noise.'
        })
    }

    if (editsOverlap(edits)) {
        return failM3(1, 'let', 'classicNoisedeck/noise', 'classicNoisedeck/noise let call rewrite',
            'Rewriting classicNoisedeck/noise let call sites would overlap another migration edit; the original program is preserved.')
    }

    return { source: applyEdits(parseable, edits, text, header), report }
}

// ---------------------------------------------- Revision 7: retired classic effects

const RETIRED_CLASSIC_EFFECTS = setFromOwnArray(['caustic', 'moodscape', 'noise3d', 'splat'])

/**
 * Give a 1.x program that calls a retired `classicNoisedeck` effect
 * (`caustic`, `moodscape`, `noise3d`, or `splat`) the `shaders 1` directive
 * without applying any other migration rule (revision 7, pragma-first).
 *
 * - Resolves bare `noise3d` against `search` order so `synth3d/noise3d` stays
 *   on 2.x while `classicNoisedeck/noise3d` takes `shaders 1`.
 * - A program that already carries an earlier 2.x `migration` marker (or a
 *   non-1.x `shaders` pragma) cannot safely take `shaders 1` because it already
 *   carries 2.x values: it fails migration under M3, preserving original bytes
 *   and naming each retired effect in the report.
 *
 * @param {string} text
 * @param {{from?: number}} [context]
 * @returns {{source: string, report: object[], pragma?: boolean, failed?: boolean}}
 */
function migrateRetireClassicEffects(text, { from = 0 } = {}) {
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const classicIdx = ownIndexOf(searchOrder, 'classicNoisedeck')
    const synth3dIdx = ownIndexOf(searchOrder, 'synth3d')
    const hasCustomBeforeClassic = classicIdx !== -1 &&
        someOwnArray(copyArrayRange(searchOrder, 0, classicIdx), ns => !BUILTIN_PRE_MOVE_NAMESPACES.has(ns))

    const matches = []
    walkWithLets(ast, (node, lets) => {
        if (node.type !== 'Call' || !RETIRED_CLASSIC_EFFECTS.has(node.name)) return
        const callIndex = src.indexAt(node.loc)
        if (callIndex === undefined) return

        if (node.namespace?.fromOverride || node.namespace?.explicit) {
            if (node.namespace.name !== 'classicNoisedeck') return
            appendOwnArrayItem(matches, { effect: `classicNoisedeck/${node.name}`, line: node.loc?.line ?? 1 })
            return
        }

        const prevTok = previousSignificant(src.tokens, callIndex)
        const isChainHead = prevTok?.type !== 'DOT'
        if (isChainHead && lets.has(node.name)) return
        if (classicIdx === -1 || hasCustomBeforeClassic) return
        if (node.name === 'noise3d' && synth3dIdx !== -1 && synth3dIdx < classicIdx) return

        appendOwnArrayItem(matches, { effect: `classicNoisedeck/${node.name}`, line: node.loc?.line ?? 1 })
    })

    if (!matches.length) return { source: text, report: [] }

    const uniqueEffects = setToOwnArray(setFromOwnArray(mapOwnArray(matches, m => m.effect)))
    if (from > 0 || (header.pragma && !header.pragma.legacy)) {
        const reason = from > 0
            ? `carries earlier 2.x migration revision ${from}`
            : `declares non-1.x pragma shaders ${header.pragma.version}`
        return {
            source: text,
            failed: true,
            report: mapOwnArray(matches, m => ({
                kind: 'failed',
                effect: m.effect,
                line: m.line,
                note: `Retired effect ${m.effect} cannot be given the shaders 1 pragma because the program ${reason}; the original program is preserved.`
            }))
        }
    }

    return {
        source: writeShadersPragma(text, '1'),
        pragma: true,
        report: mapOwnArray(matches, m => ({
            kind: 'pragma',
            version: '1',
            effect: m.effect,
            effects: uniqueEffects,
            line: m.line,
            note: `Added shaders 1 pragma because the program calls retired effect ${m.effect}; no other migration rules were applied.`
        }))
    }
}


// ---------------------------------------------- Revision 8: classic shapes merge

const CLASSIC_SHAPES_ARG_NAMES = Object.freeze([
    'loopAOffset', 'loopBOffset', 'loopAScale', 'loopBScale', 'speedA', 'speedB',
    'seed', 'wrap', 'palette', 'paletteMode', 'paletteOffset', 'paletteAmp',
    'paletteFreq', 'palettePhase', 'cyclePalette', 'rotatePalette', 'repeatPalette'
])

/**
 * Migrate `classicNoisedeck/shapes` calls into `synth/shape` with a chained
 * `filter/palette` unless `palette: none` (`0`) is explicit (revision 8).
 *
 * - The eight core parameters (`loopAOffset`, `loopBOffset`, `loopAScale`,
 *   `loopBScale`, `speedA`, `speedB`, `seed`, `wrap`) keep their names.
 * - Fractional numeric `speedA`, `speedB`, `rotatePalette`, and `repeatPalette`
 *   coerce with the discrete-integer rounding rule.
 * - Omitted `palette` chains `filter/palette` with classic's default (`sulphur`)
 *   and omitted `cyclePalette` emits explicit `rotation: fwd`.
 * - Explicit non-default `paletteMode` or palette coefficient overrides fail
 *   under M3, preserving the original program byte-for-byte.
 *
 * @param {string} text
 * @returns {{source: string, report: object[], failed?: boolean}}
 */
function migrateMergeClassicShapes(text) {
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const classicIdx = ownIndexOf(searchOrder, 'classicNoisedeck')
    const synthIdx = ownIndexOf(searchOrder, 'synth')
    const filterIdx = ownIndexOf(searchOrder, 'filter')
    const hasCustomBefore = (idx) => idx !== -1 && someOwnArray(copyArrayRange(searchOrder, 0, idx), ns => !BUILTIN_PRE_MOVE_NAMESPACES.has(ns))
    const canBareSynth = synthIdx !== -1 && !hasCustomBefore(synthIdx)
    const canBareFilter = filterIdx !== -1 && !hasCustomBefore(filterIdx)

    const edits = []
    const report = []
    const failM3 = (line, inputName, value, conversion, note) => ({
        source: text,
        failed: true,
        report: [...ownArrayItems(report), { kind: 'failed', effect: 'classicNoisedeck/shapes', line, input: inputName, value, conversion, note }]
    })

    const targets = []
    walkWithLets(ast, (node, lets) => {
        if (node.type !== 'Call' || node.name !== 'shapes') return
        const callIndex = src.indexAt(node.loc)
        if (callIndex === undefined) return
        const span = src.args(callIndex)
        if (!span) return

        if (node.namespace?.fromOverride) {
            if (node.namespace.name !== 'classicNoisedeck') return
            const nsSpan = fromNamespaceSpan(src.tokens, callIndex)
            if (!nsSpan) return
            const fromClose = src.next(span.close)
            if (src.tokens[fromClose]?.type !== 'RPAREN') return
            appendOwnArrayItem(targets, { node, callIndex, span, fromOverride: true, nsSpan, fromClose })
            return
        }

        const prevTok = previousSignificant(src.tokens, callIndex)
        const isChainHead = prevTok?.type !== 'DOT'
        if (isChainHead && lets.has('shapes')) return
        if (classicIdx === -1) return
        if (hasCustomBefore(classicIdx)) return

        appendOwnArrayItem(targets, { node, callIndex, span, fromOverride: false })
    })

    if (!targets.length) return { source: text, report }
    const mayDraw = programMayDraw(ast)
    const letAnalysis = analyzeClassicLetBindings(ast, src)

    const formatFilterStep = (name, argsList, skipped = false) => {
        const finalArgs = skipped ? [...ownArrayItems(argsList), '_skip: true'] : argsList
        const callText = `${name}(${joinOwnArray(finalArgs, ', ')})`
        return canBareFilter ? `.${callText}` : `.from(filter, ${callText})`
    }

    for (const target of ownArrayItems(targets)) {
        const { node, callIndex, span, fromOverride, nsSpan, fromClose } = target
        const line = node.loc?.line ?? 1

        const kwNames = setFromOwnArray(mapOwnArray(filterOwnArray(span.items, i => i.name), i => i.name))
        const unfilled = filterOwnArray(CLASSIC_SHAPES_ARG_NAMES, name => !kwNames.has(name))
        const bound = new Map()
        const itemParamNames = new Map()
        let posIdx = 0
        for (const item of ownArrayItems(span.items)) {
            let paramName
            let astArg
            if (item.name) {
                paramName = item.name
                astArg = node.kwargs?.[item.name]
            } else {
                const idx = posIdx++
                paramName = unfilled[idx] ?? null
                astArg = node.args?.[idx]
            }
            if (!paramName) {
                return failM3(line, 'positional', src.valueText(item),
                    'classicNoisedeck/shapes positional argument',
                    'classicNoisedeck/shapes has an unrecognized positional argument; the original program is preserved.')
            }
            itemParamNames.set(item, paramName)
            bound.set(paramName, { item, astArg, valueText: src.valueText(item), positional: !item.name })
        }

        // Reject explicit non-default paletteMode or cosine-palette coefficients under M3.
        const paletteModeEntry = bound.get('paletteMode')
        if (paletteModeEntry) {
            const pmNum = plainNumberValue(src, paletteModeEntry.astArg, paletteModeEntry.item)
            if (pmNum !== 0) {
                return failM3(line, 'paletteMode', paletteModeEntry.valueText,
                    'classicNoisedeck/shapes paletteMode -> filter/palette',
                    `classicNoisedeck/shapes explicit paletteMode '${paletteModeEntry.valueText}' has no filter/palette equivalent; the original program is preserved.`)
            }
        }
        for (const coeff of ownArrayItems(CLASSIC_NOISE_UNSUPPORTED_PALETTE_PARAMS)) {
            const cEntry = bound.get(coeff)
            if (cEntry) {
                return failM3(line, coeff, cEntry.valueText,
                    `classicNoisedeck/shapes ${coeff} -> filter/palette`,
                    `classicNoisedeck/shapes explicit ${coeff} has no filter/palette equivalent; the original program is preserved.`)
            }
        }

        // Resolve palette -> optional chained filter/palette step.
        // Classic shapes has no colorMode toggle and defaults to palette 46 (sulphur);
        // skip chaining filter/palette only when palette: none (0) is explicit.
        const chainSteps = []
        const isSkipped = isCallSkipped(bound)
        const palEntry = bound.get('palette')
        let skipPalette = false
        let paletteIndexText = 'sulphur'
        if (palEntry) {
            const pNum = plainNumberValue(src, palEntry.astArg, palEntry.item)
            const pIdent = pNum === null ? enumIdentifierOf(palEntry.astArg) : null
            if (pNum === 0 || pIdent === 'none') {
                skipPalette = true
            } else if (pNum !== null) {
                const pName = PALETTE_NAME_BY_INDEX.get(pNum)
                if (!pName) {
                    return failM3(line, 'palette', palEntry.valueText,
                        'classicNoisedeck/shapes palette -> filter/palette index',
                        `classicNoisedeck/shapes palette index '${palEntry.valueText}' is out of range; the original program is preserved.`)
                }
                paletteIndexText = pName
            } else {
                paletteIndexText = palEntry.valueText
            }
        }

        if (!skipPalette) {
            const paletteArgs = [`index: ${paletteIndexText}`]

            const cycleEntry = bound.get('cyclePalette')
            if (!cycleEntry) {
                appendOwnArrayItem(paletteArgs, 'rotation: fwd')
            } else {
                const cNum = plainNumberValue(src, cycleEntry.astArg, cycleEntry.item)
                const cIdent = cNum === null ? enumIdentifierOf(cycleEntry.astArg) : null
                if (cNum === 0 || cIdent === 'off') appendOwnArrayItem(paletteArgs, 'rotation: none')
                else if (cNum === 1 || cIdent === 'forward') appendOwnArrayItem(paletteArgs, 'rotation: fwd')
                else if (cNum === -1 || cIdent === 'backward') appendOwnArrayItem(paletteArgs, 'rotation: back')
                else appendOwnArrayItem(paletteArgs, `rotation: ${cycleEntry.valueText}`)
            }

            const rotPalEntry = bound.get('rotatePalette')
            if (rotPalEntry) {
                const rNum = plainNumberValue(src, rotPalEntry.astArg, rotPalEntry.item)
                if (rNum !== null) {
                    const coerced = coerceDiscreteInt(rNum, { min: 0, max: 100 })
                    if (!coerced.ok) {
                        return failM3(line, 'rotatePalette', rotPalEntry.valueText,
                            'classicNoisedeck/shapes rotatePalette -> filter/palette offset',
                            `classicNoisedeck/shapes rotatePalette '${rotPalEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `offset: ${coerced.value}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `offset: ${rotPalEntry.valueText}`)
                }
            }

            const repPalEntry = bound.get('repeatPalette')
            if (repPalEntry) {
                const rpNum = plainNumberValue(src, repPalEntry.astArg, repPalEntry.item)
                if (rpNum !== null) {
                    const coerced = coerceDiscreteInt(rpNum, { min: 1, max: 10 })
                    if (!coerced.ok) {
                        return failM3(line, 'repeatPalette', repPalEntry.valueText,
                            'classicNoisedeck/shapes repeatPalette -> filter/palette repeat',
                            `classicNoisedeck/shapes repeatPalette '${repPalEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `repeat: ${coerced.value}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `repeat: ${repPalEntry.valueText}`)
                }
            }

            if (mayDraw) appendOwnArrayItem(paletteArgs, '_drawOp: "classicNoisedeck.shapes"')
            appendOwnArrayItem(chainSteps, formatFilterStep('palette', paletteArgs, isSkipped))
        }

        // Validate/coerce speedA and speedB to int by the discrete-integer rounding rule.
        const coercedSpeedTexts = new Map()
        for (const speedParam of ownArrayItems(['speedA', 'speedB'])) {
            const speedEntry = bound.get(speedParam)
            if (!speedEntry) continue
            const sNum = plainNumberValue(src, speedEntry.astArg, speedEntry.item)
            if (sNum !== null) {
                const coerced = coerceDiscreteInt(sNum, { min: -100, max: 100 })
                if (!coerced.ok) {
                    return failM3(line, speedParam, speedEntry.valueText,
                        `classicNoisedeck/shapes ${speedParam} -> synth/shape ${speedParam} (int)`,
                        `classicNoisedeck/shapes ${speedParam} '${speedEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                }
                const nextText = String(coerced.value)
                if (nextText !== speedEntry.valueText) {
                    coercedSpeedTexts.set(speedParam, nextText)
                    appendOwnArrayItem(report, {
                        kind: 'discreteInt',
                        line,
                        effect: 'synth.shape',
                        param: speedParam,
                        from: sNum,
                        to: coerced.value,
                        note: `Migrated classicNoisedeck.shapes ${speedParam} from ${sNum} to ${coerced.value}.`
                    })
                }
            }
        }

        // Rebuild shape(...) argument list preserving original formatting/comments.
        const argTexts = []
        for (const item of ownArrayItems(span.items)) {
            const paramName = itemParamNames.get(item)
            if (CLASSIC_NOISE_PALETTE_PARAMS.has(paramName)) continue
            const lead = src.leadText(item)
            if (coercedSpeedTexts.has(paramName)) {
                appendOwnArrayItem(argTexts, `${lead}${paramName}: ${coercedSpeedTexts.get(paramName)}`)
            } else if (!item.name) {
                appendOwnArrayItem(argTexts, `${lead}${paramName}: ${src.valueText(item)}`)
            } else {
                appendOwnArrayItem(argTexts, src.slice(item.lead, item.last))
            }
        }
        if (mayDraw && !bound.has('_drawOp')) {
            appendOwnArrayItem(argTexts, '_drawOp: "classicNoisedeck.shapes"')
        }

        const openEnd = src.end(span.open)
        const closeStart = src.start(span.close)
        let rebuiltArgs
        if (argTexts.length === 0) {
            rebuiltArgs = '()'
        } else if (span.items.length === 0) {
            rebuiltArgs = `(${joinOwnArray(argTexts, ', ')})`
        } else {
            const first = span.items[0]
            const last = span.items[span.items.length - 1]
            const prefix = parseable.slice(openEnd, src.start(first.lead))
            const suffix = parseable.slice(src.end(last.last), closeStart)
            let separator = ', '
            if (span.items.length > 1) {
                const between = parseable.slice(src.end(first.last), src.start(span.items[1].lead))
                separator = between.trim() === ',' ? between : (prefix.includes('\n') ? `,\n${indentOf(prefix)}` : ', ')
            } else if (prefix.includes('\n')) {
                separator = `,\n${indentOf(prefix)}`
            }
            rebuiltArgs = `(${prefix}${joinOwnArray(argTexts, separator)}${suffix})`
        }

        const chainSuffix = joinOwnArray(chainSteps, '')
        const letPlan = planClassicLetTarget(letAnalysis, src, node, chainSteps, {
            effectName: 'classicNoisedeck/shapes',
            unsafeParams: CLASSIC_SHAPES_UNSAFE_CALL_PARAMS,
            intParams: CLASSIC_SHAPES_INT_CALL_PARAMS
        })
        if (letPlan.mode === 'fail') {
            return failM3(line, letPlan.inputName, letPlan.value, letPlan.conversion, letPlan.note)
        }
        const targetSuffix = letPlan.mode === 'splitAtCalls' ? '' : chainSuffix

        if (fromOverride) {
            const nsBefore = parseable.slice(src.end(nsSpan.nsEnd), src.start(callIndex))
            const afterCall = parseable.slice(src.end(span.close), src.end(fromClose))
            appendOwnArrayItem(edits, {
                start: src.start(nsSpan.nsStart),
                end: src.end(fromClose),
                text: `synth${nsBefore}shape${rebuiltArgs}${afterCall}${targetSuffix}`
            })
        } else if (canBareSynth) {
            appendOwnArrayItem(edits, {
                start: src.start(callIndex),
                end: src.end(span.close),
                text: `shape${rebuiltArgs}${targetSuffix}`
            })
        } else {
            appendOwnArrayItem(edits, {
                start: src.start(callIndex),
                end: src.end(span.close),
                text: `from(synth, shape${rebuiltArgs})${targetSuffix}`
            })
        }

        if (letPlan.mode === 'splitAtCalls') {
            for (const call of ownArrayItems(letPlan.calls)) {
                const pos = src.end(call.span.close)
                appendOwnArrayItem(edits, { start: pos, end: pos, text: chainSuffix })
            }
        }

        appendOwnArrayItem(report, {
            kind: 'mergeEffect',
            line,
            from: 'classicNoisedeck.shapes',
            to: 'synth.shape',
            note: chainSteps.length
                ? `Merged classicNoisedeck.shapes into synth.shape with chained ${joinOwnArray(chainSteps, '')}.`
                : 'Merged classicNoisedeck.shapes into synth.shape.'
        })
    }

    if (editsOverlap(edits)) {
        return failM3(1, 'let', 'classicNoisedeck/shapes', 'classicNoisedeck/shapes let call rewrite',
            'Rewriting classicNoisedeck/shapes let call sites would overlap another migration edit; the original program is preserved.')
    }

    return { source: applyEdits(parseable, edits, text, header), report }
}

// ----------------------------------------- Revision 9: classic cellNoise merge

const CLASSIC_CELL_NOISE_ARG_NAMES = Object.freeze([
    'shape', 'scale', 'cellScale', 'smooth', 'variation', 'speed',
    'paletteMode', 'seed', 'colorMode', 'palette', 'paletteOffset',
    'cyclePalette', 'paletteAmp', 'rotatePalette', 'paletteFreq',
    'repeatPalette', 'palettePhase', 'tex', 'texInfluence', 'texIntensity'
])

const CLASSIC_CELL_NOISE_UNSUPPORTED_TEX_PARAMS = Object.freeze([
    'tex', 'texInfluence', 'texIntensity'
])

/**
 * Migrate `classicNoisedeck/cellNoise` calls into `synth/cell` with chained
 * `filter/invert` (for `colorMode: monoInverse` / `1`) or `filter/palette`
 * (for `colorMode: palette` / `2`) (revision 9).
 *
 * - `shape`, `scale`, `cellScale`, `variation`, `speed`, and `seed` keep their
 *   names (`speed` and `seed` coerce literal floats with the F11 integer rule).
 * - `smooth` renames to `cellSmooth`; omitted `smooth` emits explicit
 *   `cellSmooth: 11` (preserving classic's default instead of `synth/cell`'s `0`).
 * - `tex`, `texInfluence`, and `texIntensity` have no core form and fail under
 *   M3, naming each offending input and preserving the original program.
 * - Dynamic/unknown `colorMode`, out-of-range numeric `palette`, or explicit
 *   non-default `paletteMode` / palette-coefficient overrides fail under M3.
 * - When the program may perform seeded draws, `_drawOp: "classicNoisedeck.cellNoise"`
 *   is emitted on the primary `cell()` and generated `.invert()` / `.palette()`
 *   steps so original draw keys and occurrence counts are preserved without
 *   shifting native `synth/cell`, `filter/invert`, or `filter/palette` draws.
 *
 * @param {string} text
 * @returns {{source: string, report: object[], failed?: boolean}}
 */
function migrateMergeClassicCellNoise(text) {
    const header = readHeader(text)
    const parseable = parseableText(text, header)
    const ast = tryParseMigration(parseable)
    if (!ast) return unparsedMigration(text, header)

    const src = new Source(parseable)
    const searchOrder = ast.namespace?.searchOrder ?? []
    const classicIdx = ownIndexOf(searchOrder, 'classicNoisedeck')
    const synthIdx = ownIndexOf(searchOrder, 'synth')
    const filterIdx = ownIndexOf(searchOrder, 'filter')
    const hasCustomBefore = (idx) => idx !== -1 && someOwnArray(copyArrayRange(searchOrder, 0, idx), ns => !BUILTIN_PRE_MOVE_NAMESPACES.has(ns))
    const canBareSynth = synthIdx !== -1 && !hasCustomBefore(synthIdx)
    const canBareFilter = filterIdx !== -1 && !hasCustomBefore(filterIdx)

    const edits = []
    const report = []
    const failM3 = (line, inputName, value, conversion, note) => ({
        source: text,
        failed: true,
        report: [...ownArrayItems(report), { kind: 'failed', effect: 'classicNoisedeck/cellNoise', line, input: inputName, value, conversion, note }]
    })

    const targets = []
    walkWithLets(ast, (node, lets) => {
        if (node.type !== 'Call' || node.name !== 'cellNoise') return
        const callIndex = src.indexAt(node.loc)
        if (callIndex === undefined) return
        const span = src.args(callIndex)
        if (!span) return

        if (node.namespace?.fromOverride) {
            if (node.namespace.name !== 'classicNoisedeck') return
            const nsSpan = fromNamespaceSpan(src.tokens, callIndex)
            if (!nsSpan) return
            const fromClose = src.next(span.close)
            if (src.tokens[fromClose]?.type !== 'RPAREN') return
            appendOwnArrayItem(targets, { node, callIndex, span, fromOverride: true, nsSpan, fromClose })
            return
        }

        const prevTok = previousSignificant(src.tokens, callIndex)
        const isChainHead = prevTok?.type !== 'DOT'
        if (isChainHead && lets.has('cellNoise')) return
        if (classicIdx === -1) return
        if (hasCustomBefore(classicIdx)) return

        appendOwnArrayItem(targets, { node, callIndex, span, fromOverride: false })
    })

    if (!targets.length) return { source: text, report }
    const mayDraw = programMayDraw(ast)
    const letAnalysis = analyzeClassicLetBindings(ast, src)

    const formatFilterStep = (name, argsList, skipped = false) => {
        const finalArgs = skipped ? [...ownArrayItems(argsList), '_skip: true'] : argsList
        const callText = `${name}(${joinOwnArray(finalArgs, ', ')})`
        return canBareFilter ? `.${callText}` : `.from(filter, ${callText})`
    }

    for (const target of ownArrayItems(targets)) {
        const { node, callIndex, span, fromOverride, nsSpan, fromClose } = target
        const line = node.loc?.line ?? 1

        // Bind both keyword and positional arguments to classicNoisedeck/cellNoise's
        // canonical parameter slots.
        const kwNames = setFromOwnArray(mapOwnArray(filterOwnArray(span.items, i => i.name), i => i.name))
        const unfilled = filterOwnArray(CLASSIC_CELL_NOISE_ARG_NAMES, name => !kwNames.has(name))
        const bound = new Map()
        const itemParamNames = new Map()
        let posIdx = 0
        for (const item of ownArrayItems(span.items)) {
            let paramName
            let astArg
            if (item.name) {
                paramName = item.name
                astArg = node.kwargs?.[item.name]
            } else {
                const idx = posIdx++
                paramName = unfilled[idx] ?? null
                astArg = node.args?.[idx]
            }
            if (!paramName) {
                return failM3(line, 'positional', src.valueText(item),
                    'classicNoisedeck/cellNoise positional argument',
                    'classicNoisedeck/cellNoise has an unrecognized positional argument; the original program is preserved.')
            }
            itemParamNames.set(item, paramName)
            bound.set(paramName, { item, astArg, valueText: src.valueText(item), positional: !item.name })
        }

        // M3 failure: tex, texInfluence, and texIntensity have no core form.
        const texFailures = []
        for (const texParam of ownArrayItems(CLASSIC_CELL_NOISE_UNSUPPORTED_TEX_PARAMS)) {
            const tEntry = bound.get(texParam)
            if (tEntry) {
                appendOwnArrayItem(texFailures, {
                    kind: 'failed',
                    effect: 'classicNoisedeck/cellNoise',
                    line,
                    input: texParam,
                    value: tEntry.valueText,
                    conversion: `classicNoisedeck/cellNoise ${texParam} -> synth/cell`,
                    note: `classicNoisedeck/cellNoise input '${texParam}' has no synth/cell equivalent; the original program is preserved.`
                })
            }
        }
        if (texFailures.length > 0) {
            return { source: text, failed: true, report: [...ownArrayItems(report), ...ownArrayItems(texFailures)] }
        }

        // Resolve colorMode: 0/mono (default), 1/monoInverse -> .invert(), 2/palette -> .palette(...).
        const cmEntry = bound.get('colorMode')
        let modeKind = 'mono'
        if (cmEntry) {
            const num = plainNumberValue(src, cmEntry.astArg, cmEntry.item)
            const ident = num === null ? enumIdentifierOf(cmEntry.astArg) : null
            if (num === 0 || ident === 'mono') {
                modeKind = 'mono'
            } else if (num === 1 || ident === 'monoInverse') {
                modeKind = 'monoInverse'
            } else if (num === 2 || ident === 'palette') {
                modeKind = 'palette'
            } else {
                return failM3(line, 'colorMode', cmEntry.valueText,
                    'classicNoisedeck/cellNoise colorMode -> synth/cell + invert/palette chain',
                    `classicNoisedeck/cellNoise colorMode '${cmEntry.valueText}' is dynamic or unknown and cannot statically determine whether to chain filter/invert or filter/palette; the original program is preserved.`)
            }
        }

        const chainSteps = []
        const isSkipped = isCallSkipped(bound)
        if (modeKind === 'monoInverse') {
            appendOwnArrayItem(chainSteps, formatFilterStep('invert', mayDraw ? ['_drawOp: "classicNoisedeck.cellNoise"'] : [], isSkipped))
        } else if (modeKind === 'palette') {
            const paletteModeEntry = bound.get('paletteMode')
            if (paletteModeEntry) {
                const pmNum = plainNumberValue(src, paletteModeEntry.astArg, paletteModeEntry.item)
                if (pmNum !== 4) {
                    return failM3(line, 'paletteMode', paletteModeEntry.valueText,
                        'classicNoisedeck/cellNoise paletteMode -> filter/palette',
                        `classicNoisedeck/cellNoise explicit paletteMode '${paletteModeEntry.valueText}' has no filter/palette equivalent; the original program is preserved.`)
                }
            }
            for (const coeff of ownArrayItems(CLASSIC_NOISE_UNSUPPORTED_PALETTE_PARAMS)) {
                const cEntry = bound.get(coeff)
                if (cEntry) {
                    return failM3(line, coeff, cEntry.valueText,
                        `classicNoisedeck/cellNoise ${coeff} -> filter/palette`,
                        `classicNoisedeck/cellNoise explicit ${coeff} has no filter/palette equivalent; the original program is preserved.`)
                }
            }

            const paletteArgs = []
            const palEntry = bound.get('palette')
            if (!palEntry) {
                appendOwnArrayItem(paletteArgs, 'index: netOfGems')
            } else {
                const pNum = plainNumberValue(src, palEntry.astArg, palEntry.item)
                if (pNum !== null) {
                    const pName = PALETTE_NAME_BY_INDEX.get(pNum)
                    if (!pName) {
                        return failM3(line, 'palette', palEntry.valueText,
                            'classicNoisedeck/cellNoise palette -> filter/palette index',
                            `classicNoisedeck/cellNoise palette index '${palEntry.valueText}' is out of range; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `index: ${pName}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `index: ${palEntry.valueText}`)
                }
            }

            const cycleEntry = bound.get('cyclePalette')
            if (!cycleEntry) {
                appendOwnArrayItem(paletteArgs, 'rotation: fwd')
            } else {
                const cNum = plainNumberValue(src, cycleEntry.astArg, cycleEntry.item)
                const cIdent = cNum === null ? enumIdentifierOf(cycleEntry.astArg) : null
                if (cNum === 0 || cIdent === 'off') appendOwnArrayItem(paletteArgs, 'rotation: none')
                else if (cNum === 1 || cIdent === 'forward') appendOwnArrayItem(paletteArgs, 'rotation: fwd')
                else if (cNum === -1 || cIdent === 'backward') appendOwnArrayItem(paletteArgs, 'rotation: back')
                else appendOwnArrayItem(paletteArgs, `rotation: ${cycleEntry.valueText}`)
            }

            const rotPalEntry = bound.get('rotatePalette')
            if (rotPalEntry) {
                const rNum = plainNumberValue(src, rotPalEntry.astArg, rotPalEntry.item)
                if (rNum !== null) {
                    const coerced = coerceDiscreteInt(rNum, { min: 0, max: 100 })
                    if (!coerced.ok) {
                        return failM3(line, 'rotatePalette', rotPalEntry.valueText,
                            'classicNoisedeck/cellNoise rotatePalette -> filter/palette offset',
                            `classicNoisedeck/cellNoise rotatePalette '${rotPalEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `offset: ${coerced.value}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `offset: ${rotPalEntry.valueText}`)
                }
            }

            const repPalEntry = bound.get('repeatPalette')
            if (repPalEntry) {
                const rpNum = plainNumberValue(src, repPalEntry.astArg, repPalEntry.item)
                if (rpNum !== null) {
                    const coerced = coerceDiscreteInt(rpNum, { min: 1, max: 10 })
                    if (!coerced.ok) {
                        return failM3(line, 'repeatPalette', repPalEntry.valueText,
                            'classicNoisedeck/cellNoise repeatPalette -> filter/palette repeat',
                            `classicNoisedeck/cellNoise repeatPalette '${repPalEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                    }
                    appendOwnArrayItem(paletteArgs, `repeat: ${coerced.value}`)
                } else {
                    appendOwnArrayItem(paletteArgs, `repeat: ${repPalEntry.valueText}`)
                }
            }

            if (mayDraw) appendOwnArrayItem(paletteArgs, '_drawOp: "classicNoisedeck.cellNoise"')
            appendOwnArrayItem(chainSteps, formatFilterStep('palette', paletteArgs, isSkipped))
        }

        // Validate/coerce speed (int 0..5) and seed (int 1..100) if literal float.
        let coercedSpeedText = null
        const speedEntry = bound.get('speed')
        if (speedEntry) {
            const sNum = plainNumberValue(src, speedEntry.astArg, speedEntry.item)
            if (sNum !== null) {
                const coerced = coerceDiscreteInt(sNum, { min: 0, max: 5 })
                if (!coerced.ok) {
                    return failM3(line, 'speed', speedEntry.valueText,
                        'classicNoisedeck/cellNoise speed -> synth/cell speed (int)',
                        `classicNoisedeck/cellNoise speed '${speedEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                }
                const nextText = String(coerced.value)
                if (nextText !== speedEntry.valueText) {
                    coercedSpeedText = nextText
                    appendOwnArrayItem(report, {
                        kind: 'discreteInt',
                        line,
                        effect: 'synth.cell',
                        param: 'speed',
                        from: sNum,
                        to: coerced.value,
                        note: `Migrated classicNoisedeck.cellNoise speed from ${sNum} to ${coerced.value}.`
                    })
                }
            }
        }

        let coercedSeedText = null
        const seedEntry = bound.get('seed')
        if (seedEntry) {
            const sdNum = plainNumberValue(src, seedEntry.astArg, seedEntry.item)
            if (sdNum !== null) {
                const coerced = coerceDiscreteInt(sdNum, { min: 1, max: 100 })
                if (!coerced.ok) {
                    return failM3(line, 'seed', seedEntry.valueText,
                        'classicNoisedeck/cellNoise seed -> synth/cell seed (int)',
                        `classicNoisedeck/cellNoise seed '${seedEntry.valueText}' cannot be represented as an exact integer; the original program is preserved.`)
                }
                const nextText = String(coerced.value)
                if (nextText !== seedEntry.valueText) {
                    coercedSeedText = nextText
                    appendOwnArrayItem(report, {
                        kind: 'discreteInt',
                        line,
                        effect: 'synth.cell',
                        param: 'seed',
                        from: sdNum,
                        to: coerced.value,
                        note: `Migrated classicNoisedeck.cellNoise seed from ${sdNum} to ${coerced.value}.`
                    })
                }
            }
        }

        // Rebuild cell(...) argument list preserving original formatting/comments.
        const droppedParams = setFromOwnArray([
            'colorMode',
            ...ownArrayItems(setToOwnArray(CLASSIC_NOISE_PALETTE_PARAMS))
        ])
        const argTexts = []
        let wroteCellSmooth = false
        for (const item of ownArrayItems(span.items)) {
            const paramName = itemParamNames.get(item)
            if (droppedParams.has(paramName)) continue
            const lead = src.leadText(item)
            if (paramName === 'smooth') {
                appendOwnArrayItem(argTexts, `${lead}cellSmooth: ${src.valueText(item)}`)
                wroteCellSmooth = true
                appendOwnArrayItem(report, {
                    kind: 'renameParam',
                    line,
                    op: 'classicNoisedeck.cellNoise',
                    from: 'smooth',
                    to: 'cellSmooth',
                    note: "Renamed 'smooth' to 'cellSmooth' on classicNoisedeck.cellNoise."
                })
            } else if (paramName === 'speed' && coercedSpeedText !== null) {
                appendOwnArrayItem(argTexts, `${lead}speed: ${coercedSpeedText}`)
            } else if (paramName === 'seed' && coercedSeedText !== null) {
                appendOwnArrayItem(argTexts, `${lead}seed: ${coercedSeedText}`)
            } else if (!item.name) {
                appendOwnArrayItem(argTexts, `${lead}${paramName}: ${src.valueText(item)}`)
            } else {
                appendOwnArrayItem(argTexts, src.slice(item.lead, item.last))
            }
        }
        if (!wroteCellSmooth) {
            appendOwnArrayItem(argTexts, 'cellSmooth: 11')
        }
        if (mayDraw && !bound.has('_drawOp')) {
            appendOwnArrayItem(argTexts, '_drawOp: "classicNoisedeck.cellNoise"')
        }

        const openEnd = src.end(span.open)
        const closeStart = src.start(span.close)
        let rebuiltArgs
        if (argTexts.length === 0) {
            rebuiltArgs = '()'
        } else if (span.items.length === 0) {
            rebuiltArgs = `(${joinOwnArray(argTexts, ', ')})`
        } else {
            const first = span.items[0]
            const last = span.items[span.items.length - 1]
            const prefix = parseable.slice(openEnd, src.start(first.lead))
            const suffix = parseable.slice(src.end(last.last), closeStart)
            let separator = ', '
            if (span.items.length > 1) {
                const between = parseable.slice(src.end(first.last), src.start(span.items[1].lead))
                separator = between.trim() === ',' ? between : (prefix.includes('\n') ? `,\n${indentOf(prefix)}` : ', ')
            } else if (prefix.includes('\n')) {
                separator = `,\n${indentOf(prefix)}`
            }
            rebuiltArgs = `(${prefix}${joinOwnArray(argTexts, separator)}${suffix})`
        }

        const chainSuffix = joinOwnArray(chainSteps, '')
        const letPlan = planClassicLetTarget(letAnalysis, src, node, chainSteps, {
            effectName: 'classicNoisedeck/cellNoise',
            unsafeParams: CLASSIC_CELL_NOISE_UNSAFE_CALL_PARAMS,
            intParams: CLASSIC_CELL_NOISE_INT_CALL_PARAMS
        })
        if (letPlan.mode === 'fail') {
            return failM3(line, letPlan.inputName, letPlan.value, letPlan.conversion, letPlan.note)
        }
        const targetSuffix = letPlan.mode === 'splitAtCalls' ? '' : chainSuffix

        if (fromOverride) {
            const nsBefore = parseable.slice(src.end(nsSpan.nsEnd), src.start(callIndex))
            const afterCellNoise = parseable.slice(src.end(span.close), src.end(fromClose))
            appendOwnArrayItem(edits, {
                start: src.start(nsSpan.nsStart),
                end: src.end(fromClose),
                text: `synth${nsBefore}cell${rebuiltArgs}${afterCellNoise}${targetSuffix}`
            })
        } else if (canBareSynth) {
            appendOwnArrayItem(edits, {
                start: src.start(callIndex),
                end: src.end(span.close),
                text: `cell${rebuiltArgs}${targetSuffix}`
            })
        } else {
            appendOwnArrayItem(edits, {
                start: src.start(callIndex),
                end: src.end(span.close),
                text: `from(synth, cell${rebuiltArgs})${targetSuffix}`
            })
        }

        if (letPlan.mode === 'splitAtCalls') {
            for (const call of ownArrayItems(letPlan.calls)) {
                const pos = src.end(call.span.close)
                appendOwnArrayItem(edits, { start: pos, end: pos, text: chainSuffix })
            }
        }

        appendOwnArrayItem(report, {
            kind: 'mergeEffect',
            line,
            from: 'classicNoisedeck.cellNoise',
            to: 'synth.cell',
            note: chainSteps.length
                ? `Merged classicNoisedeck.cellNoise into synth.cell with chained ${joinOwnArray(chainSteps, '')}.`
                : 'Merged classicNoisedeck.cellNoise into synth.cell.'
        })
    }

    if (editsOverlap(edits)) {
        return failM3(1, 'let', 'classicNoisedeck/cellNoise', 'classicNoisedeck/cellNoise let call rewrite',
            'Rewriting classicNoisedeck/cellNoise let call sites would overlap another migration edit; the original program is preserved.')
    }

    return { source: applyEdits(parseable, edits, text, header), report }
}

// A name that the camera rules cannot resolve to one let.
const AMBIGUOUS = Symbol('ambiguous')

// The brace pairs of a token list, by token index: part bodies, branches and
// object values. A let is only ever in a block.
function bracePairs(tokens) {
    const pairs = []
    const open = []
    forEachOwnArray(tokens, (t, i) => {
        if (t.type === 'LBRACE') appendOwnArrayItem(open, i)
        else if (t.type === 'RBRACE' && open.length) {
            appendOwnArrayItem(pairs, { open: open[open.length - 1], close: i })
            open.length--
        }
    })
    return pairs
}

const OPENERS = setFromOwnArray(['LBRACKET', 'LBRACE', 'LPAREN'])
const CLOSERS = setFromOwnArray(['RBRACKET', 'RBRACE', 'RPAREN'])
const OPERATORS = setFromOwnArray(['PLUS', 'MINUS', 'STAR', 'SLASH', 'PERCENT'])

// The last token of the value that starts at token `i`, as the parser reads a
// let's value: operands joined by + - * and /. In a part's body, a `.` that
// starts a line ends the value, because it continues the part's chain.
function expressionLast(src, i, partBody = false) {
    let j = operandLast(src, i, partBody)
    while (OPERATORS.has(src.tokens[src.next(j)]?.type)) j = operandLast(src, src.next(src.next(j)), partBody)
    return j
}

// The last token of one operand, after its signs: a bracketed group, or a
// name with the calls, arguments and dotted names that follow it.
function operandLast(src, i, partBody) {
    const toks = src.tokens
    while (toks[i]?.type === 'PLUS' || toks[i]?.type === 'MINUS') i = src.next(i)
    if (!toks[i]) return i
    if (OPENERS.has(toks[i].type)) {
        let depth = 0
        for (let j = i, end = safeArrayLength(toks); j < end; j++) {
            if (OPENERS.has(toks[j].type)) depth++
            else if (CLOSERS.has(toks[j].type) && --depth === 0) return j
        }
        return i
    }
    let j = i
    for (;;) {
        if (toks[src.next(j)]?.type === 'LPAREN') j = src.args(j)?.close ?? j
        const dot = src.next(j)
        const segment = src.next(dot)
        if (toks[dot]?.type !== 'DOT' || !toks[segment] || toks[segment].type === 'EOF') return j
        if (partBody && toks[dot].line > toks[j].line) return j
        j = segment
    }
}

// A descriptor's text with its min and max remapped, recursively through
// nested descriptors and through lets: a let's number is written remapped,
// and a let's descriptor as its remapped copy. A range outside 0 to 1 is
// clamped and reported. `v` is a descriptor as migrateCamera reads it.
function remapText(src, v, remap, target, r, report) {
    const { span, index } = v
    if (remap.alpha === 0 && remap.beta === 1) return src.slice(index, span.close)
    const head = src.text.slice(src.start(index), src.start(span.open))
    const set = new Map()
    const add = []
    for (const { 0: field, 1: fallback } of ownArrayItems([['min', 0], ['max', 1]])) {
        const item = findOwnItem(span.items, i => i.name === field)
        const child = v.fields[field]
        if (child?.kind === 'descriptor') {
            set.set(field, remapText(src, child, remap, target, r, report))
            continue
        }
        const value = child ? child.value : fallback
        let next = remap.alpha + remap.beta * value
        if (next < 0 || next > 1) {
            appendOwnArrayItem(report, entry(6, r, target, next, `The binding's ${field} is outside its range after the conversion, so it is clamped.`))
            next = Math.min(1, Math.max(0, next))
        }
        const textOf = formatEndpoint(next)
        if (item) set.set(field, textOf)
        else if (next !== fallback) appendOwnArrayItem(add, [field, textOf])
    }
    return head + rebuildArgs(src, span, { set, add })
}

// The scene's camera() node: its view basis, position and fov, each a literal
// or a let that holds one. A camera whose target equals its position shows
// the identity view in 1.x, and is written as that view. A field that is
// neither, or a positional argument, is returned as `unreadable`.
// `letValue(name, at)` is the value of the let that a name at token `at`
// reads, or null.
function sceneCamera(scenes, src, report, edits, letValue) {
    if (!scenes.length) return null
    let node = null
    for (const s of ownArrayItems(scenes)) {
        for (const a of ownArrayItems(s.args ?? [])) {
            if (a?.type === 'Call' && a.name === 'camera') { node = a; break }
            if (a?.type === 'Chain' && a.chain?.[0]?.type === 'Call' && a.chain[0].name === 'camera') { node = a.chain[0]; break }
        }
        if (node) break
    }
    const kw = node?.kwargs ?? {}
    const nodeIndex = node ? src.indexAt(node.loc) : undefined
    const nodeSpan = nodeIndex === undefined ? null : src.args(nodeIndex)
    const items = mapFromOwnEntries(mapOwnArray(filterOwnArray((nodeSpan?.items ?? []), i => i.name), i => [i.name, i]))
    let unreadable = node && (!nodeSpan || someOwnArray(nodeSpan.items, i => !i.name)) ? 'camera' : null
    const valueOf = name => {
        const v = kw[name]
        return v?.type === 'Ident' ? letValue(v.name, items.get(name)?.value) : v
    }
    const number = p => p?.type === 'Number' ? p.value : p?.type === 'Unary' && p.arg?.type === 'Number' ? -p.arg.value : NaN
    const vec = (name, fallback) => {
        if (kw[name] === undefined) return fallback
        const v = valueOf(name)
        const parts = v?.type === 'ArrayLiteral' ? v.elements : v?.type === 'Call' && v.name === 'vec3' ? v.args : null
        const values = parts?.length === 3 ? mapOwnArray(parts, number) : null
        if (!values || someOwnArray(values, Number.isNaN)) {
            unreadable ??= name
            return fallback
        }
        return values
    }
    let pos = vec('pos', [0, 0, 5])
    let target = vec('target', [0, 0, 0])
    let up = vec('up', [0, 1, 0])
    let fov = 60
    if (kw.fov !== undefined) {
        fov = number(valueOf('fov'))
        if (Number.isNaN(fov)) unreadable ??= 'fov'
    }
    if (unreadable) {
        const item = items.get(unreadable)
        return { node, unreadable, text: item ? src.valueText(item) : undefined }
    }
    if (node && everyOwnArray(pos, (v, k) => v === target[k])) {
        const span = nodeSpan
        if (span) {
            const set = mapFromOwnEntries([['pos', '[0, 0, 0]'], ['target', '[0, 0, -1]']])
            const add = []
            const names = setFromOwnArray(mapOwnArray(span.items, i => i.name))
            if (!names.has('pos')) appendOwnArrayItem(add, ['pos', '[0, 0, 0]'])
            if (!names.has('target')) appendOwnArrayItem(add, ['target', '[0, 0, -1]'])
            if (names.has('up')) set.set('up', '[0, 1, 0]')
            appendOwnArrayItem(edits, { start: src.start(span.open), end: src.end(span.close), text: rebuildArgs(src, span, { set, add }) })
            appendOwnArrayItem(report, { kind: 'camera', line: node.loc.line, input: 'target', value: target, note: 'The camera\'s target equals its position, so it is written as the identity view that 1.x shows.' })
        }
        pos = [0, 0, 0]
        target = [0, 0, -1]
        up = [0, 1, 0]
    }
    // The camera's basis: the columns of V⁻¹'s rotation, in world space.
    const m = viewMatrix(new Float64Array(16), { pos, target, up })
    // Column-major: the view rotation's rows are the camera axes.
    const axes = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]]
    const basis = mapOwnArray([0, 1, 2], row => [axes[0][row], axes[1][row], axes[2][row]])
    return { node, pos, target, up, fov, basis }
}

function walk(node, visit) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
        for (let i = 0, count = safeArrayLength(node); i < count; i++) {
            if (Object.hasOwn(node, i)) walk(node[i], visit)
        }
        return
    }
    if (typeof node.type === 'string') visit(node)
    for (const { 0: key, 1: value } of ownArrayItems(Object.entries(node))) {
        if (key === 'loc') continue
        walk(value, visit)
    }
}

// Blanking the pragma preserves offsets. Apply edits to the original so an
// insertion earlier in the header moves the pragma with the rest of the text.
function applyEdits(parseable, edits, original, header) {
    const sorted = ARRAY_SORT.call(mapOwnArray(edits, (e, k) => ({ ...e, k })), (a, b) => b.start - a.start || b.k - a.k)
    let text = header.pragma ? original : parseable
    let last = Infinity
    for (const e of ownArrayItems(sorted)) {
        if (e.end > last) throw new Error('migration edits overlap')
        text = text.slice(0, e.start) + e.text + text.slice(e.end)
        last = e.start
    }
    return text
}
