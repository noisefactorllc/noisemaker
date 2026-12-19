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

        const cfg = config && typeof config === 'object' && !Array.isArray(config) ? config : {}

        // Apply config properties
        if (cfg.name) this.name = cfg.name
        if (cfg.namespace) this.namespace = cfg.namespace
        if (cfg.func) this.func = cfg.func
        if (cfg.description) this.description = cfg.description
        if (cfg.tags) this.tags = cfg.tags
        if (cfg.globals) this.globals = cfg.globals
        if (cfg.passes) this.passes = cfg.passes
        if (cfg.textures) this.textures = cfg.textures
        if (cfg.textures3d) this.textures3d = cfg.textures3d
        if (cfg.shaders) this.shaders = cfg.shaders
        if (cfg.externalTexture) this.externalTexture = cfg.externalTexture
        if (cfg.externalMesh) this.externalMesh = cfg.externalMesh
        if (cfg.builtinMeshes) this.builtinMeshes = cfg.builtinMeshes
        // The textures an effect hands on to the next effect in its chain.
        if (cfg.outputTex) this.outputTex = cfg.outputTex
        if (cfg.outputTex3d) this.outputTex3d = cfg.outputTex3d
        if (cfg.outputGeo) this.outputGeo = cfg.outputGeo
        if (cfg.outputXyz) this.outputXyz = cfg.outputXyz
        if (cfg.outputVel) this.outputVel = cfg.outputVel
        if (cfg.outputRgba) this.outputRgba = cfg.outputRgba
        if (cfg.cooperatingGroups) this.cooperatingGroups = cfg.cooperatingGroups
        if (cfg.uniformLayout) this.uniformLayout = cfg.uniformLayout
        if (cfg.uniformLayouts) this.uniformLayouts = cfg.uniformLayouts
        if (cfg.paramAliases) this.paramAliases = cfg.paramAliases
        if (cfg.openCategories) this.openCategories = cfg.openCategories
        if (cfg.defaultProgram) this.defaultProgram = cfg.defaultProgram
        if (cfg.hidden) this.hidden = true
        if (cfg.deprecatedBy) this.deprecatedBy = cfg.deprecatedBy
        if (cfg.tiling !== undefined) this.tiling = cfg.tiling
        if (cfg.tilingReason !== undefined) this.tilingReason = cfg.tilingReason
        if (cfg.samplingRadius !== undefined) this.samplingRadius = cfg.samplingRadius
        if (cfg.loopLevel !== undefined) this.loopLevel = cfg.loopLevel
        // Whether the effect starts a chain, which the manifest reads when the
        // definition declares it. It is not enumerable, so the effect's own
        // keys, its schema and a clone of it are what they were before the
        // Effect kept it: the effects that declare it are the same effects.
        if (typeof cfg.starter === 'boolean') {
            Object.defineProperty(this, 'starter', { value: cfg.starter, writable: true, configurable: true, enumerable: false })
        }

        // Allow lifecycle hooks via config
        if (typeof cfg.onInit === 'function') this._configOnInit = cfg.onInit
        if (typeof cfg.onUpdate === 'function') this._configOnUpdate = cfg.onUpdate
        if (typeof cfg.onDestroy === 'function') this._configOnDestroy = cfg.onDestroy
        if (typeof cfg.asyncInit === 'function') this._configAsyncInit = cfg.asyncInit
    }

    /**
     * Called once when the effect is initialized.
     */
    onInit() {
        if (typeof this._configOnInit === 'function') this._configOnInit.call(this)
    }

    /**
     * Called every frame before rendering.
     * @param {object} context { time, delta, uniforms }
     * @returns {object} Uniforms to bind
     */
    onUpdate(context) {
        if (typeof this._configOnUpdate === 'function') return this._configOnUpdate.call(this, context)
        return {}
    }

    /**
     * Called when the effect is destroyed.
     */
    onDestroy() {
        if (typeof this._configOnDestroy === 'function') this._configOnDestroy.call(this)
    }

    /**
     * Called after pipeline texture allocation with a context for async CPU rendering.
     * Override to perform one-shot async rendering (e.g., worm tracing).
     * Called again when seed changes (reseed = regenerate).
     * @param {Object} context - { updateTexture, width, height, params, isCancelled }
     */
    asyncInit(context) {
        if (typeof this._configAsyncInit === 'function') return this._configAsyncInit.call(this, context)
        return Promise.resolve()
    }
}

/**
 * Default category for uniforms without an explicit category.
 */
export const DEFAULT_CATEGORY = 'general'

/**
 * Get the category for a global/uniform specification.
 * @param {object} spec - The global specification
 * @returns {string} The category name (defaults to 'general')
 */
export function getUniformCategory(spec) {
    const category = spec?.ui?.category
    return typeof category === 'string' && category ? category : DEFAULT_CATEGORY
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
    const opts = options && typeof options === 'object' ? options : {}
    const rawIncludeHidden = Object.hasOwn(opts, 'includeHidden') ? opts.includeHidden : undefined
    const includeHidden = rawIncludeHidden === undefined ? false : rawIncludeHidden
    const categories = Object.create(null)
    const categoryOrder = []

    if (!globals || typeof globals !== 'object' || Array.isArray(globals)) return {}

    for (const [key, spec] of Object.entries(globals)) {
        // Skip hidden controls unless requested
        if (!includeHidden && (spec?.ui?.control === false || spec?.ui?.hidden === true)) continue

        const category = getUniformCategory(spec)

        if (!Object.hasOwn(categories, category)) {
            categories[category] = []
            // Track order, but defer 'general' to the end
            if (category !== DEFAULT_CATEGORY) {
                categoryOrder.push(category)
            }
        }

        categories[category].push([key, spec])
    }

    // Add 'general' at the beginning if it exists
    if (Object.hasOwn(categories, DEFAULT_CATEGORY)) {
        categoryOrder.unshift(DEFAULT_CATEGORY)
    }

    // Return ordered object using own-property definition so '__proto__' is a data property
    const ordered = {}
    for (const cat of categoryOrder) {
        Object.defineProperty(ordered, cat, {
            value: categories[cat],
            writable: true,
            enumerable: true,
            configurable: true
        })
    }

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
