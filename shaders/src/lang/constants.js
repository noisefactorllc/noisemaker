const STARTER_BLOCK_CATEGORIES = Object.freeze(['Synths', 'Generators', 'Surfaces'])
const STARTER_BLOCK_CATEGORY_LOOKUP = new Set()
for (let i = 0; i < STARTER_BLOCK_CATEGORIES.length; i++) {
    STARTER_BLOCK_CATEGORY_LOOKUP.add(STARTER_BLOCK_CATEGORIES[i])
}

const DEFAULT_BLOCK_CATEGORY_TYPE = 'post'
const BLOCK_CATEGORY_TYPES = Object.freeze({
    Synths: 'synth',
    Generators: 'synth',
    Surfaces: 'synth',
    Mixers: 'mixer',
    Post: 'post',
    Geometry: 'post',
    'Color & FX': 'post',
    Modulation: 'post',
    Control: 'post',
    Utilities: 'post',
    Variables: 'post'
})

export function isStarterBlockCategory(category) {
    if (typeof category !== 'string' || !category) { return false }
    return STARTER_BLOCK_CATEGORY_LOOKUP.has(category)
}

export function getBlockCategoryType(category) {
    if (typeof category !== 'string' || !category) { return DEFAULT_BLOCK_CATEGORY_TYPE }
    return Object.hasOwn(BLOCK_CATEGORY_TYPES, category)
        ? BLOCK_CATEGORY_TYPES[category]
        : DEFAULT_BLOCK_CATEGORY_TYPE
}

export { STARTER_BLOCK_CATEGORIES, BLOCK_CATEGORY_TYPES, DEFAULT_BLOCK_CATEGORY_TYPE }
