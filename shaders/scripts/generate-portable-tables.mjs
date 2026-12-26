#!/usr/bin/env node
/**
 * Generate the pass property and resource form tables of the Portable format
 * specification (docs/shaders/effects.rst, Section 8) from the shared grammar.
 *
 * The accepted values come from the generated JSON Schema, so the tables say
 * what the validator accepts. Each entry's meaning and backend support are
 * written below, and the run fails when the grammar lists an entry that has
 * none, so a new pass property or resource form cannot ship undocumented.
 *
 *   node shaders/scripts/generate-portable-tables.mjs          writes the file
 *   node shaders/scripts/generate-portable-tables.mjs --check  writes nothing, and
 *                                                              fails when the file differs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as grammar from '../src/portable/grammar.js'
import { buildPortableSchema } from './generate-portable-schema.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const TABLES_PATH = path.join(repoRoot, 'docs', 'shaders', 'portable-grammar.inc')

const BOTH = 'WebGL2, WebGPU'

// [backends, meaning] for each pass property.
const PASS = {
    name: [BOTH, 'Legacy only: the pass name. In version 2 the key of the pass is its name, a DSL identifier.'],
    program: [BOTH, 'Required. The program the pass runs: ``glsl/<program>.glsl``, or ``glsl/<program>.vert`` with ``glsl/<program>.frag``, and ``wgsl/<program>.wgsl`` (Section 8.1).'],
    type: [BOTH, 'Labels the pass. WebGPU chooses compute or render from the ``@compute`` or ``@fragment`` entry in the WGSL source.'],
    entryPoint: ['WebGPU', 'The compute entry point. An entry point found in the source takes precedence. WebGL2 and WebGPU render passes ignore it.'],
    drawMode: [BOTH, 'Draws ``points``, ``billboards`` (one quad for each instance) or ``triangles`` (with a depth test, back-face culling and depth cleared for each pass). Without it the pass draws one full-screen triangle.'],
    drawBuffers: [BOTH, 'More than one selects the multiple render target path. The attachments follow the order of the ``outputs`` keys.'],
    count: [BOTH, 'The vertex or instance count. ``auto`` and ``screen`` use the size of the output texture. ``input`` uses the size of ``xyzTex`` or ``inputTex`` for points, ``xyzTex`` for billboards, and ``meshPositions`` or ``inputTex`` for triangles.'],
    countUniform: [BOTH, 'Triangles only: a declared global whose value, when above 0, sets the count.'],
    repeat: [BOTH, 'Runs the pass this many times in each frame: an integer, or a uniform name that resolves to one.'],
    blend: [BOTH, '``true`` blends additively (one, one). ``[src, dst]`` names the two blend factors.'],
    workgroups: ['WebGPU', 'The compute dispatch size in workgroups, for each dimension. A legacy definition may also give a uniform name, which has no effect; version 2 refuses one.'],
    storageBuffers: ['none', 'Legacy only. It has no effect: the WebGPU backend allocates storage buffers from the shader bindings. Version 2 refuses it.'],
    storageTextures: [BOTH, 'Storage binding name to the texture a compute pass writes: ``outputTex``, a texture the effect declares or a ``global_`` surface. WebGL2 runs the pass\'s GLSL program as a fragment pass that writes the same texture (Limitations below).'],
    viewport: [BOTH, 'The pass region: ``x``, ``y``, ``w`` and ``h`` in pixels, or ``width`` and ``height`` in the size grammar. Honored on both texture and screen outputs; omitted ``x`` and ``y`` resolve to ``0`` and ``y: 0`` addresses the bottom row of the presented image.'],
    conditions: [BOTH, '``runIf`` and ``skipIf``: lists of ``{ "uniform", "equals" }``. Each compares a declared global with its value by strict equality, each frame.'],
    defines: [BOTH, 'Preprocessor definitions. The pass runs its own build of its program with them.'],
    uniforms: [BOTH, 'Shader uniform to a global name, or to a numeric literal.'],
    inputs: [BOTH, `Sampler name to texture: a pipeline input (${grammar.PIPELINE_INPUTS.filter(name => !grammar.INERT_PIPELINE_INPUTS.includes(name)).map(name => `\`\`${name}\`\``).join(', ')}), \`\`o0\`\` to \`\`o7\`\`, a \`\`global_\`\` surface, a declared texture, a global, or the \`\`externalTexture\`\` name. Version 2 refuses ${grammar.INERT_PIPELINE_INPUTS.map(name => `\`\`${name}\`\``).join(', ')}, which nothing writes.`],
    outputs: [BOTH, `Fragment output to texture: a pipeline output (${grammar.PIPELINE_OUTPUTS.map(name => `\`\`${name}\`\``).join(', ')}), a \`\`${grammar.FEEDBACK_PREFIX}\`\` texture, a \`\`global_\`\` surface, or a declared texture. Writing to a chain input writes the value back to it.`],
    clear: [BOTH, 'Clears render-pass colour output attachments to transparent black before the pass. Real WebGPU compute dispatches have no colour attachment loadOp.'],
    samplerTypes: ['WebGPU', 'WGSL sampler binding name to ``default`` (linear), ``nearest``, ``repeat`` or ``mipmap`` (linear magnification with linear mipmap filtering). Without it WebGPU samples nearest, an uploaded texture with ``default``, a mipmapped 2D input with nearest magnification and linear mipmap filtering (matching WebGL2), and a 3D input with its filter. WebGL2 samples 2D textures nearest, and mipmapped 2D textures with nearest magnification and linear mipmap filtering.'],
}

// [declared by, backends, meaning] for each resource form.
const RESOURCE = {
    texture: ['``textures``', BOTH, 'A 2D texture. The size is a number, ``screen``, ``auto``, ``input`` or ``resolution`` (the screen size), a percentage, or a size object (Section 8.6). A size that is not a plain number is resolved again when the canvas resizes. The format defaults to ``rgba16f``.'],
    persistentTexture: ['``persistent: true``', BOTH, 'Keeps the contents when the texture is created again at a new size, and through a simulation reset.'],
    mipmappedTexture: ['``mipmaps: true``', BOTH, 'Allocates a mip chain, which the pipeline generates again after each render. A simulation step may not sample it.'],
    volumeTexture: ['``textures3d``', 'WebGPU writes, WebGL2 samples', 'A 3D texture. ``depth`` defaults to the width, and ``filter`` to ``linear``. WebGL2 creates no framebuffer for a 3D texture: it can sample one but not write one.'],
    volumeAtlas: ['``outputTex3d`` and a ``volumeSize`` global', BOTH, 'A volume stored as a 2D atlas, sized with ``{ "param": "volumeSize" }`` by ``{ "param": "volumeSize", "power": 2 }``. ``outputTex3d`` hands it on to the next effect, and ``volumeSize`` passes down the chain. The size is clamped to the device limit.'],
    geometry: ['``outputGeo``', BOTH, 'A geometry buffer that ``outputGeo`` hands on to the next effect. ``"inputGeo"`` passes the incoming buffer through.'],
    particleState: ['``textures.global_xyz``', BOTH, 'Particle state shared by the effects of one chain: ``global_xyz``, ``global_vel`` and ``global_rgba``. These surfaces keep their bindings from frame to frame instead of swapping.'],
    multipleRenderTargets: ['several ``outputs`` and ``drawBuffers``', BOTH, 'One pass writes several textures. When the colour attachments exceed the device budget, trailing ``rgba32f`` attachments are allocated as ``rgba16f``.'],
    storageTexture: ['``storageTextures``', BOTH, 'A texture that a compute pass writes through a storage binding on WebGPU, and as a render target on WebGL2.'],
    globalSurface: ['``o0`` to ``o7``, ``global_<name>``', BOTH, 'Surfaces that every effect shares, double-buffered. ``o0`` to ``o7``, ``geo0`` to ``geo7`` and ``vol0`` to ``vol7`` always exist, and a ``global_`` surface exists once a pass names it. An ``oN`` input reads the chain input.'],
    meshSurface: ['``global_mesh<N>_positions``, ``_normals``, ``_uvs``', BOTH, 'The vertex data of ``mesh0`` to ``mesh7``, which the host fills with ``loadOBJFromURL()`` or ``loadOBJFromString()``. A triangles pass reads them by ``texelFetch``.'],
    hostTexture: ['``midiNoteGrid``, ``externalTexture``', BOTH, 'Data the host uploads: the MIDI note grid each frame, and the media texture that ``externalTexture`` names, through ``updateTextureFromSource()``.'],
    sampler: ['``samplerTypes``', 'WebGPU', 'The sampler of a sampled WGSL input (see ``samplerTypes``).'],
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key))
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

function safeString(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable]'
        }
    }
}

function formatJsonLiteral(value) {
    if (value === undefined) return 'undefined'
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return String(value)
    try {
        const serialized = JSON.stringify(value)
        if (serialized !== undefined) return serialized
    } catch {
        // Fall through for circular objects or throwing toJSON getters.
    }
    return safeString(value)
}

// The accepted values of a schema node, as reStructuredText.
export function describeSchemaNode(node, defs = {}, seen = new Set()) {
    if (!isRecord(node)) {
        throw new TypeError('Schema node must be a plain object')
    }
    if (!isRecord(defs)) {
        throw new TypeError('Schema defs must be a plain object')
    }
    if (!(seen instanceof Set)) {
        throw new TypeError('Schema seen must be a Set')
    }
    const ref = ownProp(node, '$ref')
    if (hasOwn(node, '$ref') && ref !== undefined) {
        const refName = typeof ref === 'string' ? ref.split('/').pop() : ''
        if (!refName || !hasOwn(defs, refName)) {
            throw new Error(`Unknown schema $ref: ${safeString(ref)}`)
        }
        if (seen.has(refName)) {
            throw new Error(`Cyclic schema $ref: ${safeString(ref)}`)
        }
        const nextSeen = new Set(seen)
        nextSeen.add(refName)
        return describeSchemaNode(defs[refName], defs, nextSeen)
    }
    if (hasOwn(node, 'enum')) {
        const enumValues = node.enum
        if (!Array.isArray(enumValues)) {
            throw new TypeError('Schema node.enum must be an array')
        }
        if (enumValues.length === 0) {
            throw new RangeError('Schema node.enum must be non-empty')
        }
        const parts = []
        for (let i = 0; i < enumValues.length; i++) {
            if (!Object.hasOwn(enumValues, i)) {
                throw new TypeError('Schema node.enum must not contain sparse holes')
            }
            parts.push(`\`\`${formatJsonLiteral(enumValues[i])}\`\``)
        }
        return parts.join(', ')
    }
    if (hasOwn(node, 'const')) return `\`\`${formatJsonLiteral(node.const)}\`\``
    if (hasOwn(node, 'anyOf')) {
        const anyOfOptions = node.anyOf
        if (!Array.isArray(anyOfOptions)) {
            throw new TypeError('Schema node.anyOf must be an array')
        }
        if (anyOfOptions.length === 0) {
            throw new RangeError('Schema node.anyOf must be non-empty')
        }
        const parts = []
        for (let i = 0; i < anyOfOptions.length; i++) {
            if (!Object.hasOwn(anyOfOptions, i)) {
                throw new TypeError('Schema node.anyOf must not contain sparse holes')
            }
            parts.push(describeSchemaNode(anyOfOptions[i], defs, seen))
        }
        return parts.join('; or ')
    }
    const nodeType = ownProp(node, 'type')
    if (nodeType === 'integer') return ownProp(node, 'minimum') === 1 ? 'positive integer' : 'integer'
    if (nodeType === 'number') return ownProp(node, 'exclusiveMinimum') === 0 ? 'number above 0' : 'number'
    if (nodeType === 'boolean') return 'boolean'
    if (nodeType === 'string') return ownProp(node, 'pattern') === grammar.IDENTIFIER_PATTERN ? 'DSL identifier' : (ownProp(node, 'minLength') ? 'nonempty string' : 'string')
    if (nodeType === 'array') {
        const minItems = ownProp(node, 'minItems')
        const maxItems = ownProp(node, 'maxItems')
        if (minItems !== undefined && (!Number.isSafeInteger(minItems) || minItems < 0)) {
            throw new TypeError('Schema node.minItems must be a non-negative safe integer')
        }
        if (maxItems !== undefined && (!Number.isSafeInteger(maxItems) || maxItems < 0)) {
            throw new TypeError('Schema node.maxItems must be a non-negative safe integer')
        }
        if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
            throw new RangeError('Schema node.minItems must not exceed node.maxItems')
        }
        const bounds = minItems !== undefined && minItems === maxItems
            ? `${minItems}`
            : `${minItems ?? 0} to ${maxItems ?? 'any number of'}`
        const rawItems = ownProp(node, 'items')
        const items = rawItems !== undefined ? rawItems : {}
        if (!isRecord(items)) {
            throw new TypeError('Schema node.items must be a plain object')
        }
        return `array of ${bounds} items, each: ${describeSchemaNode(items, defs, seen)}`
    }
    if (nodeType === 'object') {
        const props = ownProp(node, 'properties')
        const additionalProperties = ownProp(node, 'additionalProperties')
        if (props !== undefined) {
            if (!isRecord(props)) {
                throw new TypeError('Schema node.properties must be a plain object')
            }
            if (additionalProperties === false) {
                return `object with ${Object.keys(props).map(key => `\`\`${key}\`\``).join(', ')}`
            }
        }
        if (additionalProperties !== undefined && typeof additionalProperties !== 'boolean') {
            if (!isRecord(additionalProperties)) {
                throw new TypeError('Schema node.additionalProperties must be a boolean or plain object')
            }
            return `object of names to: ${describeSchemaNode(additionalProperties, defs, seen)}`
        }
        return 'object'
    }
    return 'any value'
}

function row(cells) {
    return cells.map((cell, index) => `${index === 0 ? '   * - ' : '     - '}${cell}`).join('\n')
}

export function renderPortableTables() {
    const schema = buildPortableSchema()
    const missing = [
        ...grammar.PASS_KEYS.filter(key => !hasOwn(PASS, key)).map(key => `pass property ${key}`),
        ...grammar.RESOURCE_FORMS.filter(form => !hasOwn(RESOURCE, form)).map(form => `resource form ${form}`),
        ...Object.keys(PASS).filter(key => !grammar.PASS_KEYS.includes(key)).map(key => `stale pass property ${key}`),
        ...Object.keys(RESOURCE).filter(form => !grammar.RESOURCE_FORMS.includes(form)).map(form => `stale resource form ${form}`),
    ]
    if (missing.length > 0) throw new Error(`the tables need a description for: ${missing.join(', ')}`)
    const passNode = schema.$defs.pass.properties
    const lines = [
        '.. This file is generated by shaders/scripts/generate-portable-tables.mjs from',
        '   shaders/src/portable/grammar.js. Do not edit it by hand.',
        '',
        '.. list-table:: Pass properties',
        '   :header-rows: 1',
        '   :widths: 16 26 12 46',
        '',
        row(['Property', 'Accepted values', 'Backends', 'Meaning']),
        ...grammar.PASS_KEYS.map(key => row([`\`\`${key}\`\``,
            hasOwn(passNode, key) ? describeSchemaNode(passNode[key], schema.$defs) : 'refused in version 2', PASS[key][0], PASS[key][1]])),
        '',
        '.. list-table:: Resource forms',
        '   :header-rows: 1',
        '   :widths: 16 22 14 48',
        '',
        row(['Form', 'Declared by', 'Backends', 'Meaning']),
        ...grammar.RESOURCE_FORMS.map(form => row([`\`\`${form}\`\``, ...RESOURCE[form]])),
        '',
    ]
    return lines.join('\n')
}

export function parseGeneratePortableTablesArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseGeneratePortableTablesArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    let check = false
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--check') {
            if (check) {
                throw new Error('--check may only be passed once')
            }
            check = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { check }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    let parsed
    try {
        parsed = parseGeneratePortableTablesArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error?.message || String(error))
        process.exit(2)
    }
    const text = renderPortableTables()
    if (parsed.check) {
        const current = fs.existsSync(TABLES_PATH) ? fs.readFileSync(TABLES_PATH, 'utf8').replace(/\r\n/g, '\n') : null
        if (current !== text) {
            console.error(`${path.relative(repoRoot, TABLES_PATH)} is stale: run node shaders/scripts/generate-portable-tables.mjs`)
            process.exit(1)
        }
        console.log(`${path.relative(repoRoot, TABLES_PATH)} is current`)
    } else {
        fs.mkdirSync(path.dirname(TABLES_PATH), { recursive: true })
        fs.writeFileSync(TABLES_PATH, text)
        console.log(`Wrote ${path.relative(repoRoot, TABLES_PATH)}`)
    }
}
