#!/usr/bin/env node
/**
 * Generate the JSON Schema of a version 2 Portable effect package.
 *
 * The schema comes from the shared declaration grammar
 * (shaders/src/portable/grammar.js), which the runtime validator and the
 * Portable normalizer also read. Editors and command-line tools can validate a
 * package with it, without loading Noisemaker or a list of built-in effects.
 * It states the structure: field names, types and value sets. The runtime
 * validator also checks what a schema cannot state, such as a parameter
 * reference in enabledBy or a uniform layout that matches its globals.
 *
 *   node shaders/scripts/generate-portable-schema.mjs          writes the file
 *   node shaders/scripts/generate-portable-schema.mjs --check  writes nothing, and
 *                                                              fails when the file differs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as grammar from '../src/portable/grammar.js'
import { PACKAGE_KEYS } from '../src/portable/definition.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const SCHEMA_PATH = path.join(repoRoot, 'shaders', 'portable', 'portable-effect.schema.json')

const ANY = {}
const STRING = { type: 'string' }
const NUMBER = { type: 'number' }
const BOOLEAN = { type: 'boolean' }
const NUMBER_OR_VECTOR = { anyOf: [NUMBER, { type: 'array', items: NUMBER }] }
const IDENTIFIER = { type: 'string', pattern: grammar.IDENTIFIER_PATTERN }
const NAME_MAP = (values) => ({ type: 'object', additionalProperties: values })
// A texture an effect hands on: a name with at least one non-space character.
const TEXTURE_NAME = { type: 'string', pattern: '\\S' }

const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key))

function closedObject(keys, overrides = {}) {
    return {
        type: 'object',
        properties: Object.fromEntries(keys.map((key) => [key, hasOwn(overrides, key) ? overrides[key] : ANY])),
        additionalProperties: false,
    }
}

const dimension = {
    anyOf: [
        { type: 'number', exclusiveMinimum: 0 },
        { enum: [...grammar.DIM_KEYWORDS] },
        { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?%$' },
        closedObject(grammar.DIM_SPEC_KEYS.filter(key => !grammar.INERT_DIM_SPEC_KEYS.includes(key)), {
            param: { type: 'string', minLength: 1 }, power: NUMBER, multiply: NUMBER,
        }),
    ],
}

/** The schema, built from the grammar. */
export function buildPortableSchema() {
    const ui = closedObject(grammar.UI_KEYS, {
        label: STRING,
        control: { anyOf: [{ enum: [...grammar.UI_CONTROLS] }, { const: false }] },
        category: STRING,
        hidden: BOOLEAN,
        hint: STRING,
        multiline: BOOLEAN,
    })
    const parameter = {
        ...closedObject(grammar.GLOBAL_SPEC_KEYS, {
            type: { enum: [...grammar.GLOBAL_TYPES] },
            uniform: STRING,
            // A vector parameter states a bound per component.
            min: NUMBER_OR_VECTOR,
            max: NUMBER_OR_VECTOR,
            step: NUMBER_OR_VECTOR,
            choices: { type: 'object' },
            enum: STRING,
            displayOrder: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
            inheritsSeed: BOOLEAN,
            unset: { enum: [...grammar.UNSET_BEHAVIORS] },
            ui: { $ref: '#/$defs/ui' },
        }),
        required: ['type'],
    }
    const texture = closedObject(grammar.TEXTURE_SPEC_KEYS, {
        width: { $ref: '#/$defs/dimension' },
        height: { $ref: '#/$defs/dimension' },
        depth: { $ref: '#/$defs/dimension' },
        format: { enum: [...grammar.FORMATS] },
        is3D: BOOLEAN,
        filter: { enum: [...grammar.TEXTURE_FILTERS] },
        mipmaps: BOOLEAN,
        persistent: BOOLEAN,
    })
    const NAME = { type: 'string', minLength: 1 }
    const POSITIVE_INTEGER = { type: 'integer', minimum: 1 }
    // A condition compares a declared global's value with `equals`.
    const condition = closedObject(['uniform', 'equals'], { uniform: NAME })
    condition.required = ['uniform', 'equals']
    const pass = {
        // A version 2 package refuses the pass fields the runtime never reads.
        ...closedObject(grammar.PASS_KEYS.filter(key => !grammar.INERT_PASS_KEYS.includes(key)), {
            name: IDENTIFIER,
            program: NAME,
            type: { enum: [...grammar.PASS_TYPES] },
            entryPoint: NAME,
            drawMode: { enum: [...grammar.DRAW_MODES] },
            drawBuffers: POSITIVE_INTEGER,
            count: { anyOf: [POSITIVE_INTEGER, { enum: ['auto', 'screen', 'input'] }] },
            countUniform: NAME,
            repeat: { anyOf: [POSITIVE_INTEGER, NAME] },
            blend: { anyOf: [BOOLEAN, { type: 'array', minItems: 2, maxItems: 2, items: NAME }] },
            workgroups: { type: 'array', minItems: 1, maxItems: 3, items: POSITIVE_INTEGER },
            storageTextures: NAME_MAP(NAME),
            viewport: closedObject(['x', 'y', 'w', 'h', 'width', 'height'], {
                x: NUMBER, y: NUMBER, w: NUMBER, h: NUMBER,
                width: { $ref: '#/$defs/dimension' }, height: { $ref: '#/$defs/dimension' },
            }),
            conditions: closedObject(grammar.CONDITION_CONTAINER_KEYS, Object.fromEntries(grammar.CONDITION_CONTAINER_KEYS
                .map(key => [key, { type: 'array', items: condition }]))),
            defines: NAME_MAP({ anyOf: [STRING, NUMBER] }),
            uniforms: NAME_MAP({ anyOf: [NUMBER, NAME] }),
            // A version 2 package refuses the pipeline inputs that nothing writes.
            inputs: NAME_MAP({ ...NAME, pattern: `^(?!(${grammar.INERT_PIPELINE_INPUTS.join('|')})$)` }),
            outputs: NAME_MAP(NAME),
            clear: BOOLEAN,
            samplerTypes: NAME_MAP({ enum: [...grammar.SAMPLER_TYPES] }),
        }),
        required: ['program'],
    }
    // A capability declaration. Whether the capability accepts its options and
    // bindings is stated by the capability's descriptor, not by this schema.
    const roleMap = { type: 'object', propertyNames: { pattern: grammar.IDENTIFIER_PATTERN }, additionalProperties: NAME }
    const capability = {
        description: 'A capability declaration. This schema checks its structure only. Its options and bindings are checked ' +
            'against the capability\'s descriptor, which this schema does not hold, so a check with the schema alone is incomplete. ' +
            'The runtime also refuses an ID declared twice, and a binding to a global or texture the package does not declare.',
        ...closedObject(grammar.CAPABILITY_KEYS, {
            id: { type: 'string', pattern: grammar.CAPABILITY_ID_PATTERN },
            version: POSITIVE_INTEGER,
            options: { type: 'object' },
            bindings: closedObject(grammar.BINDING_KINDS, Object.fromEntries(grammar.BINDING_KINDS.map(kind => [kind, roleMap]))),
        }),
        required: ['id', 'version'],
    }
    const radiusExpr = {
        anyOf: [
            { type: 'number', minimum: 0 },
            {
                type: 'object',
                additionalProperties: false,
                properties: {
                    px: { type: 'number', minimum: 0 },
                    renderScale: BOOLEAN,
                },
                required: ['px'],
            },
            {
                type: 'object',
                additionalProperties: false,
                properties: {
                    param: { type: 'string', minLength: 1 },
                    scale: NUMBER,
                    add: NUMBER,
                    min: { type: 'number', minimum: 0 },
                    max: { type: 'number', minimum: 0 },
                    abs: BOOLEAN,
                    renderScale: BOOLEAN,
                },
                required: ['param'],
            },
            {
                type: 'object',
                additionalProperties: false,
                properties: {
                    max: { type: 'array', minItems: 1, items: { $ref: '#/$defs/radiusExpr' } },
                },
                required: ['max'],
            },
            {
                type: 'object',
                additionalProperties: false,
                properties: {
                    sum: { type: 'array', minItems: 1, items: { $ref: '#/$defs/radiusExpr' } },
                },
                required: ['sum'],
            },
            {
                type: 'object',
                additionalProperties: false,
                properties: {
                    prod: { type: 'array', minItems: 1, items: { $ref: '#/$defs/radiusExpr' } },
                },
                required: ['prod'],
            },
        ],
    }
    const cooperatingGroup = {
        ...closedObject(grammar.COOPERATING_GROUP_KEYS, {
            group: IDENTIFIER,
            role: { enum: [...grammar.COOPERATING_GROUP_ROLES] },
            resources: {
                type: 'object',
                minProperties: 1,
                propertyNames: { type: 'string', pattern: '^global_.+$' },
                additionalProperties: { enum: [...grammar.COOPERATING_RESOURCE_ROLES] },
            },
        }),
        required: ['group', 'role', 'resources'],
    }
    const packageLeaf = String.raw`(?:(?!\.{1,2}/)[^/\\\x00-\x1f\x7f]+/)*[^/\\\x00-\x1f\x7f]+`
    const pointAttributeEntry = {
        ...closedObject(grammar.POINT_ATTRIBUTE_ENTRY_KEYS, {
            name: IDENTIFIER,
            format: { enum: [...grammar.POINT_ATTRIBUTE_FORMATS] },
            role: { enum: [...grammar.POINT_ATTRIBUTE_ROLES] },
            defaultValue: { type: 'array', minItems: 4, maxItems: 4, items: NUMBER },
            asset: { type: 'string', pattern: '^assets/' + packageLeaf + '\\.bin$' },
        }),
        required: ['name', 'format'],
    }
    const pointAttributeLayout = {
        description: 'Versioned typed-point attribute layout declaration (version 1). This schema checks structural fields; the normalizer also enforces built-in formats and roles, unique attribute names, capacity bounds, rgba8 defaultValue byte bounds, and package asset payload sizes.',
        ...closedObject(grammar.POINT_ATTRIBUTE_LAYOUT_KEYS, {
            version: { const: grammar.POINT_ATTRIBUTE_LAYOUT_VERSION },
            kind: { enum: [...grammar.POINT_ATTRIBUTE_KINDS] },
            width: POSITIVE_INTEGER,
            height: POSITIVE_INTEGER,
            capacity: { type: 'integer', minimum: 0 },
            space: NAME,
            localTransform: { type: 'array', minItems: 16, maxItems: 16, items: NUMBER },
            objectId: { type: 'integer', minimum: 0 },
            attributes: { type: 'array', minItems: 1, items: { $ref: '#/$defs/pointAttributeEntry' } },
        }),
        required: ['version', 'kind', 'width', 'height', 'capacity', 'attributes'],
    }
    const topLevel = {
        format: { const: grammar.PORTABLE_FORMAT },
        version: { const: grammar.PORTABLE_VERSION },
        name: STRING,
        namespace: STRING,
        func: IDENTIFIER,
        description: STRING,
        feature: STRING,
        tags: { type: 'array', items: STRING },
        loopLevel: { enum: [...grammar.LOOP_LEVELS] },
        globals: { type: 'object', propertyNames: { pattern: grammar.IDENTIFIER_PATTERN }, additionalProperties: { $ref: '#/$defs/parameter' } },
        passes: { type: 'object', minProperties: 1, propertyNames: { pattern: grammar.IDENTIFIER_PATTERN }, additionalProperties: { $ref: '#/$defs/pass' } },
        textures: NAME_MAP({ $ref: '#/$defs/texture' }),
        textures3d: NAME_MAP({ $ref: '#/$defs/texture' }),
        uniformLayout: { type: ['object', 'array'] },
        uniformLayouts: NAME_MAP({ type: ['object', 'array'] }),
        openCategories: { type: 'array', items: STRING },
        defaultProgram: STRING,
        hidden: BOOLEAN,
        deprecatedBy: STRING,
        externalTexture: STRING,
        externalMesh: STRING,
        builtinMeshes: NAME_MAP(STRING),
        capabilities: { type: 'array', items: { $ref: '#/$defs/capability' } },
        includes: { type: 'array', items: { type: 'string', pattern: '^shared/' + packageLeaf + '\\.(?:glsl|wgsl)$' } },
        pointAttributeLayout: { $ref: '#/$defs/pointAttributeLayout' },
        cooperatingGroups: { type: 'array', minItems: 1, items: { $ref: '#/$defs/cooperatingGroup' } },
        starter: BOOLEAN,
        outputTex: TEXTURE_NAME,
        outputTex3d: { anyOf: [TEXTURE_NAME, { type: 'null' }] },
        outputGeo: { anyOf: [TEXTURE_NAME, { type: 'null' }] },
        outputXyz: TEXTURE_NAME,
        outputVel: TEXTURE_NAME,
        outputRgba: TEXTURE_NAME,
        tiling: { enum: [...grammar.TILING_MODES] },
        tilingReason: { type: 'string', minLength: 1 },
        samplingRadius: { $ref: '#/$defs/radiusExpr' },
    }
    return {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $id: 'urn:noisemaker:portable-effect:2',
        title: 'Noisemaker Portable effect package, version 2',
        description: 'Generated from shaders/src/portable/grammar.js by shaders/scripts/generate-portable-schema.mjs. Do not edit.',
        ...closedObject(PACKAGE_KEYS, topLevel),
        required: ['format', 'version', 'passes'],
        anyOf: [{ required: ['func'] }, { required: ['name'] }],
        $defs: { ui, parameter, pass, texture, dimension, capability, radiusExpr, cooperatingGroup, pointAttributeEntry, pointAttributeLayout },
    }
}

export function renderPortableSchema() {
    return `${JSON.stringify(buildPortableSchema(), null, 2)}\n`
}

export function parseGeneratePortableSchemaArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseGeneratePortableSchemaArgs requires an argument array')
    }
    let check = false
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseGeneratePortableSchemaArgs entries must be strings')
        }
        const arg = args[i]
        if (arg === '--check') {
            if (check) {
                throw new Error('Duplicate argument: --check')
            }
            check = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { check }
}

function statOrNull(targetPath) {
    try {
        return fs.statSync(targetPath)
    } catch {
        return null
    }
}

export function assertSchemaOutputPath(targetPath) {
    if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
        throw new TypeError('schema path must be a non-empty string without NUL bytes')
    }
    const parentStat = statOrNull(path.dirname(targetPath))
    if (parentStat && !parentStat.isDirectory()) {
        throw new Error(`schema parent exists and is not a directory: ${path.dirname(targetPath)}`)
    }
    const targetStat = statOrNull(targetPath)
    if (targetStat && targetStat.isDirectory()) {
        throw new Error(`schema path must not be a directory: ${targetPath}`)
    }
    return targetStat
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    let parsed
    try {
        parsed = parseGeneratePortableSchemaArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error?.message || String(error))
        process.exit(2)
    }
    const text = renderPortableSchema()
    const targetStat = assertSchemaOutputPath(SCHEMA_PATH)
    const current = targetStat && targetStat.isFile() ? fs.readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n') : null
    if (parsed.check) {
        if (current !== text) {
            console.error(`${path.relative(repoRoot, SCHEMA_PATH)} is out of date: run node shaders/scripts/generate-portable-schema.mjs`)
            process.exit(1)
        }
        console.log(`${path.relative(repoRoot, SCHEMA_PATH)} is current`)
    } else {
        fs.mkdirSync(path.dirname(SCHEMA_PATH), { recursive: true })
        fs.writeFileSync(SCHEMA_PATH, text)
        console.log(`wrote ${path.relative(repoRoot, SCHEMA_PATH)}`)
    }
}
