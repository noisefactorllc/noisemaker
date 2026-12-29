#!/usr/bin/env node
/**
 * W26 Section 4 surface and maintained-port / universal-kit compatibility check.
 *
 * Usage:
 *   node shaders/scripts/check-scene-composition-surface.mjs --feature fog --ports maintained --kits universal
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { FEATURES, SURFACE } from '../src/stability.js'
import { SCENE_CALL_KINDS, compileScene } from '../src/rendering/scene-compiler.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { unparse } from '../src/lang/unparser.js'
import { compile } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { readEffectDefinition } from '../../scripts/lib/portable-catalog.mjs'

import { registerStudyOps } from '../tests/helpers/scene-studies.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
registerStudyOps(registerOp, registerStarterOps, id =>
    readEffectDefinition(path.join(ROOT, 'shaders/effects', id)).definition)
const FIXTURES_DIR = path.join(ROOT, 'shaders/tests/fixtures/scene-composition')

const MAINTAINED_PORTS = Object.freeze([
    'noisemaker-for-cpp',
    'noisemaker-for-csharp',
    'noisemaker-for-godot',
    'noisemaker-for-unity',
    'noisemaker-for-blender',
    'noisemaker-for-touchdesigner'
])

const UNIVERSAL_KITS = Object.freeze([
    'web-esm',
    'web-iife',
    'babylon',
    'three',
    'unity-graph',
    'godot-shader'
])

const FEATURE_SPECS = Object.freeze({
    signals: {
        stabilityId: 'scene.signals',
        sceneCalls: [],
        sceneValues: ['map', 'snoise'],
        grammar: ['SceneSignal'],
        nodeTypes: [],
        modules: ['scene/signals.js', 'scene/signal-noise.js', 'scene/signal-shaders.js', 'scene/signal-specs.js'],
        fixtures: ['signals-map.dsl', 'signals-expression.dsl', 'signals-snoise.dsl', 'signals-periodic.dsl', 'signals-errors.dsl'],
        portAdaptations: [
            'Preserve native arithmetic, real division, truncating remainder, map ranges and normalized time in scene fields.',
            'Match the seed hash, wrapped lattice permutation and float32 simplex evaluation for snoise.'
        ],
        kitAdaptations: ['Evaluate real-unit signals at the same phase for every exported tile and cubemap face.']
    },
    statefulSignals: {
        stabilityId: 'scene.statefulSignals',
        sceneCalls: [],
        sceneValues: ['interp', 'smooth', 'inertia', 'pulse', 'hold', 'counter', 'integrate', 'select'],
        grammar: ['StatefulSignal'],
        nodeTypes: [],
        modules: ['scene/stateful-signals.js'],
        fixtures: ['signals-stateful.dsl', 'signals-smooth-filter.dsl'],
        invalidFixtures: ['signals-stateful-errors.dsl'],
        portAdaptations: ['Keep signal history by _id on the fixed simulation grid and preserve the smooth filter.'],
        kitAdaptations: ['Sample each step once across repeated views, tiles and paused redraws.']
    },
    colors: {
        stabilityId: 'scene.colors',
        sceneCalls: [],
        sceneValues: ['hsl', 'colorMix'],
        grammar: ['SceneColor'],
        nodeTypes: [],
        modules: ['scene/colors.js'],
        fixtures: ['colors-hsl.dsl', 'colors-mix.dsl'],
        portAdaptations: [
            'Use turns, positive half-turn ties and chromatic hue for gray endpoints. Return linear RGB.',
            'For HSL blends, extend the unit sRGB interval to include both endpoints, normalize together and restore the interval after mixing.'
        ],
        kitAdaptations: ['Preserve linear, sRGB and HSL mixing spaces and apply the scene output transform once.']
    },
    hierarchy2: {
        stabilityId: 'scene.hierarchy2',
        sceneCalls: [],
        grammar: ['SceneProjection', 'GroupView'],
        nodeTypes: [],
        modules: ['scene/hierarchy.js'],
        fixtures: ['camera-ortho.dsl', 'camera-parented.dsl', 'light-parented.dsl', 'camera-relief.dsl'],
        invalidFixtures: ['hierarchy-invalid.dsl'],
        portAdaptations: [
            'Keep camera fields local. Resolve one camera recursively and apply the group matrix to points and its inverse transpose to directions.',
            'Project orthographic geometry, parallel volume rays, lighting, fog and reflections with the scene view. Retain perspective cube faces.'
        ],
        kitAdaptations: [
            'Carry scene projection and camera and light parent indices through the exported scene without extending the program camera.'
        ]
    },
    fog: {
        stabilityId: 'scene.fog',
        sceneCalls: ['fog'],
        grammar: ['FogCall'],
        nodeTypes: ['fog'],
        modules: ['scene/fog.js'],
        fixtures: ['fog-linear.dsl', 'fog-exp.dsl', 'fog-exp2.dsl', 'fog-bound.dsl'],
        portAdaptations: [
            'Scene compiler / IR: add optional scene-level `fog` object ({ mode, distance, color, near, far, density }) and `SCENE_CALL_KINDS.fog = sceneLevel`.',
            'Deferred lighting shader (GLSL/WGSL/HLSL/MSL): add u_fogMode, u_fogDistanceMode, u_fogColor, u_fogNear, u_fogFar, u_fogDensity, u_viewMatrix; reconstruct viewPos = (u_viewMatrix * vec4(worldPos, 1)).xyz; blend in linear light before output transform; skip when depth <= 0 or u_probeCapture > 0.5.',
            'Scene bindings: hoist and evaluate osc/midi/audio descriptors on fog near, far, density, and color[0..2].'
        ],
        kitAdaptations: [
            'Universal kits consuming scene DSL / deferred renderer: forward `fog` IR and fog uniforms to lighting pass; no Portable v2 schema expansion (scene-only experimental feature under `scene.fog`).'
        ]
    },
    gi: {
        stabilityId: 'scene.gi',
        sceneCalls: ['gi'],
        grammar: ['GiCall'],
        nodeTypes: ['gi'],
        modules: ['scene/gi.js', 'rendering/gi-emitters.js', 'rendering/gi-renderer.js', 'rendering/gi-shaders.js', 'rendering/light-kernel.js'],
        fixtures: ['gi-lamps.dsl', 'gi-bounce.dsl', 'gi-views.dsl', 'gi-bound.dsl', 'gi-volume.dsl'],
        invalidFixtures: ['gi-errors.dsl'],
        portAdaptations: [
            'Scene compiler / IR: add an optional scene-level `gi` object ({ mode, intensity, radius }), absent without gi(), and `SCENE_CALL_KINDS.gi = sceneLevel`. Count its guide as one view in the instanced vertex budget unless intensity is a literal 0.',
            'Renderer: choose the area lights in scene order and copies in index order, up to MAX_EMITTERS, and write their emission below 0 into the G-buffer. Draw the guide view, light it without specular light, fog and SSAO, gather, filter twice, and merge in the lighting pass before fog.',
            'Shaders: take shared/gi and shared/emitter from the pinned Hub tree without change. Keep the depth of the light targets in 32 bits.',
            'Scene bindings: hoist and evaluate osc/midi/audio descriptors on gi intensity and radius.'
        ],
        kitAdaptations: [
            'Universal kits consuming scene DSL / deferred renderer: forward `gi` IR; no Portable v2 schema expansion (scene-only experimental feature under `scene.gi`).'
        ]
    },
    deform: {
        stabilityId: 'scene.deform',
        sceneCalls: ['deform'],
        grammar: ['DeformLink'],
        nodeTypes: [],
        modules: ['rendering/deform-shaders.js'],
        fixtures: ['deform-twist.dsl', 'deform-wave.dsl', 'deform-noise.dsl'],
        invalidFixtures: ['deform-errors.dsl'],
        portAdaptations: [
            'Transform positions and reconstruct normals in object space before applying the model or instance matrix.',
            'Preserve independent draw settings, static noise seeds and height map surface reads.'
        ],
        kitAdaptations: [
            'Retain the deformation link on the mesh in opaque and forward draws.'
        ]
    },
    echo: {
        stabilityId: 'scene.echo',
        sceneCalls: ['echo'],
        grammar: ['EchoCall'],
        nodeTypes: ['echo'],
        modules: ['scene/echo.js'],
        fixtures: ['echo-trail.dsl', 'echo-clamp.dsl'],
        invalidFixtures: ['echo-errors.dsl'],
        portAdaptations: [
            'Sample the template at each lagged loop phase. Preserve draw order, decay and nested instance limits.'
        ],
        kitAdaptations: [
            'Retain echo timing and isolated material and transform bindings when exporting a scene.'
        ]
    },
    scatter: {
        stabilityId: 'scene.scatter',
        sceneCalls: ['scatter'],
        grammar: ['ScatterCall'],
        nodeTypes: ['scatter'],
        modules: ['scene/scatter.js', 'scene/scatter-weighted.js', 'scene/scatter-stream.js', 'scene/scatter-birth.js'],
        fixtures: ['scatter-grid.dsl', 'scatter-ring.dsl', 'scatter-filter.dsl'],
        invalidFixtures: ['scatter-errors.dsl'],
        portAdaptations: [
            'Sample by seed, scatter occurrence and ordinal. Apply one placement to the whole template and include nested copies in instance limits.',
            'Preserve storage order, live slot identity and empty weighted selections across draws.'
        ],
        kitAdaptations: [
            'Resolve scatter in its scene context and preserve the 2D filter in ordinary chains.'
        ]
    },
    nonSolid: {
        stabilityId: 'scene.nonSolid',
        sceneCalls: ['billboard', 'sprite', 'line', 'ribbon', 'wireframe'],
        grammar: ['NonSolidCall', 'WireframeLink'],
        nodeTypes: [],
        modules: ['geometry/non-solid.js'],
        fixtures: ['non-solid-billboard.dsl', 'non-solid-ribbon.dsl', 'non-solid-wireframe.dsl'],
        invalidFixtures: ['non-solid-errors.dsl'],
        portAdaptations: [
            'Lower quads and path calls to mesh nodes. Keep local widths, degree twist, transported path frames and unique triangle edges.',
            'Draw both sides with the chosen material. Orient billboards using the main view and preserve sprite transforms.'
        ],
        kitAdaptations: [
            'Preserve scene calls and the wireframe link in the scene DSL, including transparent materials.'
        ]
    },
    transparency: {
        stabilityId: 'scene.transparency',
        sceneCalls: ['blend'],
        grammar: ['MaterialBlend'],
        nodeTypes: [],
        modules: ['rendering/forward-shaders.js'],
        fixtures: ['transparency-alpha.dsl', 'transparency-add.dsl'],
        invalidFixtures: ['transparency-errors.dsl'],
        portAdaptations: [
            'Scene materials: retain alpha or additive blending and bound opacity on meshes and copies.',
            'Draw in scene order after reflections and before tone mapping. Test against opaque depth without writing it.'
        ],
        kitAdaptations: [
            'Preserve the blend term on solid and surface materials in scene DSL. No Portable v2 schema change.'
        ]
    },
    shadow: {
        stabilityId: 'scene.shadow',
        sceneCalls: [],
        grammar: ['LightShadow'],
        nodeTypes: [],
        modules: ['rendering/shadow-fit.js', 'rendering/shadow-renderer.js', 'rendering/shadow-shaders.js'],
        fixtures: ['shadow-sun.dsl', 'shadow-lights.dsl', 'shadow-views.dsl', 'shadow-volume.dsl', 'shadow-bound.dsl'],
        invalidFixtures: ['shadow-errors.dsl'],
        portAdaptations: [
            'Scene compiler / IR: accept a literal boolean `shadow` on directional lights only, keep `shadow: true` on the light and drop `false`. Refuse more than MAX_SHADOWED_LIGHTS at the extra light. Count one view for each in the instanced vertex budget.',
            'Fit: take the box of each mesh from its packed vertices, each copy and each volume cube. Set aside large flat meshes that clear one another, fit the square to the rest, and round its size and its middle as ShadowView does, in 64-bit numbers. The depth range ends 192 texels behind the last box.',
            'Renderer: draw every mesh without culling and every volume into one 2048 by 2048 map for each light, before the probe and the G-buffer, with the copies, materials and area lights of the main view. The map holds in 32 bits how far the first surface lies before the end of the range. A port that stores plain depth must treat an empty texel apart.',
            'G-buffer shaders of meshes, copies and volumes: in a scene with a shadowed light, compare 4 by 4 texels of each map with the planes of the shading normal and of the facet, at the place that the stage draws. Write the shares of two lights beside the depth, 12 bits for each, as one whole number.',
            'Deferred lighting shader: multiply each shadowed light by its share, in the main view, the mirrored view, probe and cubemap faces and the guide of gi().'
        ],
        kitAdaptations: [
            'Universal kits consuming scene DSL / deferred renderer: forward `shadow` on lights; no Portable v2 schema expansion (scene-only experimental feature under `scene.shadow`).'
        ]
    },
    bindings2: {
        stabilityId: 'scene.bindings2',
        sceneCalls: [],
        sceneValues: ['vec2'],
        grammar: [],
        nodeTypes: [],
        modules: ['scene/binding-specs.js'],
        fixtures: ['bindings-fog.dsl', 'bindings-light.dsl', 'bindings-material.dsl', 'bindings-volume-scene.dsl'],
        portAdaptations: [
            'Scene compiler & bindings: accept osc/midi/audio descriptors on the closed §3.7 table (light.pos/dir/color, solid.color, surface.tint/uvScale/uvOffset, pbr.metallic/roughness, emit.strength, environment.intensity, volume.threshold, scene.ambient/exposure/reflections/background/sky/ground/ssao/ssaoRadius, fog.*) with vec2/vec3 component bindings and implicit scalar-broadcast rejection.',
            'Evaluated-tuple validation: validate complete evaluated bindings before GPU upload (zero light direction, crossed linear fog planes, singular bound parent transforms, non-finite scalars) and report field + scope deterministically.',
            'Audio requirement discovery: keep sceneIR immutable after SceneTree construction so audio capture requirements deduplicate across repeated named channels and preserve needsRaw.'
        ],
        kitAdaptations: [
            'Universal kits consuming scene DSL / runtime bindings: evaluate expanded §3.7 scene bindings with identical normalized [0,1] -> real-unit mapping and host-input offline fallback; no Portable v2 schema expansion (scene-only experimental feature under `scene.bindings2`).'
        ]
    },
    geometry2: {
        stabilityId: 'scene.geometry2',
        sceneCalls: [],
        grammar: ['ExtendedMeshPrimitive', 'LoadedMeshRef'],
        nodeTypes: [],
        modules: [],
        fixtures: [
            'geometry-primitives2.dsl', 'geometry-grid.dsl', 'geometry-loaded-obj.dsl',
            'geometry-loaded-gltf.dsl', 'geometry-instanced-loaded.dsl'
        ],
        portAdaptations: [
            'Validate the four primitive parameter sets, preserve bare mesh references and support instanced geometry with matching winding, normals and UVs, including the +Z grid and icosphere seam.',
            'Resolve complete OBJ and glTF generations before drawing. Reject empty or overflowing slots and retain the compiled generation through all views, exports and failed reloads.'
        ],
        kitAdaptations: [
            'Web kits use the bundled scene runtime. Load mesh assets before compiling references. Native kits need matching geometry builders, immutable slot resolution and instanced draws in their ports.'
        ]
    },
    replicate: {
        stabilityId: 'scene.instancing',
        sceneCalls: ['replicate'],
        grammar: ['ReplicateCall'],
        nodeTypes: ['replicate'],
        modules: ['scene/replicate.js', 'rendering/mesh-instancing.js'],
        fixtures: ['replicate-line.dsl', 'replicate-ring.dsl', 'replicate-nested.dsl',
            'replicate-limits.dsl', 'replicate-volume-error.dsl'],
        portAdaptations: [
            'Preserve template ids and nested copy indices. Compose scale, orientation, origin, orbital rotation and translation in order, then apply the parent transform.',
            'Match curve endpoints, signed step powers, instancing budgets and mirrored culling. Reject volumes and invalid composed transforms before upload.'
        ],
        kitAdaptations: [
            'Web kits use the bundled scene runtime. Native kits require matching replicate expansion and instanced mesh draws in the host port.'
        ]
    },
    instancing: {
        stabilityId: 'scene.instancing',
        sceneCalls: [],
        grammar: [],
        nodeTypes: [],
        modules: ['rendering/mesh-instancing.js'],
        fixtures: ['instancing-basic.dsl'],
        portAdaptations: [
            'Backend triangle draw dispatch: support explicit positive integer `instanceCount` via drawArraysInstanced (WebGL2/GL) or draw(vertexCount, instanceCount) (WebGPU/Metal/Vulkan/D3D), splitting valid batches at 16,384 instances per draw.',
            'Scene instance storage: allocate one backend-owned growable RGBA32F texture or structured buffer per compiled scene (12 RGBA32F texels per record: world mat4, inverse-transpose normal mat4, color/emission, metallic/roughness, UV scale/offset, 4 custom scalar slots), reused across frames and released on scene disposal.',
            'Batching and limits: key instanced batches on geometry, material shader, albedo texture, effective cull mode, and reflector/clip mode; diagnose >65,535 instances/scene, >4 nested scopes, >256 batch keys, and singular/non-finite transforms before GPU allocation or upload.',
            'Negative-determinant culling: swap front/back face culling when the composed linear transform determinant is negative while keeping `none` unchanged; include effective cull mode in the batch key without altering backend winding conventions.'
        ],
        kitAdaptations: [
            'Web universal kits (web-esm, web-iife, babylon, three): inherit instanced mesh rendering directly from the bundled browser runtime with no Portable v2 schema expansion.',
            'Native universal kits (unity-graph, godot-shader): require matching port instancing runtime support (shared instance buffer/texture layout, 16,384-per-draw batch split, negative-determinant cull flip) before exporting instanced scenes natively.'
        ]
    },
    iterate: {
        stabilityId: 'scene.instancing',
        sceneCalls: ['iterate'],
        grammar: ['IterateCall', 'IterateBinder'],
        nodeTypes: ['iterate'],
        modules: ['scene/replicate.js', 'rendering/mesh-instancing.js'],
        fixtures: ['iterate-grid.dsl', 'iterate-nested.dsl', 'iterate-material.dsl', 'iterate-print.dsl'],
        invalidFixtures: ['iterate-scope-errors.dsl'],
        portAdaptations: [
            'Scene compiler / DSL: support `iterate(binder: count, ...children)` with compile-time integer count 1..65535 and lexical binder properties `binder.index` (0..count-1), `binder.pos` (index / max(count - 1, 1)), and `binder.count` (count); diagnose unknown, escaped, shadowed, and assigned binders with source positions.',
            'Subtree and budget validation: accept mesh-only subtrees (`mesh`, `group`, `replicate`, nested `iterate`), reject `volume`, `camera`, `light`, `environment`, `fog`, and `.reflector()` anywhere inside (including through `group` or `part`), preserve group material inheritance and child overrides, and share the scene instancing caps (65,535 instances/scene, 4 nested scopes, 256 batch keys, 268,435,456 submitted vertices across views, and float32 world-matrix invertibility before upload) with `replicate()`.',
            'Unparser: preserve the authored binder name (`iterate(i: N, ...)`) and binder arithmetic expressions idempotently.'
        ],
        kitAdaptations: [
            'Web universal kits (web-esm, web-iife, babylon, three): inherit compiled `iterate()` instanced mesh streams directly from the bundled scene compiler and runtime with no Portable v2 schema expansion.',
            'Native universal kits (unity-graph, godot-shader): require matching port `iterate()` expansion and instanced mesh runtime support before exporting iterated scenes natively.'
        ]
    }
})

const SURFACE_USAGE = `Usage: node shaders/scripts/check-scene-composition-surface.mjs --feature <${Object.keys(FEATURE_SPECS).join('|')}|all> [--ports <scope>] [--kits <scope>] [--help]`

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

export function parseSurfaceCheckArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseSurfaceCheckArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    if (argv.includes('--help') || argv.includes('-h')) {
        return { help: true }
    }
    const out = { feature: null, ports: 'maintained', kits: 'universal' }
    const seen = new Set()
    const readValue = (flag, index) => {
        if (seen.has(flag)) {
            throw new Error(`Duplicate flag: ${flag}`)
        }
        seen.add(flag)
        const value = index + 1 < argv.length ? argv[index + 1] : undefined
        if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
            throw new Error(`Unknown or incomplete argument: ${flag}`)
        }
        if (value.includes('\0')) {
            throw new Error(`${flag} value must be without NUL bytes`)
        }
        return value
    }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--feature') {
            out.feature = readValue('--feature', i++)
        } else if (arg === '--ports') {
            out.ports = readValue('--ports', i++)
        } else if (arg === '--kits') {
            out.kits = readValue('--kits', i++)
        } else {
            throw new Error(`Unknown or incomplete argument: ${arg}`)
        }
    }
    if (!out.feature) throw new Error('--feature is required (e.g. --feature fog or --feature all)')
    validateSelectors(out.ports, out.kits)
    return out
}

function validateSelectors(ports, kits) {
    if (ports !== 'maintained' && !MAINTAINED_PORTS.includes(ports)) {
        throw new Error(`Unknown port selector '${ports}' (known: ${MAINTAINED_PORTS.join(', ')}, maintained)`)
    }
    if (kits !== 'universal' && !UNIVERSAL_KITS.includes(kits)) {
        throw new Error(`Unknown kit selector '${kits}' (known: ${UNIVERSAL_KITS.join(', ')}, universal)`)
    }
}

export function runSceneCompositionSurfaceCheck(args) {
    if (!isRecord(args)) {
        throw new TypeError('runSceneCompositionSurfaceCheck requires an options object with a non-empty string feature without NUL bytes')
    }
    const feature = ownProp(args, 'feature')
    if (typeof feature !== 'string' || !feature.trim() || feature.includes('\0')) {
        throw new TypeError('runSceneCompositionSurfaceCheck requires an options object with a non-empty string feature without NUL bytes')
    }
    const rawPorts = ownProp(args, 'ports')
    if (rawPorts !== undefined && (typeof rawPorts !== 'string' || !rawPorts.trim() || rawPorts.includes('\0'))) {
        throw new TypeError('runSceneCompositionSurfaceCheck ports must be a non-empty string without NUL bytes')
    }
    const rawKits = ownProp(args, 'kits')
    if (rawKits !== undefined && (typeof rawKits !== 'string' || !rawKits.trim() || rawKits.includes('\0'))) {
        throw new TypeError('runSceneCompositionSurfaceCheck kits must be a non-empty string without NUL bytes')
    }
    const ports = rawPorts ?? 'maintained'
    const kits = rawKits ?? 'universal'
    validateSelectors(ports, kits)
    const selected = feature === 'all' ? Object.keys(FEATURE_SPECS) : [feature]

    const errors = []
    const report = {
        feature,
        portsScope: ports,
        kitsScope: kits,
        maintainedPorts: ports === 'maintained' ? MAINTAINED_PORTS : [ports],
        universalKits: kits === 'universal' ? UNIVERSAL_KITS : [kits],
        features: {}
    }

    for (const name of selected) {
        const spec = Object.hasOwn(FEATURE_SPECS, name) ? FEATURE_SPECS[name] : null
        if (!spec) {
            errors.push(`Unknown feature selector '${name}' (known: ${Object.keys(FEATURE_SPECS).join(', ')}, all)`)
            continue
        }

        const stability = Object.hasOwn(FEATURES, spec.stabilityId) ? FEATURES[spec.stabilityId] : undefined
        if (stability !== 'experimental' && stability !== 'stable') {
            errors.push(`FEATURES['${spec.stabilityId}'] is missing in shaders/src/stability.js`)
        }
        for (const call of spec.sceneCalls) {
            if (!Object.hasOwn(SURFACE.sceneCalls, call) || SURFACE.sceneCalls[call] !== spec.stabilityId) {
                errors.push(`SURFACE.sceneCalls.${call} must map to '${spec.stabilityId}'`)
            }
            if (!Object.hasOwn(SCENE_CALL_KINDS, call)) {
                errors.push(`SCENE_CALL_KINDS.${call} is missing in scene-compiler.js`)
            }
        }
        for (const val of spec.sceneValues ?? []) {
            if (!Object.hasOwn(SURFACE.sceneValues, val) || SURFACE.sceneValues[val] !== spec.stabilityId) {
                errors.push(`SURFACE.sceneValues.${val} must map to '${spec.stabilityId}'`)
            }
        }
        for (const prod of spec.grammar ?? []) {
            if (!Object.hasOwn(SURFACE.grammar, prod) || SURFACE.grammar[prod] !== spec.stabilityId) {
                errors.push(`SURFACE.grammar.${prod} must map to '${spec.stabilityId}'`)
            }
        }
        for (const nodeType of spec.nodeTypes) {
            if (!Object.hasOwn(SURFACE.nodeTypes, nodeType) || SURFACE.nodeTypes[nodeType] !== spec.stabilityId) {
                errors.push(`SURFACE.nodeTypes.${nodeType} must map to '${spec.stabilityId}'`)
            }
        }
        for (const mod of spec.modules) {
            if (!Object.hasOwn(SURFACE.modules, mod) || SURFACE.modules[mod] !== spec.stabilityId) {
                errors.push(`SURFACE.modules['${mod}'] must map to '${spec.stabilityId}'`)
            }
            const full = path.join(ROOT, 'shaders/src', mod)
            if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
                const hint = mod.endsWith('light-kernel.js') ? '. Run npm run prepare:effects' : ''
                errors.push(`Declared module missing on disk: shaders/src/${mod}${hint}`)
            }
        }

        if (name === 'scatter') {
            for (const [layout, source] of [['mask', 'o1'], ['height', 'o1'], ['volume', 'vol1'], ['points', 'xyz0']]) {
                const code = 'search synth\nscene(scatter(layout: "' + layout + '", source: ' + source + ', count: 2, mesh("box"))).write(o0)'
                const compiled = compile(code)
                const reopened = compile(unparse(compiled))
                const restored = compileScene(reopened)
                if (compiled.diagnostics.length || reopened.diagnostics.length || restored.nodes[0].layout !== layout ||
                    restored.nodes[0].source !== source || createReplicationPlan(restored).budget.totalInstances !== 2) {
                    errors.push('Lost scatter source or count for ' + layout)
                }
            }
        }

        const fixtureResults = []
        for (const fixture of spec.fixtures) {
            const fixturePath = path.join(FIXTURES_DIR, fixture)
            if (!fs.existsSync(fixturePath) || !fs.statSync(fixturePath).isFile()) {
                errors.push(`Missing required fixture: shaders/tests/fixtures/scene-composition/${fixture}`)
                continue
            }
            const src = fs.readFileSync(fixturePath, 'utf8')
            const compiled = compile(src)
            if (compiled.diagnostics.length > 0) {
                errors.push(`Fixture ${fixture} failed validation: ${JSON.stringify(compiled.diagnostics)}`)
                continue
            }
            if (fixture === 'replicate-volume-error.dsl' || fixture === 'signals-errors.dsl') {
                const expected = fixture === 'signals-errors.dsl' ? 'map() from range has zero width'
                    : 'replicate()/iterate() does not support volume() in Phase 1'
                let diagnostic
                try { compileScene(compiled) } catch (error) { diagnostic = error.message }
                if (!diagnostic?.includes(expected)) errors.push(`Fixture ${fixture} expected ${expected}, got ${diagnostic}`)
                fixtureResults.push({ fixture, diagnostic })
                continue
            }
            const ir = compileScene(compiled)
            if (name === 'replicate') {
                const copies = ir.nodes.filter(n => n.type === 'replicate').map(n => n.copies)
                if (!copies.length) errors.push(`Fixture ${fixture} lost its replicate scope`)
                fixtureResults.push({ fixture, copies })
                continue
            }
            if (name === 'geometry2') {
                const meshes = ir.nodes.filter(n => n.type === 'mesh').map(n => n.meshRef ?? n.meshType)
                if (!meshes.length) errors.push(`Fixture ${fixture} lost its meshes`)
                fixtureResults.push({ fixture, meshes })
                continue
            }
            if (name === 'hierarchy2') {
                const groupedLights = ir.lights.filter(light => light.parent != null).length
                if ((fixture === 'camera-ortho.dsl' && ir.camera.projection !== 'orthographic') ||
                    (fixture === 'camera-parented.dsl' && ir.camera.parent == null) ||
                    (fixture === 'light-parented.dsl' && !groupedLights) ||
                    (fixture === 'camera-relief.dsl' && (!groupedLights || !ir.fog ||
                        !ir.nodes.some(n => n.type === 'volume') || !ir.nodes.some(n => n.type === 'mesh')))) {
                    errors.push(`Fixture ${fixture} lost its scene hierarchy`)
                }
                fixtureResults.push({ fixture, projection: ir.camera.projection ?? 'perspective',
                    cameraParent: ir.camera.parent ?? null, groupedLights })
                continue
            }
            if (name === 'iterate') {
                const scopes = ir.nodes.filter(n => n.type === 'iterate').map(n => n.count)
                const meshes = ir.nodes.filter(n => n.type === 'mesh')
                const { budget } = createReplicationPlan(ir)
                if (!scopes.length || !meshes.length || budget.totalInstances === 0) {
                    errors.push(`Fixture ${fixture} produced no instanced meshes`)
                }
                fixtureResults.push({
                    fixture,
                    ok: true,
                    templateCount: meshes.length,
                    instanceCount: budget.totalInstances
                })
                continue
            }
            if (name === 'deform') {
                const modes = ir.nodes.filter(n => n.deform).map(n => n.deform.mode)
                const expected = {
                    'deform-twist.dsl': ['twist', 'bend', 'taper'],
                    'deform-wave.dsl': ['wave'],
                    'deform-noise.dsl': ['noise']
                }[fixture]
                if (modes.join() !== expected.join()) errors.push(`Fixture ${fixture} lost its deformation`)
                fixtureResults.push({ fixture, modes })
                continue
            }
            if (name === 'echo') {
                const text = unparse(compiled)
                const reopened = compile(text)
                const restored = compileScene(reopened)
                const node = restored.nodes[0]
                const count = createReplicationPlan(restored).budget.totalInstances
                if (reopened.diagnostics.length || unparse(reopened) !== text ||
                    node.type !== 'echo' || JSON.stringify(node.options) !== JSON.stringify(ir.nodes[0].options) ||
                    count !== (fixture === 'echo-clamp.dsl' ? 6 : 3)) {
                    errors.push('Lost echo options or copies on round trip in ' + fixture)
                }
                fixtureResults.push({ fixture, count })
                continue
            }
            if (name === 'statefulSignals') {
                const text = unparse(compiled)
                const reopened = compile(text)
                if (reopened.diagnostics.length || unparse(reopened) !== text ||
                    JSON.stringify(compileScene(reopened).nodes) !== JSON.stringify(ir.nodes)) {
                    errors.push('Lost a stateful signal on round trip in ' + fixture)
                }
                if (fixture === 'signals-smooth-filter.dsl' &&
                    !reopened.plans.some(plan => plan.chain?.some(step => step.op === 'filter.smooth'))) {
                    errors.push('Lost the 2D smooth filter on round trip')
                }
            }
            if (name === 'scatter') {
                const text = unparse(compiled)
                const reopened = compile(text)
                const restored = compileScene(reopened)
                const expected = { 'scatter-grid.dsl': 8, 'scatter-ring.dsl': 4, 'scatter-filter.dsl': 3 }
                const count = createReplicationPlan(restored).budget.totalInstances
                if (reopened.diagnostics.length || unparse(reopened) !== text ||
                    JSON.stringify(restored.nodes) !== JSON.stringify(ir.nodes) || count !== expected[fixture]) {
                    errors.push(`Fixture ${fixture} lost scatter instances on round trip`)
                }
                if (fixture === 'scatter-filter.dsl') {
                    for (const program of [compiled, reopened]) {
                        const filter = program.plans[0].chain[1]
                        if (filter.op !== 'filter.scatter' || filter.args.radius !== 2 ||
                            restored.nodes[0].options.seed !== 42 || !Object.values(restored.materials).some(m => m.albedoSurface === 'o1')) {
                            errors.push('Mixed scatter fixture lost its chain filter, seed or surface')
                        }
                    }
                }
                fixtureResults.push({ fixture, count })
                continue
            }
            if (name === 'nonSolid') {
                const shapes = ir.nodes.filter(n => n.type === 'mesh').map(n =>
                    n.meshParams.wireframe ? 'wireframe' : n.meshType)
                const expected = {
                    'non-solid-billboard.dsl': ['billboard', 'sprite'],
                    'non-solid-ribbon.dsl': ['line', 'ribbon'],
                    'non-solid-wireframe.dsl': ['wireframe', 'wireframe']
                }[fixture]
                if (shapes.join() !== expected.join()) errors.push(`Fixture ${fixture} lost its geometry`)
                fixtureResults.push({ fixture, shapes })
                continue
            }
            if (name === 'transparency') {
                const modes = Object.values(ir.materials).filter(m => m.blend).map(m => m.blend.mode)
                const expected = fixture === 'transparency-add.dsl' ? 'add' : 'alpha'
                if (!modes.includes(expected)) errors.push(`Fixture ${fixture} lost its ${expected} blend`)
                fixtureResults.push({ fixture, modes })
                continue
            }
            if (name === 'gi' && !ir.gi) errors.push(`Fixture ${fixture} lost its gi()`)
            const shadowedLights = ir.lights.filter(light => light.shadow === true).length
            if (name === 'shadow' && !shadowedLights) errors.push(`Fixture ${fixture} lost its shadowed light`)
            fixtureResults.push({
                fixture,
                ok: true,
                ...(name === 'gi' && { gi: ir.gi ?? null }),
                ...(name === 'shadow' && { shadowedLights }),
                fogMode: ir.fog?.mode ?? null,
                fogDistance: ir.fog?.distance ?? null
            })
        }
        for (const badFixture of spec.invalidFixtures ?? []) {
            const fixturePath = path.join(FIXTURES_DIR, badFixture)
            if (!isRegularFile(fixturePath)) {
                errors.push(`Missing required invalid fixture: shaders/tests/fixtures/scene-composition/${badFixture}`)
                continue
            }
            const src = fs.readFileSync(fixturePath, 'utf8')
            const compiled = compile(src)
            let rejected = compiled.diagnostics.length > 0
            let diagnostic = compiled.diagnostics[0]?.message ?? null
            if (!rejected) {
                try {
                    compileScene(compiled)
                } catch (err) {
                    rejected = true
                    diagnostic = err.message
                }
            }
            if (!rejected) {
                errors.push(`Invalid fixture ${badFixture} unexpectedly compiled without diagnostic`)
                continue
            }
            fixtureResults.push({ fixture: badFixture, expectedError: true, diagnostic })
        }

        report.features[name] = {
            stabilityId: spec.stabilityId,
            stability,
            sceneCalls: spec.sceneCalls,
            nodeTypes: spec.nodeTypes,
            modules: spec.modules.map(m => `shaders/src/${m}`),
            fixtures: fixtureResults,
            requiredPortAdaptations: spec.portAdaptations,
            requiredKitAdaptations: spec.kitAdaptations
        }
    }

    return { report, errors }
}

export function isRegularFile(targetPath) {
    if (typeof targetPath !== 'string' || !targetPath || targetPath.includes('\0')) return false
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    let args
    try {
        args = parseSurfaceCheckArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        console.error(SURFACE_USAGE)
        process.exit(2)
    }
    if (args.help) {
        console.log(SURFACE_USAGE)
        process.exit(0)
    }
    const { report, errors } = runSceneCompositionSurfaceCheck(args)
    console.log(JSON.stringify(report, null, 2))
    if (errors.length > 0) {
        console.error('SURFACE CHECK FAILED:\n' + errors.map(e => `  - ${e}`).join('\n'))
        process.exit(1)
    }
}
