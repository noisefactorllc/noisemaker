/**
 * The forward migration's entries, and the names that draws are keyed by.
 *
 * An entry is one of:
 *
 * - `{ revision, kind: 'rule', name }`: a rule that rewrites a program, named
 *   for its function in migration.js.
 * - `{ revision, kind: 'renameEffect', from, to }`: an effect renamed. `from`
 *   and `to` are fully qualified op names.
 * - `{ revision, kind: 'mergeEffect', from, to }`: an effect merged into
 *   another. `from` is the old op, `to` the op that replaces it.
 * - `{ revision, kind: 'renameParam', op, from, to }`: an input of `op`
 *   renamed. `op` is the input's op when the entry was added.
 *
 * An entry that renames or merges keeps the old name, and an element's draws
 * are keyed by the first name in its chain of names, so a renamed effect or
 * input draws the values it drew before.
 *
 * Revisions start at 1. Each set of new entries takes the next revision.
 */

/** The entries, in revision order. */
export const MIGRATION_ENTRIES = Object.freeze([
    Object.freeze({ revision: 1, kind: 'rule', name: 'camera' }),
    Object.freeze({ revision: 2, kind: 'rule', name: 'moveEffects' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.cellRefract', to: 'filter.cellRefract' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.coalesce', to: 'mixer.coalesce' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.composite', to: 'mixer.composite' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.kaleido', to: 'filter.kaleido' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.refract', to: 'filter.refract' }),
    Object.freeze({ revision: 3, kind: 'rule', name: 'discreteInts' })
])

/** The current migration revision: the highest revision among the entries. */
export const MIGRATION_REVISION = revisionOf(MIGRATION_ENTRIES)

/**
 * The highest revision among a set of entries, or 0 for none.
 * @param {object[]} entries
 * @returns {number}
 */
export function revisionOf(entries) {
    return entries.reduce((max, e) => Math.max(max, e.revision), 0)
}

const renamesEffect = e => e.kind === 'renameEffect' || e.kind === 'mergeEffect'

// The one entry that leads to `name`, or null. Where two entries lead to one
// name, as two effects merged into one, the name is its own first name.
function only(entries, test) {
    const found = entries.filter(test)
    return found.length === 1 ? found[0] : null
}

/**
 * The first name of an op through the rename and merge entries: the name its
 * elements draw under.
 * @param {string} op - A fully qualified op name
 * @param {object[]} [entries]
 * @returns {string}
 */
export function drawKeyEffectName(op, entries = MIGRATION_ENTRIES) {
    return opChain(op, entries).at(-1)
}

/**
 * The first name of an input through the rename entries of its op's chain:
 * the name its draws are keyed by.
 * @param {string} op - The input's fully qualified op name
 * @param {string} param - The input's name
 * @param {object[]} [entries]
 * @returns {string}
 */
export function drawKeyParamName(op, param, entries = MIGRATION_ENTRIES) {
    const ops = new Set(opChain(op, entries))
    let name = param
    const seen = new Set([name])
    for (;;) {
        const entry = only(entries, e => e.kind === 'renameParam' && ops.has(e.op) && e.to === name)
        if (!entry || seen.has(entry.from)) return name
        name = entry.from
        seen.add(name)
    }
}

// An op and the names before it, newest first.
function opChain(op, entries) {
    const chain = [op]
    for (;;) {
        const name = chain.at(-1)
        const entry = only(entries, e => renamesEffect(e) && e.to === name)
        if (!entry || chain.includes(entry.from)) return chain
        chain.push(entry.from)
    }
}
