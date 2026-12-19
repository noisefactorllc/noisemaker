import { stdEnums } from './std_enums.js'
import enums from './enums.js'
import { descriptorEnumFields, isBareName } from './descriptorEnums.js'
import { ops } from './ops.js'
import { getParamAliases } from './paramAliases.js'

export function normalizeMemberPath(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? [String(value)] : null
    }
    if (!value) { return null }
    if (Array.isArray(value)) {
        const parts = []
        for (let i = 0; i < value.length; i++) {
            if (!Object.hasOwn(value, i)) continue
            const seg = value[i]
            if (typeof seg !== 'string') continue
            const trimmed = seg.trim()
            if (trimmed) parts.push(trimmed)
        }
        return parts.length ? parts : null
    }
    if (typeof value === 'string') {
        const parts = value
            .split('.')
            .map(seg => seg.trim())
            .filter(Boolean)
        return parts.length ? parts : null
    }
    return null
}

export function pathStartsWith(path, prefix) {
    if (!Array.isArray(prefix) || !prefix.length) { return true }
    if (!Array.isArray(path) || path.length < prefix.length) { return false }
    for (let i = 0; i < prefix.length; i++) {
        if (!Object.hasOwn(path, i) || !Object.hasOwn(prefix, i)) { return false }
        if (path[i] !== prefix[i]) { return false }
    }
    return true
}

export function applyEnumPrefix(path, prefix) {
    if (!Array.isArray(path) || !path.length) { return path }
    if (!Array.isArray(prefix) || !prefix.length) { return path.slice ? path.slice() : path }
    if (pathStartsWith(path, prefix)) { return path.slice() }
    for (let i = 1; i < prefix.length; i++) {
        const suffix = prefix.slice(i)
        if (pathStartsWith(path, suffix)) {
            return prefix.slice(0, i).concat(path)
        }
    }
    return prefix.concat(path)
}

export function stripEnumPrefix(path, prefix) {
    const normalizedPath = normalizeMemberPath(path)
    const normalizedPrefix = normalizeMemberPath(prefix)
    if (!normalizedPath || !normalizedPath.length) { return normalizedPath }
    if (!normalizedPrefix || !normalizedPrefix.length) { return normalizedPath }
    if (pathStartsWith(normalizedPath, normalizedPrefix)) {
        return normalizedPath.slice(normalizedPrefix.length)
    }
    for (let i = 1; i < normalizedPrefix.length; i++) {
        const suffix = normalizedPrefix.slice(i)
        if (pathStartsWith(normalizedPath, suffix)) {
            return normalizedPath.slice(suffix.length)
        }
    }
    return normalizedPath
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

// A parameter's own table is independent of same-named program bindings.
export function parameterChoices(spec, registry = enums) {
    if (!isPlainRecord(spec)) return undefined
    const choices = ownProp(spec, 'choices')
    const path = normalizeMemberPath(ownProp(spec, 'enum') || ownProp(spec, 'enumPath'))
    if (!path) return choices
    let table = isPlainRecord(registry) && Object.hasOwn(registry, path[0]) ? registry
        : Object.hasOwn(enums, path[0]) ? enums : stdEnums
    for (const segment of path) {
        if (!isPlainRecord(table) || !Object.hasOwn(table, segment)) return choices
        table = table[segment]
    }
    return table
}

export function choiceValue(table, name) {
    if (!isPlainRecord(table) || typeof name !== 'string' || !Object.hasOwn(table, name) || name.endsWith(':')) return undefined
    const entry = table[name]
    return entry?.type === 'Number' || entry?.type === 'Boolean' ? entry.value : entry ?? undefined
}

// Only shorten a member in the slot that gives it meaning. Older programs
// may use another standard enum (e.g. oscType.linear for oscKind.tri).
export function bareMemberName(node, spec) {
    if (!isPlainRecord(node) || ownProp(node, 'type') !== 'Member' || !Array.isArray(ownProp(node, 'path'))) return undefined
    const path = node.path
    const name = path.length > 0 && Object.hasOwn(path, path.length - 1) ? path[path.length - 1] : undefined
    const table = parameterChoices(spec)
    if (!isPlainRecord(table) || !isBareName(name)) return undefined
    const prefix = normalizeMemberPath(ownProp(spec, 'enum') || ownProp(spec, 'enumPath'))
    if (prefix && path.length === prefix.length + 1 && pathStartsWith(path, prefix) &&
        choiceValue(table, name) !== undefined) return name
    if (path.length !== 2 || !Object.hasOwn(path, 0) || !Object.hasOwn(stdEnums, path[0])) return undefined
    const value = choiceValue(stdEnums[path[0]], name)
    if (value === undefined) return undefined
    if (choiceValue(table, name) === value) return name
    return Object.keys(table).find(key => choiceValue(table, key) === value && isBareName(key))
}

// Identify typed slots before let substitution and when writing source.
// A pick has the type of its destination. Its seed and choices() arguments
// are independent expressions.
export function enumArguments(call, searchOrder, fallback) {
    const slots = new Map()
    if (!isPlainRecord(call)) return slots
    function add(value, spec) {
        if (!value || !spec || !(spec.choices || spec.enumPath || spec.enum)) return
        if (value.type === 'Random' && value.fn === 'pick') {
            if (slots.has(value)) return
            slots.set(value, spec)
            if (Array.isArray(value.args)) {
                for (let i = 0; i < value.args.length; i++) {
                    if (Object.hasOwn(value.args, i)) add(value.args[i], spec)
                }
            }
        } else if (value.type === 'Member' || value.type === 'Ident') {
            slots.set(value, spec)
        }
    }
    if (typeof call.type === 'string' && Object.hasOwn(descriptorEnumFields, call.type)) {
        for (const [key, name] of Object.entries(descriptorEnumFields[call.type])) add(call[key], { enum: name })
    } else if (call.type === 'Call' && typeof call.name === 'string') {
        const order = Array.isArray(call.namespace?.searchOrder)
            ? call.namespace.searchOrder
            : (Array.isArray(searchOrder) ? searchOrder : [])
        for (let i = 0; i < order.length; i++) {
            if (!Object.hasOwn(order, i)) continue
            const ns = order[i]
            if (typeof ns !== 'string' || !ns) continue
            const op = `${ns}.${call.name}`
            const opArgs = Object.hasOwn(ops, op) ? ops[op]?.args : undefined
            const fbArgs = isPlainRecord(fallback) && Object.hasOwn(fallback, op) ? fallback[op] : undefined
            const args = Array.isArray(opArgs) ? opArgs : (Array.isArray(fbArgs) ? fbArgs : null)
            if (!args) continue
            const aliases = getParamAliases(op)
            const filled = new Set()
            if (isPlainRecord(call.kwargs)) {
                for (const [key, value] of Object.entries(call.kwargs)) {
                    const name = Object.hasOwn(aliases, key) ? aliases[key] : key
                    filled.add(name)
                    add(value, args.find(arg => arg && arg.name === name))
                }
            }
            if (Array.isArray(call.args)) {
                let index = 0
                for (const spec of args) {
                    if (!spec || typeof spec !== 'object') continue
                    if (index >= call.args.length) break
                    if (filled.has(spec.name) && !call.positionalsByIndex) continue
                    const argVal = Object.hasOwn(call.args, index) ? call.args[index] : undefined
                    index++
                    add(argVal, spec)
                }
            }
            break
        }
    }
    return slots
}

export default {
    normalizeMemberPath,
    pathStartsWith,
    applyEnumPrefix,
    stripEnumPrefix,
}
