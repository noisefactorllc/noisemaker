/**
 * Base class for all Effects.
 * Represents the runtime embodiment of an Effect Definition.
 *
 * Can be instantiated directly with a config object for data-only effects:
 *   new Effect({ name: "Blur", namespace: "filter", globals: {...}, passes: [...] })
 *
 * Or subclassed for effects needing lifecycle methods:
 *   class Media extends Effect { onInit() {...} onUpdate() {...} }
 *
 * Tags:
 *   Effects can be tagged with curated labels for discovery and categorization.
 *   Valid tags are defined in tags.js. Namespace acts as an implicit tag.
 *   Example: tags: ["color", "distort"]
 *
 * Global (uniform) specification:
 *   Each entry in globals defines a parameter/uniform with:
 *   - type: "float" | "int" | "boolean" | "vec2" | "vec3" | "vec4"
 *   - default: Default value
 *   - uniform: Shader uniform name
 *   - min/max/step: Range constraints for numeric types
 *   - choices: Object mapping names to values for dropdown controls
 *   - ui: UI configuration object
 *     - label: Display label
 *     - control: "slider" | "checkbox" | "dropdown" | "color" | "button" | false
 *     - category: Category for grouping controls (defaults to "general")
 *     - hidden: true — Suppresses the control in the UI. Unlike control: false,
 *       the param retains its control type for use by automation and serialization.
 *       Prefer control: false for new effects. hidden: true exists to support
 *       legacy classicNoisedeck params that are driven by palette expansion.
 *     - resetOnChange: true — The param only takes effect when the effect's
 *       state is reseeded (a spawn layout, a seed), so a control that changes
 *       it should pulse the effect's resetState button.
 *
 * Example with categories:
 *   globals: {
 *     threshold: {
 *       type: "float", default: 0.5, uniform: "threshold",
 *       ui: { label: "Threshold", control: "slider", category: "effect" }
 *     },
 *     seed: {
 *       type: "int", default: 1, uniform: "seed",
 *       ui: { label: "Seed", control: "slider", category: "util" }
 *     }
 *   }
 */
function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readNonObjectProtoProp(obj, key) {
    if (!isPlainRecord(obj)) return undefined
    let current = obj
    while (current !== null) {
        const next = Object.getPrototypeOf(current)
        // Stop at any realm's root Object.prototype (only the receiver itself may have a null prototype).
        if (current !== obj && next === null) break
        if (Object.hasOwn(current, key)) return obj[key]
        current = next
    }
    return undefined
}

export class Effect {
    /**
     * @param {object} [config] - Optional configuration object
     * @param {string} [config.name] - Effect display name
     * @param {string} [config.namespace] - Effect namespace (synth, filter, mixer, etc.)
     * @param {string} [config.func] - DSL function name
     * @param {string[]} [config.tags] - Effect tags for categorization (from VALID_TAGS)
     * @param {object} [config.globals] - Effect parameters/uniforms
     * @param {Array} [config.passes] - Render passes
     * @param {object} [config.textures] - Internal texture allocations
     * @param {object} [config.textures3d] - Internal 3D texture allocations
     * @param {object} [config.shaders] - Inline shader sources by program name
     * @param {string} [config.externalTexture] - Texture id the host fills (media, text)
     * @param {string} [config.externalMesh] - Mesh id the host fills
     * @param {object} [config.builtinMeshes] - Built-in mesh paths by name
     * @param {string[]} [config.openCategories] - Categories to show expanded by default (e.g. ['general', 'julia'])
     * @param {string} [config.defaultProgram] - Optional default DSL program for the demo UI
     * @param {string} [config.loopLevel] - Loop seam guarantee ('noise' or 'exact')
     * @param {Function} [config.onInit] - Lifecycle hook: called once on init
     * @param {Function} [config.onUpdate] - Lifecycle hook: called every frame
     * @param {Function} [config.onDestroy] - Lifecycle hook: called on destroy
     */
    constructor(config = {}) {
        this.state = {}
        this.uniforms = {}

        const cfg = isPlainRecord(config) ? config : {}

        // Apply config properties
        const name = ownProp(cfg, 'name')
        const namespace = ownProp(cfg, 'namespace')
        const func = ownProp(cfg, 'func')
        const description = ownProp(cfg, 'description')
        const tags = ownProp(cfg, 'tags')
        const globals = ownProp(cfg, 'globals')
        const passes = ownProp(cfg, 'passes')
        const textures = ownProp(cfg, 'textures')
        const textures3d = ownProp(cfg, 'textures3d')
        const shaders = ownProp(cfg, 'shaders')
        const externalTexture = ownProp(cfg, 'externalTexture')
        const externalMesh = ownProp(cfg, 'externalMesh')
        const builtinMeshes = ownProp(cfg, 'builtinMeshes')
        const outputTex = ownProp(cfg, 'outputTex')
        const outputTex3d = ownProp(cfg, 'outputTex3d')
        const outputGeo = ownProp(cfg, 'outputGeo')
        const outputXyz = ownProp(cfg, 'outputXyz')
        const outputVel = ownProp(cfg, 'outputVel')
        const outputRgba = ownProp(cfg, 'outputRgba')
        const cooperatingGroups = ownProp(cfg, 'cooperatingGroups')
        const uniformLayout = ownProp(cfg, 'uniformLayout')
        const uniformLayouts = ownProp(cfg, 'uniformLayouts')
        const paramAliases = ownProp(cfg, 'paramAliases')
        const openCategories = ownProp(cfg, 'openCategories')
        const defaultProgram = ownProp(cfg, 'defaultProgram')
        const hidden = ownProp(cfg, 'hidden')
        const deprecatedBy = ownProp(cfg, 'deprecatedBy')
        const tiling = ownProp(cfg, 'tiling')
        const tilingReason = ownProp(cfg, 'tilingReason')
        const samplingRadius = ownProp(cfg, 'samplingRadius')
        const loopLevel = ownProp(cfg, 'loopLevel')
        const starter = ownProp(cfg, 'starter')

        if (name) this.name = name
        if (namespace) this.namespace = namespace
        if (func) this.func = func
        if (description) this.description = description
        if (tags) this.tags = tags
        if (globals) this.globals = globals
        if (passes) this.passes = passes
        if (textures) this.textures = textures
        if (textures3d) this.textures3d = textures3d
        if (shaders) this.shaders = shaders
        if (externalTexture) this.externalTexture = externalTexture
        if (externalMesh) this.externalMesh = externalMesh
        if (builtinMeshes) this.builtinMeshes = builtinMeshes
        // The textures an effect hands on to the next effect in its chain.
        if (outputTex) this.outputTex = outputTex
        if (outputTex3d) this.outputTex3d = outputTex3d
        if (outputGeo) this.outputGeo = outputGeo
        if (outputXyz) this.outputXyz = outputXyz
        if (outputVel) this.outputVel = outputVel
        if (outputRgba) this.outputRgba = outputRgba
        if (cooperatingGroups) this.cooperatingGroups = cooperatingGroups
        if (uniformLayout) this.uniformLayout = uniformLayout
        if (uniformLayouts) this.uniformLayouts = uniformLayouts
        if (paramAliases) this.paramAliases = paramAliases
        if (openCategories) this.openCategories = openCategories
        if (defaultProgram) this.defaultProgram = defaultProgram
        if (hidden) this.hidden = true
        if (deprecatedBy) this.deprecatedBy = deprecatedBy
        if (tiling !== undefined) this.tiling = tiling
        if (tilingReason !== undefined) this.tilingReason = tilingReason
        if (samplingRadius !== undefined) this.samplingRadius = samplingRadius
        if (loopLevel !== undefined) this.loopLevel = loopLevel
        // Whether the effect starts a chain, which the manifest reads when the
        // definition declares it. It is not enumerable, so the effect's own
        // keys, its schema and a clone of it are what they were before the
        // Effect kept it: the effects that declare it are the same effects.
        if (typeof starter === 'boolean') {
            Object.defineProperty(this, 'starter', { __proto__: null, value: starter, writable: true, configurable: true, enumerable: false })
        }

        // When copying an Effect, keep its callback and skip the base dispatcher.
        const hooks = ['onInit', 'onUpdate', 'onDestroy', 'asyncInit']
        for (let i = 0; i < hooks.length; i++) {
            const hook = hooks[i]
            const key = '_config' + hook[0].toUpperCase() + hook.slice(1)
            const method = readNonObjectProtoProp(cfg, hook)
            const callback = method === Effect.prototype[hook] ? ownProp(cfg, key) : method
            if (typeof callback === 'function' && callback !== Effect.prototype[hook]) this[key] = callback
        }
    }

    /**
     * Called once when the effect is initialized.
     */
    onInit() {
        const callback = ownProp(this, '_configOnInit')
        if (typeof callback === 'function') callback.call(this)
    }

    /**
     * Called every frame before rendering.
     * @param {object} context { time, delta, uniforms }
     * @returns {object} Uniforms to bind
     */
    onUpdate(context) {
        const callback = ownProp(this, '_configOnUpdate')
        if (typeof callback === 'function') return callback.call(this, context)
        return {}
    }

    /**
     * Called when the effect is destroyed.
     */
    onDestroy() {
        const callback = ownProp(this, '_configOnDestroy')
        if (typeof callback === 'function') callback.call(this)
    }

    /**
     * Called after pipeline texture allocation with a context for async CPU rendering.
     * Override to perform one-shot async rendering (e.g., worm tracing).
     * Called again when seed changes (reseed = regenerate).
     * @param {Object} context - { updateTexture, width, height, params, isCancelled }
     */
    asyncInit(context) {
        const callback = ownProp(this, '_configAsyncInit')
        if (typeof callback === 'function') return callback.call(this, context)
        return Promise.resolve()
    }
}

/**
 * Default category for uniforms without an explicit category.
 */
export const DEFAULT_CATEGORY = 'general'

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null, value: item, writable: true, enumerable: true, configurable: true
    })
}

function categoryFromUi(ui) {
    const category = ownProp(ui, 'category')
    return typeof category === 'string' && category ? category : DEFAULT_CATEGORY
}

/**
 * Get the category for a global/uniform specification.
 * @param {object} spec - The global specification
 * @returns {string} The category name (defaults to 'general')
 */
export function getUniformCategory(spec) {
    return categoryFromUi(ownProp(spec, 'ui'))
}

/**
 * Group globals by their category.
 * Returns an object mapping category names to arrays of [key, spec] pairs.
 * Categories are returned in order of first occurrence, with 'general' last.
 *
 * @param {object} globals - The globals object from an effect definition
 * @param {object} [options] - Options
 * @param {boolean} [options.includeHidden=false] - Include globals with ui.control === false or ui.hidden === true
 * @returns {Object.<string, Array<[string, object]>>} Categorized globals
 */
export function groupGlobalsByCategory(globals, options = {}) {
    const opts = isPlainRecord(options) ? options : {}
    const rawIncludeHidden = ownProp(opts, 'includeHidden')
    const includeHidden = rawIncludeHidden === undefined ? false : rawIncludeHidden
    const categories = Object.create(null)
    const categoryOrder = []

    if (!isPlainRecord(globals)) return {}

    const entries = Object.entries(globals)
    for (let i = 0; i < entries.length; i++) {
        const { 0: key, 1: spec } = entries[i]
        // Skip hidden controls unless requested
        const ui = ownProp(spec, 'ui')
        if (!includeHidden && (ownProp(ui, 'control') === false || ownProp(ui, 'hidden') === true)) continue

        const category = categoryFromUi(ui)

        if (!Object.hasOwn(categories, category)) {
            categories[category] = []
            // Track order, but defer 'general' to the end
            if (category !== DEFAULT_CATEGORY) {
                appendOwnArrayItem(categoryOrder, category)
            }
        }

        appendOwnArrayItem(categories[category], [key, spec])
    }

    // Return ordered object using own-property definition so '__proto__' is a data property
    const ordered = {}
    const addCategory = cat => {
        Object.defineProperty(ordered, cat, {
            __proto__: null,
            value: categories[cat],
            writable: true,
            enumerable: true,
            configurable: true
        })
    }

    if (Object.hasOwn(categories, DEFAULT_CATEGORY)) addCategory(DEFAULT_CATEGORY)
    for (let i = 0; i < categoryOrder.length; i++) addCategory(categoryOrder[i])
    return ordered
}

/**
 * Get all unique category names from globals.
 * @param {object} globals - The globals object from an effect definition
 * @returns {string[]} Array of category names in order of first occurrence
 */
export function getCategories(globals) {
    return Object.keys(groupGlobalsByCategory(globals))
}
