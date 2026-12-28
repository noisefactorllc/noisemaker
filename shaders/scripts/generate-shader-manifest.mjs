#!/usr/bin/env node
/**
 * Generate a single top-level shader manifest for all effects. Each effect's
 * metadata comes through the catalog reader, the same from its
 * definition.json as from its legacy definition.js.
 */

import { childPath } from './script-files.mjs';
import { readdirSync, readFileSync, realpathSync, writeFileSync, lstatSync } from 'fs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { assertNativeCatalogIfRetired, baselineExportShapes, readCatalogMetadata } from '../../scripts/lib/portable-catalog.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..', '..');
const EFFECTS_ROOT = join(PROJECT_ROOT, 'shaders', 'effects');
const OUTPUT_FILE = join(EFFECTS_ROOT, 'manifest.json');

// Known pipeline inputs that indicate a non-starter effect
const PIPELINE_INPUTS = new Set([
    'inputTex', 'inputColor', 'inputTex3d', 'inputGeo',
    'inputXyz', 'inputVel', 'inputRgba', 'src',
    'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7',
]);

// Agent state surfaces — reading these without defining them means NOT a starter
const AGENT_STATE_SURFACES = new Set([
    'global_xyz0', 'global_vel0', 'global_rgba0',
]);

const isPlainObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const ownProp = (obj, key) => (isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined);

function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    });
}

// Whether an effect starts a chain: explicitly, or because no pass reads a
// pipeline input or an agent state surface that it does not define.
export function isStarterEffect(definition) {
    if (!isPlainObject(definition)) return true;
    const explicitStarter = ownProp(definition, 'starter');
    if (typeof explicitStarter === 'boolean') return explicitStarter;
    const rawPasses = ownProp(definition, 'passes');
    const passes = Array.isArray(rawPasses)
        ? rawPasses
        : isPlainObject(rawPasses)
            ? Object.values(rawPasses)
            : null;
    if (!passes) return true;
    const rawTextures = ownProp(definition, 'textures');
    const textures = isPlainObject(rawTextures) ? Object.keys(rawTextures) : [];
    const definesAgentSurfaces = textures.some(name => AGENT_STATE_SURFACES.has(name));
    for (let i = 0; i < passes.length; i++) {
        if (!Object.hasOwn(passes, i)) continue;
        const pass = passes[i];
        const passInputs = ownProp(pass, 'inputs');
        if (!isPlainObject(passInputs)) continue;
        for (const input of Object.values(passInputs)) {
            if (PIPELINE_INPUTS.has(input)) return false;
            if (!definesAgentSurfaces && AGENT_STATE_SURFACES.has(input)) return false;
        }
    }
    return true;
}

const text = value => (typeof value === 'string' && value.trim() ? value : null);

function isDirectory(targetPath) {
    try {
        return lstatSync(targetPath).isDirectory();
    } catch {
        return false;
    }
}

function isRegularFile(targetPath) {
    try {
        return lstatSync(targetPath).isFile();
    } catch {
        return false;
    }
}

function scanEffect(effectDir) {
    const result = { glsl: {}, wgsl: {} };

    const glslDir = join(effectDir, 'glsl');
    if (isDirectory(glslDir)) {
        for (const name of readdirSync(glslDir).sort()) {
            const fullPath = join(glslDir, name);
            if (!isRegularFile(fullPath)) continue;
            if (name.endsWith('.glsl')) {
                const stem = name.slice(0, -5);
                if (!stem.trim()) continue;
                defineOwn(result.glsl, stem, 'combined');
            } else if (name.endsWith('.vert')) {
                const stem = name.slice(0, -5);
                if (!stem.trim()) continue;
                if (!Object.hasOwn(result.glsl, stem)) defineOwn(result.glsl, stem, {});
                if (result.glsl[stem] && typeof result.glsl[stem] === 'object') result.glsl[stem].v = 1;
            } else if (name.endsWith('.frag')) {
                const stem = name.slice(0, -5);
                if (!stem.trim()) continue;
                if (!Object.hasOwn(result.glsl, stem)) defineOwn(result.glsl, stem, {});
                if (result.glsl[stem] && typeof result.glsl[stem] === 'object') result.glsl[stem].f = 1;
            }
        }
    }

    const wgslDir = join(effectDir, 'wgsl');
    if (isDirectory(wgslDir)) {
        for (const name of readdirSync(wgslDir).sort()) {
            const fullPath = join(wgslDir, name);
            if (!isRegularFile(fullPath)) continue;
            if (name.endsWith('.wgsl')) {
                const stem = name.slice(0, -5);
                if (!stem.trim()) continue;
                defineOwn(result.wgsl, stem, 1);
            }
        }
    }

    if (!Object.keys(result.glsl).length) delete result.glsl;
    if (!Object.keys(result.wgsl).length) delete result.wgsl;

    return result;
}

function denseOwnArray(values) {
    const dense = [];
    for (let i = 0; i < values.length; i++) {
        if (Object.hasOwn(values, i)) dense.push(values[i]);
    }
    return dense;
}

function sortKeys(obj) {
    if (Array.isArray(obj)) {
        return denseOwnArray(obj).map(sortKeys);
    }
    if (obj && typeof obj === 'object') {
        const sorted = {};
        for (const key of Object.keys(obj).sort()) {
            defineOwn(sorted, key, sortKeys(obj[key]));
        }
        return sorted;
    }
    return obj;
}

/**
 * The manifest of the effects under `effectsRoot`, with its keys sorted, as
 * main() writes it.
 */
export async function buildManifest(effectsRoot = EFFECTS_ROOT, options = {}) {
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('buildManifest requires a non-empty effectsRoot path string without NUL bytes');
    }
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('buildManifest options must be a plain object');
    }
    const opts = isPlainObject(options) ? options : {};
    const optExportShapes = ownProp(opts, 'exportShapes');
    const optAllowLegacyCatalog = ownProp(opts, 'allowLegacyCatalog');
    if (optExportShapes !== undefined && (!optExportShapes || typeof optExportShapes.get !== 'function')) {
        throw new TypeError('buildManifest exportShapes must be a Map');
    }
    if (optAllowLegacyCatalog !== undefined && typeof optAllowLegacyCatalog !== 'boolean') {
        throw new TypeError('buildManifest allowLegacyCatalog must be a boolean');
    }
    if (!isDirectory(effectsRoot)) {
        throw new Error(`buildManifest requires an existing effectsRoot directory: ${effectsRoot}`);
    }
    const exportShapes = optExportShapes ?? baselineExportShapes().shapes;
    const allowLegacyCatalog = optAllowLegacyCatalog ?? false;
    assertNativeCatalogIfRetired(effectsRoot, { allowLegacyCatalog });
    const manifest = {};
    const shapes = exportShapes;

    const namespaces = [
        'abstract', 'classicNoisedeck', 'clouds', 'filter', 'filter3d', 'flows', 'fractals', 'materials',
        'mixer', 'nano', 'points', 'render', 'retro', 'scenery', 'synth', 'synth3d', 'tiles', 'vj',
    ];

    for (const namespace of namespaces) {
        const nsDir = childPath(effectsRoot, namespace);
        if (!isDirectory(nsDir)) continue;

        const entries = readdirSync(nsDir).sort();
        for (const entry of entries) {
            const effectDir = childPath(nsDir, entry);
            if (!isDirectory(effectDir)) continue;
            const defJsPath = childPath(effectDir, 'definition.js');
            const defJsonPath = childPath(effectDir, 'definition.json');
            const hasDefJs = isRegularFile(defJsPath);
            const hasDefJson = isRegularFile(defJsonPath);
            if (!hasDefJs && !hasDefJson) continue;

            const effectId = `${namespace}/${entry}`;
            const effectManifest = scanEffect(effectDir);

            // The effect's metadata, from its definition.json or its legacy
            // definition.js, through the catalog reader.
            const definition = await readCatalogMetadata(effectDir, { exportShapes: shapes, allowLegacyCatalog: allowLegacyCatalog ? true : undefined });
            const safeDef = isPlainObject(definition) ? definition : {};

            const description = text(ownProp(safeDef, 'description'));
            if (description) effectManifest.description = description;

            effectManifest.starter = isStarterEffect(safeDef);

            const externalTexture = text(ownProp(safeDef, 'externalTexture'));
            if (externalTexture) effectManifest.externalTexture = externalTexture;

            const externalMesh = text(ownProp(safeDef, 'externalMesh'));
            if (externalMesh) effectManifest.externalMesh = externalMesh;

            const rawGlobals = ownProp(safeDef, 'globals');
            const globals = isPlainObject(rawGlobals) ? rawGlobals : null;
            const rawAliases = ownProp(safeDef, 'paramAliases');
            const aliases = isPlainObject(rawAliases) ? rawAliases : null;
            const texAlias = aliases && Object.hasOwn(aliases, 'tex') && typeof aliases.tex === 'string'
                ? aliases.tex
                : null;
            const texGlobal = globals && Object.hasOwn(globals, 'tex')
                ? globals.tex
                : (globals && texAlias && Object.hasOwn(globals, texAlias) ? globals[texAlias] : undefined);
            if (ownProp(texGlobal, 'type') === 'surface') effectManifest.hasTex = true;

            const tags = ownProp(safeDef, 'tags');
            if (Array.isArray(tags) && tags.length) {
                const denseTags = denseOwnArray(tags);
                if (denseTags.length) effectManifest.tags = denseTags;
            }

            if (ownProp(safeDef, 'hidden') === true) {
                effectManifest.hidden = true;
                const deprecatedBy = text(ownProp(safeDef, 'deprecatedBy'));
                if (deprecatedBy) effectManifest.deprecatedBy = deprecatedBy;
            }

            if (hasDefJson) {
                try {
                    const rawDef = JSON.parse(readFileSync(defJsonPath, 'utf8'));
                    const rawIncludes = ownProp(rawDef, 'includes');
                    if (Array.isArray(rawIncludes) && rawIncludes.length > 0) {
                        const denseIncludes = denseOwnArray(rawIncludes);
                        if (denseIncludes.length > 0) effectManifest.includes = denseIncludes;
                    }
                } catch {
                    // Invalid JSON is reported by readCatalogMetadata above.
                }
            }

            defineOwn(manifest, effectId, effectManifest);
        }
    }

    return sortKeys(manifest);
}

export function parseGenerateShaderManifestArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseGenerateShaderManifestArgs requires an argument array');
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings');
        }
    }
    if (args.length > 0) {
        throw new Error(`Unknown argument: ${args[0]}`);
    }
    return {};
}

async function main() {
    try {
        parseGenerateShaderManifestArgs(process.argv.slice(2));
    } catch (error) {
        console.error(error?.message || String(error));
        process.exit(2);
    }
    const manifest = await buildManifest();
    writeFileSync(OUTPUT_FILE, JSON.stringify(manifest));
    console.log(`Generated ${OUTPUT_FILE} (${Object.keys(manifest).length} effects)`);
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false;
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
}

if (isDirectEntry()) {
    main().catch((error) => {
        console.error(error?.stack || error?.message || String(error));
        process.exit(1);
    });
}
