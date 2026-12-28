/**
 * Effect tags and namespace descriptions.
 *
 * Tags are curated labels that help users discover and categorize effects.
 * An effect may have multiple tags. Namespace descriptions provide context
 * for effect groupings.
 */

import { RESERVED_KEYWORDS, lex } from '../lang/lexer.js'

/**
 * Tag definitions.
 * Each tag has a unique key and a description.
 */
export const TAG_DEFINITIONS = Object.freeze({
    color: {
        id: 'color',
        description: 'Color manipulation'
    },
    distort: {
        id: 'distort',
        description: 'Input distortion'
    },
    edges: {
        id: 'edges',
        description: 'Accentuate or isolate texture edges'
    },
    geometric: {
        id: 'geometric',
        description: 'Shapes'
    },
    lens: {
        id: 'lens',
        description: 'Emulated camera lens effects'
    },
    noise: {
        id: 'noise',
        description: 'Very noisy'
    },
    transform: {
        id: 'transform',
        description: 'Moves stuff around'
    },
    util: {
        id: 'util',
        description: 'Utility function'
    },
    sim: {
        id: 'sim',
        description: 'Simulations with temporal state'
    },
    '3d': {
        id: '3d',
        description: '3D volumetric effects'
    },
    audio: {
        id: 'audio',
        description: 'Audio-reactive effects'
    },
    agents: {
        id: 'agents',
        description: 'Particle and agent-based systems'
    },
    antialiasing: {
        id: 'antialiasing',
        description: 'Edge smoothing and antialiasing'
    },
    artist: {
        id: 'artist',
        description: 'Artistic media emulation'
    },
    blend: {
        id: 'blend',
        description: 'Compositing and blend modes'
    },
    blur: {
        id: 'blur',
        description: 'Blur and softening'
    },
    fractal: {
        id: 'fractal',
        description: 'Fractal patterns'
    },
    geometry: {
        id: 'geometry',
        description: '3D mesh geometry'
    },
    glitch: {
        id: 'glitch',
        description: 'Glitch and corruption effects'
    },
    image: {
        id: 'image',
        description: 'Image-input effects'
    },
    mesh: {
        id: 'mesh',
        description: '3D mesh rendering'
    },
    midi: {
        id: 'midi',
        description: 'MIDI-reactive effects'
    },
    palette: {
        id: 'palette',
        description: 'Color palette mapping'
    },
    pattern: {
        id: 'pattern',
        description: 'Repeating or structured patterns'
    },
    pixel: {
        id: 'pixel',
        description: 'Pixelation and pixel-level effects'
    },
    text: {
        id: 'text',
        description: 'Text rendering'
    },
    tiling: {
        id: 'tiling',
        description: 'Seamless tiling'
    },
    video: {
        id: 'video',
        description: 'Video-input effects'
    }
})

/**
 * Valid tag IDs for validation.
 */
export const VALID_TAGS = Object.freeze(Object.keys(TAG_DEFINITIONS))

/**
 * Namespace descriptions.
 * Namespace acts as an implicit tag - effects receive it automatically.
 *
 * Internal state is a private Map. Public reads go through the
 * NAMESPACE_DESCRIPTIONS Proxy and the live VALID_NAMESPACES array.
 * registerNamespace() / unregisterNamespace() mutate the map and array.
 */
const _builtinDescriptors = [
    { id: 'io',               description: 'Pipeline I/O functions (built-in, no search required)' },
    { id: 'classicNoisedeck', description: 'Complex shaders ported from the original noisedeck.app pipeline' },
    { id: 'synth',            description: 'Generator effects' },
    { id: 'mixer',            description: 'Blend two sources from A to B' },
    { id: 'filter',           description: 'Apply special effects to 2D input' },
    { id: 'render',           description: 'Rendering utilities and feedback loops' },
    { id: 'points',           description: 'Particle and agent-based simulations' },
    { id: 'synth3d',          description: '3D volumetric generators' },
    { id: 'filter3d',         description: '3D volumetric processors' },
    { id: 'vj',               description: 'Audio-reactive generators and filters' },
    { id: 'tiles',            description: 'Tiling patterns and repeating forms' },
    { id: 'nano',             description: 'Microscopic surfaces, structures and materials' },
    { id: 'materials',        description: 'Textures, materials and surfaces' },
    { id: 'flows',            description: 'Particle flows and fluid simulations' },
    { id: 'clouds',           description: 'Clouds and atmospheres' },
    { id: 'fractals',         description: 'Fractal places' },
    { id: 'abstract',         description: 'Abstract backgrounds' },
    { id: 'retro',            description: 'Retro CGI vistas' },
    { id: 'scenery',          description: 'Scenic landscapes and places' },
    { id: 'user',             description: 'User-defined effects' }
]

const _namespaces = new Map(
    _builtinDescriptors.map(d => [d.id, Object.freeze({ id: d.id, description: d.description })])
)

const _builtinIds = new Set(_namespaces.keys())

/**
 * Names that are reserved but aren't lexer keywords or IO_FUNCTIONS.
 * Registering a namespace with one of these would shadow the function or
 * literal in bare-name resolution.
 *   from        — namespace-override directive (handled in parser; would shadow)
 *   osc         — external-input function (oscillator)
 *   midi        — external-input function (MIDI controller value)
 *   audio       — external-input function (audio FFT/level)
 *   null        — literal handled by validator's bare-name diagnostic
 *   undefined   — literal handled by validator's bare-name diagnostic
 */
const _RESERVED_FUNCTION_NAMES = ['from', 'osc', 'midi', 'audio', 'null', 'undefined']

const _ID_PATTERN = /^[a-z][a-zA-Z0-9]*$/

/**
 * True when the lexer reads `id` as one identifier token. The lexer reads a
 * bare surface reference (o0-o7, s1, vol0, geo2, xyz3, vel4, rgba5, mesh6, ...)
 * as a reference token, and `search` cannot name it.
 */
function _lexesAsIdentifier(id) {
    let tokens
    try {
        tokens = lex(id)
    } catch {
        return false
    }
    return tokens.length === 2 && tokens[0].type === 'IDENT' && tokens[0].lexeme === id
}

/**
 * Read-only object view of all registered namespaces.
 * Unknown reads fall through for primitive coercion. The target must stay
 * empty and extensible so the live namespace keys can be enumerated.
 */
export const NAMESPACE_DESCRIPTIONS = new Proxy({}, {
    get(target, key, receiver) {
        if (typeof key === 'string' && _namespaces.has(key)) {
            return _namespaces.get(key)
        }
        return Reflect.get(target, key, receiver)
    },
    has(target, key) {
        if (typeof key === 'string' && _namespaces.has(key)) return true
        return Reflect.has(target, key)
    },
    ownKeys() {
        return [..._namespaces.keys()]
    },
    getOwnPropertyDescriptor(_, key) {
        if (typeof key === 'string' && _namespaces.has(key)) {
            return { enumerable: true, configurable: true, value: _namespaces.get(key) }
        }
        return undefined
    },
    defineProperty() { return false },
    setPrototypeOf() { return false },
    preventExtensions() { return false },
    set(_, key) {
        throw new TypeError(`Cannot mutate NAMESPACE_DESCRIPTIONS directly; use registerNamespace() to add namespace '${String(key)}'`)
    },
    deleteProperty(_, key) {
        if (typeof key === 'string' && _namespaces.has(key)) {
            throw new TypeError(`Cannot delete from NAMESPACE_DESCRIPTIONS directly; use unregisterNamespace() to remove namespace '${key}'`)
        }
        return true
    }
})

/**
 * Built-in namespace that is always implicitly available.
 * Functions in this namespace do not require a search directive.
 */
export const BUILTIN_NAMESPACE = 'io'

/**
 * Functions that belong to the built-in io namespace.
 * These are pipeline-level I/O operations, not effects per se.
 */
export const IO_FUNCTIONS = Object.freeze([
    'read',      // Read from 2D surface
    'write',     // Write to 2D surface
    'read3d',    // Read from 3D volume/geometry
    'write3d',   // Write to 3D volume/geometry
    'render',    // Set render output (special directive)
    'render3d'   // Render 3D volume to 2D
])

/**
 * Live array of valid namespace IDs. Mutated in place by
 * registerNamespace() / unregisterNamespace().
 */
export const VALID_NAMESPACES = [..._namespaces.keys()]

/**
 * Check if a tag ID is valid.
 * @param {string} tagId - Tag ID to validate
 * @returns {boolean} True if valid
 */
export function isValidTag(tagId) {
    return VALID_TAGS.includes(tagId)
}

/**
 * Check if a namespace ID is valid.
 * @param {string} namespaceId - Namespace ID to validate
 * @returns {boolean} True if valid
 */
export function isValidNamespace(namespaceId) {
    return _namespaces.has(namespaceId)
}

/**
 * Get tag definition by ID.
 * @param {string} tagId - Tag ID
 * @returns {object|null} Tag definition or null if not found
 */
export function getTagDefinition(tagId) {
    return typeof tagId === 'string' && Object.hasOwn(TAG_DEFINITIONS, tagId) ? TAG_DEFINITIONS[tagId] : null
}

/**
 * Get namespace description by ID.
 * @param {string} namespaceId - Namespace ID
 * @returns {object|null} Namespace description or null if not found
 */
export function getNamespaceDescription(namespaceId) {
    return _namespaces.get(namespaceId) ?? null
}

const _RESERVED_OBJECT_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype'])

/**
 * Register a new effect namespace. Once registered the id is accepted by
 * the DSL parser's `search` directive and by `isValidNamespace`.
 *
 * Validation rules: the id must match /^[a-z][a-zA-Z0-9]*$/, must lex as
 * one identifier (not a surface reference such as o1 or vol0), must not be
 * a DSL reserved keyword or function name, and must not collide with a
 * built-in namespace. Re-registering with the same description is an
 * idempotent no-op; with a different description, throws. Built-ins
 * cannot be re-registered.
 *
 * @param {string} id - Namespace identifier.
 * @param {{description: string}} descriptor - Descriptor with non-empty description.
 * @returns {{id: string, description: string}} The registered descriptor (frozen).
 * @throws {Error} on invalid id, reserved word, built-in collision, or
 *   re-registration with a different description.
 */
export function registerNamespace(id, descriptor) {
    if (typeof id !== 'string' || id.length === 0) {
        throw new Error(`Invalid namespace id: must be a non-empty string`)
    }
    if (!_ID_PATTERN.test(id)) {
        throw new Error(`Invalid namespace id '${id}': must match ${_ID_PATTERN}`)
    }
    if (Object.prototype.hasOwnProperty.call(RESERVED_KEYWORDS, id)) {
        throw new Error(`Cannot register namespace '${id}': reserved DSL keyword`)
    }
    if (!_lexesAsIdentifier(id)) {
        throw new Error(`Cannot register namespace '${id}': the DSL reads it as a surface reference`)
    }
    if (IO_FUNCTIONS.includes(id)) {
        throw new Error(`Cannot register namespace '${id}': reserved IO function name`)
    }
    if (_RESERVED_FUNCTION_NAMES.includes(id)) {
        throw new Error(`Cannot register namespace '${id}': reserved function name`)
    }
    if (_RESERVED_OBJECT_KEYS.has(id)) {
        throw new Error(`Cannot register namespace '${id}': reserved Object.prototype key`)
    }
    if (_builtinIds.has(id)) {
        throw new Error(`Cannot register namespace '${id}': built-in namespace`)
    }
    if (descriptor === null || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
        throw new Error(`Invalid descriptor for namespace '${id}': must be an object`)
    }
    if (!Object.hasOwn(descriptor, 'description') || typeof descriptor.description !== 'string' || descriptor.description.length === 0) {
        throw new Error(`Invalid descriptor for namespace '${id}': 'description' must be a non-empty string`)
    }
    const existing = _namespaces.get(id)
    if (existing) {
        if (existing.description !== descriptor.description) {
            throw new Error(`Cannot re-register namespace '${id}' with a different description`)
        }
        return existing
    }
    const frozen = Object.freeze({ id, description: descriptor.description })
    _namespaces.set(id, frozen)
    VALID_NAMESPACES.push(id)
    return frozen
}

/**
 * Remove a previously-registered namespace. Built-ins cannot be unregistered.
 * Effects already registered under the namespace remain in the registry but
 * become unreachable via `search`. Primarily for test isolation.
 *
 * @param {string} id - Namespace identifier.
 * @returns {boolean} true if removed, false if not registered.
 * @throws {Error} on built-in id.
 */
export function unregisterNamespace(id) {
    if (_builtinIds.has(id)) {
        throw new Error(`Cannot unregister namespace '${id}': built-in namespace`)
    }
    if (!_namespaces.has(id)) return false
    _namespaces.delete(id)
    const i = VALID_NAMESPACES.indexOf(id)
    if (i >= 0) VALID_NAMESPACES.splice(i, 1)
    return true
}

/**
 * Validate an array of tags.
 * @param {string[]} tags - Array of tag IDs to validate
 * @returns {{ valid: boolean, invalidTags: string[] }} Validation result
 */
export function validateTags(tags) {
    if (!Array.isArray(tags)) {
        return { valid: false, invalidTags: [] }
    }
    const invalidTags = []
    for (let i = 0; i < tags.length; i++) {
        if (!Object.hasOwn(tags, i)) continue
        if (!isValidTag(tags[i])) invalidTags.push(tags[i])
    }
    return {
        valid: invalidTags.length === 0,
        invalidTags
    }
}

/**
 * Check if a function name is a built-in IO function.
 * @param {string} funcName - Function name to check
 * @returns {boolean} True if the function is a built-in IO function
 */
export function isIOFunction(funcName) {
    return IO_FUNCTIONS.includes(funcName)
}
