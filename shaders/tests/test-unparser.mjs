/**
 * Unit tests for the DSL unparser
 * Run with: node --input-type=module shaders/tests/test-unparser.mjs
 */

import { unparse, applyParameterUpdates, formatValue, unparseCall } from '../src/lang/unparser.js';
import assert from 'node:assert/strict';
import { compile } from '../src/lang/index.js';
import { ops, registerOp } from '../src/lang/ops.js';
import { registerStarterOps } from '../src/lang/validator.js';
import solid from '../effects/synth/solid/definition.js';
import tint from '../effects/filter/tint/definition.js';
import invert from '../effects/filter/invert/definition.js';
import noise from '../effects/synth/noise/definition.js';
import scale from '../effects/filter/scale/definition.js';
import heightmap from '../effects/synth3d/heightmap3d/definition.js';
import landscape from '../effects/render/renderLandscape3d/definition.js';
import Text from '../effects/filter/text/definition.js';
import { registerEffect } from '../src/runtime/registry.js';
import { ProgramState } from '../../demo/shaders/lib/program-state.js';
import media from '../effects/synth/media/definition.js';
import remap from '../effects/synth/remap/definition.js';
import grade from '../effects/filter/grade/definition.js';
import { CanvasRenderer } from '../src/renderer/canvas.js';
import { compileGraph } from '../src/runtime/compiler.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        console.log(`✓ ${name}`);
        passed++;
    } catch (err) {
        console.error(`✗ ${name}`);
        console.error(`  ${err.message}`);
        failed++;
    }
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message}\n  Expected: ${JSON.stringify(expected)}\n  Actual: ${JSON.stringify(actual)}`);
    }
}

function assertIncludes(str, substr, message) {
    if (!str.includes(substr)) {
        throw new Error(`${message}\n  String does not include: ${JSON.stringify(substr)}\n  Actual: ${JSON.stringify(str)}`);
    }
}

function assertNotIncludes(str, substr, message) {
    if (str.includes(substr)) {
        throw new Error(`${message}\n  String should not include: ${JSON.stringify(substr)}\n  Actual: ${JSON.stringify(str)}`);
    }
}

// Test 1: Basic unparse
test('Basic unparse with single effect', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        plans: [
            {
                chain: [
                    { op: 'synth.noise', args: { scale: 3 } }
                ],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    // 1-2 params stay inline, chain on separate lines with 2-space indent
    const expected = `search synth

noise(scale: 3)
  .write(o0)`;
    assertEqual(result, expected, 'Basic unparse');
});

// Test 2: Multiple same-named effects with step-specific overrides
test('Step-specific overrides with multiple same-named effects', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        plans: [
            {
                chain: [{ op: 'synth.noise', args: { scale: 3, seed: 1 } }],
                write: { kind: 'output', name: 'o1' }
            },
            {
                chain: [
                    { op: 'synth.noise', args: { scale: 5, seed: 2 } },
                    { op: 'synth.add', args: { amount: 0.5 } }
                ],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    
    // Only modify step 0's scale
    const overrides = { 0: { scale: 10, seed: 1 } };
    const result = unparse(compiled, overrides, {});
    
    // First noise should have scale: 10
    assertIncludes(result, 'scale: 10', 'First noise scale should be 10');
    // Second noise should still have scale: 5
    assertIncludes(result, 'scale: 5', 'Second noise scale should be 5');
    // Seeds should be unchanged
    assertIncludes(result, 'seed: 1', 'First noise seed should be 1');
    assertIncludes(result, 'seed: 2', 'Second noise seed should be 2');
});

// Test 3: Namespace stripping
test('Namespace stripping for search namespaces', () => {
    const compiled = {
        searchNamespaces: ['nm', 'nu'],
        plans: [
            {
                chain: [{ op: 'nm.blur', args: { radius: 5 } }],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    assertIncludes(result, 'blur(', 'Should have blur(');
    assertNotIncludes(result, 'nm.blur(', 'Should not have nm.blur(');
});

// Test 4: Multiple search namespaces
test('Multiple search namespaces with mixed effects', () => {
    const compiled = {
        searchNamespaces: ['synth', 'filter'],
        plans: [
            {
                chain: [
                    { op: 'synth.noise', args: { scale: 3 } },
                    { op: 'filter.blur', args: { radius: 5 } }
                ],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    // 1-2 params inline, chain on separate lines with 2-space indent
    const expected = `search synth, filter

noise(scale: 3)
  .blur(radius: 5)
  .write(o0)`;
    assertEqual(result, expected, 'Multiple namespaces');
});

// Test 4b: Multiline kwargs indent relative to chain indent
test('Multiline kwargs indent one level below chain indent', () => {
    const compiled = {
        searchNamespaces: ['synth', 'filter'],
        plans: [
            {
                chain: [
                    { op: 'synth.noise', args: { scale: 3 } },
                    { op: 'filter.warp', args: { displacement: 0.5, octaves: 3, freq: 2 } }
                ],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };

    const result = unparse(compiled, {}, {});
    const expected = `search synth, filter

noise(scale: 3)
  .warp(
    displacement: 0.5,
    octaves: 3,
    freq: 2
  )
  .write(o0)`;
    assertEqual(result, expected, 'Multiline kwargs indent should be relative to chain indent');
});

// Test 5: Output reference handling
test('Output reference as object', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        plans: [
            {
                chain: [{ op: 'synth.noise', args: { scale: 3 } }],
                write: { kind: 'output', name: 'o5' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    // Write is on its own line with 2-space indent
    assertIncludes(result, '\n  .write(o5)', 'Should have .write(o5) on new line with 2-space indent');
});

// Test 6: No search namespaces
test('No search namespaces - keep full qualified names', () => {
    const compiled = {
        searchNamespaces: [],
        plans: [
            {
                chain: [{ op: 'synth.noise', args: { scale: 3 } }],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    assertIncludes(result, 'synth.noise(', 'Should have full qualified name');
});

// Test 7: Render directive with o surface
test('Render directive - o1 surface', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        render: 'o1',
        plans: [
            {
                chain: [{ op: 'synth.noise', args: { scale: 3 } }],
                write: { kind: 'output', name: 'o1' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    assertIncludes(result, 'render(o1)', 'Should output render(o1)');
});

// Test 8: Render directive with o0 surface
test('Render directive - o0 surface', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        render: 'o0',
        plans: [
            {
                chain: [{ op: 'synth.noise', args: { scale: 3 } }],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    assertIncludes(result, 'render(o0)', 'Should output render(o0)');
});

// Test 10: No render directive (render=null)
test('Render directive - null (no directive)', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        render: null,
        plans: [
            {
                chain: [{ op: 'synth.noise', args: { scale: 3 } }],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    assertNotIncludes(result, 'render(', 'Should not output render() when render is null');
});

// Test 11: read() must start new chain, never be chained inline as .read()
test('read() starts new chain - never inline', () => {
    const compiled = {
        searchNamespaces: ['synth', 'filter'],
        plans: [
            {
                chain: [
                    { op: 'synth.noise', args: { scale: 3 } },
                    { op: '_write', builtin: true, args: { tex: { kind: 'output', name: 'o0' } } },
                    { op: '_read', builtin: true, args: { tex: { kind: 'output', name: 'o0' } } },
                    { op: 'filter.blur', args: { radius: 5 } },
                ],
                write: { kind: 'output', name: 'o1' }
            }
        ],
        render: 'o1'
    };
    const result = unparse(compiled, {}, {});
    // read() must NEVER appear as .read() - it's a starter node only
    assertNotIncludes(result, '.read(', 'read() must never be chained inline as .read()');
    // read() should appear at start of a new chain
    assertIncludes(result, '\n\nread(o0)', 'read() should start a new chain after blank line');
});

// Test 12: Arrays must never be output as bare lists - use vec3() or hex colors
test('Arrays never output as bare lists', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        plans: [
            {
                chain: [{ op: 'synth.effect', args: { pos: [0.5, 0.5, 0.5] } }],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    // Bare list syntax [x, y, z] is BANNED
    assertNotIncludes(result, '[', 'Arrays must never be output as bare lists');
    // Should use either vec3() or hex color format
    const hasVec3 = result.includes('vec3(');
    const hasHex = result.includes('#');
    if (!hasVec3 && !hasHex) {
        throw new Error('Should use vec3() or hex color for arrays, got: ' + result);
    }
});

// Test 13: Float32Array must be handled same as regular arrays
test('Float32Array never output as raw comma-separated values', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        plans: [
            {
                chain: [{ op: 'synth.effect', args: { color: new Float32Array([0.5, 0.5, 0.5]) } }],
                write: { kind: 'output', name: 'o0' }
            }
        ]
    };
    const result = unparse(compiled, {}, {});
    // Raw comma-separated format like "0.5,0.5,0.5" is BANNED
    assertNotIncludes(result, '0.5,0.5,0.5', 'Float32Array must not become raw comma-separated values');
    // Should use either vec3() or hex color format
    const hasVec3 = result.includes('vec3(');
    const hasHex = result.includes('#');
    if (!hasVec3 && !hasHex) {
        throw new Error('Should use vec3() or hex color for Float32Array, got: ' + result);
    }
});

// Test 14: Raw comma-separated number patterns are BANNED everywhere
test('Raw comma-separated numbers are BANNED', () => {
    // Pattern that would match "0.5,0.5,0.5" or "1,2,3" style raw arrays
    const rawArrayPattern = /\d+\.?\d*,\d+\.?\d*,\d+\.?\d*/;
    
    // Test various array-like inputs
    const testCases = [
        { args: { color: [0.5, 0.5, 0.5] }, desc: 'regular array' },
        { args: { color: new Float32Array([0.5, 0.5, 0.5]) }, desc: 'Float32Array' },
        { args: { pos: [1, 2, 3] }, desc: 'integer array' },
    ];
    
    for (const tc of testCases) {
        const compiled = {
            searchNamespaces: ['synth'],
            plans: [{ chain: [{ op: 'synth.effect', args: tc.args }], write: { kind: 'output', name: 'o0' } }]
        };
        const result = unparse(compiled, {}, {});
        
        // Check for raw comma-separated pattern (excluding inside vec2/vec3/vec4 parentheses)
        const withoutVec = result.replace(/vec[234]\([^)]+\)/g, '');
        if (rawArrayPattern.test(withoutVec)) {
            throw new Error(`Raw comma-separated numbers found for ${tc.desc}: ${result}`);
        }
    }
});

// Test 15: Numeric representations for enum/choices values are BANNED
test('Numeric enum values are BANNED - must use names', () => {
    // Mock effect with choices
    const mockEffectDef = {
        globals: {
            preset: {
                type: 'int',
                default: 0,
                choices: {
                    none: 0,
                    sunset: 16,
                    vintage: 8,
                    noir: 9
                }
            },
            mode: {
                type: 'int', 
                default: 0,
                choices: {
                    linear: 0,
                    cubic: 1,
                    smooth: 2
                }
            }
        }
    };
    
    const getEffectDef = (name) => {
        if (name === 'synth.effect' || name === 'effect') return mockEffectDef;
        return null;
    };
    
    // Test that numeric values get converted to enum names
    const compiled = {
        searchNamespaces: ['synth'],
        plans: [{
            chain: [{ op: 'synth.effect', args: { preset: 16, mode: 2 } }],
            write: { kind: 'output', name: 'o0' }
        }]
    };
    
    const result = unparse(compiled, {}, { getEffectDef });
    
    // Should contain enum names, not numbers
    assertIncludes(result, 'preset: sunset', 'preset should be sunset, not 16');
    assertIncludes(result, 'mode: smooth', 'mode should be smooth, not 2');
    assertNotIncludes(result, 'preset: 16', 'Numeric enum value 16 is BANNED');
    assertNotIncludes(result, 'mode: 2', 'Numeric enum value 2 is BANNED');
});

// Test 16: Vec3 values with spec.type must use vec3() - never raw comma-separated
test('Vec3 spec type formats correctly', () => {
    // Mock effect with vec3 params like grade's shadow/highlight tints
    const mockEffectDef = {
        globals: {
            shadowTint: {
                type: 'vec3',
                default: [0.5, 0.5, 0.5]
            },
            highlightTint: {
                type: 'vec3',
                default: [0.5, 0.5, 0.5]
            }
        }
    };
    
    const getEffectDef = (name) => {
        if (name === 'filter.grade' || name === 'grade') return mockEffectDef;
        return null;
    };
    
    const compiled = {
        searchNamespaces: ['filter'],
        plans: [{
            chain: [{ 
                op: 'filter.grade', 
                args: { 
                    shadowTint: [0.3, 0.4, 0.5],
                    highlightTint: new Float32Array([0.6, 0.7, 0.8])
                } 
            }],
            write: { kind: 'output', name: 'o0' }
        }]
    };
    
    const result = unparse(compiled, {}, { getEffectDef });
    
    // Should use vec3() notation, never raw comma-separated
    assertIncludes(result, 'vec3(', 'Vec3 values must use vec3() wrapper');
    assertNotIncludes(result, '0.3,0.4,0.5', 'Raw comma-separated vec3 is BANNED');
    assertNotIncludes(result, '0.6,0.7,0.8', 'Raw comma-separated Float32Array is BANNED');
});

// Test: String values with spaces must be quoted
test('String values with spaces must be quoted', () => {
    const compiled = {
        searchNamespaces: ['filter'],
        plans: [{
            chain: [{ 
                op: 'filter.fxaa', 
                args: { 
                    name: 'dla particles',   // Contains space - must be quoted
                    id: 'sc1'                // Valid identifier - stays unquoted
                } 
            }],
            write: { kind: 'output', name: 'o0' }
        }]
    };
    
    const result = unparse(compiled, {}, {});
    
    // name with space must be quoted
    assertIncludes(result, 'name: "dla particles"', 'String with space must be quoted');
    // id is a valid identifier - stays unquoted
    assertIncludes(result, 'id: sc1', 'Valid identifier string stays unquoted');
});

// Test: Identifiers and enum paths stay unquoted
test('Valid identifiers stay unquoted', () => {
    const compiled = {
        searchNamespaces: ['synth'],
        plans: [{
            chain: [{ 
                op: 'synth.noise', 
                args: { 
                    mode: 'perlin',          // Valid identifier - unquoted
                    seed: 'my_seed_123'      // Valid identifier with underscore - unquoted
                } 
            }],
            write: { kind: 'output', name: 'o0' }
        }]
    };
    
    const result = unparse(compiled, {}, {});
    
    // Valid identifiers stay unquoted
    assertIncludes(result, 'mode: perlin', 'Valid identifier stays unquoted');
    assertIncludes(result, 'seed: my_seed_123', 'Identifier with underscore stays unquoted');
    assertNotIncludes(result, '"perlin"', 'Valid identifier should not be quoted');
});

// Test: Strings starting with digits must be quoted
test('Strings starting with digits must be quoted', () => {
    const compiled = {
        searchNamespaces: ['filter'],
        plans: [{
            chain: [{ 
                op: 'filter.fxaa', 
                args: { 
                    id: '0vjd'              // Starts with digit - must be quoted
                } 
            }],
            write: { kind: 'output', name: 'o0' }
        }]
    };
    
    const result = unparse(compiled, {}, {});
    
    // id starting with digit must be quoted (not a valid identifier)
    assertIncludes(result, 'id: "0vjd"', 'String starting with digit must be quoted');
});

// Compile real effect chains so the test detects dropped or misplaced inputs,
// including edits to producers that the compiler flattened into temporary steps.
const inlineDefinitions = new Map([solid, invert, noise, scale, heightmap, landscape].map(def => [`${def.namespace}.${def.func}`, def]));
for (const [name, def] of inlineDefinitions) {
    registerOp(name, { name: def.func, args: Object.entries(def.globals).map(([key, spec]) => ({ name: key, ...spec })) });
}
registerStarterOps(['synth.solid', 'synth.noise', 'synth3d.heightmap3d']);
const inlineOptions = { getEffectDef: name => inlineDefinitions.get(name) };
const surfaceProgram = 'search synth, filter, synth3d, render\nheightmap3d(heightTex: solid(color: #00ff00).invert(), colorTex: solid(color: #ff0000)).renderLandscape3d().write(o0)\nrender(o0)';
const semantics = dsl => compile(dsl).plans.map(plan => plan.chain.map(({ op, args, from, temp }) => ({ op, args, from, temp })));

test('Inline height and color chains retain independent producer edits during mode changes', () => {
    const overrides = { 0: { color: [1, 0, 0] }, 2: { color: [0, 0, 1] }, 4: { viewMode: 2 } };
    const result = unparse(compile(surfaceProgram), overrides, inlineOptions);
    const expected = surfaceProgram.replace('#00ff00', '#ff0000').replace('colorTex: solid(color: #ff0000)', 'colorTex: solid(color: #0000ff)')
        .replace('renderLandscape3d()', 'renderLandscape3d(viewMode: perspective)');
    assert.deepEqual(semantics(result), semantics(expected));
});

test('Replacing an inline surface removes its unused producer chain', () => {
    const result = unparse(compile(surfaceProgram), { 3: { heightTex: 'none' } }, inlineOptions);
    const expected = surfaceProgram.replace('heightTex: solid(color: #00ff00).invert(), ', '');
    assert.deepEqual(semantics(result), semantics(expected));
});

// Refs #304: unparse() used to round non-integer numeric literals to 3
// decimals, changing a program's parameter values on every regenerate/save.
test('Numeric literal parameters survive compile → unparse → compile exactly', () => {
    const source = `search synth, filter
noise(seed: 1).scale(x: 1.7778, y: 0.33333, centerY: 0.0004, centerX: osc(type: oscKind.sine, min: 0.1234, max: 0.5678)).write(o0)
render(o0)`;

    const first = unparse(compile(source), {}, inlineOptions);

    // Shortest round-trip representation, same precision as osc() bounds.
    assertIncludes(first, 'x: 1.7778', 'Literal with 4 decimals keeps full precision');
    assertIncludes(first, 'y: 0.33333', 'Literal with 5 decimals keeps full precision');
    assertIncludes(first, 'centerY: 0.0004', 'Literal below 0.0005 must not round to 0');
    assertIncludes(first, 'min: 0.1234, max: 0.5678', 'Oscillator bounds keep full precision');

    const second = compile(first);
    assert.deepEqual(second.diagnostics, []);
    const scaleArgs = second.plans[0].chain[1].args;
    assert.equal(scaleArgs.x, 1.7778, 'x reparses to the same value');
    assert.equal(scaleArgs.y, 0.33333, 'y reparses to the same value');
    assert.equal(scaleArgs.centerY, 0.0004, 'centerY reparses to the same value');
    const osc = scaleArgs.centerX;
    const oscMin = osc?.min ?? osc?.min?.value;
    const oscMax = osc?.max ?? osc?.max?.value;
    assert.equal(oscMin, 0.1234, 'osc min reparses to the same value');
    assert.equal(oscMax, 0.5678, 'osc max reparses to the same value');

    assert.equal(unparse(second, {}, inlineOptions), first, 'Round trip is stable');
});

test('renderLandscape3d never emits its inherited volumeSize', () => {
    const source = `search synth3d, render
heightmap3d(volumeSize: x128).renderLandscape3d(viewMode: perspective, rotation: vec3(90.0002, 0, 0)).write(o0)
render(o0)`;

    const extractCall = (text) => {
        const match = text.match(/renderLandscape3d\([\s\S]*?\)/);
        assert.ok(match, 'renderLandscape3d call must be emitted');
        return match[0];
    };

    const rendered = unparse(compile(source), {}, inlineOptions);
    assertIncludes(rendered, 'heightmap3d(volumeSize: x128)', 'Producer volumeSize is kept');
    assertNotIncludes(extractCall(rendered), 'volumeSize', 'Consumer volumeSize must not be written');

    // State overrides that still carry the consumer's own copy are dropped too.
    const withOverrides = unparse(compile(source), { 1: { volumeSize: 128, rotation: [90.0002, 0, 0] } }, inlineOptions);
    assertNotIncludes(extractCall(withOverrides), 'volumeSize', 'Override volumeSize on the consumer must not be written');

    // Playground-style unparse without effect definitions: the op schema the
    // validator filled defaults from suppresses the inherited default there.
    const playground = unparse(compile(source), {}, {});
    assertNotIncludes(extractCall(playground), 'volumeSize', 'Inherited default volumeSize must not leak into playground-style unparse');
});

test('Bare state arguments preserve their runtime values after unparsing', () => {
    const definition = { globals: { amount: { type: 'float', default: 0, min: 0, max: 100 } } };
    registerOp('synth.stateRoundtrip', { name: 'stateRoundtrip', args: [{ name: 'amount', ...definition.globals.amount }] });
    registerStarterOps(['synth.stateRoundtrip']);
    for (const name of ['seed', 'time', 'frame', 'u1']) {
        const source = `search synth\nstateRoundtrip(amount: ${name}).write(o0)\nrender(o0)`;
        const before = compile(source);
        const output = unparse(before, {}, { getEffectDef: () => definition });
        assertIncludes(output, `amount: ${name}`, 'Keep the state expression as DSL');
        const after = compile(output);
        assert.deepEqual(after.diagnostics, before.diagnostics);
        for (const value of [0, 7, 31]) {
            const state = { [name]: value };
            assert.equal(after.plans[0].chain[0].args.amount.fn(state), value);
        }
    }
});

// The lexer keeps a string literal's content as written, escapes included.
// unparse must write that same content back, so a saved program reloads with
// the same values and the text does not grow on each save.
const textDefinition = new Text();
registerOp('filter.text', { name: textDefinition.func, args: Object.entries(textDefinition.globals).map(([key, spec]) => ({ name: key, ...spec })) });
registerEffect('filter.text', textDefinition);
const stringOptions = { getEffectDef: name => name === 'filter.text' ? textDefinition : inlineDefinitions.get(name) };

function stringValueCycles(source, read, options) {
    const values = [];
    let dsl = source;
    for (let cycle = 0; cycle < 3; cycle++) {
        const compiled = compile(dsl);
        assert.deepEqual(compiled.diagnostics.filter(d => d.severity === 'error'), [], dsl);
        values.push(read(compiled));
        dsl = unparse(compiled, {}, options);
    }
    return values;
}

test('Existing text() literals compile to the same values as before', () => {
    const read = literal => compile(`search synth, filter\nnoise().text(text: ${literal}).write(o0)\nrender(o0)`).plans[0].chain[1].args.text;
    assertEqual(read(String.raw`"say \"hi\" C:\\temp"`), String.raw`say \"hi\" C:\\temp`, 'Double-quoted escapes stay in the value');
    assertEqual(read(String.raw`"C:\new"`), String.raw`C:\new`, 'Backslash and n stay two characters');
    assertEqual(read(`'say "hi"'`), 'say "hi"', 'Single quotes hold double quotes');
    assertEqual(read('"""two\nlines"""'), 'two\nlines', 'Triple quotes hold newlines');
});

test('text() values with quotes, backslashes and newlines survive three unparse cycles', () => {
    const literals = [String.raw`"say \"hi\" C:\\temp"`, String.raw`"C:\new"`, String.raw`"a \\ b"`, `'say "hi"'`,
        String.raw`'it\'s'`, `"it's"`, '"""two\nlines"""', '"""say "hi"\nC:\\temp"""', String.raw`"tail \\"`, String.raw`"q\""`];
    for (const literal of literals) {
        const source = `search synth, filter\nnoise().text(text: ${literal}).write(o0)\nrender(o0)`;
        const expected = compile(source).plans[0].chain[1].args.text;
        for (const options of [{}, stringOptions]) {
            assert.deepEqual(stringValueCycles(source, compiled => compiled.plans[0].chain[1].args.text, options),
                [expected, expected, expected], literal);
        }
    }
});

test('Subchain names and ids with newlines, quotes and backslashes survive three unparse cycles', () => {
    const literals = ['"""two\nlines"""', `'say "x"'`, String.raw`"back\\slash"`, String.raw`"q\"uote"`, String.raw`"C:\new"`];
    const read = compiled => {
        const begin = compiled.plans[0].chain.find(step => step.op === '_subchain_begin');
        return [begin.args.name, begin.args.id];
    };
    for (const literal of literals) {
        const source = `search synth, filter\nnoise().subchain(name: ${literal}, id: ${literal}) {\n  .invert()\n}.write(o0)\nrender(o0)`;
        const expected = read(compile(source));
        assert.ok(expected[0] && expected[1], `${literal} must compile to a subchain name and id`);
        assert.deepEqual(stringValueCycles(source, read, stringOptions), [expected, expected, expected], literal);
    }
});

test('ProgramState text values with quotes and backslashes keep the same DSL across saves', () => {
    const renderer = { currentDsl: 'search synth, filter\n\nnoise()\n  .text(text: "start")\n  .write(o0)\n\nrender(o0)', enums: {} };
    const state = new ProgramState({ renderer });
    state.fromDsl(renderer.currentDsl);
    // The first values have a literal form that holds them as written. The
    // last has both quote kinds and ends with a double quote, so no form
    // holds it; it gains backslashes once and is then stable.
    const values = [String.raw`say "hi" C:\temp`, String.raw`C:\new`, 'two\nlines', 'say "hi"\nC:\\temp', 'tail\\', String.raw`it's "hi"`];
    for (const value of values) {
        state.setValue('step_1', 'text', value);
        const first = state.toDsl();
        renderer.currentDsl = first;
        state.fromDsl(first);
        const reloaded = state.getValue('step_1', 'text');
        const second = state.toDsl();
        assertEqual(second, first, `DSL must not change on the second save of ${JSON.stringify(value)}`);
        if (value === String.raw`it's "hi"`) {
            assertEqual(reloaded, String.raw`it's \"hi\"`, 'The value with no literal form gets one backslash per double quote');
        } else {
            assertEqual(reloaded, value, `${JSON.stringify(value)} must reload unchanged`);
        }
    }
});

// The parser keeps an arrow function's body as source text. The compiled
// {fn} value keeps that node, so unparse can write the function back.
test('Arrow-function arguments and let values unparse to DSL with the same functions', () => {
    const programs = [
        ['noise(scaleX: () => 0.5).write(o0)', compiled => [compiled.plans[0].chain[0].args.scaleX], [0.5]],
        ['let f = () => 0.5\nnoise(scaleX: f).write(o0)', compiled => [compiled.plans[0].chain[0].args.scaleX], [0.5]],
        ['noise(wrap: () => true).write(o0)', compiled => [compiled.plans[0].chain[0].args.wrap], [true]]
    ];
    for (const [body, read, results] of programs) {
        const source = `search synth\n${body}\nrender(o0)`;
        const first = compile(source);
        for (const options of [{}, inlineOptions]) {
            const output = unparse(first, {}, options);
            assertNotIncludes(output, '[object Object]', 'Arrow function must not be written as an object');
            const second = compile(output);
            assert.deepEqual(second.diagnostics, first.diagnostics, output);
            assert.deepEqual(second.vars?.map(v => v.expr.src), first.vars?.map(v => v.expr.src), `let text of ${output}`);
            const before = read(first);
            const after = read(second);
            assert.deepEqual(after.map(value => value._ast.src), before.map(value => value._ast.src), `argument text of ${output}`);
            assert.deepEqual(after.map(value => value.fn({})), results, `argument result of ${output}`);
        }
    }
    const letOutput = unparse(compile('search synth\nlet f = () => 0.5\nnoise(scaleX: f).write(o0)\nrender(o0)'), {}, inlineOptions);
    assertIncludes(letOutput, 'let f = () => 0.5', 'let keeps the arrow-function text');
    assertIncludes(letOutput, 'scaleX: f', 'The argument keeps the let name');
});

// vec2() on a vec2 parameter and vec4() on a vec4 parameter set the given
// components, as vec3() and array literals do. CanvasRenderer registers vec4
// parameters as `color`, so these effects use the loader's registration.
const vectorRenderer = new CanvasRenderer();
const vectorDefinitions = new Map();
for (const [namespace, name, definition] of [['synth', 'media', media], ['synth', 'remap', remap], ['filter', 'grade', grade], ['synth', 'solid', solid], ['filter', 'tint', tint]]) {
    const instance = typeof definition === 'function' ? new definition() : definition;
    vectorRenderer.registerEffectWithRuntime({ namespace, name, instance });
    vectorRenderer.registerStarterOpForEffect({ namespace, name, instance });
    vectorDefinitions.set(`${namespace}.${name}`, instance);
}
const vectorOptions = { getEffectDef: name => vectorDefinitions.get(name) ?? null };
const vectorArg = (source, op, key) => {
    const compiled = compile(`search synth, filter\n${source}.write(o0)\nrender(o0)`);
    const step = compiled.plans[0].chain.find(entry => entry.op === op);
    return { value: step.args[key], codes: compiled.diagnostics.map(d => d.code), compiled };
};

test('vec2() and vec4() arguments set their components on vec2 and vec4 parameters', () => {
    for (const [source, op, key, expected] of [
        ['media(imageSize: vec2(512, 256))', 'synth.media', 'imageSize', [512, 256]],
        ['remap(zone0_bounds: vec4(0.1, 0.2, 0.8, 0.9))', 'synth.remap', 'zone0_bounds', [0.1, 0.2, 0.8, 0.9]]
    ]) {
        const { value, codes, compiled } = vectorArg(source, op, key);
        assert.deepEqual(codes, [], source);
        assert.deepEqual(value, expected, source);
        // unparse writes the value back in a form that compiles to it again.
        const output = unparse(compiled, {}, vectorOptions);
        const again = compile(output);
        assert.deepEqual(again.diagnostics, [], output);
        assert.deepEqual(again.plans[0].chain.find(entry => entry.op === op).args[key], expected, output);
    }
});

test('vec3(), array literal and hex vector arguments keep their results', () => {
    for (const [source, op, key, expected] of [
        ['noise().grade(shadowTint: vec3(0.1, 0.2, 0.3))', 'filter.grade', 'shadowTint', [0.1, 0.2, 0.3]],
        ['media(imageSize: [512, 256])', 'synth.media', 'imageSize', [512, 256]],
        ['remap(zone0_bounds: [0.1, 0.2, 0.8, 0.9])', 'synth.remap', 'zone0_bounds', [0.1, 0.2, 0.8, 0.9]],
        ['remap(zone0_bounds: #19334dcc)', 'synth.remap', 'zone0_bounds', [25 / 255, 51 / 255, 77 / 255, 204 / 255]]
    ]) {
        const { value, codes } = vectorArg(source, op, key);
        assert.deepEqual(codes, [], source);
        assert.deepEqual(value, expected, source);
    }
});

test('vec2() and vec4() with the wrong number of components give a diagnostic', () => {
    for (const [source, op, key, fallback] of [
        ['media(imageSize: vec2(512))', 'synth.media', 'imageSize', [1024, 1024]],
        ['media(imageSize: vec2(512, 256, 1))', 'synth.media', 'imageSize', [1024, 1024]],
        ['remap(zone0_bounds: vec4(0.1, 0.2, 0.8))', 'synth.remap', 'zone0_bounds', [0, 0, 1, 1]],
        ['remap(zone0_bounds: vec4(0.1, 0.2, 0.8, 0.9, 1))', 'synth.remap', 'zone0_bounds', [0, 0, 1, 1]]
    ]) {
        const { value, codes } = vectorArg(source, op, key);
        assert.deepEqual(codes, ['S002'], source);
        assert.deepEqual(value, fallback, source);
    }
});

test('vec2 parameters reject scalars, booleans, automation descriptors, strings, non-finite numbers, malformed calls, and undefined identifiers while cloning defaults', () => {
    const defDefault = ops['synth.media'].args.find(a => a.name === 'imageSize').default;

    // Omitted vec2 parameter clones def.default instead of aliasing it
    const omittedA = vectorArg('media()', 'synth.media', 'imageSize');
    const omittedB = vectorArg('media()', 'synth.media', 'imageSize');
    assert.deepEqual(omittedA.codes, []);
    assert.deepEqual(omittedA.value, [1024, 1024]);
    assert.notEqual(omittedA.value, defDefault, 'omitted vec2 default must not alias def.default');
    assert.notEqual(omittedA.value, omittedB.value, 'separate compiles must get distinct default copies');

    omittedA.value[0] = 123;
    assert.deepEqual(defDefault, [1024, 1024]);
    const malformed = vectorArg('media(imageSize: vec2("x", 256))', 'synth.media', 'imageSize');
    assert.deepEqual(malformed.codes, ['S002']);
    assert.deepEqual(malformed.value, [0, 256]);

    for (const [input, expectedCode, expectedMessage] of [
        ['5', 'S002', /Argument out of range/],
        ['true', 'S002', /Argument out of range/],
        ['osc()', 'S002', /Argument out of range/],
        ['midi(channel: 1)', 'S002', /Argument out of range/],
        ['audio(band: low)', 'S002', /Argument out of range/],
        ['time', 'S002', /Argument out of range/],
        ['vec2(512, 256, bogus: 1)', 'S002', /Argument out of range/],
        [`vec2(${'9'.repeat(310)}, 256)`, 'S002', /finite number/],
        ['vec2(1 / 0, 256)', 'S002', /requires a finite number/],
        ['vec2(512, 0 / 0)', 'S002', /requires a finite number/],
        ['vec3(1, 2, 3)', 'S002', /Argument out of range/],
        ['"bad"', 'S001', /String literal not allowed for vec2 parameter 'imageSize'/],
        ['missingSize', 'S003', /./]
    ]) {
        const { value, codes, compiled } = vectorArg(`media(imageSize: ${input})`, 'synth.media', 'imageSize');
        assert.deepEqual(codes, [expectedCode], input);
        assert.match(compiled.diagnostics[0].message, expectedMessage, input);
        assert.deepEqual(value, [1024, 1024], input);
        assert.notEqual(value, defDefault, `${input} fallback must not alias def.default`);
    }
});

for (const [op, call] of [
    ['synth.solid', color => `solid(color: ${color})`],
    ['filter.tint', color => `solid().tint(color: ${color})`]
]) {
    for (const [constructor, array, expected] of [
        ['vec3(0.3, 0.2, 0.25)', '[0.3, 0.2, 0.25]', [0.3, 0.2, 0.25]],
        ['vec4(0.3, 0.2, 0.25, 0.4)', '[0.3, 0.2, 0.25, 0.4]', [0.3, 0.2, 0.25, 0.4]]
    ]) {
        test(`${op} color preserves ${constructor} like its array literal`, () => {
            for (const input of [array, constructor]) {
                const { value, codes } = vectorArg(call(input), op, 'color');
                assert.deepEqual(value, expected, input);
                assert.deepEqual(codes, [], input);
            }
        });
    }
    test(`${op} color rejects malformed vector constructors`, () => {
        for (const input of ['vec2(0.3, 0.2)', 'vec3(0.3, 0.2)', 'vec3(0.3, 0.2, 0.25, 0.4)', 'vec4(0.3, 0.2, 0.25)', 'vec4(0.3, 0.2, 0.25, 0.4, 1)', 'vec3(0.3, 0.2, 0.25, bogus: 1)', 'vec4(0.3, 0.2, 0.25, 0.4, bogus: 1)']) {
            const { value, codes } = vectorArg(call(input), op, 'color');
            assert.deepEqual(codes, ['S002'], input);
            assert.deepEqual(value, op === 'synth.solid' ? [0.5, 0.5, 0.5] : [1, 1, 1], input);
        }
    });
}

// The parser and validator accept if/elif/else, break, continue and return,
// but the runtime does not execute them. compileGraph() rejects them with the
// documented ExpansionFailure shape, and unparse keeps every statement.
for (const [name, definition] of [['noise', noise], ['solid', solid]]) {
    vectorRenderer.registerEffectWithRuntime({ namespace: 'synth', name, instance: definition });
    vectorRenderer.registerStarterOpForEffect({ namespace: 'synth', name, instance: definition });
}
const controlFlowPrograms = [
    ['search synth\nif (true) {\n  noise().write(o0)\n} else {\n  solid().write(o0)\n}\nrender(o0)', ['if']],
    ['search synth\nnoise().write(o0)\nreturn 5\nrender(o0)', ['return']],
    ['search synth\nnoise().write(o0)\nbreak\nrender(o0)', ['break']],
    ['search synth\nnoise().write(o0)\ncontinue\nrender(o0)', ['continue']],
    ['search synth\nlet k = 1\n// before the branch\nif (k) {\n  noise().write(o0)\n} elif (() => time > 2) {\n  solid().write(o0)\n  break\n} elif (0) {\n  if (false) {\n    return\n  }\n}\nnoise(seed: 3).write(o1)\nreturn noise()\nrender(o0)', ['if', 'return']],
    ['search synth\nif (true) {\n  let x = 1\n  noise(seed: x).write(o0)\n}\nrender(o0)', ['if']],
    ['search synth\nlet x = 2\nif (true) {\n  let x = 5\n  noise(seed: x).write(o0)\n} else {\n  let y = x\n  solid().write(o0)\n}\nnoise(seed: x).write(o1)\nrender(o0)', ['if']],
    ['search synth\nif (true) {\n  // inside\n  noise().write(o0)\n  // before the close\n}\nrender(o0)', ['if']],
    ['search synth\nif (true) {\n  noise().write(o0)\n} elif (false) {\n  // elif comment\n  break\n} else {\n  // only a comment\n}\nrender(o0)', ['if']],
    ['search synth\nif (true) {\n  // the let\n  let x = 1\n  // nested\n  if (x) {\n    noise(seed: x).write(o0)\n  }\n}\nrender(o0)', ['if']]
];
const controlFlowShape = plans => plans.map(plan => plan.chain ? { ops: plan.chain.map(step => step.op), comments: plan.leadingComments } : {
    type: plan.type,
    name: plan.name,
    expr: JSON.stringify(plan.expr, (key, value) => key === 'loc' ? undefined : value),
    cond: JSON.stringify(plan.cond, (key, value) => key === 'loc' ? undefined : value),
    condition: JSON.stringify(plan.source?.condition, (key, value) => key === 'loc' ? undefined : value),
    value: JSON.stringify(plan.source?.value, (key, value) => key === 'loc' ? undefined : value),
    comments: (plan.source || plan).leadingComments,
    then: plan.then && controlFlowShape(plan.then),
    thenEnd: plan.source?.then?.trailingComments,
    elif: plan.elif?.map((entry, index) => ({
        cond: JSON.stringify(entry.cond, (key, value) => key === 'loc' ? undefined : value),
        then: controlFlowShape(entry.then),
        end: plan.source?.elif?.[index]?.then?.trailingComments
    })),
    elifConditions: plan.source?.elif?.map(entry => JSON.stringify(entry.condition, (key, value) => key === 'loc' ? undefined : value)),
    else: plan.else && controlFlowShape(plan.else),
    elseEnd: plan.source?.else?.trailingComments,
    hasElse: plan.source ? plan.source.else !== null : undefined
});

test('compileGraph rejects control flow with the documented ExpansionFailure shape', () => {
    for (const [source, keywords] of controlFlowPrograms) {
        assert.deepEqual(compile(source).diagnostics, [], source);
        let thrown = null;
        try { compileGraph(source); } catch (err) { thrown = err; }
        assert.ok(thrown, `${source} must not compile to a graph`);
        assert.ok(!(thrown instanceof TypeError), `${source} threw ${thrown}`);
        assert.equal(thrown.code, 'ERR_EXPANSION_FAILED', source);
        assert.deepEqual(thrown.errors, keywords.map(keyword => ({ message: `The runtime does not yet execute control flow ('${keyword}')` })), source);
    }
});

test('unparse keeps every statement of a control-flow program', () => {
    for (const [source] of controlFlowPrograms) {
        const first = compile(source);
        for (const options of [{}, vectorOptions]) {
            const output = unparse(first, {}, options);
            const second = compile(output);
            assert.deepEqual(second.diagnostics, first.diagnostics, output);
            assert.deepEqual(controlFlowShape(second.plans), controlFlowShape(first.plans), output);
            assert.equal(unparse(second, {}, options), output, 'A second unparse gives the same text');
            for (const comment of source.match(/\/\/[^\n]*/g) || []) {
                assertIncludes(output, comment, 'unparse keeps each comment');
            }
        }
    }
});

test('A let inside a block applies to the rest of that block only', () => {
    const compiled = compile('search synth\nlet x = 2\nif (true) {\n  let x = 5\n  noise(seed: x).write(o0)\n} else {\n  let y = x\n  solid().write(o0)\n}\nnoise(seed: x).write(o1)\nrender(o0)');
    const [branch, after] = compiled.plans;
    assert.equal(branch.then[0].type, 'VarAssign');
    assert.equal(branch.then[1].chain[0].args.seed.value, 5, 'The block let shadows the top-level x in its block');
    assert.equal(after.chain[0].args.seed.value, 2, 'After the block, x is the top-level value again');
    const leaked = compile('search synth\nif (true) {\n  let z = 3\n}\nnoise(seed: z).write(o0)\nrender(o0)');
    assert.deepEqual(leaked.diagnostics.map(d => d.code), ['S003'], 'A block let is not visible after the block');
});

test('unparse round-trips from(render, ...) overrides cleanly', () => {
    // 1. Existing fromOverride: true on a render step emits from(render, ...) and re-compiles cleanly.
    const both = compile('search synth, render\nnoise().renderLandscape3d().write(o0)\nrender(o0)');
    assert.deepEqual(both.diagnostics, []);
    const forcedOverride = structuredClone(both);
    forcedOverride.plans[0].chain[1].namespace = {
        name: 'render',
        path: ['render'],
        explicit: true,
        source: 'from',
        resolved: 'render',
        searchOrder: ['render'],
        fromOverride: true
    };
    const emitted = unparse(forcedOverride, {}, inlineOptions);
    assertIncludes(emitted, '.from(render, renderLandscape3d())', 'unparse emits from(render, ...) for render fromOverride');
    const reparsed = compile(emitted);
    assert.deepEqual(reparsed.diagnostics, []);
    assertEqual(reparsed.plans[0].chain[1].op, 'render.renderLandscape3d', 're-compiled op resolves in render namespace');
    assertEqual(reparsed.plans[0].chain[1].namespace?.call?.fromOverride, true, 're-compiled step keeps fromOverride');
    assertEqual(unparse(reparsed, {}, inlineOptions), emitted, 'second unparse is stable');

    // 2. Direct from(render, ...) without render in search compiles and round-trips.
    const direct = compile('search synth\nnoise().from(render, renderLandscape3d()).write(o0)\nrender(o0)');
    assert.deepEqual(direct.diagnostics, []);
    assertEqual(direct.plans[0].chain[1].op, 'render.renderLandscape3d', 'direct from(render, ...) resolves render op');
    const directUnparsed = unparse(direct, {}, inlineOptions);
    assertIncludes(directUnparsed, '.from(render, renderLandscape3d())', 'direct from(render, ...) unparses with from(render, ...)');
    const directReparsed = compile(directUnparsed);
    assert.deepEqual(directReparsed.diagnostics, []);
    assertEqual(directReparsed.plans[0].chain[1].op, 'render.renderLandscape3d', 'direct round-trip op matches');

    // 3. Starter from(render, ...) without render in search compiles and round-trips.
    registerOp('render.meshLoader', { name: 'meshLoader', args: [] });
    registerStarterOps(['synth.solid', 'synth.noise', 'synth3d.heightmap3d', 'render.meshLoader']);
    const starter = compile('search synth\nfrom(render, meshLoader()).write(o0)\nrender(o0)');
    assert.deepEqual(starter.diagnostics, []);
    assertEqual(starter.plans[0].chain[0].op, 'render.meshLoader', 'starter from(render, ...) resolves render op');
    const starterUnparsed = unparse(starter, {}, {});
    assertIncludes(starterUnparsed, 'from(render, meshLoader())', 'starter unparses with from(render, ...)');
    const starterReparsed = compile(starterUnparsed);
    assert.deepEqual(starterReparsed.diagnostics, []);
    assertEqual(starterReparsed.plans[0].chain[0].op, 'render.meshLoader', 'starter round-trip op matches');
});

test('applyParameterUpdates preserves parsed searchNamespaces across comments, newlines, and semicolons', () => {
    const cases = [
        ['trailing-comment', 'search synth, filter // note\nnoise(seed: 1).tint().write(o0)\nrender(o0)'],
        ['multiline-search', 'search synth,\n  filter\nnoise(seed: 1).tint().write(o0)\nrender(o0)'],
        ['semicolon-search', 'search synth, filter; noise(seed: 1).tint().write(o0)\nrender(o0)'],
        ['block-comment-fake-search', '/*\nsearch bogus\n*/\nsearch synth, filter\nnoise(seed: 1).tint().write(o0)\nrender(o0)']
    ];
    for (const [label, dsl] of cases) {
        const updated = applyParameterUpdates(dsl, compile, { 0: { seed: 7 } });
        assert.match(updated, /^search synth, filter$/m, `${label}: expected clean search header, got:\n${updated}`);
        assertIncludes(updated, 'seed: 7', `${label}: expected updated parameter`);
        const reparsed = compile(updated);
        assert.deepEqual(reparsed.diagnostics, [], `${label}: expected zero diagnostics on reparse`);
        assert.deepEqual(reparsed.searchNamespaces, ['synth', 'filter'], `${label}: expected parsed searchNamespaces`);
    }
});

test('unparse quotes #-prefixed string parameters and preserves valid hex colors', () => {
    const textInstance = new Text();
    const textArgs = Object.entries(textInstance.globals || {}).map(([name, spec]) => ({ name, ...spec }));
    registerOp('filter.text', { name: 'text', args: textArgs });
    const getEffectDef = (op) => (op === 'filter.text' ? textInstance : null);

    for (const sample of ['#hello world', '#ff0000', '#12345']) {
        const src = `search filter, synth\nsolid().text(text: "${sample}").write(o0)\nrender(o0)`;
        const first = compile(src);
        assert.deepEqual(first.diagnostics, [], `${sample}: initial compile must have zero diagnostics`);
        const emitted = unparse(first, {}, { getEffectDef });
        assertIncludes(emitted, `text: "${sample}"`, `${sample}: string parameter must stay quoted`);
        const second = compile(emitted);
        assert.deepEqual(second.diagnostics, [], `${sample}: recompile must have zero diagnostics`);
        assertEqual(second.plans[0].chain[1].args.text, sample, `${sample}: string value must round-trip`);
    }

    // Without effect spec, non-hex #-prefixed strings still quote while valid hex colors stay unquoted.
    const unspec = {
        searchNamespaces: ['filter', 'synth'],
        plans: [{
            chain: [
                { op: 'synth.solid', args: { color: '#ff0000' } },
                { op: 'filter.text', args: { text: '#hello world' } }
            ],
            write: { kind: 'output', name: 'o0' }
        }]
    };
    const emittedUnspec = unparse(unspec, {}, {});
    assertIncludes(emittedUnspec, 'color: #ff0000', 'valid hex color stays unquoted when spec is absent');
    assertIncludes(emittedUnspec, 'text: "#hello world"', 'non-hex #-prefixed string quotes when spec is absent');
});

test('unparse emits valid round-trippable DSL for out-of-range vec4 values and hex for [0, 1] vec4 values', () => {
    registerOp('synth.vec4probe', {
        name: 'vec4probe',
        args: [{ name: 'v', type: 'vec4', default: [0, 0, 0, 1] }]
    });
    registerStarterOps(['synth.solid', 'synth.noise', 'synth3d.heightmap3d', 'render.meshLoader', 'synth.vec4probe']);
    const vDef = { globals: { v: { type: 'vec4', default: [0, 0, 0, 1] } } };
    const getEffectDef = (op) => (op === 'synth.vec4probe' ? vDef : null);

    const oor = compile('search synth\nvec4probe(v: vec4(-0.5, 2.0, 0.5, 1.0)).write(o0)\nrender(o0)');
    assert.deepEqual(oor.diagnostics, [], 'out-of-range vec4 initial compile must succeed');
    const emittedOor = unparse(oor, {}, { getEffectDef });
    assertIncludes(emittedOor, 'v: vec4(-0.5, 2, 0.5, 1)', 'out-of-range vec4 must emit vec4(...) rather than invalid hex');
    const reparsedOor = compile(emittedOor);
    assert.deepEqual(reparsedOor.diagnostics, [], 'out-of-range vec4 recompile must succeed');
    assert.deepEqual(reparsedOor.plans[0].chain[0].args.v, [-0.5, 2, 0.5, 1], 'out-of-range vec4 values must round-trip exactly');

    const inRange = compile('search synth\nvec4probe(v: #0080ffff).write(o0)\nrender(o0)');
    assert.deepEqual(inRange.diagnostics, [], 'in-range vec4 initial compile must succeed');
    const emittedInRange = unparse(inRange, {}, { getEffectDef });
    assertIncludes(emittedInRange, 'v: #0080ffff', 'in-range [0, 1] vec4 continues emitting 8-digit hex');
    const reparsedInRange = compile(emittedInRange);
    assert.deepEqual(reparsedInRange.diagnostics, [], 'in-range vec4 recompile must succeed');
});

test('unparse bounds-checks automation name arrays and falls back on prototype or out-of-range keys', () => {
    const cases = [
        { oscType: 'toString', mode: 'toString', band: 'toString' },
        { oscType: 'constructor', mode: 'constructor', band: 'constructor' },
        { oscType: -1, mode: -1, band: -1 },
        { oscType: 999, mode: 999, band: 999 },
        { oscType: 1.5, mode: 1.5, band: 1.5 },
    ];
    for (const c of cases) {
        const out = unparse({
            searchNamespaces: ['synth'],
            plans: [{
                chain: [{
                    op: 'synth.noise',
                    args: {
                        scaleX: { type: 'Oscillator', oscType: c.oscType, min: 0, max: 1, speed: 1, offset: 0, seed: 1 },
                        scaleY: { type: 'Midi', channel: 1, mode: c.mode, min: 0, max: 1, sensitivity: 1 },
                        seed: { type: 'Audio', band: c.band, min: 0, max: 1 },
                    }
                }],
                write: { kind: 'output', name: 'o0' }
            }]
        });
        assertNotIncludes(out, '[native code]', `case ${JSON.stringify(c)}: must not emit native function text`);
        assertIncludes(out, 'scaleX: osc(type: sine)', `case ${JSON.stringify(c)}: oscType fallback must be sine`);
        assertIncludes(out, 'scaleY: midi(channel: 1)', `case ${JSON.stringify(c)}: midi mode fallback must be velocity (omitted default)`);
        assertIncludes(out, 'seed: audio(band: low)', `case ${JSON.stringify(c)}: audio band fallback must be low`);
    }
});

test('unparse preserves prototype-named arguments and ignores prototype properties on maps and enums', () => {
    const withInherited = unparse({
        plans: [{
            chain: [{ op: 'user.fx', args: { toString: 42 }, inheritedSeeds: {} }],
            write: { kind: 'output', name: 'o0' }
        }]
    });
    assertIncludes(withInherited, 'user.fx(toString: 42)', 'inheritedSeeds: {} must not drop prototype-named arg');

    const withRandom = unparse({
        plans: [{
            chain: [{ op: 'user.fx', args: { toString: 42 }, randomSources: {} }],
            write: { kind: 'output', name: 'o0' }
        }]
    });
    assertNotIncludes(withRandom, '[native code]', 'randomSources: {} must not emit native function text');
    assertIncludes(withRandom, 'user.fx(toString: 42)', 'randomSources: {} must preserve prototype-named arg');

    const withArgSourcesAndSpecs = unparse({
        plans: [{
            chain: [{ op: 'user.fx', args: { toString: [1, 2], constructor: 7 }, argSources: {}, inheritedSeeds: {}, randomSources: {} }],
            write: { kind: 'output', name: 'o0' }
        }]
    }, {}, { getEffectDef: () => ({ globals: {} }) });
    assertNotIncludes(withArgSourcesAndSpecs, '[native code]', 'empty globals/argSources must not emit native function text');
    assertIncludes(withArgSourcesAndSpecs, 'toString: vec2(1, 2)', 'prototype-named vector arg must format normally');
    assertIncludes(withArgSourcesAndSpecs, 'constructor: 7', 'constructor arg must be preserved');

    // Overrides for prototype-named keys must be ignored when absent from effect globals
    const withProtoOverride = unparse({
        plans: [{
            chain: [{ op: 'user.fx', args: { scale: 1 } }],
            write: { kind: 'output', name: 'o0' }
        }]
    }, { 0: { toString: 99, scale: 2 } }, { getEffectDef: () => ({ globals: { scale: { type: 'float', default: 1 } } }) });
    assertIncludes(withProtoOverride, 'scale: 2', 'valid override must apply');
    assertNotIncludes(withProtoOverride, 'toString:', 'prototype key absent from effect globals must not leak as override');

    // Enum traversal must not resolve inherited/prototype properties
    const inheritedEnums = Object.create({ leaked: { badName: 0 } });
    inheritedEnums.validEnum = { alpha: 0 };
    const withProtoEnum = unparse({
        plans: [{
            chain: [{ op: 'user.fx', args: { mode: 0, protoMode: 0 } }],
            write: { kind: 'output', name: 'o0' }
        }]
    }, {}, {
        enums: inheritedEnums,
        getEffectDef: () => ({
            globals: {
                mode: { type: 'int', enum: 'leaked', default: 1 },
                protoMode: { type: 'int', enum: 'toString', default: 1 }
            }
        })
    });
    assertIncludes(withProtoEnum, 'mode: 0', 'inherited enum path must not resolve prototype properties');
    assertNotIncludes(withProtoEnum, 'badName', 'inherited enum entry must not leak');
    assertIncludes(withProtoEnum, 'protoMode: 0', 'prototype enum path must leave numeric value intact');
});

test('unparse and formatValue handle null compiled, overrides, options, and plans and reject cyclic scene ASTs cleanly', () => {
    assertEqual(unparse(null), '', 'unparse(null) returns empty string');
    assertEqual(unparse(undefined), '', 'unparse(undefined) returns empty string');

    const withNullOverrides = unparse({ plans: [{ chain: [{ op: 'user.x', temp: 0, args: {} }] }] }, null);
    assertIncludes(withNullOverrides, 'user.x()', 'unparse(compiled, null) normalizes null overrides');

    const withNullOptions = unparse({ plans: [] }, {}, null);
    assertEqual(withNullOptions, '', 'unparse(compiled, {}, null) normalizes null options');

    const withNullPlans = unparse({
        plans: [null, undefined, { chain: [null, { op: 'user.x', temp: 0, args: {} }] }]
    }, null, null);
    assertIncludes(withNullPlans, 'user.x()', 'unparse skips null plan and step entries');

    assertEqual(formatValue(1, { type: 'float' }, null), '1', 'formatValue(..., null) normalizes null options');

    // Cyclic scene AST throws a descriptive Error rather than RangeError stack overflow
    const cyc = { type: 'Call', name: 'scene', args: [] };
    cyc.args.push(cyc);
    let caught = null;
    try {
        unparse({ plans: [{ chain: [{ op: '_scene.scene', scene: true, args: { _ast: cyc } }] }] });
    } catch (err) {
        caught = err;
    }
    assert.ok(caught instanceof Error, 'cyclic scene AST must throw an Error');
    assert.ok(!(caught instanceof RangeError), `cyclic scene AST must not overflow stack, got ${caught}`);
    assertIncludes(caught.message, 'cyclic', 'cyclic scene AST error message should describe cycle');

    // Non-cyclic shared AST node (DAG) inside scene() still formats cleanly without false cycle error
    const sharedNum = { type: 'Number', value: 1 };
    const sharedScene = {
        type: 'Call',
        name: 'scene',
        args: [{ type: 'Call', name: 'mesh', args: [{ type: 'String', value: 'box' }], kwargs: { pos: { type: 'ArrayLiteral', elements: [sharedNum, sharedNum, sharedNum] } } }]
    };
    const dagOut = unparse({ plans: [{ chain: [{ op: '_scene.scene', scene: true, args: { _ast: sharedScene } }] }] });
    assertIncludes(dagOut, '[1, 1, 1]', 'non-cyclic shared scene AST nodes must format normally');
});

test('unparse handles Symbol/null-prototype scene AST fields, null/NaN Color literals, and null-prototype ownProp keys (GAP-348)', () => {
    const nullProto = Object.create(null);
    const toxic = Object.create(null);
    Object.defineProperty(toxic, Symbol.toStringTag, {
        get() { throw new Error('tag boom'); }
    });

    // 1. Scene Call with Symbol, null-prototype, or toxic name formats safely without TypeError
    for (const badName of [Symbol('s'), nullProto, toxic]) {
        const out = unparse({ plans: [{ chain: [{ scene: true, args: { _ast: { type: 'Call', name: badName, args: [] } } }] }] });
        assertEqual(typeof out, 'string', 'Call with unusual name must return string');
        assertIncludes(out, '()', 'Call with unusual name must format empty call parens');
    }

    // 2. Scene Member with Symbol/null-prototype path entries or non-array path formats safely
    const memberOut = unparse({
        plans: [{ chain: [{ scene: true, args: { _ast: { type: 'Member', path: ['a', Symbol('b'), nullProto] } } }] }]
    });
    assertIncludes(memberOut, 'a.Symbol(b).', 'Member path must safely stringify Symbol and null-prototype entries');

    const nonArrayMember = unparse({
        plans: [{ chain: [{ scene: true, args: { _ast: { type: 'Member', path: 'not-an-array' } } }] }]
    });
    assertEqual(typeof nonArrayMember, 'string', 'Member with non-array path must not throw TypeError');

    // 3. Unknown scene AST node type with Symbol/null-prototype/toxic type throws descriptive Error (not coercion TypeError)
    for (const badType of [Symbol('t'), nullProto, toxic]) {
        let caught = null;
        try {
            unparse({ plans: [{ chain: [{ scene: true, args: { _ast: { type: badType } } }] }] });
        } catch (err) {
            caught = err;
        }
        assert.ok(caught instanceof Error && !(caught instanceof TypeError),
            `unknown scene AST type must throw Error not TypeError, got ${caught}`);
        assertIncludes(caught.message, 'no scene emitter for AST node type', 'unknown AST type error must preserve diagnostic message');
    }

    // 4. Scene Color literal handles null, non-array, and NaN/Infinity channels without crashing or emitting #NaN
    const nullColorOut = unparse({
        plans: [{ chain: [{ scene: true, args: { _ast: { type: 'Color', value: null } } }] }]
    });
    assertIncludes(nullColorOut, '#000000', 'null Color value must fall back to valid hex literal');

    const nanColorOut = unparse({
        plans: [{ chain: [{ scene: true, args: { _ast: { type: 'Color', value: [NaN, Infinity, -Infinity, NaN] } } }] }]
    });
    assertNotIncludes(nanColorOut, 'NaN', 'Color literal must never emit NaN hex digits');
    assertIncludes(nanColorOut, '#000000', 'non-finite Color channels must emit valid hex literal');

    // 5. ownProp handles null-prototype step.op without throwing TypeError in Object.hasOwn
    const nullProtoOpOut = unparse({
        plans: [{ chain: [{ op: nullProto, temp: 0, args: {} }] }]
    });
    assertEqual(typeof nullProtoOpOut, 'string', 'null-prototype step.op must not crash ownProp');
});

test('GAP-633: unparse scene AST guards non-array args, chain, elements, and comment lists', () => {
    const cases = [
        ['non-array Call args', { type: 'Call', name: 'scene', args: 123 }, 'scene()'],
        ['non-array Chain chain', { type: 'Chain', chain: 123 }, ''],
        ['non-array ArrayLiteral elements', { type: 'ArrayLiteral', elements: 123 }, '[]'],
        ['non-array commentsAtEnd', { type: 'Call', name: 'scene', args: [{ type: 'Number', value: 1 }], commentsAtEnd: 123 }, '1'],
        ['non-array commentsBefore', { type: 'Call', name: 'scene', args: [{ type: 'Number', value: 1, commentsBefore: 123 }] }, '1'],
        ['non-array leadingComments', { type: 'Chain', chain: [{ type: 'Ident', name: 'a' }, { type: 'Ident', name: 'b', leadingComments: 123 }] }, 'a.b'],
    ];
    for (const [label, ast, expected] of cases) {
        const out = unparse({ plans: [{ chain: [{ scene: true, args: { _ast: ast } }] }] });
        assertEqual(typeof out, 'string', `${label} returns string`);
        if (expected) assertIncludes(out, expected, `${label} emits fallback output`);
    }
});

test('unparse round-trips return, break, and continue inside maybe blocks, nested if blocks, and part bodies', () => {
    const cases = [
        ['maybe_return_1', 'search synth\nseed 1\nmaybe(1) { return }\nnoise().write(o0)\nrender(o0)', 'return'],
        ['maybe_return_0', 'search synth\nseed 1\nmaybe(0) { return }\nnoise().write(o0)\nrender(o0)', 'return'],
        ['maybe_return_val', 'search synth\nseed 1\nmaybe(1) { return 42 }\nnoise().write(o0)\nrender(o0)', 'return 42'],
        ['maybe_break', 'search synth\nseed 1\nmaybe(1) { break }\nnoise().write(o0)\nrender(o0)', 'break'],
        ['maybe_continue', 'search synth\nseed 1\nmaybe(1) { continue }\nnoise().write(o0)\nrender(o0)', 'continue'],
        ['maybe_nested_if_return', 'search synth\nseed 1\nmaybe(1) { if (true) { return } else { continue } }\nnoise().write(o0)\nrender(o0)', 'return'],
        ['part_return', 'search synth\npart p { return }\nnoise().write(o0)\nrender(o0)', 'return'],
        ['part_break_continue', 'search synth\npart p {\n  if (true) { break } else { continue }\n}\nnoise().write(o0)\nrender(o0)', 'break']
    ];
    for (const [label, src, expectedStmt] of cases) {
        const first = compile(src);
        assert.deepEqual(first.diagnostics, [], `${label}: initial compile diagnostics`);
        const emitted = unparse(first, {}, inlineOptions);
        assertIncludes(emitted, expectedStmt, `${label}: emitted control-flow statement`);
        const second = compile(emitted);
        assert.deepEqual(second.diagnostics, [], `${label}: recompile diagnostics:\n${emitted}`);
        assertEqual(unparse(second, {}, inlineOptions), emitted, `${label}: round-trip idempotence`);
    }
});

test('unparse round-trips let object literals with Random, Binary, Unary, Func, Read, Read3D, and nested values', () => {
    const cases = [
        ['obj_rand', 'search synth\nseed 7\nlet cfg = { a: rand(0, 1) }\nnoise().write(o0)\nrender(o0)', 'let cfg = {a: rand(0, 1)}'],
        ['obj_binary', 'search synth\nseed 7\nlet cfg = { a: rand(0, 1) + 1 }\nnoise().write(o0)\nrender(o0)', 'let cfg = {a: rand(0, 1) + 1}'],
        ['obj_unary', 'search synth\nseed 7\nlet cfg = { a: -rand(0, 1) }\nnoise().write(o0)\nrender(o0)', 'let cfg = {a: -rand(0, 1)}'],
        ['obj_func', 'search synth\nlet cfg = { f: () => 1 }\nnoise().write(o0)\nrender(o0)', 'let cfg = {f: () => 1}'],
        ['obj_read', 'search synth\nlet cfg = { s: read(o1) }\nnoise().write(o0)\nrender(o0)', 'let cfg = {s: read(o1)}'],
        ['obj_read3d', 'search synth\nlet cfg = { v: read3d(vol0), v2: read3d(vol0, geo0) }\nnoise().write(o0)\nrender(o0)', 'let cfg = {v: read3d(vol0), v2: read3d(vol0, geo0)}'],
        ['obj_refs_and_nested', 'search synth\nseed 7\nlet cfg = { arr: [rand(0, 1), { g: () => 2, x: -(rand(0, 1) + 2), s: read(o1) }], refs: { m: mesh0, r: rgba0, v: vel0, x: xyz0 }, empty: {} }\nnoise().write(o0)\nrender(o0)', 'let cfg = {arr: [rand(0, 1), {g: () => 2, x: -(rand(0, 1) + 2), s: read(o1)}], refs: {m: mesh0, r: rgba0, v: vel0, x: xyz0}, empty: {}}']
    ];
    for (const [label, src, expectedLine] of cases) {
        const first = compile(src);
        assert.deepEqual(first.diagnostics, [], `${label}: initial compile diagnostics`);
        const emitted = unparse(first, {}, inlineOptions);
        assertIncludes(emitted, expectedLine, `${label}: emitted let object`);
        const second = compile(emitted);
        assert.deepEqual(second.diagnostics, [], `${label}: recompile diagnostics:\n${emitted}`);
        assertEqual(unparse(second, {}, inlineOptions), emitted, `${label}: round-trip idempotence`);
    }
});

test('unparse formats null-prototype and throwing fallback values safely via safeSceneToken (GAP-702)', () => {
    const nullProto = Object.create(null);
    const throwing = { toString() { throw new Error('boom'); } };
    const cases = [
        { type: 'Oscillator', oscType: 0, min: nullProto },
        { type: 'Oscillator', oscType: 0, min: throwing },
        { type: 'Midi', mode: 0, max: nullProto },
        { type: 'Audio', band: 0, min: throwing },
        nullProto,
        throwing,
    ];
    for (const val of cases) {
        const prog = {
            searchNamespaces: ['synth'],
            plans: [{ chain: [{ op: 'synth.noise', args: { scaleX: val } }], write: { kind: 'output', name: 'o0' }, write3d: null, final: null, states: [] }],
            render: 'o0',
            vars: {},
        };
        const out = unparse(prog);
        assertEqual(typeof out, 'string', 'unparse must return a string');
        assertIncludes(out, '[object Object]', 'unformattable object uses safe fallback');
    }
});

test('unparse handles null and undefined scale in replicate scene calls without throwing (GAP-728)', () => {
    for (const val of [null, undefined]) {
        const prog = {
            plans: [{
                chain: [{
                    builtin: false,
                    op: '_scene.scene',
                    scene: true,
                    args: { _ast: { type: 'Call', name: 'replicate', args: [], kwargs: { scale: val } } },
                }],
            }],
        };
        const out = unparse(prog);
        assertIncludes(out, 'scale: null', 'null/undefined replicate scale unparses to scale: null');
    }
});

test('unparse preserves own __proto__ step arguments and overrides (GAP-734)', () => {
    const args = Object.defineProperty({ x: 3 }, '__proto__', { value: 2, writable: true, enumerable: true, configurable: true });
    const prog = {
        plans: [{ chain: [{ op: 'filter.gap734Test', args, from: null, temp: 0 }], write: { kind: 'output', name: 'o0' } }],
        render: 'o0',
        searchNamespaces: ['filter'],
    };
    const out = unparse(prog);
    assertIncludes(out, '__proto__: 2', 'own __proto__ step arg must be emitted');
    assertIncludes(out, 'x: 3', 'sibling step arg must be emitted');

    const overrides = { 0: Object.defineProperty({}, '__proto__', { value: 7, writable: true, enumerable: true, configurable: true }) };
    const progOverride = {
        plans: [{ chain: [{ op: 'filter.gap734Test', args: { x: 1 }, from: null, temp: 0 }], write: { kind: 'output', name: 'o0' } }],
        render: 'o0',
        searchNamespaces: ['filter'],
    };
    const outOverride = unparse(progOverride, overrides);
    assertIncludes(outOverride, '__proto__: 7', 'own __proto__ override must be emitted');
});

test('buildSourceCallEdits preserves promoted __proto__ positional parameters (GAP-747)', () => {
    const sourceCall = {
        type: 'Call',
        name: 'gap747Test',
        args: [{ type: 'Number', value: 1 }, { type: 'Number', value: 2 }],
        kwargs: {},
    };
    const argsSingle = Object.create(null);
    argsSingle.__proto__ = 1;
    argsSingle.x = 2;
    const prog = {
        searchNamespaces: ['filter'],
        plans: [{
            source: { type: 'MaybeStmt', probability: { type: 'Number', value: 0.5 }, body: [{ chain: [sourceCall] }] },
            chain: [{
                op: 'filter.gap747Test',
                args: argsSingle,
                sourcePositionalParams: new Map([[0, ['__proto__']], [1, ['x']]]),
                sourceCall,
            }],
        }],
    };
    const out = unparse(prog, { 0: { x: 9 } });
    assertIncludes(out, '__proto__: 1', 'single promoted positional __proto__ must be emitted');
    assertIncludes(out, 'x: 9', 'edited sibling kwarg must be emitted');

    const sourceCallMulti = {
        type: 'Call',
        name: 'gap747Multi',
        args: [{ type: 'Color', value: [1, 0, 0, 1] }, { type: 'Number', value: 2 }],
        kwargs: {},
    };
    const argsMulti = Object.create(null);
    argsMulti.__proto__ = 1;
    argsMulti.g = 0;
    argsMulti.x = 2;
    const progMulti = {
        searchNamespaces: ['filter'],
        plans: [{
            source: { type: 'MaybeStmt', probability: { type: 'Number', value: 0.5 }, body: [{ chain: [sourceCallMulti] }] },
            chain: [{
                op: 'filter.gap747Multi',
                args: argsMulti,
                sourcePositionalParams: new Map([[0, ['__proto__', 'g']], [1, ['x']]]),
                sourceCall: sourceCallMulti,
            }],
        }],
    };
    const outMulti = unparse(progMulti, { 0: { x: 9 } });
    assertIncludes(outMulti, '__proto__: 1', 'multi-binding promoted positional __proto__ must be emitted');
    assertIncludes(outMulti, 'x: 9', 'edited sibling kwarg must be emitted');
});

test('formatValue ignores prototype-inherited type, oscillator, and _ast properties (GAP-755)', () => {
    for (const [label, val] of [
        ['inherited Oscillator', Object.create({ type: 'Oscillator', oscType: 0 })],
        ['inherited oscillator:true', Object.create({ oscillator: true })],
        ['inherited Midi', Object.create({ type: 'Midi', channel: 1 })],
        ['inherited Audio', Object.create({ type: 'Audio', band: 1 })],
        ['inherited _ast Oscillator', Object.create({ _ast: { type: 'Oscillator' } })],
        ['inherited _ast Midi', Object.create({ _ast: { type: 'Midi' } })],
        ['inherited _ast Audio', Object.create({ _ast: { type: 'Audio' } })],
    ]) {
        assertEqual(formatValue(val, 'float'), '[object Object]', `${label} with float type`);
        assertEqual(formatValue(val, null), '[object Object]', `${label} with null type`);
    }
    assertIncludes(formatValue({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0 }, 'float'), 'osc(');
    assertIncludes(formatValue({ type: 'Midi', channel: 1, min: 0, max: 1, sensitivity: 1 }, 'float'), 'midi(');
    assertIncludes(formatValue({ type: 'Audio', band: 1, min: 0, max: 1 }, 'float'), 'audio(');
});

test('formatValue ignores prototype-inherited _varRef, _ast Ident/Func, AST refs, and kind (GAP-758)', () => {
    for (const [label, val] of [
        ['inherited _varRef', Object.create({ _varRef: 'leaked' })],
        ['inherited _ast Ident', Object.create({ _ast: { type: 'Ident', name: 'leaked' } })],
        ['inherited _ast Func', Object.create({ _ast: { type: 'Func', params: ['x'], body: { type: 'Ident', name: 'x' } } })],
        ['inherited Read', Object.create({ type: 'Read', surface: 'o0' })],
        ['inherited Read3D', Object.create({ type: 'Read3D', tex3d: 'vol0' })],
        ['inherited OutputRef', Object.create({ type: 'OutputRef', name: 'o0' })],
        ['inherited SourceRef', Object.create({ type: 'SourceRef', name: 'src0' })],
        ['inherited VolRef', Object.create({ type: 'VolRef', name: 'vol0' })],
        ['inherited GeoRef', Object.create({ type: 'GeoRef', name: 'geo0' })],
        ['inherited Number', Object.create({ type: 'Number', value: 42 })],
        ['inherited Boolean', Object.create({ type: 'Boolean', value: true })],
        ['inherited kind output', Object.create({ kind: 'output', name: 'o0' })],
        ['inherited kind feedback', Object.create({ kind: 'feedback', name: 'fb0' })],
        ['inherited kind source', Object.create({ kind: 'source', name: 'src0' })],
    ]) {
        assertEqual(formatValue(val, 'float'), '[object Object]', `${label} with float type`);
        assertEqual(formatValue(val, null), '[object Object]', `${label} with null type`);
    }
    assertEqual(formatValue({ _varRef: 'x' }, 'float'), 'x');
    assertEqual(formatValue({ _ast: { type: 'Ident', name: 'y' } }, 'float'), 'y');
    assertEqual(formatValue({ type: 'Read', surface: 'o0' }, 'float'), 'read(o0)');
    assertEqual(formatValue({ type: 'Read3D', tex3d: 'vol0' }, 'float'), 'read3d(vol0)');
    assertEqual(formatValue({ type: 'OutputRef', name: 'o1' }, 'float'), 'o1');
    assertEqual(formatValue({ type: 'Number', value: 7 }, 'float'), '7');
    assertEqual(formatValue({ type: 'Boolean', value: true }, 'float'), 'true');
    assertEqual(formatValue({ kind: 'output', name: 'o2' }, { type: 'surface' }), 'read(o2)');
});

test('formatOscillator, formatMidi, and formatAudio ignore prototype-inherited properties (GAP-763)', () => {
    const inhOsc = Object.assign(
        Object.create({ oscType: { type: 'Ident', name: 'x' }, _ast: { type: 'Oscillator', callee: 'osc', args: [] } }),
        { type: 'Oscillator', min: 0, max: 1, speed: 1, offset: 0 },
    );
    assertEqual(formatValue(inhOsc), 'osc(type: sine)');

    const inhMidi = Object.assign(
        Object.create({ channel: { type: 'Ident', name: 'c' }, zone: 0, _ast: { type: 'Midi', callee: 'midi', args: [] } }),
        { type: 'Midi', mode: 0, min: 0, max: 1, sensitivity: 1 },
    );
    assertEqual(formatValue(inhMidi), 'midi(channel: undefined, mode: noteChange)');

    const inhAudio = Object.assign(
        Object.create({ band: { type: 'Ident', name: 'b' }, _ast: { type: 'Audio', callee: 'audio', args: [] } }),
        { type: 'Audio', min: 0, max: 1 },
    );
    assertEqual(formatValue(inhAudio), 'audio(band: low)');

    assertEqual(formatValue({ type: 'Oscillator', oscType: 1, min: 0, max: 1, speed: 2, offset: 0 }), 'osc(type: tri, speed: 2)');
    assertEqual(formatValue({ type: 'Midi', channel: 1, mode: 0, min: 0, max: 1, sensitivity: 1 }), 'midi(channel: 1, mode: noteChange)');
    assertEqual(formatValue({ type: 'Audio', band: 2, min: 0, max: 1, channel: 1 }), 'audio(band: high, channel: 1)');
});

test('unparseCall and formatLetExpr ignore prototype-inherited _varRef and type (GAP-766)', () => {
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [Object.create({ type: 'Ident', name: 'leaked' })] }, { letArguments: true }),
        'noise([object Object])',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [Object.create({ _varRef: 'leakedVar' })] }, { letArguments: true }),
        'noise([object Object])',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [Object.create({ type: 'Number', value: 42 })] }, { letArguments: true }),
        'noise([object Object])',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [Object.create({ type: 'Boolean', value: true })] }, { letArguments: true }),
        'noise([object Object])',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'vec3', args: [Object.create({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0 }), { type: 'Number', value: 0 }, { type: 'Number', value: 1 }] }, { letArguments: true }),
        'vec3([object Object], 0, 1)',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [{ type: 'Ident', name: 'ok' }] }, { letArguments: true }),
        'noise(ok)',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [{ _varRef: 'v' }] }, { letArguments: true }),
        'noise(v)',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [{ type: 'Number', value: 7 }] }, { letArguments: true }),
        'noise(7)',
    );
    assertEqual(
        unparseCall({ type: 'Call', name: 'noise', args: [{ type: 'Boolean', value: true }] }, { letArguments: true }),
        'noise(true)',
    );
});

test('GAP-771: formatLetExpr requires own properties for Object, Ref, Oscillator, Midi, and Audio', () => {
    const run = (ast) => unparseCall({ type: 'Call', name: 'noise', args: [ast] }, { letArguments: true });

    // Inherited properties must be ignored
    assertEqual(
        run(Object.assign(Object.create({ properties: { x: { type: 'Number', value: 9 } } }), { type: 'Object' })),
        'noise({})',
    );
    assertEqual(
        run(Object.assign(Object.create({ name: 'vol9' }), { type: 'VolRef' })),
        'noise()',
    );
    assertEqual(
        run(Object.assign(Object.create({ oscType: { type: 'Number', value: 2 } }), { type: 'Oscillator' })),
        'noise(osc(type: sine))',
    );
    assertEqual(
        run(Object.assign(Object.create({
            min: { type: 'Number', value: 0.25 },
            max: { type: 'Number', value: 0.75 },
            speed: { type: 'Number', value: 2 },
            offset: { type: 'Number', value: 0.5 },
            seed: { type: 'Number', value: 7 },
        }), { type: 'Oscillator' })),
        'noise(osc(type: sine))',
    );
    assertEqual(
        run({ type: 'Oscillator', oscType: Object.assign(Object.create({ value: 2 }), { type: 'Number' }) }),
        'noise(osc(type: undefined))',
    );
    assertEqual(
        run(Object.assign(Object.create({
            channel: { type: 'Number', value: 3 },
            mode: { type: 'Number', value: 0 },
            min: { type: 'Number', value: 0.2 },
            max: { type: 'Number', value: 0.8 },
            sensitivity: { type: 'Number', value: 2 },
            cc: { type: 'Number', value: 74 },
            nrpn: { type: 'Number', value: 12 },
            zone: { type: 'Number', value: 1 },
            members: { type: 'Number', value: 4 },
            name: { type: 'String', value: 'keys' },
            id: { type: 'String', value: 'p1' },
        }), { type: 'Midi' })),
        'noise(midi())',
    );
    assertEqual(
        run({ type: 'Midi', name: Object.create({ type: 'String', value: 'keys' }), id: Object.create({ type: 'String', value: 'p1' }) }),
        'noise(midi())',
    );
    assertEqual(
        run(Object.assign(Object.create({
            band: { type: 'Number', value: 2 },
            min: { type: 'Number', value: 0.2 },
            max: { type: 'Number', value: 0.8 },
            channel: { type: 'Number', value: 2 },
            name: { type: 'String', value: 'mic' },
            id: { type: 'String', value: 'd1' },
        }), { type: 'Audio' })),
        'noise(audio(band: low))',
    );
    assertEqual(
        run({ type: 'Audio', name: Object.create({ type: 'String', value: 'mic' }), id: Object.create({ type: 'String', value: 'd1' }) }),
        'noise(audio(band: low))',
    );

    // Own properties continue to format unchanged
    assertEqual(
        run({ type: 'Object', properties: { x: { type: 'Number', value: 9 } } }),
        'noise({x: 9})',
    );
    assertEqual(
        run({ type: 'VolRef', name: 'vol9' }),
        'noise(vol9)',
    );
    assertEqual(
        run({
            type: 'Oscillator',
            oscType: { type: 'Number', value: 2 },
            min: { type: 'Number', value: 0.25 },
            max: { type: 'Number', value: 0.75 },
            speed: { type: 'Number', value: 2 },
            offset: { type: 'Number', value: 0.5 },
            seed: { type: 'Number', value: 7 },
        }),
        'noise(osc(type: saw, min: 0.25, max: 0.75, speed: 2, offset: 0.5, seed: 7))',
    );
    assertEqual(
        run({
            type: 'Midi',
            channel: { type: 'Number', value: 3 },
            mode: { type: 'Number', value: 0 },
            min: { type: 'Number', value: 0.2 },
            max: { type: 'Number', value: 0.8 },
            sensitivity: { type: 'Number', value: 2 },
            cc: { type: 'Number', value: 74 },
            nrpn: { type: 'Number', value: 12 },
            zone: { type: 'Number', value: 1 },
            members: { type: 'Number', value: 4 },
            name: { type: 'String', value: 'keys' },
            id: { type: 'String', value: 'p1' },
        }),
        'noise(midi(channel: 3, mode: 0, min: 0.2, max: 0.8, sensitivity: 2, cc: 74, nrpn: 12, zone: 1, members: 4, name: "keys", id: "p1"))',
    );
    assertEqual(
        run({
            type: 'Audio',
            band: { type: 'Number', value: 2 },
            min: { type: 'Number', value: 0.2 },
            max: { type: 'Number', value: 0.8 },
            channel: { type: 'Number', value: 2 },
            name: { type: 'String', value: 'mic' },
            id: { type: 'String', value: 'd1' },
        }),
        'noise(audio(band: 2, min: 0.2, max: 0.8, channel: 2, name: "mic", id: "d1"))',
    );
});

test('GAP-781: formatLetExpr requires own properties in remaining AST node cases', () => {
    const run = (ast) => unparseCall({ type: 'Call', name: 'noise', args: [ast] }, { letArguments: true });
    const proto = (fields, type) => Object.assign(Object.create(fields), { type });

    // Inherited properties must be ignored (no inherited values emitted)
    assertEqual(run(proto({ fn: 'pick', args: [{ type: 'Number', value: 1 }], kwargs: { seed: { type: 'Number', value: 2 } } }, 'Random')), 'noise(undefined())');
    assertEqual(run(proto({ op: '+', left: { type: 'Number', value: 1 }, right: { type: 'Number', value: 2 } }, 'Binary')), 'noise(null undefined null)');
    assertEqual(run(proto({ arg: { type: 'Number', value: 5 } }, 'Unary')), 'noise(-null)');
    assertEqual(run({ type: 'Unary', arg: Object.assign(Object.create({ type: 'Binary' }), { op: '+', left: { type: 'Number', value: 1 }, right: { type: 'Number', value: 2 } }) }), 'noise(-[object Object])');
    assertEqual(run({ type: 'Unary', arg: Object.assign(Object.create({ _varRef: 'ref' }), { type: 'Binary', op: '+', left: { type: 'Number', value: 1 }, right: { type: 'Number', value: 2 } }) }), 'noise(-(1 + 2))');
    assertEqual(run({ type: 'Binary', op: '*', left: Object.assign(Object.create({ _varRef: 'ref' }), { type: 'Binary', op: '+', left: { type: 'Number', value: 1 }, right: { type: 'Number', value: 2 } }), right: { type: 'Number', value: 3 } }), 'noise((1 + 2) * 3)');
    assertEqual(run(proto({ value: [1, 0, 0] }, 'Color')), 'noise(#000000)');
    assertEqual(run(proto({ value: 42 }, 'Number')), 'noise()');
    assertEqual(run(proto({ value: 'hi' }, 'String')), 'noise()');
    assertEqual(run(proto({ value: true }, 'Boolean')), 'noise(false)');
    assertEqual(run(proto({ name: 'foo' }, 'Ident')), 'noise()');
    assertEqual(run(proto({ path: ['a', 'b'] }, 'Member')), 'noise()');
    assertEqual(run(proto({ elements: [{ type: 'Number', value: 1 }] }, 'ArrayLiteral')), 'noise([])');
    assertEqual(run(proto({ name: 'foo', args: [{ type: 'Number', value: 1 }], kwargs: {}, namespace: { fromOverride: true, resolved: 'synth' } }, 'Call')), 'noise(undefined())');
    assertEqual(run({ type: 'Call', name: 'foo', args: [], namespace: Object.create({ fromOverride: true, resolved: 'synth' }) }), 'noise(foo())');
    assertEqual(run(proto({ chain: [{ type: 'Call', name: 'noise', args: [] }] }, 'Chain')), 'noise()');
    assertEqual(run(proto({ src: '1 + 2' }, 'Func')), 'noise(() => undefined)');

    // Own properties continue to format unchanged
    assertEqual(run({ type: 'Random', fn: 'pick', args: [{ type: 'Number', value: 1 }], kwargs: { seed: { type: 'Number', value: 2 } } }), 'noise(pick(1, seed: 2))');
    assertEqual(run({ type: 'Binary', op: '+', left: { type: 'Number', value: 1 }, right: { type: 'Number', value: 2 } }), 'noise(1 + 2)');
    assertEqual(run({ type: 'Unary', arg: { type: 'Number', value: 5 } }), 'noise(-5)');
    assertEqual(run({ type: 'Color', value: [1, 0, 0] }), 'noise(#ff0000)');
    assertEqual(run({ type: 'Number', value: 42 }), 'noise(42)');
    assertEqual(run({ type: 'String', value: 'hi' }), 'noise("hi")');
    assertEqual(run({ type: 'Boolean', value: true }), 'noise(true)');
    assertEqual(run({ type: 'Ident', name: 'foo' }), 'noise(foo)');
    assertEqual(run({ type: 'Member', path: ['a', 'b'] }), 'noise(a.b)');
    assertEqual(run({ type: 'ArrayLiteral', elements: [{ type: 'Number', value: 1 }] }), 'noise([1])');
    assertEqual(run({ type: 'Call', name: 'foo', args: [{ type: 'Number', value: 1 }], namespace: { fromOverride: true, resolved: 'synth' } }), 'noise(from(synth, foo(1)))');
    assertEqual(run({ type: 'Chain', chain: [{ type: 'Call', name: 'noise', args: [] }] }), 'noise(noise())');
    assertEqual(run({ type: 'Func', src: '1 + 2' }), 'noise(() => 1 + 2)');
});

test('GAP-804: unparse and unparseCall require own option properties', () => {
    const out = unparse({ searchNamespaces: ['synth'], plans: [] }, {}, Object.create({ visibleLets: 123, keepLetNames: true, enums: null }));
    assertEqual(out, 'search synth\n');
    const callOut = unparseCall(
        { type: 'Call', name: 'noise', args: {}, kwargs: { scale: 2 }, leadingArgs: [] },
        Object.create({ indent: 8, multilineKwargs: false, letArguments: true, specs: { scale: { type: 'float' } } })
    );
    assertEqual(callOut, 'noise(scale: 2)');
    let thrown = false;
    try {
        unparse({ searchNamespaces: ['synth'], plans: [] }, {}, { visibleLets: 123 });
    } catch {
        thrown = true;
    }
    assertEqual(thrown, true);
    const ownUndef = unparse({ searchNamespaces: ['synth'], plans: [] }, {}, Object.assign(Object.create({ visibleLets: 123 }), { visibleLets: undefined }));
    assertEqual(ownUndef, 'search synth\n');
});

test('GAP-813: formatValue and unparseCall require own option properties', () => {
    const inh = Object.create({
        customFormatter: () => 'CUSTOM',
        formatTemp: () => 'TEMP',
        enums: { mode: { a: 1 } },
    });
    assertEqual(formatValue(1.5, null, inh), '1.5');
    assertEqual(formatValue({ kind: 'temp', index: 0 }, null, inh), formatValue({ kind: 'temp', index: 0 }, null, {}));
    assertEqual(formatValue({ kind: 'temp', index: 0 }, null, { formatTemp: (i) => `OWN_TEMP_${i}` }), 'OWN_TEMP_0');
    assertEqual(unparseCall({ name: 'osc', kwargs: { speed: 1.5 }, args: [] }, inh), 'osc(speed: 1.5)');
    assertEqual(formatValue(1.5, null, { customFormatter: () => 'OWN' }), 'OWN');
    assertEqual(
        formatValue(1.5, null, Object.assign(Object.create({ customFormatter: () => 'CUSTOM' }), { customFormatter: undefined })),
        '1.5'
    );
    assertEqual(formatValue(1.5, null, () => 'LEGACY'), 'LEGACY');
});

// Summary
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
