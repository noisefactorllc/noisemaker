/**
 * The shared native catalog reader for Node tooling, and the compatibility
 * modules generated from it.
 *
 * An effect's authored definition is its definition.json. Its definition.js
 * is then a module generated from that JSON (generateWrapper), which keeps
 * the source import path, the export kind and the class or instance shape
 * that consumers of definition.js rely on. Until every effect has its JSON,
 * the repository's own definition.js modules are read as they are, but only
 * when the caller allows it (allowLegacyCatalog) and only for the effects the
 * catalog baseline enumerates. A third party's definition.js is never run.
 *
 * Each entry's `definition` is the effect's complete metadata: every field of
 * the Effect that the runtime builds from it, as definitionSchema() gives it.
 * An effect read from its JSON and the same effect read from its legacy
 * module give the same metadata.
 */

import fs from 'node:fs'
import { Script } from 'node:vm'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { normalizePortableDefinition } from '../../shaders/src/portable/definition.js'
import { RESERVED_KEYS } from '../../shaders/src/portable/grammar.js'
import { validateDeclaredIncludes } from '../../shaders/src/portable/includes.js'
import { composeCatalogCapabilities } from '../../shaders/src/portable/instantiate.js'
// The engine's capability providers, which the catalog's effects compose.
import { mediaDimensionsProvider, wormOverlayProvider, programCameraProvider } from '../../shaders/src/portable/providers/index.js'
import { loadPortablePackage } from '../../shaders/src/portable/package.js'
import { Effect } from '../../shaders/src/runtime/effect.js'
import { definitionSchema } from '../../shaders/tests/definition-schema.js'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const EFFECTS_ROOT = path.join(REPO_ROOT, 'shaders/effects')
const BASELINE = path.join(REPO_ROOT, 'shaders/tests/fixtures/portable/catalog-baseline.json')
const WAVES = path.join(REPO_ROOT, 'shaders/tests/fixtures/portable/waves.json')

function canonicalPath(targetPath) {
    const resolved = path.resolve(targetPath)
    try {
        return fs.realpathSync(resolved)
    } catch {
        return resolved
    }
}

function isRepoCatalogPath(targetPath) {
    const target = canonicalPath(targetPath)
    const root = canonicalPath(EFFECTS_ROOT)
    return target === root || target.startsWith(`${root}${path.sep}`)
}

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}
function assertOptionsRecord(options, fnName) {
    if (options === undefined) return {}
    if (!isRecord(options)) {
        throw new TypeError(`${fnName} options must be an object`)
    }
    return options
}

/** True once the catalog migration reaches Wave E (`through === 'E'` in `waves.json`). */
export function legacyCatalogRetired(wavesPath = WAVES) {
    if (!fs.existsSync(wavesPath)) return false
    const parsed = JSON.parse(fs.readFileSync(wavesPath, 'utf8'))
    if (!isRecord(parsed)) {
        throw new TypeError(`${wavesPath}: waves.json must contain a JSON object`)
    }
    return ownProp(parsed, 'through') === 'E'
}

/**
 * Enforce JSON-only catalog discovery and builds once `waves.json` reaches
 * Wave E. Applies only to paths under the repository catalog so external
 * test fixtures and author packages keep their own handling.
 */
export function assertNativeCatalogIfRetired(targetPath, options) {
    const opts = assertOptionsRecord(options, 'assertNativeCatalogIfRetired')
    const allowLegacyCatalog = ownOrDefault(opts, 'allowLegacyCatalog', false)
    const effectId = ownProp(opts, 'effectId')
    if (!isRepoCatalogPath(targetPath) || !legacyCatalogRetired()) return
    if (allowLegacyCatalog) {
        throw new Error('allowLegacyCatalog is not permitted for the repository catalog at Wave E')
    }
    if (effectId && !fs.existsSync(path.join(targetPath, 'definition.json'))) {
        throw new Error(`${effectId}: has no definition.json, and the legacy catalog is retired at Wave E`)
    }
}

// The first line of every generated module, which also marks it as generated.
export const GENERATED_HEADER = '// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.'

const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** A package directory's files, by their path from its root, as bytes. */
export function readPackageDirectory(dir) {
    const files = new Map()
    const walk = (folder, prefix) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => compareNames(a.name, b.name))) {
            const relative = prefix + entry.name
            const full = path.join(folder, entry.name)
            if (entry.isDirectory()) walk(full, `${relative}/`)
            else if (entry.isFile()) files.set(relative, new Uint8Array(fs.readFileSync(full)))
        }
    }
    walk(dir, '')
    return files
}

/**
 * An effect directory's shader sources by program, as the loaders key them:
 * glsl (or vertex and fragment) and wgsl.
 */
export function readShaderFiles(dir) {
    const shaders = {}
    const stages = { glsl: { '.glsl': 'glsl', '.vert': 'vertex', '.frag': 'fragment' }, wgsl: { '.wgsl': 'wgsl' } }
    for (const [language, extensions] of Object.entries(stages)) {
        const folder = path.join(dir, language)
        if (!fs.existsSync(folder)) continue
        for (const name of fs.readdirSync(folder).sort(compareNames)) {
            const extension = path.extname(name)
            const stage = Object.hasOwn(extensions, extension) ? extensions[extension] : undefined
            if (!stage) continue
            const program = name.slice(0, -extension.length)
            if (RESERVED_KEYS.includes(program)) {
                throw new Error(`${program} is a reserved name and cannot name a program`)
            }
            if (!Object.hasOwn(shaders, program)) shaders[program] = {}
            shaders[program][stage] = fs.readFileSync(path.join(folder, name), 'utf8')
        }
    }
    return shaders
}

const isAliasMap = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    !Object.hasOwn(value, '__proto__') &&
    Object.entries(value).every(([from, to]) => typeof from === 'string' && typeof to === 'string' && to.length > 0)

/**
 * The definition JSON of the effect at `dir`, read and checked as a package
 * through the engine's own loader, in the runtime form that registration
 * gives it (normalizePortableDefinition): { definition, shaders, diagnostics }.
 *
 * With `catalog`, the JSON is one of the engine's own catalog definitions,
 * read in the catalog context: it may carry paramAliases, the deprecated
 * parameter names that keep saved catalog programs working. They are taken
 * out before the package check and carried on the definition, as the catalog
 * registers them. A package from anyone else is refused for them.
 */
export function readDefinitionJson(dir, options) {
    const opts = assertOptionsRecord(options, 'readDefinitionJson')
    const catalog = ownOrDefault(opts, 'catalog', false)
    const files = readPackageDirectory(dir)
    let aliases
    if (catalog && files.has('definition.json')) {
        let raw = null
        try {
            raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get('definition.json')))
        } catch {
            // The package loader reports what is wrong with it.
        }
        const rawIncludes = ownProp(raw, 'includes')
        if (Array.isArray(rawIncludes) && rawIncludes.length > 0) {
            const shadersRoot = path.join(ownOrDefault(opts, 'repoRoot', REPO_ROOT), 'shaders')
            const sharedRoot = canonicalPath(path.join(shadersRoot, 'shared'))
            for (let i = 0; i < rawIncludes.length; i++) {
                if (!Object.hasOwn(rawIncludes, i)) continue
                const inc = rawIncludes[i]
                if (typeof inc !== 'string' || !inc.startsWith('shared/')) continue
                const incDiagnostics = []
                validateDeclaredIncludes([inc], incDiagnostics)
                if (incDiagnostics.length > 0) continue
                const catalogShared = path.join(shadersRoot, inc)
                const resolvedShared = canonicalPath(catalogShared)
                if (!resolvedShared.startsWith(`${sharedRoot}${path.sep}`)) {
                    return {
                        definition: null,
                        shaders: null,
                        diagnostics: [{ code: 'invalid-include-path', path: inc, message: `${inc} escapes catalog shaders/shared/` }],
                    }
                }
                if (!fs.existsSync(resolvedShared) || !fs.statSync(resolvedShared).isFile()) {
                    return {
                        definition: null,
                        shaders: null,
                        diagnostics: [{ code: 'missing-include', path: inc, message: `missing catalog shared shader shaders/${inc}` }],
                    }
                }
                const catalogBytes = new Uint8Array(fs.readFileSync(resolvedShared))
                if (files.has(inc)) {
                    const existingBytes = files.get(inc)
                    if (existingBytes.length !== catalogBytes.length || existingBytes.some((b, i) => b !== catalogBytes[i])) {
                        return {
                            definition: null,
                            shaders: null,
                            diagnostics: [{ code: 'mismatched-include', path: inc, message: `${inc} bytes differ from catalog shaders/${inc}` }],
                        }
                    }
                } else {
                    files.set(inc, catalogBytes)
                }
            }
        }
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.hasOwn(raw, 'paramAliases')) {
            aliases = raw.paramAliases
            delete raw.paramAliases
            files.set('definition.json', new TextEncoder().encode(JSON.stringify(raw)))
        }
    }
    const loaded = loadPortablePackage(files)
    if (loaded.diagnostics.length) return { definition: null, shaders: null, diagnostics: loaded.diagnostics }
    const normalized = normalizePortableDefinition(loaded.definition, { loadedShaders: false })
    if (aliases !== undefined) {
        if (!isAliasMap(aliases)) {
            return { definition: null, shaders: null, diagnostics: [{ code: 'invalid-value', path: 'paramAliases', message: 'paramAliases maps each deprecated parameter name to the name of the parameter it stands for' }] }
        }
        normalized.definition.paramAliases = aliases
    }
    return { definition: normalized.definition, shaders: loaded.shaders, diagnostics: normalized.diagnostics }
}

/**
 * The methods an effect's class defines beyond Effect's, by name. They are
 * behavior, which a definition.json does not hold.
 */
export function definedMethods(instance) {
    // The prototypes from the instance's class up to, and not including, its
    // base class: Effect, from whichever copy of the engine defined it.
    const chain = []
    for (let proto = Object.getPrototypeOf(instance); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) chain.push(proto)
    const names = new Set()
    for (const proto of chain.slice(0, -1)) {
        for (const name of Object.getOwnPropertyNames(proto)) {
            if (name !== 'constructor' && typeof Object.getOwnPropertyDescriptor(proto, name).value === 'function') names.add(name)
        }
    }
    return [...names].sort(compareNames)
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const LIFECYCLE_HOOKS = ['onInit', 'onUpdate', 'asyncInit', 'onDestroy']
const PROVIDER_IMPORTS = [
    { provider: programCameraProvider, name: 'programCameraProvider', module: 'program-camera' },
    { provider: wormOverlayProvider, name: 'wormOverlayProvider', module: 'worm-overlay' },
    { provider: mediaDimensionsProvider, name: 'mediaDimensionsProvider', module: 'media-dimensions' },
]
const declaresCapabilities = definition => {
    const caps = ownProp(definition, 'capabilities')
    return Array.isArray(caps) && caps.length > 0
}

function catalogProviders(definition) {
    const capabilities = ownProp(definition, 'capabilities')
    return PROVIDER_IMPORTS.filter(({ provider }) => capabilities.some(
        declaration => ownProp(declaration, 'id') === provider.id && ownProp(declaration, 'version') === provider.version))
}

const plainLiteral = (value, indent = '') => JSON.stringify(value, null, 4).split('\n').join(`\n${indent}`)

const COMPACT_MIN_RUN = 3
const COMPACT_MIN_PAIR_SAVINGS = 256
const COMPACT_MAX_BLOCK_STRIDE = 16
const COMPACT_MIN_SAVINGS = 4096
const CANONICAL_UINT = /^(?:0|[1-9]\d*)$/
const LONE_SURROGATE = /[\uD800-\uDFFF]/
const INVALID = Symbol('invalid')

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype

const isSafeAffineInt = value => typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)

function isJsonCompatible(value) {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            if (!Object.hasOwn(value, i) || !isJsonCompatible(value[i])) return false
        }
        return true
    }
    if (!isPlainObject(value)) return false
    if (Object.hasOwn(value, '__proto__')) return false
    return Object.values(value).every(isJsonCompatible)
}

function exactEqual(a, b) {
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
        for (let index = 0; index < a.length; index++) {
            if (Object.hasOwn(a, index) !== Object.hasOwn(b, index)) return false
            if (!exactEqual(a[index], b[index])) return false
        }
        return true
    }
    if (isPlainObject(a) || isPlainObject(b)) {
        if (!isPlainObject(a) || !isPlainObject(b)) return false
        const keysA = Object.keys(a)
        const keysB = Object.keys(b)
        if (keysA.length !== keysB.length) return false
        for (let index = 0; index < keysA.length; index++) {
            const key = keysA[index]
            if (key !== keysB[index] || !exactEqual(a[key], b[key])) return false
        }
        return true
    }
    return Object.is(a, b)
}

function fitInt1D(values, axis) {
    if (values.length < 2 || !values.every(isSafeAffineInt)) return null
    const base = values[0]
    const step = values[1] - base
    if (!Number.isSafeInteger(step)) return null
    const expr = axis === 'i' ? { base, stepI: step, stepJ: 0 } : { base, stepI: 0, stepJ: step }
    for (let r = 0; r < values.length; r++) {
        const evaluated = evalIntExpr(expr, axis === 'i' ? r : 0, axis === 'j' ? r : 0)
        if (!Object.is(evaluated, values[r])) return null
    }
    return expr
}

function fitPow2Int1D(values, axis) {
    if (values.length < 3 || !values.every(value => isSafeAffineInt(value) && value >= 1 && value <= 2 ** 52)) return null
    const exps = []
    for (const value of values) {
        const exp = Math.round(Math.log2(value))
        if (exp < 0 || exp > 52 || 2 ** exp !== value) return null
        exps.push(exp)
    }
    const expr = fitInt1D(exps, axis)
    if (!expr || (expr.stepI === 0 && expr.stepJ === 0)) return null
    return { kind: 'pow2Int', expr }
}

function fitAlt2(values, axis) {
    if (values.length < 4) return null
    const even = values[0]
    const odd = values[1]
    const isPrim = value => value === null || typeof value === 'boolean' || typeof value === 'string' ||
        (typeof value === 'number' && Number.isFinite(value))
    if (!isPrim(even) || !isPrim(odd) || Object.is(even, odd)) return null
    for (let r = 0; r < values.length; r++) {
        if (!Object.is(values[r], r % 2 === 0 ? even : odd)) return null
    }
    return { kind: 'alt2', axis, even, odd }
}

function unifyIntExprs2D(exprs) {
    if (exprs.length < 2) return null
    const stepJ = exprs[0].stepJ
    if (!exprs.every(expr => expr.stepI === 0 && expr.stepJ === stepJ)) return null
    const fitted = fitInt1D(exprs.map(expr => expr.base), 'i')
    if (!fitted) return null
    return { base: fitted.base, stepI: fitted.stepI, stepJ }
}

// Evaluates an integer template in the exact left-to-right operation order that
// formatIntExpr emits, returning INVALID on any unsafe intermediate integer or -0.
function evalIntExpr({ base, stepI, stepJ }, i, j) {
    if (!isSafeAffineInt(base) || !Number.isSafeInteger(stepI) || !Number.isSafeInteger(stepJ)) return INVALID
    const firstNeg = stepI < 0 || (stepI === 0 && stepJ < 0)
    let acc = (base !== 0 || firstNeg || (stepI === 0 && stepJ === 0)) ? base : null
    for (const [coeff, index] of [[stepI, i], [stepJ, j]]) {
        if (coeff === 0) continue
        const absCoeff = Math.abs(coeff)
        if (!Number.isSafeInteger(absCoeff)) return INVALID
        const term = absCoeff === 1 ? index : absCoeff * index
        if (!Number.isSafeInteger(term)) return INVALID
        acc = acc === null ? term : (coeff > 0 ? acc + term : acc - term)
        if (!Number.isSafeInteger(acc)) return INVALID
    }
    if (acc === null || Object.is(acc, -0)) return INVALID
    return acc
}

function formatIntExpr({ base, stepI, stepJ }) {
    const parts = []
    // Keep base first whenever non-zero, and emit leading `0` before a negative
    // first term so `0 - i` produces +0 (never -0) at index 0.
    const firstNeg = stepI < 0 || (stepI === 0 && stepJ < 0)
    if (base !== 0 || firstNeg || (stepI === 0 && stepJ === 0)) {
        parts.push(String(base))
    }
    for (const [coeff, name] of [[stepI, 'i'], [stepJ, 'j']]) {
        if (coeff === 0) continue
        const absCoeff = Math.abs(coeff)
        const term = absCoeff === 1 ? name : `${absCoeff} * ${name}`
        if (parts.length === 0) {
            parts.push(term)
        } else {
            parts.push(`${coeff > 0 ? '+' : '-'} ${term}`)
        }
    }
    return parts.join(' ')
}

function escapeTemplateChunk(chunk) {
    let out = ''
    for (let index = 0; index < chunk.length; index++) {
        const ch = chunk[index]
        const code = chunk.charCodeAt(index)
        if (ch === '\\') out += '\\\\'
        else if (ch === '`') out += '\\`'
        else if (ch === '$' && chunk[index + 1] === '{') out += '\\$'
        else if (ch === '\r') out += '\\r'
        else if (ch === '\n') out += '\\n'
        else if (ch === '\t') out += '\\t'
        else if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
            out += `\\u${code.toString(16).padStart(4, '0')}`
        } else {
            out += ch
        }
    }
    return out
}

function fitString1D(values, axis) {
    if (values.length < 2 || !values.every(value => typeof value === 'string')) return null
    if (values.every(value => value === values[0])) return { kind: 'const', value: values[0] }
    if (values.some(value => LONE_SURROGATE.test(value))) return null
    const split = values.map(value => value.split(/(\d+)/))
    const partCount = split[0].length
    if (partCount < 3 || !split.every(parts => parts.length === partCount)) return null
    const literals = []
    const exprs = []
    let current = ''
    for (let part = 0; part < partCount; part++) {
        if (part % 2 === 0) {
            const chunk = split[0][part]
            if (!split.every(parts => parts[part] === chunk)) return null
            current += chunk
        } else {
            const digits = split.map(parts => parts[part])
            if (digits.every(token => token === digits[0])) {
                current += digits[0]
            } else {
                if (!digits.every(token => CANONICAL_UINT.test(token))) return null
                const expr = fitInt1D(digits.map(Number), axis)
                if (!expr) return null
                literals.push(current)
                exprs.push(expr)
                current = ''
            }
        }
    }
    literals.push(current)
    return exprs.length === 0 ? { kind: 'const', value: values[0] } : { kind: 'strTemplate', literals, exprs }
}

function unifyStringTemplates2D(templates) {
    if (templates.length < 2) return null
    if (templates.every(tmpl => tmpl.kind === 'const')) {
        return fitString1D(templates.map(tmpl => tmpl.value), 'i')
    }
    if (!templates.every(tmpl => tmpl.kind === 'strTemplate')) return null
    const exprCount = templates[0].exprs.length
    if (!templates.every(tmpl => tmpl.exprs.length === exprCount)) return null
    const exprs2D = []
    for (let e = 0; e < exprCount; e++) {
        const unified = unifyIntExprs2D(templates.map(tmpl => tmpl.exprs[e]))
        if (!unified) return null
        exprs2D.push(unified)
    }
    const literals2D = []
    for (let l = 0; l <= exprCount; l++) {
        const fitted = fitString1D(templates.map(tmpl => tmpl.literals[l]), 'i')
        if (!fitted) return null
        literals2D.push(fitted)
    }
    const literals = ['']
    const exprs = []
    for (let l = 0; l < literals2D.length; l++) {
        const chunk = literals2D[l]
        if (chunk.kind === 'const') {
            literals[literals.length - 1] += chunk.value
        } else {
            literals[literals.length - 1] += chunk.literals[0]
            for (let k = 0; k < chunk.exprs.length; k++) {
                exprs.push(chunk.exprs[k])
                literals.push(chunk.literals[k + 1])
            }
        }
        if (l < exprs2D.length) {
            exprs.push(exprs2D[l])
            literals.push('')
        }
    }
    return { kind: 'strTemplate', literals, exprs }
}

function fitValue1D(values, axis) {
    if (values.length < 2) return null
    const first = values[0]
    if (first === null || typeof first === 'boolean') {
        return values.every(value => Object.is(value, first)) ? { kind: 'const', value: first } : fitAlt2(values, axis)
    }
    if (typeof first === 'number') {
        if (!values.every(value => typeof value === 'number' && Number.isFinite(value))) return null
        if (values.every(value => Object.is(value, first))) return { kind: 'const', value: first }
        const expr = fitInt1D(values, axis)
        if (expr) return { kind: 'intExpr', expr }
        return fitPow2Int1D(values, axis) ?? fitAlt2(values, axis)
    }
    if (typeof first === 'string') return fitString1D(values, axis) ?? fitAlt2(values, axis)
    if (Array.isArray(first)) {
        if (!values.every(value => Array.isArray(value) && value.length === first.length)) return null
        const items = []
        for (let index = 0; index < first.length; index++) {
            const fitted = fitValue1D(values.map(value => value[index]), axis)
            if (!fitted) return null
            items.push(fitted)
        }
        return { kind: 'array', items }
    }
    if (isPlainObject(first)) {
        if (!values.every(isPlainObject)) return null
        const keyLists = values.map(Object.keys)
        const keyCount = keyLists[0].length
        if (!keyLists.every(keys => keys.length === keyCount)) return null
        const entries = []
        for (let k = 0; k < keyCount; k++) {
            const keysAtK = keyLists.map(keys => keys[k])
            if (keysAtK.includes('__proto__')) return null
            const keyTmpl = fitString1D(keysAtK, axis)
            const valTmpl = fitValue1D(values.map((value, r) => value[keysAtK[r]]), axis)
            if (!keyTmpl || !valTmpl) return null
            entries.push([keyTmpl, valTmpl])
        }
        return { kind: 'object', entries }
    }
    return null
}

function unifyValueTemplates2D(templates) {
    if (templates.length < 2) return null
    if (templates.every(tmpl => tmpl.kind === 'const')) {
        return fitValue1D(templates.map(tmpl => tmpl.value), 'i')
    }
    if (templates.every(tmpl => tmpl.kind === 'intExpr' || (tmpl.kind === 'const' && isSafeAffineInt(tmpl.value)))) {
        const expr = unifyIntExprs2D(templates.map(tmpl => (
            tmpl.kind === 'intExpr' ? tmpl.expr : { base: tmpl.value, stepI: 0, stepJ: 0 }
        )))
        if (!expr) return null
        return expr.stepI === 0 && expr.stepJ === 0 ? { kind: 'const', value: expr.base } : { kind: 'intExpr', expr }
    }
    if (templates.every(tmpl => tmpl.kind === 'pow2Int')) {
        const expr = unifyIntExprs2D(templates.map(tmpl => tmpl.expr))
        return expr ? { kind: 'pow2Int', expr } : null
    }
    if (templates.every(tmpl => tmpl.kind === 'alt2')) {
        const first = templates[0]
        return templates.every(tmpl => tmpl.axis === first.axis && Object.is(tmpl.even, first.even) && Object.is(tmpl.odd, first.odd))
            ? first
            : null
    }
    if (templates.every(tmpl => tmpl.kind === 'strTemplate')) {
        return unifyStringTemplates2D(templates)
    }
    if (templates.every(tmpl => tmpl.kind === 'array')) {
        const length = templates[0].items.length
        if (!templates.every(tmpl => tmpl.items.length === length)) return null
        const items = []
        for (let index = 0; index < length; index++) {
            const unified = unifyValueTemplates2D(templates.map(tmpl => tmpl.items[index]))
            if (!unified) return null
            items.push(unified)
        }
        return { kind: 'array', items }
    }
    if (templates.every(tmpl => tmpl.kind === 'object')) {
        const entryCount = templates[0].entries.length
        if (!templates.every(tmpl => tmpl.entries.length === entryCount)) return null
        const entries = []
        for (let k = 0; k < entryCount; k++) {
            const keyTmpl = unifyStringTemplates2D(templates.map(tmpl => tmpl.entries[k][0]))
            const valTmpl = unifyValueTemplates2D(templates.map(tmpl => tmpl.entries[k][1]))
            if (!keyTmpl || !valTmpl) return null
            entries.push([keyTmpl, valTmpl])
        }
        return { kind: 'object', entries }
    }
    return null
}

function remapJToI(tmpl) {
    if (tmpl.kind === 'const') return tmpl
    if (tmpl.kind === 'intExpr') return { kind: 'intExpr', expr: { base: tmpl.expr.base, stepI: tmpl.expr.stepJ, stepJ: 0 } }
    if (tmpl.kind === 'pow2Int') return { kind: 'pow2Int', expr: { base: tmpl.expr.base, stepI: tmpl.expr.stepJ, stepJ: 0 } }
    if (tmpl.kind === 'alt2') return { ...tmpl, axis: 'i' }
    if (tmpl.kind === 'strTemplate') {
        return {
            kind: 'strTemplate',
            literals: tmpl.literals,
            exprs: tmpl.exprs.map(expr => ({ base: expr.base, stepI: expr.stepJ, stepJ: 0 })),
        }
    }
    if (tmpl.kind === 'array') return { kind: 'array', items: tmpl.items.map(remapJToI) }
    if (tmpl.kind === 'object') return { kind: 'object', entries: tmpl.entries.map(([k, v]) => [remapJToI(k), remapJToI(v)]) }
    return tmpl
}

function evalTemplate(tmpl, i, j) {
    if (tmpl.kind === 'const') return tmpl.value
    if (tmpl.kind === 'intExpr') return evalIntExpr(tmpl.expr, i, j)
    if (tmpl.kind === 'pow2Int') {
        const exp = evalIntExpr(tmpl.expr, i, j)
        return typeof exp === 'number' && Number.isSafeInteger(exp) && exp >= 0 && exp <= 52 ? 2 ** exp : INVALID
    }
    if (tmpl.kind === 'alt2') {
        return ((tmpl.axis === 'i' ? i : j) % 2 === 0) ? tmpl.even : tmpl.odd
    }
    if (tmpl.kind === 'strTemplate') {
        let out = tmpl.literals[0]
        for (let index = 0; index < tmpl.exprs.length; index++) {
            const value = evalIntExpr(tmpl.exprs[index], i, j)
            if (typeof value !== 'number' || !Number.isSafeInteger(value)) return INVALID
            out += String(value) + tmpl.literals[index + 1]
        }
        return out
    }
    if (tmpl.kind === 'array') {
        const out = []
        for (const item of tmpl.items) {
            const evaluated = evalTemplate(item, i, j)
            if (evaluated === INVALID) return INVALID
            out.push(evaluated)
        }
        return out
    }
    if (tmpl.kind === 'object') {
        const out = {}
        for (const [keyTmpl, valTmpl] of tmpl.entries) {
            const key = evalTemplate(keyTmpl, i, j)
            if (typeof key !== 'string' || key === '__proto__') return INVALID
            const evaluated = evalTemplate(valTmpl, i, j)
            if (evaluated === INVALID) return INVALID
            out[key] = evaluated
        }
        return out
    }
    return INVALID
}

function emitPrimitive(value) {
    return typeof value === 'number' && Object.is(value, -0) ? '-0' : JSON.stringify(value)
}

function emitExactLiteral(value, indent = '') {
    if (Array.isArray(value)) {
        if (value.length === 0) return '[]'
        const childIndent = `${indent}    `
        const body = value.map(item => `${childIndent}${emitExactLiteral(item, childIndent)}`).join(',\n')
        return `[\n${body}\n${indent}]`
    }
    if (isPlainObject(value)) {
        const entries = Object.entries(value)
        if (entries.length === 0) return '{}'
        const childIndent = `${indent}    `
        const body = entries.map(([k, v]) => `${childIndent}${JSON.stringify(k)}: ${emitExactLiteral(v, childIndent)}`).join(',\n')
        return `{\n${body}\n${indent}}`
    }
    return emitPrimitive(value)
}

function emitTemplate(tmpl, indent = '') {
    if (tmpl.kind === 'const') return emitPrimitive(tmpl.value)
    if (tmpl.kind === 'intExpr') return formatIntExpr(tmpl.expr)
    if (tmpl.kind === 'pow2Int') {
        const expCode = formatIntExpr(tmpl.expr)
        return expCode === 'i' || expCode === 'j' ? `2 ** ${expCode}` : `2 ** (${expCode})`
    }
    if (tmpl.kind === 'alt2') return `${tmpl.axis} % 2 ? ${emitPrimitive(tmpl.odd)} : ${emitPrimitive(tmpl.even)}`
    if (tmpl.kind === 'strTemplate') {
        let out = `\`${escapeTemplateChunk(tmpl.literals[0])}`
        for (let index = 0; index < tmpl.exprs.length; index++) {
            out += `\${${formatIntExpr(tmpl.exprs[index])}}${escapeTemplateChunk(tmpl.literals[index + 1])}`
        }
        return `${out}\``
    }
    if (tmpl.kind === 'array') {
        if (tmpl.items.length === 0) return '[]'
        const childIndent = `${indent}    `
        const body = tmpl.items.map(item => `${childIndent}${emitTemplate(item, childIndent)}`).join(',\n')
        return `[\n${body}\n${indent}]`
    }
    if (tmpl.kind === 'object') {
        if (tmpl.entries.length === 0) return '{}'
        const childIndent = `${indent}    `
        const body = tmpl.entries.map(([keyTmpl, valTmpl]) => {
            const keyCode = keyTmpl.kind === 'const' ? JSON.stringify(keyTmpl.value) : `[${emitTemplate(keyTmpl)}]`
            return `${childIndent}${keyCode}: ${emitTemplate(valTmpl, childIndent)}`
        }).join(',\n')
        return `{\n${body}\n${indent}}`
    }
    throw new Error(`unknown template kind: ${tmpl.kind}`)
}

function segment1D(entries) {
    const segments = []
    let index = 0
    while (index < entries.length) {
        let matched = null
        if (index + COMPACT_MIN_RUN <= entries.length) {
            const pair = entries.slice(index, index + 2)
            const keyTmpl = fitString1D(pair.map(([k]) => k), 'j')
            const valTmpl = keyTmpl ? fitValue1D(pair.map(([, v]) => v), 'j') : null
            if (keyTmpl && valTmpl && keyTmpl.kind === 'strTemplate') {
                let count = 2
                while (index + count < entries.length) {
                    const [nextKey, nextVal] = entries[index + count]
                    if (evalTemplate(keyTmpl, 0, count) !== nextKey) break
                    if (!exactEqual(evalTemplate(valTmpl, 0, count), nextVal)) break
                    count++
                }
                if (count >= COMPACT_MIN_RUN) {
                    matched = { kind: 'run1d', count, keyTmpl, valTmpl, entries: entries.slice(index, index + count) }
                }
            }
        }
        if (matched) {
            segments.push(matched)
            index += matched.count
        } else {
            const [key, value] = entries[index]
            segments.push({ kind: 'single', key, value, entries: [entries[index]] })
            index++
        }
    }
    return segments
}

function unifyBlockPair(firstBlock, secondBlock) {
    const items = []
    for (let s = 0; s < firstBlock.length; s++) {
        const a = firstBlock[s]
        const b = secondBlock[s]
        if (a.kind !== b.kind) return null
        if (a.kind === 'single') {
            const keyTmpl = fitString1D([a.key, b.key], 'i')
            const valTmpl = keyTmpl ? fitValue1D([a.value, b.value], 'i') : null
            if (!keyTmpl || !valTmpl) return null
            items.push({ kind: 'single', keyTmpl, valTmpl })
        } else {
            if (a.count !== b.count) return null
            const keyTmpl = unifyStringTemplates2D([a.keyTmpl, b.keyTmpl])
            const valTmpl = keyTmpl ? unifyValueTemplates2D([a.valTmpl, b.valTmpl]) : null
            if (!keyTmpl || !valTmpl) return null
            items.push({ kind: 'run1d', count: a.count, keyTmpl, valTmpl })
        }
    }
    return items
}

function blockMatchesAt(items, slice, i) {
    for (let s = 0; s < items.length; s++) {
        const item = items[s]
        const seg = slice[s]
        if (item.kind !== seg.kind) return false
        if (item.kind === 'single') {
            if (evalTemplate(item.keyTmpl, i, 0) !== seg.key) return false
            if (!exactEqual(evalTemplate(item.valTmpl, i, 0), seg.value)) return false
        } else {
            if (item.count !== seg.count) return false
            for (let j = 0; j < item.count; j++) {
                const [entryKey, entryVal] = seg.entries[j]
                if (evalTemplate(item.keyTmpl, i, j) !== entryKey) return false
                if (!exactEqual(evalTemplate(item.valTmpl, i, j), entryVal)) return false
            }
        }
    }
    return true
}

function segment2D(segments) {
    const out = []
    let pos = 0
    while (pos < segments.length) {
        let best = null
        const maxStride = Math.min(COMPACT_MAX_BLOCK_STRIDE, Math.floor((segments.length - pos) / 2))
        for (let stride = 1; stride <= maxStride; stride++) {
            const firstBlock = segments.slice(pos, pos + stride)
            const secondBlock = segments.slice(pos + stride, pos + 2 * stride)
            const items = unifyBlockPair(firstBlock, secondBlock)
            if (!items) continue
            let blocks = 2
            while (pos + (blocks + 1) * stride <= segments.length) {
                const nextBlock = segments.slice(pos + blocks * stride, pos + (blocks + 1) * stride)
                if (!blockMatchesAt(items, nextBlock, blocks)) break
                blocks++
            }
            const coveredEntries = segments.slice(pos, pos + blocks * stride)
                .reduce((sum, seg) => sum + seg.entries.length, 0)
            // Prefer greater entry coverage, then more repetitions (smaller template body).
            if (!best || coveredEntries > best.coveredEntries ||
                (coveredEntries === best.coveredEntries && blocks > best.blocks)) {
                best = { kind: 'block2d', blocks, stride, items, coveredEntries }
            }
        }
        if (best && (best.blocks >= COMPACT_MIN_RUN || best.coveredEntries >= COMPACT_MIN_RUN * 2)) {
            out.push(best)
            pos += best.blocks * best.stride
        } else {
            const seg = segments[pos]
            if (seg.kind === 'run1d') {
                out.push({
                    kind: 'run1d',
                    count: seg.count,
                    keyTmpl: remapJToI(seg.keyTmpl),
                    valTmpl: remapJToI(seg.valTmpl),
                })
            } else {
                out.push(seg)
            }
            pos++
        }
    }
    return out
}

function expandSegments(segments) {
    const expanded = []
    for (const seg of segments) {
        if (seg.kind === 'single') {
            expanded.push([seg.key, seg.value])
        } else if (seg.kind === 'run1d') {
            for (let i = 0; i < seg.count; i++) {
                expanded.push([evalTemplate(seg.keyTmpl, i, 0), evalTemplate(seg.valTmpl, i, 0)])
            }
        } else {
            for (let i = 0; i < seg.blocks; i++) {
                for (const item of seg.items) {
                    if (item.kind === 'single') {
                        expanded.push([evalTemplate(item.keyTmpl, i, 0), evalTemplate(item.valTmpl, i, 0)])
                    } else {
                        for (let j = 0; j < item.count; j++) {
                            expanded.push([evalTemplate(item.keyTmpl, i, j), evalTemplate(item.valTmpl, i, j)])
                        }
                    }
                }
            }
        }
    }
    return expanded
}

function compactObject(obj, indent) {
    const entries = Object.entries(obj)
    if (entries.length < COMPACT_MIN_RUN || !isJsonCompatible(obj)) return null
    const segments = segment2D(segment1D(entries))
    if (!segments.some(seg => seg.kind !== 'single')) return null

    // Self-verify exact key order and Object.is value equivalence before emitting.
    const expanded = expandSegments(segments)
    if (expanded.length !== entries.length) return null
    for (let index = 0; index < entries.length; index++) {
        const [actualKey, actualVal] = expanded[index]
        const [expectedKey, expectedVal] = entries[index]
        if (actualKey !== expectedKey || actualKey === '__proto__' || !exactEqual(actualVal, expectedVal)) {
            return null
        }
    }

    const bodyIndent = `${indent}    `
    const lines = ['(() => {']
    let cursor = 0
    while (cursor < segments.length && segments[cursor].kind === 'single') cursor++
    if (cursor === 0) {
        lines.push(`${bodyIndent}const o = {}`)
    } else {
        lines.push(`${bodyIndent}const o = {`)
        const propIndent = `${bodyIndent}    `
        for (let index = 0; index < cursor; index++) {
            const { key, value } = segments[index]
            const comma = index + 1 < cursor ? ',' : ''
            lines.push(`${propIndent}${JSON.stringify(key)}: ${emitExactLiteral(value, propIndent)}${comma}`)
        }
        lines.push(`${bodyIndent}}`)
    }
    const loopIndent = `${bodyIndent}    `
    const innerIndent = `${loopIndent}    `
    for (let index = cursor; index < segments.length; index++) {
        const seg = segments[index]
        if (seg.kind === 'single') {
            lines.push(`${bodyIndent}o[${JSON.stringify(seg.key)}] = ${emitExactLiteral(seg.value, bodyIndent)}`)
        } else if (seg.kind === 'run1d') {
            lines.push(`${bodyIndent}for (let i = 0; i < ${seg.count}; i++) {`)
            lines.push(`${loopIndent}o[${emitTemplate(seg.keyTmpl)}] = ${emitTemplate(seg.valTmpl, loopIndent)}`)
            lines.push(`${bodyIndent}}`)
        } else {
            lines.push(`${bodyIndent}for (let i = 0; i < ${seg.blocks}; i++) {`)
            for (const item of seg.items) {
                if (item.kind === 'single') {
                    lines.push(`${loopIndent}o[${emitTemplate(item.keyTmpl)}] = ${emitTemplate(item.valTmpl, loopIndent)}`)
                } else {
                    lines.push(`${loopIndent}for (let j = 0; j < ${item.count}; j++) {`)
                    lines.push(`${innerIndent}o[${emitTemplate(item.keyTmpl)}] = ${emitTemplate(item.valTmpl, innerIndent)}`)
                    lines.push(`${loopIndent}}`)
                }
            }
            lines.push(`${bodyIndent}}`)
        }
    }
    lines.push(`${bodyIndent}return o`)
    lines.push(`${indent}})()`)

    const compactText = lines.join('\n')
    const plainText = plainLiteral(obj, indent)
    return Buffer.byteLength(compactText, 'utf8') + COMPACT_MIN_SAVINGS <= Buffer.byteLength(plainText, 'utf8')
        ? compactText
        : null
}

function segmentArray1D(items) {
    const segments = []
    let index = 0
    while (index < items.length) {
        let best = null
        for (const probeLen of [4, 3, 2]) {
            if (index + probeLen > items.length) continue
            const valTmpl = fitValue1D(items.slice(index, index + probeLen), 'i')
            if (!valTmpl) continue
            let count = probeLen
            while (index + count < items.length && exactEqual(evalTemplate(valTmpl, count, 0), items[index + count])) {
                count++
            }
            const templateBytes = Buffer.byteLength(emitTemplate(valTmpl), 'utf8')
            if (count === 2) {
                const pairBytes = Buffer.byteLength(plainLiteral(items.slice(index, index + 2)), 'utf8')
                if (templateBytes + COMPACT_MIN_PAIR_SAVINGS > pairBytes) continue
            }
            if (!best || count > best.count || (count === best.count && templateBytes < best.templateBytes)) {
                best = { kind: 'run1d', count, valTmpl, templateBytes }
            }
        }
        if (best) {
            segments.push({ kind: 'run1d', count: best.count, valTmpl: best.valTmpl })
            index += best.count
        } else {
            segments.push({ kind: 'single', value: items[index] })
            index++
        }
    }
    return segments
}

function compactArray(arr, indent) {
    if (arr.length < 2 || !isJsonCompatible(arr)) return null
    const segments = segmentArray1D(arr)
    if (!segments.some(seg => seg.kind === 'run1d')) return null

    // Self-verify exact order and Object.is value equivalence before emitting.
    const expanded = []
    for (const seg of segments) {
        if (seg.kind === 'single') {
            expanded.push(seg.value)
        } else {
            for (let i = 0; i < seg.count; i++) expanded.push(evalTemplate(seg.valTmpl, i, 0))
        }
    }
    if (expanded.length !== arr.length) return null
    for (let index = 0; index < arr.length; index++) {
        if (!exactEqual(expanded[index], arr[index])) return null
    }

    const bodyIndent = `${indent}    `
    const lines = ['(() => {']
    let cursor = 0
    while (cursor < segments.length && segments[cursor].kind === 'single') cursor++
    if (cursor === 0) {
        lines.push(`${bodyIndent}const a = []`)
    } else {
        lines.push(`${bodyIndent}const a = [`)
        const itemIndent = `${bodyIndent}    `
        for (let index = 0; index < cursor; index++) {
            const comma = index + 1 < cursor ? ',' : ''
            lines.push(`${itemIndent}${emitExactLiteral(segments[index].value, itemIndent)}${comma}`)
        }
        lines.push(`${bodyIndent}]`)
    }
    const loopIndent = `${bodyIndent}    `
    for (let index = cursor; index < segments.length; index++) {
        const seg = segments[index]
        if (seg.kind === 'single') {
            lines.push(`${bodyIndent}a.push(${emitExactLiteral(seg.value, bodyIndent)})`)
        } else {
            lines.push(`${bodyIndent}for (let i = 0; i < ${seg.count}; i++) {`)
            lines.push(`${loopIndent}a.push(${emitTemplate(seg.valTmpl, loopIndent)})`)
            lines.push(`${bodyIndent}}`)
        }
    }
    lines.push(`${bodyIndent}return a`)
    lines.push(`${indent}})()`)

    const compactText = lines.join('\n')
    const plainText = plainLiteral(arr, indent)
    return Buffer.byteLength(compactText, 'utf8') + COMPACT_MIN_SAVINGS <= Buffer.byteLength(plainText, 'utf8')
        ? compactText
        : null
}

function emitDefinitionValue(value, indent = '') {
    if (isPlainObject(value)) {
        const compacted = compactObject(value, indent)
        if (compacted !== null) return { text: compacted, compacted: true }
        const entries = Object.entries(value)
        if (entries.length === 0) return { text: '{}', compacted: false }
        const childIndent = `${indent}    `
        const rendered = entries.map(([key, child]) => [key, emitDefinitionValue(child, childIndent)])
        if (!rendered.some(([, result]) => result.compacted)) {
            return { text: plainLiteral(value, indent), compacted: false }
        }
        const body = rendered.map(([key, result]) => `${childIndent}${JSON.stringify(key)}: ${result.text}`).join(',\n')
        return { text: `{\n${body}\n${indent}}`, compacted: true }
    }
    if (Array.isArray(value)) {
        const compacted = compactArray(value, indent)
        if (compacted !== null) return { text: compacted, compacted: true }
        if (value.length === 0) return { text: '[]', compacted: false }
        const childIndent = `${indent}    `
        const rendered = value.map(item => emitDefinitionValue(item, childIndent))
        if (!rendered.some(result => result.compacted)) {
            return { text: plainLiteral(value, indent), compacted: false }
        }
        const body = rendered.map(result => `${childIndent}${result.text}`).join(',\n')
        return { text: `[\n${body}\n${indent}]`, compacted: true }
    }
    return { text: plainLiteral(value, indent), compacted: false }
}

const literal = (value, indent = '') => emitDefinitionValue(value, indent).text

// Whether the module defines a class of its own: for a class export, for an
// effect whose capabilities give it methods, and for an instance of a named
// subclass.
function definesClass(shape) {
    if (!isRecord(shape)) {
        throw new TypeError('definesClass requires a shape object')
    }
    const definition = ownProp(shape, 'definition')
    const exportKind = ownProp(shape, 'exportKind')
    const className = ownProp(shape, 'className')
    const funcName = ownProp(definition, 'func')
    if (exportKind !== 'instance' && exportKind !== 'class') {
        throw new Error(`${funcName}: unknown export kind ${JSON.stringify(exportKind)}`)
    }
    const named = exportKind === 'class' || className !== undefined
    if (named) {
        if (typeof className !== 'string' || !IDENTIFIER.test(className)) {
            throw new Error(`${funcName}: class name ${JSON.stringify(className)} is not an identifier`)
        }
        if (declaresCapabilities(definition)) {
            const providers = catalogProviders(definition)
            if (className === 'composeCatalogCapabilities' || className === 'capabilities' ||
                (providers.length && className === 'defaultCapabilityRegistry') ||
                providers.some(({ name }) => name === className)) {
                throw new Error(`${funcName}: invalid class name ${className}`)
            }
        }
        // Parse the binding in strict async scope, including the imported base name, without executing it.
        try {
            new Script(`"use strict"; async function wrapper() { const Effect = null; class ${className} {} }`)
        } catch {
            throw new Error(`${funcName}: invalid class name ${className}`)
        }
    }
    return named
}

// The lifecycle hooks and methods that a definition's capabilities give its
// class, from the providers in the engine's registry.
function capabilityMembers(definition) {
    const composed = composeCatalogCapabilities(definition)
    return {
        composed,
        hooks: LIFECYCLE_HOOKS.filter(hook => typeof ownProp(composed.hooks, hook) === 'function'),
        methods: Object.keys(composed.methods).sort(compareNames),
    }
}

/**
 * The Effect that a definition's generated module exports, built the same way
 * that module builds it: an Effect of the definition, or an instance of a class
 * whose fields are the definition's fields and, for an effect that declares
 * capabilities, whose methods are the ones its providers give.
 */
export function instantiateCatalogDefinition(shape) {
    if (!isRecord(shape)) {
        throw new TypeError('instantiateCatalogDefinition requires a shape object')
    }
    const definition = ownProp(shape, 'definition')
    const className = ownProp(shape, 'className')
    if (!definesClass(shape) && !declaresCapabilities(definition)) return new Effect(structuredClone(definition))
    let Named
    if (declaresCapabilities(definition)) {
        const { composed, hooks, methods } = capabilityMembers(definition)
        // Registration takes starter out of a package's fields; a catalog
        // effect keeps the starter it declares. The fields follow in the
        // definition's order, as the generated module assigns them.
        const starter = starterConfig(ownProp(definition, 'starter'))
        const name = className ?? ''
        Named = { [name]: class extends Effect { constructor() { super(starter); Object.assign(this, structuredClone(composed.fields)); composed.attach(this) } } }[name]
        for (const hook of hooks) {
            Object.defineProperty(Named.prototype, hook, { value: function (...args) { return composed.hooks[hook].apply(this, args) }, writable: true, configurable: true })
        }
        for (const method of methods) {
            Object.defineProperty(Named.prototype, method, { value: function (...args) { return composed.methods[method].apply(this, args) }, writable: true, configurable: true })
        }
    } else {
        const fields = structuredClone(definition)
        const starter = ownProp(fields, 'starter')
        delete fields.starter
        delete fields.capabilities
        delete fields.includes
        delete fields.pointAttributeLayout
        const config = starterConfig(starter)
        Named = { [className]: class extends Effect { constructor() { super(config); Object.assign(this, structuredClone(fields)) } } }[className]
    }
    return new Named()
}

// The Effect config that keeps a declared starter, which the Effect holds as a
// property that is not enumerable, so a class field must not declare it.
const starterConfig = starter => (typeof starter === 'boolean' ? { starter } : undefined)

/**
 * The text of the compatibility module generated for a definition: it embeds
 * the definition as a JavaScript literal and imports no JSON module. An effect
 * that declares capabilities composes them from the engine's providers, and
 * its class defines the lifecycle hooks and methods they give.
 */
export function generateWrapper(shape) {
    if (!isRecord(shape)) {
        throw new TypeError('generateWrapper requires a shape object')
    }
    const definition = ownProp(shape, 'definition')
    const exportKind = ownProp(shape, 'exportKind')
    const className = ownProp(shape, 'className')
    const lines = [GENERATED_HEADER, "import { Effect } from '../../../src/runtime/effect.js'"]
    if (!definesClass(shape) && !declaresCapabilities(definition)) {
        lines.push('', `export default new Effect(${literal(definition)})`)
        return `${lines.join('\n')}\n`
    }
    if (declaresCapabilities(definition)) {
        const { hooks, methods } = capabilityMembers(definition)
        lines.push("import { composeCatalogCapabilities } from '../../../src/portable/instantiate.js'")
        const providers = catalogProviders(definition)
        if (providers.length) {
            lines.push("import { defaultCapabilityRegistry } from '../../../src/portable/capabilities.js'")
            for (const { name, module } of providers) {
                lines.push(`import { ${name} } from '../../../src/portable/providers/${module}.js'`)
            }
            lines.push('')
            for (const { name } of providers) {
                lines.push(`if (!defaultCapabilityRegistry.get(${name}.id, ${name}.version)) defaultCapabilityRegistry.register(${name})`)
            }
        }
        lines.push('')
        lines.push(`const capabilities = composeCatalogCapabilities(${literal(definition)})`, '')
        // The declared starter goes to the constructor, since registration's
        // composition leaves it out of the fields. The fields follow in the
        // definition's order, as a class's own fields do.
        const starter = starterConfig(ownProp(definition, 'starter'))
        lines.push(definesClass(shape) ? `class ${className} extends Effect {` : 'const effect = new class extends Effect {',
            '    constructor() {', `        super(${starter ? JSON.stringify(starter) : ''})`,
            '        Object.assign(this, structuredClone(capabilities.fields))', '        capabilities.attach(this)', '    }')
        for (const hook of hooks) {
            lines.push('', `    ${hook}(...args) {`, `        return capabilities.hooks.${hook}.apply(this, args)`, '    }')
        }
        for (const method of methods) {
            const name = IDENTIFIER.test(method) ? method : `[${JSON.stringify(method)}]`
            lines.push('', `    ${name}(...args) {`, `        return capabilities.methods[${JSON.stringify(method)}].apply(this, args)`, '    }')
        }
        if (!definesClass(shape)) {
            lines.push('}()', '', 'export default effect')
            return `${lines.join('\n')}\n`
        }
        lines.push('}')
    } else {
        const starter = ownProp(definition, 'starter')
        const fields = { ...definition }
        delete fields.starter
        delete fields.capabilities
        delete fields.includes
        delete fields.pointAttributeLayout
        lines.push('', `class ${className} extends Effect {`)
        if (starterConfig(starter)) lines.push('    constructor() {', `        super(${JSON.stringify(starterConfig(starter))})`, '    }', '')
        for (const [key, value] of Object.entries(fields)) lines.push(`    ${JSON.stringify(key)} = ${literal(value, '    ')}`)
        lines.push('}')
    }
    lines.push('', exportKind === 'class' ? `export default ${className}` : `export default new ${className}()`)
    return `${lines.join('\n')}\n`
}

/**
 * The complete metadata of the effect whose definition.json is in `dir`, as
 * { effectId, definition, shaders, exportKind }. Its export kind and class
 * name come from `exportShapes` (by default the catalog baseline's), by the
 * ID its last two path segments give; an effect the baseline does not list
 * exports an instance.
 */
export function readEffectDefinition(dir, options) {
    const opts = assertOptionsRecord(options, 'readEffectDefinition')
    const exportShapes = ownProp(opts, 'exportShapes')
    const effectId = path.resolve(dir).split(path.sep).slice(-2).join('/')
    const read = readDefinitionJson(dir, { catalog: true })
    if (read.diagnostics.length) throw Object.assign(new Error(`${effectId}: definition.json does not load`), { diagnostics: read.diagnostics })
    const shape = (exportShapes ?? baselineExportShapes().shapes).get(effectId) ?? { exportKind: 'instance' }
    const instance = instantiateCatalogDefinition({ definition: read.definition, ...shape })
    return { effectId, definition: definitionSchema(instance), shaders: read.shaders, exportKind: ownProp(shape, 'exportKind'), starter: instance.starter }
}

// An effect's schema with the starter it declares, which the Effect holds as a
// property that is not enumerable, so its schema does not carry it.
function withStarter(schema, starter) {
    return typeof starter === 'boolean' ? { ...schema, starter } : schema
}

/**
 * The complete metadata of the catalog effect in `dir`, the same whichever form
 * it is in: read from its definition.json when it has one, and otherwise from
 * the Effect that its legacy definition.js exports. Null when it has neither.
 * Readers of a definition use this, never the text of a definition.js, whose
 * generated form is not the legacy form.
 */
export async function readCatalogMetadata(dir, options) {
    const opts = assertOptionsRecord(options, 'readCatalogMetadata')
    const exportShapes = ownProp(opts, 'exportShapes')
    const allowLegacyCatalog = ownProp(opts, 'allowLegacyCatalog')
    const effectId = path.resolve(dir).split(path.sep).slice(-2).join('/')
    assertNativeCatalogIfRetired(dir, { allowLegacyCatalog: Boolean(allowLegacyCatalog) })
    if (fs.existsSync(path.join(dir, 'definition.json'))) {
        const { definition, starter } = readEffectDefinition(dir, { exportShapes })
        return withStarter(definition, starter)
    }
    assertNativeCatalogIfRetired(dir, { allowLegacyCatalog: Boolean(allowLegacyCatalog), effectId })
    if (allowLegacyCatalog === false) {
        throw new Error(`${effectId}: has no definition.json, and the legacy catalog is not allowed`)
    }
    const file = path.join(dir, 'definition.js')
    if (!fs.existsSync(file)) return null
    const exported = (await import(pathToFileURL(file).href)).default
    const instance = typeof exported === 'function' ? new exported() : exported
    return withStarter(definitionSchema(instance), instance.starter)
}

/** The catalog baseline's export kinds and class names, by effect ID. */
export function baselineExportShapes(baselinePath = BASELINE) {
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
    if (!isRecord(baseline)) {
        throw new TypeError(`${baselinePath}: baseline must contain a JSON object`)
    }
    const exportKinds = ownProp(baseline, 'exportKinds')
    if (!Array.isArray(exportKinds)) {
        throw new TypeError(`${baselinePath}: baseline exportKinds must be an array`)
    }
    const effectIds = ownProp(baseline, 'effectIds')
    if (!Array.isArray(effectIds)) {
        throw new TypeError(`${baselinePath}: baseline effectIds must be an array`)
    }
    const metadata = ownProp(baseline, 'metadata')
    if (metadata !== undefined && !isRecord(metadata)) {
        throw new TypeError(`${baselinePath}: baseline metadata must be an object`)
    }
    const validatedEffectIds = []
    for (let i = 0; i < effectIds.length; i++) {
        if (!Object.hasOwn(effectIds, i) || typeof effectIds[i] !== 'string') {
            throw new TypeError(`${baselinePath}: baseline effectIds entries must be strings`)
        }
        validatedEffectIds.push(effectIds[i])
    }
    const shapes = new Map()
    for (let i = 0; i < exportKinds.length; i++) {
        if (!Object.hasOwn(exportKinds, i)) {
            throw new TypeError(`${baselinePath}: baseline exportKinds entries must be [id, kind] string pairs`)
        }
        const entry = exportKinds[i]
        if (!Array.isArray(entry) || entry.length < 2 || !Object.hasOwn(entry, 0) || !Object.hasOwn(entry, 1) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') {
            throw new TypeError(`${baselinePath}: baseline exportKinds entries must be [id, kind] string pairs`)
        }
        const [id, kind] = entry
        const entryMeta = ownProp(metadata, id)
        if (entryMeta !== undefined && !isRecord(entryMeta)) {
            throw new TypeError(`${baselinePath}: metadata[${JSON.stringify(id)}] must be an object`)
        }
        const rawClasses = ownProp(entryMeta, 'classes')
        if (rawClasses !== undefined && !Array.isArray(rawClasses)) {
            throw new TypeError(`${baselinePath}: metadata[${JSON.stringify(id)}].classes must be an array`)
        }
        const classes = rawClasses ?? []
        // The class the module defines: the class exported, or the named
        // subclass of Effect that an instance export is made from.
        const firstClass = classes.length > 0 && Object.hasOwn(classes, 0) ? classes[0] : undefined
        const className = firstClass && firstClass !== 'Effect' ? firstClass : undefined
        shapes.set(id, { exportKind: kind, className })
    }
    return { shapes, effectIds: validatedEffectIds }
}

export function effectDirectories(effectsRoot) {
    const found = []
    for (const namespace of fs.readdirSync(effectsRoot, { withFileTypes: true }).sort((a, b) => compareNames(a.name, b.name))) {
        if (!namespace.isDirectory()) continue
        const namespaceDir = path.join(effectsRoot, namespace.name)
        for (const effect of fs.readdirSync(namespaceDir, { withFileTypes: true }).sort((a, b) => compareNames(a.name, b.name))) {
            if (!effect.isDirectory()) continue
            const directory = path.join(namespaceDir, effect.name)
            const hasJson = fs.existsSync(path.join(directory, 'definition.json'))
            const hasJs = fs.existsSync(path.join(directory, 'definition.js'))
            if (hasJson || hasJs) found.push({ effectId: `${namespace.name}/${effect.name}`, directory, hasJson, hasJs })
        }
    }
    return found
}

/**
 * Read the catalog under `effectsRoot`, sorted by effect ID, as
 * [{ effectId, directory, definition, shaders, exportKind, source }].
 *
 * An effect with a definition.json is read from it. Its definition.js, when
 * it has one, must be the module generated from that JSON, or the read
 * fails. An effect with only a definition.js is read only with
 * allowLegacyCatalog, and only when its ID is in `legacyIds` (by default the
 * catalog baseline's IDs): the module is imported, as the runtime imports it.
 * `exportShapes` gives each effect's export kind and class name (by default
 * the catalog baseline's).
 */
export async function readPortableCatalog(options) {
    const opts = assertOptionsRecord(options, 'readPortableCatalog')
    const effectsRoot = ownOrDefault(opts, 'effectsRoot', EFFECTS_ROOT)
    const repoRoot = canonicalPath(ownOrDefault(opts, 'repoRoot', REPO_ROOT))
    const allowLegacyCatalog = ownOrDefault(opts, 'allowLegacyCatalog', false)
    const legacyIds = ownProp(opts, 'legacyIds')
    const exportShapes = ownProp(opts, 'exportShapes')
    assertNativeCatalogIfRetired(effectsRoot, { allowLegacyCatalog })
    const baseline = (!legacyIds || !exportShapes) ? baselineExportShapes() : null
    const trusted = new Set(legacyIds ?? baseline.effectIds)
    const shapes = exportShapes ?? baseline.shapes
    const entries = []
    for (const { effectId, directory, hasJson, hasJs } of effectDirectories(effectsRoot)) {
        const shape = shapes.get(effectId)
        if (hasJson) {
            const read = readDefinitionJson(directory, { catalog: true, repoRoot })
            if (read.diagnostics.length) {
                throw Object.assign(new Error(`${effectId}: definition.json does not load`), { diagnostics: read.diagnostics })
            }
            if (!shape) throw new Error(`${effectId}: no export kind is recorded for it`)
            const input = { definition: read.definition, ...shape }
            if (hasJs) {
                const module = fs.readFileSync(path.join(directory, 'definition.js'), 'utf8').replace(/\r\n/g, '\n')
                if (module !== generateWrapper(input)) {
                    throw new Error(`${effectId}: definition.js is not the module generated from definition.json; run node scripts/migrate-portable-effects.mjs`)
                }
            }
            const instance = instantiateCatalogDefinition(input)
            entries.push({ effectId, directory, definition: definitionSchema(instance), shaders: read.shaders, exportKind: ownProp(shape, 'exportKind'), source: 'json' })
            continue
        }
        assertNativeCatalogIfRetired(directory, { allowLegacyCatalog, effectId })
        if (!allowLegacyCatalog) throw new Error(`${effectId}: has no definition.json, and the legacy catalog is not allowed`)
        if (!trusted.has(effectId)) throw new Error(`${effectId}: its definition.js is not one of the catalog's own, so it is not run`)
        const module = await import(pathToFileURL(path.join(directory, 'definition.js')).href)
        const exported = module.default
        const exportKind = typeof exported === 'function' ? 'class' : 'instance'
        const instance = exportKind === 'class' ? new exported() : exported
        entries.push({ effectId, directory, definition: definitionSchema(instance), shaders: readShaderFiles(directory), exportKind, source: 'legacy' })
    }
    return entries
}
