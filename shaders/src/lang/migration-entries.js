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
 * - `{ revision, kind: 'splitParam', fromOp, fromParam, toOp, toParam }`: an
 *   input of `fromOp` moved onto chained step `toOp` as `toParam`.
 * - `{ revision, kind: 'splitEffect', fromOp, toOp }`: a chained step `toOp`
 *   generated from `fromOp` without a moved parameter (preserves draw-key
 *   origin and occurrence counts across the split).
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
    Object.freeze({ revision: 3, kind: 'rule', name: 'discreteInts' }),
    Object.freeze({ revision: 4, kind: 'rule', name: 'inputTextures' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'filter.lighting', from: 'heightMap', to: 'heightTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'filter.parallax', from: 'heightMap', to: 'heightTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.alphaMask', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.applyMode', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.blendMode', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.cellSplit', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.centerMask', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.coalesce', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.composite', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.distortion', from: 'tex', to: 'displacementTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.focusBlur', from: 'tex', to: 'depthTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'source', to: 'baseTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer0_tex', to: 'layer0Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer1_tex', to: 'layer1Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer2_tex', to: 'layer2Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer3_tex', to: 'layer3Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer4_tex', to: 'layer4Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer5_tex', to: 'layer5Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer6_tex', to: 'layer6Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer7_tex', to: 'layer7Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.patternMix', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.shadow', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.shapeMask', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.split', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.thresholdMix', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.uvRemap', from: 'tex', to: 'uvTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'render.pointsBillboardRender', from: 'tex', to: 'spriteTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.cellularAutomata', from: 'tex', to: 'seedTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.mnca', from: 'tex', to: 'seedTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.navierStokes', from: 'tex', to: 'forceTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.reactionDiffusion', from: 'tex', to: 'seedTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone0_tex', to: 'zone0Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone1_tex', to: 'zone1Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone2_tex', to: 'zone2Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone3_tex', to: 'zone3Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone4_tex', to: 'zone4Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone5_tex', to: 'zone5Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone6_tex', to: 'zone6Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone7_tex', to: 'zone7Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.subdivide', from: 'tex', to: 'colorTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.cellularAutomata3d', from: 'source', to: 'seedVol' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.cellularAutomata3d', from: 'geoSource', to: 'seedGeo' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.heightmap3d', from: 'tex', to: 'colorTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.reactionDiffusion3d', from: 'source', to: 'seedVol' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.reactionDiffusion3d', from: 'geoSource', to: 'seedGeo' }),
    Object.freeze({ revision: 5, kind: 'rule', name: 'meshAndLitCamera' }),
    Object.freeze({ revision: 6, kind: 'rule', name: 'mergeClassicNoise' }),
    Object.freeze({ revision: 6, kind: 'mergeEffect', from: 'classicNoisedeck.noise', to: 'synth.noise' }),
    Object.freeze({ revision: 6, kind: 'mergeEffect', from: 'synth.noise', to: 'synth.noise' }),
    Object.freeze({ revision: 6, kind: 'renameParam', op: 'classicNoisedeck.noise', from: 'xScale', to: 'scaleX' }),
    Object.freeze({ revision: 6, kind: 'renameParam', op: 'classicNoisedeck.noise', from: 'yScale', to: 'scaleY' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'refractAmt', toOp: 'filter.refract', toParam: 'amount' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'kaleido', toOp: 'filter.kaleido', toParam: 'sides' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'metric', toOp: 'filter.kaleido', toParam: 'metric' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
    Object.freeze({ revision: 7, kind: 'rule', name: 'retireClassicEffects', pragmaFirst: true }),
    Object.freeze({ revision: 8, kind: 'rule', name: 'mergeClassicShapes' }),
    Object.freeze({ revision: 8, kind: 'mergeEffect', from: 'classicNoisedeck.shapes', to: 'synth.shape' }),
    Object.freeze({ revision: 8, kind: 'mergeEffect', from: 'synth.shape', to: 'synth.shape' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
    Object.freeze({ revision: 9, kind: 'rule', name: 'mergeClassicCellNoise' }),
    Object.freeze({ revision: 9, kind: 'mergeEffect', from: 'classicNoisedeck.cellNoise', to: 'synth.cell' }),
    Object.freeze({ revision: 9, kind: 'mergeEffect', from: 'synth.cell', to: 'synth.cell' }),
    Object.freeze({ revision: 9, kind: 'renameParam', op: 'classicNoisedeck.cellNoise', from: 'smooth', to: 'cellSmooth' }),
    Object.freeze({ revision: 9, kind: 'splitEffect', fromOp: 'classicNoisedeck.cellNoise', toOp: 'filter.invert' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
    Object.freeze({ revision: 10, kind: 'rule', name: 'bareEnumMembers' }),
    Object.freeze({ revision: 11, kind: 'rule', name: 'moveEffects' }),
    Object.freeze({ revision: 11, kind: 'renameEffect', from: 'tiles.hexagonalCrystals', to: 'tiles.facetedHexagons' }),
    Object.freeze({ revision: 11, kind: 'renameEffect', from: 'tiles.sphereStrings', to: 'tiles.staggeredSpheres' })
])

/** The current migration revision: the highest revision among the entries. */
export const MIGRATION_REVISION = revisionOf(MIGRATION_ENTRIES)

function entryList(entries) {
    return Array.isArray(entries) ? entries : []
}

/**
 * The highest revision among a set of entries, or 0 for none.
 * @param {object[]} entries
 * @returns {number}
 */
export function revisionOf(entries) {
    return entryList(entries).reduce((max, e) => (
        e && typeof e === 'object' && typeof e.revision === 'number' && Number.isFinite(e.revision)
            ? Math.max(max, e.revision)
            : max
    ), 0)
}

const renamesEffect = e => Boolean(e && typeof e === 'object' && (e.kind === 'renameEffect' || e.kind === 'mergeEffect'))

// The one entry that leads to `name`, or null. Where two entries lead to one
// name, as two effects merged into one, the name is its own first name.
function only(entries, test) {
    const found = entryList(entries).filter(e => e && typeof e === 'object' && test(e))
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

/**
 * Whether `originOp` reaches `op` via `renameEffect` or `mergeEffect` entries.
 * @param {string} originOp
 * @param {string} op
 * @param {object[]} [entries]
 * @returns {boolean}
 */
export function isMergeOrRenameOrigin(originOp, op, entries = MIGRATION_ENTRIES) {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    const list = entryList(entries)
    const visited = new Set([originOp])
    const queue = [originOp]
    while (queue.length > 0) {
        const current = queue.shift()
        for (const entry of list) {
            if (!renamesEffect(entry) || entry.from !== current) continue
            if (entry.to === op) return true
            if (!visited.has(entry.to)) {
                visited.add(entry.to)
                queue.push(entry.to)
            }
        }
    }
    return false
}

const matchesSplitTarget = (entry, originOp, op, entries) =>
    Boolean(entry && typeof entry === 'object' &&
        (entry.kind === 'splitParam' || entry.kind === 'splitEffect') &&
        (entry.fromOp === originOp || isMergeOrRenameOrigin(originOp, entry.fromOp, entries)) &&
        (entry.toOp === op || isMergeOrRenameOrigin(entry.toOp, op, entries)))

/**
 * Whether `op` is a recorded split-step target generated from `originOp`.
 * @param {string} originOp
 * @param {string} op
 * @param {object[]} [entries]
 * @returns {boolean}
 */
export function isValidSplitOrigin(originOp, op, entries = MIGRATION_ENTRIES) {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    const list = entryList(entries)
    return list.some(entry => matchesSplitTarget(entry, originOp, op, list))
}

/**
 * Whether `originOp` is a recorded migration predecessor of `op` via
 * `renameEffect`, `mergeEffect`, `splitParam`, or `splitEffect` entries.
 * @param {string} originOp - Candidate original fully qualified op name
 * @param {string} op - Target fully qualified op name
 * @param {object[]} [entries]
 * @returns {boolean}
 */
export function isValidDrawOrigin(originOp, op, entries = MIGRATION_ENTRIES) {
    return isMergeOrRenameOrigin(originOp, op, entries) || isValidSplitOrigin(originOp, op, entries)
}

/**
 * The original parameter name on `originOp` for a parameter moved onto split
 * target `op`. Falls back to `drawKeyParamName(originOp, param, entries)`.
 * @param {string} originOp
 * @param {string} op
 * @param {string} param
 * @param {object[]} [entries]
 * @returns {string}
 */
export function drawKeySplitParamName(originOp, op, param, entries = MIGRATION_ENTRIES) {
    const list = entryList(entries)
    const entry = list.find(e => e && typeof e === 'object' && e.kind === 'splitParam' && matchesSplitTarget(e, originOp, op, list) && e.toParam === param)
    return entry ? drawKeyParamName(originOp, entry.fromParam, list) : drawKeyParamName(originOp, param, list)
}
