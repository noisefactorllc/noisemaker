import { lex, RESERVED_KEYWORDS } from '../src/lang/lexer.js'
import {
    NAMESPACE_DESCRIPTIONS,
    VALID_NAMESPACES,
    isValidNamespace,
    getNamespaceDescription,
    BUILTIN_NAMESPACE,
    IO_FUNCTIONS,
    registerNamespace,
    unregisterNamespace
} from '../src/runtime/tags.js'
import { registerEffect, getEffect, unregisterEffect, withEffectsMap } from '../src/runtime/registry.js'
import { ops, withOpsMap } from '../src/lang/ops.js'
import stdEnums, { createIsolatedEnumStore, withEnumsStore } from '../src/lang/enums.js'
import { parse } from '../src/lang/parser.js'
import * as engineIndex from '../src/index.js'

let failures = 0

function test(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
    } catch (e) {
        failures++
        console.error(`FAIL: ${name}`)
        console.error(e)
    }
}

function assert(cond, msg) {
    if (!cond) throw new Error(msg || 'Assertion failed')
}

function assertEquals(actual, expected, msg) {
    if (actual !== expected) {
        throw new Error(`${msg || 'Mismatch'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
}

function assertThrows(fn, msgIncludes, label) {
    let threw = false
    let actual = null
    try { fn() } catch (e) { threw = true; actual = e }
    if (!threw) throw new Error(`Expected ${label || 'call'} to throw`)
    if (msgIncludes && !actual.message.includes(msgIncludes)) {
        throw new Error(`Expected error message to include '${msgIncludes}', got: ${actual.message}`)
    }
}

// ---------- Task 1: lexer keyword export + sync ----------

test('RESERVED_KEYWORDS exports the lexer keyword map', () => {
    assert(RESERVED_KEYWORDS && typeof RESERVED_KEYWORDS === 'object', 'RESERVED_KEYWORDS must be an object')
    assertEquals(RESERVED_KEYWORDS.search, 'SEARCH', 'search → SEARCH')
    assertEquals(RESERVED_KEYWORDS.let, 'LET', 'let → LET')
    assertEquals(RESERVED_KEYWORDS.render, 'RENDER', 'render → RENDER')
    assertEquals(RESERVED_KEYWORDS.subchain, 'SUBCHAIN', 'subchain → SUBCHAIN')
})

test('Lexer still tokenizes keywords correctly after refactor', () => {
    const sourceCheck = (src, expectedType) => {
        const tokens = lex(src)
        assertEquals(tokens[0].type, expectedType, `lex('${src}')[0].type`)
    }
    sourceCheck('search', 'SEARCH')
    sourceCheck('let', 'LET')
    sourceCheck('render', 'RENDER')
    sourceCheck('subchain', 'SUBCHAIN')
    sourceCheck('write3d', 'WRITE3D')
    sourceCheck('elif', 'ELIF')
})

// ---------- Task 2: tags.js Proxy refactor ----------

test('Built-in namespaces are still readable through NAMESPACE_DESCRIPTIONS', () => {
    assertEquals(NAMESPACE_DESCRIPTIONS.synth?.id, 'synth', 'NAMESPACE_DESCRIPTIONS.synth.id')
    assertEquals(NAMESPACE_DESCRIPTIONS.synth?.description, 'Generator effects', 'NAMESPACE_DESCRIPTIONS.synth.description')
    assert('filter' in NAMESPACE_DESCRIPTIONS, "'filter' in NAMESPACE_DESCRIPTIONS")
    assertEquals(NAMESPACE_DESCRIPTIONS.notARealNamespace, undefined, 'unknown key returns undefined')
})

test('namespace lookup and membership do not expose prototype keys', () => {
    for (const key of ['constructor', '__proto__', 'hasOwnProperty']) {
        assertEquals(NAMESPACE_DESCRIPTIONS[key], undefined, key)
        assertEquals(key in NAMESPACE_DESCRIPTIONS, false, key)
    }
})

test('Object.keys(NAMESPACE_DESCRIPTIONS) enumerates all built-ins', () => {
    const keys = Object.keys(NAMESPACE_DESCRIPTIONS).sort()
    const expected = ['abstract', 'classicNoisedeck', 'clouds', 'filter', 'filter3d', 'flows', 'fractals', 'io', 'materials', 'mixer', 'nano', 'points', 'render', 'retro', 'scenery', 'synth', 'synth3d', 'tiles', 'user', 'vj', 'wacky']
    assertEquals(JSON.stringify(keys), JSON.stringify(expected), 'all built-in keys enumerated')
})

test('NAMESPACE_DESCRIPTIONS direct mutation throws', () => {
    assertThrows(() => { NAMESPACE_DESCRIPTIONS.foo = { id: 'foo', description: 'x' } }, null, 'set on proxy')
    assertThrows(() => { delete NAMESPACE_DESCRIPTIONS.synth }, null, 'delete on proxy')
})

test('the read-only namespace view rejects shadow keys, prototype replacement and sealing', () => {
    const view = NAMESPACE_DESCRIPTIONS
    assertEquals(Reflect.defineProperty(view, 'shadow', { value: 1, configurable: true }), false)
    assertEquals(Reflect.setPrototypeOf(view, { shadow: 2 }), false)
    assertEquals(Reflect.preventExtensions(view), false)
    assertEquals(view.shadow, undefined)
    assert(Object.keys(view).includes('synth'))
    assertEquals(String(view), '[object Object]')
})

test('VALID_NAMESPACES is a live array reflecting all built-ins', () => {
    assert(Array.isArray(VALID_NAMESPACES), 'VALID_NAMESPACES is an array')
    assert(VALID_NAMESPACES.includes('synth'), "'synth' in VALID_NAMESPACES")
    assert(VALID_NAMESPACES.includes('user'), "'user' in VALID_NAMESPACES")
    assertEquals(VALID_NAMESPACES.length, 21, 'all built-ins')
})

test('isValidNamespace returns true for built-ins, false for unknowns', () => {
    assertEquals(isValidNamespace('synth'), true, "isValidNamespace('synth')")
    assertEquals(isValidNamespace('user'), true, "isValidNamespace('user')")
    assertEquals(isValidNamespace('notReal'), false, "isValidNamespace('notReal')")
})

test('getNamespaceDescription returns descriptors for built-ins', () => {
    const synth = getNamespaceDescription('synth')
    assertEquals(synth?.id, 'synth', 'synth.id')
    assertEquals(synth?.description, 'Generator effects', 'synth.description')
    assertEquals(getNamespaceDescription('notReal'), null, 'unknown returns null')
})

test('BUILTIN_NAMESPACE and IO_FUNCTIONS are unchanged', () => {
    assertEquals(BUILTIN_NAMESPACE, 'io', "BUILTIN_NAMESPACE === 'io'")
    assert(IO_FUNCTIONS.includes('read'), "IO_FUNCTIONS includes 'read'")
    assert(IO_FUNCTIONS.includes('write3d'), "IO_FUNCTIONS includes 'write3d'")
    assert(IO_FUNCTIONS.includes('render'), "IO_FUNCTIONS includes 'render'")
})

// ---------- Task 3: register/unregister happy path ----------

test('registerNamespace adds a new namespace and unregisterNamespace removes it', () => {
    assertEquals(isValidNamespace('myFooHappy'), false, "before: isValidNamespace('myFooHappy')")
    const desc = registerNamespace('myFooHappy', { description: 'Foo collection' })
    try {
        assertEquals(desc?.id, 'myFooHappy', 'returned descriptor.id')
        assertEquals(desc?.description, 'Foo collection', 'returned descriptor.description')
        assertEquals(isValidNamespace('myFooHappy'), true, "after register: isValidNamespace('myFooHappy')")
        assert(VALID_NAMESPACES.includes('myFooHappy'), "VALID_NAMESPACES includes 'myFooHappy'")
        assert('myFooHappy' in NAMESPACE_DESCRIPTIONS, "'myFooHappy' in NAMESPACE_DESCRIPTIONS")
        assertEquals(NAMESPACE_DESCRIPTIONS.myFooHappy?.description, 'Foo collection', 'proxy read after register')
        assertEquals(getNamespaceDescription('myFooHappy')?.description, 'Foo collection', 'getNamespaceDescription after register')
        assertEquals(Object.isFrozen(desc), true, 'returned descriptor is frozen')
    } finally {
        const removed = unregisterNamespace('myFooHappy')
        assertEquals(removed, true, 'unregisterNamespace returns true')
    }
    assertEquals(isValidNamespace('myFooHappy'), false, "after unregister: isValidNamespace('myFooHappy')")
    assertEquals(VALID_NAMESPACES.includes('myFooHappy'), false, "VALID_NAMESPACES no longer includes 'myFooHappy'")
    assertEquals('myFooHappy' in NAMESPACE_DESCRIPTIONS, false, "'myFooHappy' no longer in NAMESPACE_DESCRIPTIONS")
})

test('unregisterNamespace returns false for never-registered ids', () => {
    assertEquals(unregisterNamespace('neverRegistered'), false, 'never registered → false')
})

test('unregisterNamespace returns false on second call (idempotent removal)', () => {
    registerNamespace('myFooTwice', { description: 'twice' })
    assertEquals(unregisterNamespace('myFooTwice'), true, 'first remove → true')
    assertEquals(unregisterNamespace('myFooTwice'), false, 'second remove → false')
})

// ---------- Task 4: validation rules ----------

test('registerNamespace rejects invalid id shapes', () => {
    assertThrows(() => registerNamespace('', { description: 'x' }), 'must be a non-empty string', "''")
    assertThrows(() => registerNamespace(null, { description: 'x' }), 'must be a non-empty string', 'null')
    assertThrows(() => registerNamespace(undefined, { description: 'x' }), 'must be a non-empty string', 'undefined')
    assertThrows(() => registerNamespace(42, { description: 'x' }), 'must be a non-empty string', '42')
    assertThrows(() => registerNamespace('Foo', { description: 'x' }), 'must match', "'Foo'")
    assertThrows(() => registerNamespace('1foo', { description: 'x' }), 'must match', "'1foo'")
    assertThrows(() => registerNamespace('foo-bar', { description: 'x' }), 'must match', "'foo-bar'")
    assertThrows(() => registerNamespace('foo bar', { description: 'x' }), 'must match', "'foo bar'")
    assertThrows(() => registerNamespace('foo.bar', { description: 'x' }), 'must match', "'foo.bar'")
})

test('registerNamespace rejects reserved DSL keywords', () => {
    for (const kw of ['render', 'let', 'search', 'subchain', 'write', 'write3d', 'if', 'elif', 'else', 'break', 'continue', 'return']) {
        assertThrows(() => registerNamespace(kw, { description: 'x' }), 'reserved DSL keyword', kw)
    }
})

test('registerNamespace rejects IO function names', () => {
    for (const fn of ['read', 'write', 'read3d', 'write3d', 'render', 'render3d']) {
        // Note: write/write3d/render are also lexer keywords and may be caught earlier;
        // read/read3d/render3d are pure IO function names.
        assertThrows(() => registerNamespace(fn, { description: 'x' }), null, fn)
    }
})

test('registerNamespace rejects reserved function names (from/osc/midi/audio)', () => {
    for (const fn of ['from', 'osc', 'midi', 'audio']) {
        assertThrows(() => registerNamespace(fn, { description: 'x' }), 'reserved', fn)
    }
})

test('registerNamespace rejects ids that the lexer reads as surface references', () => {
    const referenceTypes = ['OUTPUT_REF', 'SOURCE_REF', 'VOL_REF', 'GEO_REF', 'XYZ_REF', 'VEL_REF', 'RGBA_REF', 'MESH_REF']
    const ids = ['s1', 'o1', 'o9', 'vol0', 'geo2', 'xyz3', 'vel4', 'rgba5', 'mesh6']
    for (const prefix of ['o', 's', 'vol', 'geo', 'xyz', 'vel', 'rgba', 'mesh']) {
        for (const digits of ['0', '7', '8', '12']) {
            for (const suffix of ['', '9']) ids.push(`${prefix}${digits}${suffix}`)
        }
    }
    for (const id of ids) {
        // The lexer reads each id as a reference token. Output references
        // above o7 fail with L004 before a token is made.
        let first
        try { first = lex(id)[0].type } catch (e) { first = e.diagnostic?.code }
        assert(referenceTypes.includes(first) || first === 'L004', `${id} must lex as a surface reference, got ${first}`)
        assertThrows(() => registerNamespace(id, { description: 'x' }), 'surface reference', id)
        assertEquals(VALID_NAMESPACES.includes(id), false, `${id} must not be in VALID_NAMESPACES`)
        assertEquals(isValidNamespace(id), false, `${id} must not be a valid namespace`)
    }
})

test('registerNamespace accepts an identifier id that the search directive can name', () => {
    for (const id of ['myTools', 'o0x', 'o8Tools', 's1Tools', 'vol0x', 'mesh0Tools']) {
        registerNamespace(id, { description: 'Tools' })
        try {
            const op = `${id}.probeGen`
            engineIndex.registerOp(op, { name: 'probeGen', args: [] })
            engineIndex.registerStarterOps([op])
            const compiled = engineIndex.compile(`search ${id}\nprobeGen().write(o0)\nrender(o0)`)
            assertEquals(compiled.plans[0].chain[0].op, op, `search ${id} resolves probeGen()`)
        } finally {
            unregisterNamespace(id)
        }
    }
})

test('registerNamespace rejects bad descriptors', () => {
    assertThrows(() => registerNamespace('myFooDesc', null), 'descriptor', 'null descriptor')
    assertThrows(() => registerNamespace('myFooDesc', undefined), 'descriptor', 'undefined descriptor')
    assertThrows(() => registerNamespace('myFooDesc', 'string'), 'descriptor', 'string descriptor')
    assertThrows(() => registerNamespace('myFooDesc', {}), 'description', 'missing description')
    assertThrows(() => registerNamespace('myFooDesc', { description: '' }), 'description', 'empty description')
    assertThrows(() => registerNamespace('myFooDesc', { description: 42 }), 'description', 'non-string description')
})

// ---------- Task 5: idempotency, conflict, built-in protection ----------

test('registerNamespace is idempotent for same descriptor', () => {
    const a = registerNamespace('myFooIdem', { description: 'same' })
    try {
        const b = registerNamespace('myFooIdem', { description: 'same' })
        assertEquals(a, b, 'idempotent register returns the same frozen descriptor')
        assertEquals(VALID_NAMESPACES.filter(n => n === 'myFooIdem').length, 1, 'no duplicate in VALID_NAMESPACES')
    } finally {
        unregisterNamespace('myFooIdem')
    }
})

test('registerNamespace throws on conflicting re-registration', () => {
    registerNamespace('myFooConflict', { description: 'first' })
    try {
        assertThrows(
            () => registerNamespace('myFooConflict', { description: 'different' }),
            'different description',
            'conflicting re-register'
        )
    } finally {
        unregisterNamespace('myFooConflict')
    }
})

test('registerNamespace throws on built-in collision', () => {
    for (const builtin of ['io', 'classicNoisedeck', 'synth', 'mixer', 'filter', 'render', 'points', 'synth3d', 'filter3d', 'vj', 'tiles', 'nano', 'materials', 'flows', 'clouds', 'fractals', 'abstract', 'retro', 'scenery', 'wacky', 'user']) {
        assertThrows(() => registerNamespace(builtin, { description: 'x' }), null, builtin)
    }
})

test('unregisterNamespace throws on built-in', () => {
    for (const builtin of ['synth', 'filter', 'user']) {
        assertThrows(() => unregisterNamespace(builtin), 'built-in', builtin)
    }
})

test('built-ins remain after attempted built-in unregister', () => {
    try { unregisterNamespace('synth') } catch { /* expected: throws on built-in */ }
    assertEquals(isValidNamespace('synth'), true, "synth still valid after attempted unregister")
})

// ---------- Task 6: DSL integration + index re-export ----------

test('registerNamespace and unregisterNamespace are re-exported from index.js', () => {
    assertEquals(typeof engineIndex.registerNamespace, 'function', 'engineIndex.registerNamespace')
    assertEquals(typeof engineIndex.unregisterNamespace, 'function', 'engineIndex.unregisterNamespace')
})

test('DSL search directive accepts a registered namespace', () => {
    registerNamespace('myFooDsl', { description: 'Foo DSL test' })
    const stub = { name: 'bar', namespace: 'myFooDsl' }
    registerEffect('myFooDsl/bar', stub)
    try {
        const tokens = lex('search myFooDsl\nbar().write(o0)')
        const ast = parse(tokens)
        assert(ast.namespace, 'AST has namespace metadata')
        assert(Array.isArray(ast.namespace.searchOrder), 'AST has searchOrder array')
        assertEquals(ast.namespace.searchOrder.length, 1, 'one namespace in searchOrder')
        assertEquals(ast.namespace.searchOrder[0], 'myFooDsl', 'searchOrder[0] is myFooDsl')
    } finally {
        unregisterNamespace('myFooDsl')
        unregisterEffect('myFooDsl/bar')
    }
})

test('DSL search directive rejects an unregistered namespace', () => {
    assertThrows(() => parse(lex('search notAnyNamespace\nfoo().write(o0)')), 'Invalid namespace', 'unregistered ns')
})

test('DSL search rejects an unregistered namespace AFTER it has been unregistered', () => {
    registerNamespace('myFooEphemeral', { description: 'temp' })
    unregisterNamespace('myFooEphemeral')
    assertThrows(() => parse(lex('search myFooEphemeral\nfoo().write(o0)')), 'Invalid namespace', 'unregistered ns')
})

test('Unregister hides namespace from search but leaves the registry alone', () => {
    registerNamespace('myFooRegistry', { description: 'reg' })
    const stub = { name: 'bar', namespace: 'myFooRegistry' }
    registerEffect('myFooRegistry/bar', stub)
    try {
        unregisterNamespace('myFooRegistry')
        assertEquals(getEffect('myFooRegistry/bar'), stub, 'effect remains in registry after unregister')
        assertThrows(() => parse(lex('search myFooRegistry\nbar().write(o0)')), 'Invalid namespace', 'search rejects')
    } finally {
        unregisterEffect('myFooRegistry/bar')
    }
})

// ---------- Code review follow-ups: I-1, I-2, M-2 ----------

test('NAMESPACE_DESCRIPTIONS supports primitive coercion (String, template, concat)', () => {
    // Regression test for I-1: previously the Proxy's get trap returned
    // undefined for Symbol.toPrimitive/toString/valueOf, breaking String().
    let s
    s = String(NAMESPACE_DESCRIPTIONS)
    assertEquals(s, '[object Object]', 'String(NAMESPACE_DESCRIPTIONS)')
    s = `${NAMESPACE_DESCRIPTIONS}`
    assertEquals(s, '[object Object]', 'template literal')
    s = '' + NAMESPACE_DESCRIPTIONS
    assertEquals(s, '[object Object]', 'string concat')
    assertEquals(Object.prototype.toString.call(NAMESPACE_DESCRIPTIONS), '[object Object]', 'Object.prototype.toString.call')
})

test('delete on a non-registered key is a silent no-op', () => {
    // Regression test for I-2: previously deleteProperty threw on any key,
    // including non-existent ones. Object.freeze({...}) returns true silently.
    let result
    result = (delete NAMESPACE_DESCRIPTIONS.notARealKey)
    assertEquals(result, true, 'delete missing key returns true')
})

test('delete on a registered key still throws', () => {
    assertThrows(() => { delete NAMESPACE_DESCRIPTIONS.synth }, 'unregisterNamespace', 'delete built-in')
})

test("registerNamespace rejects 'null' and 'undefined' as namespace ids", () => {
    assertThrows(() => registerNamespace('null', { description: 'x' }), 'reserved', "'null'")
    assertThrows(() => registerNamespace('undefined', { description: 'x' }), 'reserved', "'undefined'")
})

// ---------- Code review follow-up: unregisterEffect (M-5) ----------

test('unregisterEffect removes an effect from the registry', () => {
    const stub = { name: 'baz', namespace: 'fooNs' }
    registerEffect('fooNs/baz', stub)
    assertEquals(getEffect('fooNs/baz'), stub, 'baseline: registered')
    const removed = unregisterEffect('fooNs/baz')
    assertEquals(removed, true, 'unregisterEffect returns true on removal')
    assertEquals(getEffect('fooNs/baz'), undefined, 'getEffect returns undefined after unregister')
})

test('unregisterEffect returns false for never-registered names', () => {
    assertEquals(unregisterEffect('neverRegistered/foo'), false, 'never registered → false')
})

test('unregisterEffect returns false on second call', () => {
    registerEffect('fooNs/twice', { name: 'twice' })
    assertEquals(unregisterEffect('fooNs/twice'), true, 'first remove → true')
    assertEquals(unregisterEffect('fooNs/twice'), false, 'second remove → false')
})

test('unregisterEffect is re-exported from index.js', () => {
    assertEquals(typeof engineIndex.unregisterEffect, 'function', 'engineIndex.unregisterEffect')
})

test('registerNamespace rejects Object.prototype keys and prototype without breaking NAMESPACE_DESCRIPTIONS (GAP-305)', () => {
    const before = [...VALID_NAMESPACES]
    const reserved = ['toString', 'valueOf', 'constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'prototype']
    for (const key of reserved) {
        assertThrows(() => registerNamespace(key, { description: 'custom' }), 'reserved', `registerNamespace('${key}')`)
        assertEquals(isValidNamespace(key), false, `'${key}' must not become valid namespace`)
    }
    assertEquals(JSON.stringify(VALID_NAMESPACES), JSON.stringify(before), 'VALID_NAMESPACES unchanged')
    assertEquals(String(NAMESPACE_DESCRIPTIONS), '[object Object]', 'String(NAMESPACE_DESCRIPTIONS) intact')
})

test('withOpsMap, withEffectsMap, and withEnumsStore validate stores and callbacks upfront (GAP-305)', () => {
    const assertExplicitTypeError = (fn, expectedFragment, label) => {
        let caught = null
        try {
            fn()
        } catch (e) {
            caught = e
        }
        assert(
            caught instanceof TypeError && caught.message.includes(expectedFragment) && !caught.message.includes('Cannot read properties'),
            `${label}: expected TypeError mentioning ${expectedFragment}, got ${caught}`
        )
    }

    let called = false
    for (const badMap of [null, undefined, 42, 'bad', []]) {
        assertExplicitTypeError(() => withOpsMap(badMap, () => { called = true; return ops.x }), 'withOpsMap', `withOpsMap(${String(badMap)})`)
    }
    assertExplicitTypeError(() => withOpsMap(Object.create(null), null), 'withOpsMap', 'withOpsMap non-fn')
    assertEquals(called, false, 'withOpsMap callback must not run on invalid store')

    for (const badStore of [null, undefined, {}, [], 42, 'bad']) {
        assertExplicitTypeError(() => withEffectsMap(badStore, () => { called = true; return getEffect('x') }), 'withEffectsMap', `withEffectsMap(${String(badStore)})`)
    }
    assertExplicitTypeError(() => withEffectsMap(new Map(), null), 'withEffectsMap', 'withEffectsMap non-fn')
    assertEquals(called, false, 'withEffectsMap callback must not run on invalid store')

    for (const badEnumStore of [null, undefined, {}, { mutable: {} }, { frozen: {} }, 42]) {
        assertExplicitTypeError(() => withEnumsStore(badEnumStore, () => { called = true; return stdEnums }), 'withEnumsStore', `withEnumsStore(${String(badEnumStore)})`)
    }
    assertExplicitTypeError(() => withEnumsStore(createIsolatedEnumStore(), null), 'withEnumsStore', 'withEnumsStore non-fn')
    assertEquals(called, false, 'withEnumsStore callback must not run on invalid store')

    // Valid isolated stores continue to work and restore cleanly
    assertEquals(withOpsMap(Object.create(null), () => { ops['user.probe'] = 1; return ops['user.probe'] }), 1, 'valid withOpsMap')
    assertEquals(ops['user.probe'], undefined, 'withOpsMap restored')
    assertEquals(withEffectsMap(new Map(), () => { registerEffect('user/probe', { ok: true }); return getEffect('user/probe')?.ok }), true, 'valid withEffectsMap')
    assertEquals(getEffect('user/probe'), undefined, 'withEffectsMap restored')
    const iso = createIsolatedEnumStore()
    assertEquals(withEnumsStore(iso, () => typeof stdEnums), 'object', 'valid withEnumsStore')
})

if (failures > 0) {
    console.error(`\n${failures} test(s) failed`)
    process.exitCode = 1
}
