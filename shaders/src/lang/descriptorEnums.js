// shaders/src/lang/descriptorEnums.js
/**
 * How the enum argument of an animation descriptor resolves.
 *
 * osc(), midi() and audio() are canonicalized twice, by two modules that must
 * not disagree: lang/validator.js turns them into effect-uniform descriptors,
 * rendering/scene-compiler.js turns them into scene-transform descriptors. Each
 * had its own reading of `osc(type:)`, `midi(mode:)` and `audio(band:)`, and the
 * two drifted apart in both directions — the scene side honoured a bare number
 * and rejected a bare identifier, the 2D side honoured a bare identifier and
 * silently dropped a bare number. `audio(2)` meant band 2 in a scene transform
 * and band 0 in an effect uniform, from the same source text.
 *
 * The rule lives here so there is one of it. The TABLES each caller resolves
 * against stay with the caller: the validator's resolver also sees program
 * symbols and effect-registered enums, which a scene AST has no access to.
 */

import { lex } from './lexer.js'
import { stdEnums } from './std_enums.js'

/**
 * Unwrap whatever an enum table holds at a path into a plain number.
 * Enum members are stored as `{ type: 'Number', value }` nodes, but a resolver
 * that walked through program symbols may already have produced the number.
 * @param {*} resolved - Value from an enum resolver
 * @returns {number|undefined} The numeric value, or undefined if there is none
 */
function asEnumNumber(resolved) {
    if (typeof resolved === 'number') return Number.isFinite(resolved) ? resolved : undefined
    if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved) || ArrayBuffer.isView(resolved)) return undefined
    const type = Object.hasOwn(resolved, 'type') ? resolved.type : undefined
    if (type !== 'Number' && type !== 'Boolean') return undefined
    const value = Object.hasOwn(resolved, 'value') ? resolved.value : undefined
    if (type === 'Number') {
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    }
    return typeof value === 'boolean' ? (value ? 1 : 0) : undefined
}

function enumPathLength(path) {
    const length = Array.isArray(path) ? path.length : 0
    return Number.isInteger(length) && length > 0 && length <= 0xFFFFFFFF ? length : 0
}

/**
 * Walk a member path through the standard enum tables.
 *
 * The scene compiler's resolver: stdEnums only, since a scene AST reaches the
 * compiler with let-bindings already substituted and has no symbol table of its
 * own. The validator passes its own resolver instead.
 * @param {Array<string>} path - Member path, e.g. ['oscKind', 'saw']
 * @returns {*} The enum entry, or undefined
 */
export function resolveStdEnumPath(path) {
    const length = enumPathLength(path)
    if (!length) return undefined
    let cur = stdEnums
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(path, i)) return undefined
        const part = path[i]
        if (typeof part !== 'string') return undefined
        if (!cur || typeof cur !== 'object' || Array.isArray(cur) || ArrayBuffer.isView(cur)) return undefined
        if (Object.hasOwn(cur, 'type') && typeof cur.type === 'string') return undefined
        if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined
        cur = cur[part]
    }
    return cur
}

/**
 * Resolve a descriptor's enum argument to its numeric value.
 *
 * Three spellings are accepted, and all three mean the same thing:
 *   audio(audioBand.high)   Member — the fully qualified enum member
 *   audio(high)             Ident  — the member name, qualified by `enumName`
 *   audio(2)                Number — the member's value, written out
 *
 * A bare number is passed through unchecked, which is what the validator
 * already does for every other enum-typed effect argument and what the scene
 * compiler already did here; the runtime evaluators all have a `default:` arm,
 * so an out-of-range number degrades to a defined value rather than a NaN.
 *
 * Returns undefined when the node names nothing resolvable. Callers decide what
 * that means: the scene compiler raises a positioned error, the 2D path keeps
 * the descriptor's default.
 *
 * @param {object|undefined} node - The argument's AST node
 * @param {string} enumName - Enum an unqualified Ident is resolved against
 * @param {(path: Array<string>) => *} [resolvePath] - Path resolver, defaults to stdEnums
 * @returns {number|undefined} The enum's numeric value, or undefined
 */
export function resolveDescriptorEnum(node, enumName, resolvePath = resolveStdEnumPath) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || ArrayBuffer.isView(node)) return undefined
    const resolve = typeof resolvePath === 'function' ? resolvePath : resolveStdEnumPath
    const type = Object.hasOwn(node, 'type') ? node.type : undefined
    if (type === 'Number') {
        const value = Object.hasOwn(node, 'value') ? node.value : undefined
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    }
    if (type === 'Member') {
        const path = Object.hasOwn(node, 'path') ? node.path : undefined
        const length = enumPathLength(path)
        if (!length) return undefined
        const densePath = new Array(length)
        for (let i = 0; i < length; i++) {
            if (!Object.hasOwn(path, i)) return undefined
            const seg = path[i]
            if (typeof seg !== 'string' || !seg) return undefined
            Object.defineProperty(densePath, i, {
                __proto__: null,
                value: seg, writable: true, enumerable: true, configurable: true
            })
        }
        return asEnumNumber(resolve(densePath))
    }
    if (type === 'Ident') {
        const name = Object.hasOwn(node, 'name') ? node.name : undefined
        if (typeof enumName !== 'string' || !enumName || typeof name !== 'string' || !name) return undefined
        return asEnumNumber(resolve([enumName, name]))
    }
    return undefined
}

// Fields are named as they appear on the parser nodes.
export const descriptorEnumFields = Object.freeze({
    Oscillator: Object.freeze({ oscType: 'oscKind' }),
    Midi: Object.freeze({ mode: 'midiMode', zone: 'midiZone' }),
    Audio: Object.freeze({ band: 'audioBand' })
})

export function isBareName(name) {
    if (typeof name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return false
    let tokens
    try {
        tokens = lex(name)
    } catch {
        return false
    }
    const token = Object.hasOwn(tokens, 0) ? tokens[0] : undefined
    return Boolean(token && token.type === 'IDENT' && token.lexeme === name)
}

export function enumAlternatives(table) {
    if (!table || typeof table !== 'object' || Array.isArray(table) || ArrayBuffer.isView(table)) return ''
    const names = Object.keys(table)
    let result = ''
    for (let i = 0; i < names.length; i++) {
        const name = names[i]
        if (!isBareName(name) || !Object.prototype.propertyIsEnumerable.call(table, name) || table[name] == null) continue
        if (result) result += ', '
        result += name
    }
    return result
}
