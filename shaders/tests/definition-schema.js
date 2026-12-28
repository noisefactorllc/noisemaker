#!/usr/bin/env node
/**
 * Complete Noisemaker definition-schema introspection, plus an auditable
 * report of what the Shade MCP definition projection leaves out.
 *
 * Shade MCP's `parseDefinitionJs()` (`vendor/shade-mcp/formats/*.js`) reads
 * a `definition.js` statically: every global and pass, with the fields its
 * `EffectDefinition` type models, and it marks the result `partial` where a
 * value is computed at run time. It does not model Noisemaker-specific
 * top-level fields (`uniformLayout`, `textures`, ...) or
 * global and pass fields outside that type. This module loads the LIVE
 * `definition.js` module (the same source the browser runtime executes),
 * exposes its complete schema as plain JSON, and audits the vendored
 * projection against it (a vendor refresh re-audits automatically).
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const VENDORED_FORMATS_RELATIVE = '../../vendor/shade-mcp/formats/index.js'

/**
 * JSON-safe serialization for schema values. Functions (lifecycle hooks,
 * per-frame callbacks) are represented as a labeled marker string; all
 * other values pass through unchanged.
 */
export function serializeSchemaValue(value) {
    if (typeof value === 'function') {
        return value.name ? `[function: ${value.name}]` : '[function]'
    }
    if (Array.isArray(value)) {
        return value.map(serializeSchemaValue)
    }
    if (value && typeof value === 'object') {
        const out = {}
        for (const key of Object.keys(value)) {
            out[key] = serializeSchemaValue(value[key])
        }
        return out
    }
    return value
}

/**
 * The complete schema of a live effect definition: every own enumerable
 * property of the Effect instance except the runtime-mutable `state` and
 * `uniforms` accumulators, serialized JSON-safely. Unlike the upstream
 * projection, nothing authored in the definition is dropped.
 */
export function definitionSchema(instance) {
    if (instance == null || typeof instance !== 'object') {
        throw new TypeError('definitionSchema() requires an Effect instance')
    }
    const schema = {}
    for (const key of Object.keys(instance)) {
        if (key === 'state' || key === 'uniforms') continue
        schema[key] = serializeSchemaValue(instance[key])
    }
    return schema
}

/**
 * Parameter names no effect definition may declare. `_id` is a meta keyword on
 * a chain element, `_seed` is reserved for the scoped seed of seeded
 * randomization, and `id` is the keyword of scene nodes and subchains.
 */
export const RESERVED_PARAMETER_NAMES = Object.freeze(['id', '_id', '_seed'])

/**
 * The reserved names a definition schema declares as parameters, in the order
 * of `RESERVED_PARAMETER_NAMES`. Empty for a definition that declares none.
 */
export function reservedNameViolations(schema) {
    const globals = schema?.globals || {}
    return RESERVED_PARAMETER_NAMES.filter(name => Object.hasOwn(globals, name))
}

/**
 * Load an effect's complete schema from `effectDir`. A `definition.json` is
 * read through the shared catalog reader (scripts/lib/portable-catalog.mjs):
 * the engine's package loader, then the Effect that the effect's generated
 * module exports. Otherwise the live `definition.js` is imported, the same
 * source the browser runtime executes. Node-only (test/analysis surface), by
 * design. The reduced Shade projection is loadUpstreamProjection, apart.
 */
export async function loadCompleteDefinition(effectDir) {
    const jsonPath = join(effectDir, 'definition.json')
    if (existsSync(jsonPath)) {
        const { readEffectDefinition } = await import('../../scripts/lib/portable-catalog.mjs')
        return readEffectDefinition(effectDir).definition
    }
    const jsPath = join(effectDir, 'definition.js')
    if (!existsSync(jsPath)) {
        throw new Error(`No definition.json or definition.js found in ${effectDir}`)
    }
    const mod = await import(pathToFileURL(jsPath))
    // Definitions export either a live Effect instance or an Effect subclass;
    // the schema is the same either way — the class export just defers
    // instantiation.
    const exported = mod.default
    const instance = typeof exported === 'function' ? new exported() : exported
    return definitionSchema(instance)
}

/**
 * Run the REAL vendored Shade MCP parser (`parseDefinitionJs()` /
 * `parseDefinitionJson()` from `vendor/shade-mcp/formats/index.js`) over an
 * effect directory and return its projection verbatim — the lossy shape the
 * upstream list/analysis tools actually see.
 */
export async function loadUpstreamProjection(effectDir) {
    const vendored = await import(VENDORED_FORMATS_RELATIVE)
    return vendored.loadEffectDefinition(effectDir)
}

function deepEqual(a, b) {
    if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false
        for (let i = 0; i < a.length; i++) {
            if (Object.hasOwn(a, i) !== Object.hasOwn(b, i)) return false
            if (Object.hasOwn(a, i) && !deepEqual(a[i], b[i])) return false
        }
        return true
    }
    if (a && b && typeof a === 'object' && typeof b === 'object'
        && !Array.isArray(a) && !Array.isArray(b)) {
        const ka = Object.keys(a)
        const kb = Object.keys(b)
        return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
    }
    return false
}

const UPSTREAM_META_KEYS = new Set(['format', 'effectDir'])

/**
 * Audit the upstream projection against the complete schema.
 *
 * - `droppedTopLevelFields`: schema fields absent from (or unequal in) the
 *   upstream projection's top level, excluding upstream-only meta fields.
 * - `droppedGlobals` / `droppedGlobalFields`: globals the upstream globals
 *   projection loses entirely (e.g. uniform-less define globals) or fields
 *   it drops per global (e.g. `define`, `choices` objects, `ui`).
 * - `truncatedPasses`: per-pass fields the upstream pass projection drops.
 * - `contradictions`: shared fields whose upstream value DISAGREES with the
 *   complete schema — must stay empty for the projection to be a faithful
 *   (if lossy) subset of the schema.
 */
export function auditSchemaLoss(schema, upstream) {
    // A key the projection carries as undefined is a value it could not read
    // (Shade marks the definition partial), so it counts as dropped.
    const has = (obj, key) => obj != null && Object.hasOwn(obj, key) && obj[key] !== undefined
    const droppedTopLevelFields = []
    const droppedGlobals = []
    const droppedGlobalFields = []
    const truncatedPasses = []
    const contradictions = []

    for (const key of Object.keys(schema)) {
        if (UPSTREAM_META_KEYS.has(key)) continue
        // globals/passes are compared field-by-field in the detail sections
        // below; a wholesale comparison there would misreport the upstream
        // projection's own dropped subfields as contradictions.
        if (key === 'globals' || key === 'passes') continue
        if (!has(upstream, key)) {
            droppedTopLevelFields.push(key)
        } else if (!deepEqual(schema[key], upstream[key])) {
            contradictions.push({ where: `top-level ${key}` })
        }
    }

    const upGlobals = has(upstream, 'globals') ? upstream.globals : {}
    for (const [name, spec] of Object.entries(schema.globals || {})) {
        if (!has(upGlobals, name)) {
            droppedGlobals.push(name)
            continue
        }
        for (const field of Object.keys(spec)) {
            if (!has(upGlobals[name], field)) {
                droppedGlobalFields.push({ global: name, field, kind: 'dropped' })
            } else if (!deepEqual(spec[field], upGlobals[name][field])) {
                contradictions.push({ where: `globals.${name}.${field}` })
            }
        }
    }

    const upPasses = has(upstream, 'passes') && Array.isArray(upstream.passes) ? upstream.passes : []
    const schemaPasses = schema.passes || []
    // Definitions that build passes at run time (spreads, flatMap) have more
    // live passes than the static projection can read, so the counts can
    // disagree. Report that as a count mismatch and compare only the aligned
    // prefix.
    schemaPasses.forEach((pass, index) => {
        const up = has(upPasses, index) ? upPasses[index] : null
        if (!up) {
            truncatedPasses.push({ index, droppedFields: Object.keys(pass) })
            return
        }
        const dropped = []
        for (const field of Object.keys(pass)) {
            if (!has(up, field)) dropped.push(field)
            else if (!deepEqual(pass[field], up[field])) {
                contradictions.push({ where: `passes[${index}].${field}` })
            }
        }
        if (dropped.length > 0) truncatedPasses.push({ index, droppedFields: dropped })
    })

    return {
        lossy: droppedTopLevelFields.length > 0
            || droppedGlobals.length > 0
            || droppedGlobalFields.length > 0
            || truncatedPasses.length > 0
            || schemaPasses.length !== upPasses.length,
        droppedTopLevelFields,
        droppedGlobals,
        droppedGlobalFields,
        truncatedPasses,
        passCount: { complete: schemaPasses.length, upstream: upPasses.length },
        contradictions,
    }
}

/**
 * Full audit for one effect directory: complete schema, upstream projection,
 * and the loss report between them.
 */
export async function auditDefinitionLoss(effectDir) {
    const schema = await loadCompleteDefinition(effectDir)
    const upstream = await loadUpstreamProjection(effectDir)
    return {
        effectDir,
        format: upstream.format,
        schema,
        upstream,
        loss: auditSchemaLoss(schema, upstream),
    }
}
