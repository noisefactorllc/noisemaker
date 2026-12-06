#!/usr/bin/env node
/**
 * Tests for the dropdown display-order schema, check, and catalog invariants.
 *
 * Verifies:
 * - Every core dropdown with more than 8 choices carries a valid displayOrder
 *   (sorted alphabetically after leading none/manual/input, grouped with
 *   preserved section headers, or an approved semantic-order exception).
 * - Enum-backed long dropdowns (filter/palette.index and
 *   filter3d/palette3d.index) are included without modifying share/palettes.json
 *   or stdEnums.palette numbering.
 * - Choice name-to-value maps and key insertion order are unchanged relative
 *   to the recorded catalog baseline.
 * - Mutation fixtures with an unsorted long dropdown, missing displayOrder, or
 *   altered stored choice values fail the check.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
    APPROVED_DROPDOWN_EXCEPTIONS,
    checkCatalogDropdowns,
    checkDefinitionDropdowns,
    checkDropdownSpec,
    isAlphabeticalOrder,
    resolveDropdownChoices,
    sortChoiceNames,
} from '../../scripts/check-w25-dropdowns.mjs'
import { BASELINE_RELATIVE, REPO_ROOT, readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { stdEnums } from '../src/lang/std_enums.js'

const MUTATION_FIXTURE = path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/mutations/dropdown-unsorted.json')
const CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-dropdowns.mjs')

test('mutation fixture with an unsorted long dropdown fails both API and CLI checks', () => {
    const fixture = JSON.parse(fs.readFileSync(MUTATION_FIXTURE, 'utf8'))
    // The fixture is structurally valid Portable v2 JSON; the ordering policy rejects it.
    assert.deepEqual(normalizePortableDefinition(structuredClone(fixture)).diagnostics, [])

    const result = checkDefinitionDropdowns('user/unsortedDropdownFixture', fixture)
    assert.equal(result.checkedParams, 1)
    assert.ok(result.problems.some(p => /not sorted alphabetically/.test(p)), result.problems.join('\n'))

    const cli = spawnSync(process.execPath, [CHECK_SCRIPT, '--fixture', MUTATION_FIXTURE], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    })
    assert.notEqual(cli.status, 0, 'CLI must fail on unsorted dropdown fixture')
    assert.match(cli.stderr, /not sorted alphabetically/)

    // Removing displayOrder also fails.
    const noOrder = structuredClone(fixture)
    delete noOrder.globals.mode.displayOrder
    const missingRes = checkDefinitionDropdowns('user/unsortedDropdownFixture', noOrder)
    assert.ok(missingRes.problems.some(p => /missing displayOrder/.test(p)), missingRes.problems.join('\n'))

    // Sorting displayOrder makes the fixture pass.
    const sorted = structuredClone(fixture)
    sorted.globals.mode.displayOrder = sortChoiceNames(Object.keys(sorted.globals.mode.choices))
    const passRes = checkDefinitionDropdowns('user/unsortedDropdownFixture', sorted)
    assert.deepEqual(passRes.problems, [])
})

test('changing a choice value or reordering choice keys fails the baseline invariant', () => {
    const baselineSpec = {
        type: 'int',
        default: 0,
        uniform: 'mode',
        choices: {
            none: 0, zebra: 1, alpha: 2, beta: 3, gamma: 4,
            delta: 5, epsilon: 6, eta: 7, theta: 8, iota: 9,
        },
        ui: { control: 'dropdown' },
    }
    const valid = {
        ...structuredClone(baselineSpec),
        displayOrder: ['none', 'alpha', 'beta', 'delta', 'epsilon', 'eta', 'gamma', 'iota', 'theta', 'zebra'],
    }
    assert.deepEqual(checkDropdownSpec('user/sample', 'mode', valid, { baselineSpec }).problems, [])

    const changedValue = structuredClone(valid)
    changedValue.choices.alpha = 99
    const valRes = checkDropdownSpec('user/sample', 'mode', changedValue, { baselineSpec })
    assert.ok(valRes.problems.some(p => /name-to-value map changed/.test(p)), valRes.problems.join('\n'))

    const reorderedKeys = structuredClone(valid)
    reorderedKeys.choices = Object.fromEntries(Object.entries(valid.choices).reverse())
    const keyRes = checkDropdownSpec('user/sample', 'mode', reorderedKeys, { baselineSpec })
    assert.ok(keyRes.problems.some(p => /insertion order changed/.test(p)), keyRes.problems.join('\n'))
})

test('enum-backed palette dropdowns are resolved and share/palettes.json insertion order stays unchanged', () => {
    const palettes = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'share/palettes.json'), 'utf8'))
    const paletteKeys = Object.keys(palettes)
    assert.equal(paletteKeys[0], 'none')
    assert.equal(paletteKeys[1], 'seventiesShirt')
    assert.equal(paletteKeys[2], 'fiveG')
    assert.deepEqual(Object.keys(stdEnums.palette), paletteKeys)
    assert.equal(stdEnums.palette.none.value, 0)
    assert.equal(stdEnums.palette.seventiesShirt.value, 1)
    assert.equal(stdEnums.palette.fiveG.value, 2)
    assert.equal(stdEnums.palette.afterimage.value, 3)

    const resolved = resolveDropdownChoices({ type: 'member', enum: 'palette', default: 'palette.none' })
    assert.equal(resolved.source, 'enum')
    assert.deepEqual(resolved.selectableKeys, paletteKeys)
    assert.equal(isAlphabeticalOrder(sortChoiceNames(paletteKeys)), true)
})

test('catalog long dropdowns pass with every core effect clean and expectedFailures matching waves.json', async () => {
    const report = await checkCatalogDropdowns(REPO_ROOT)
    const waveFile = readW25Waves(REPO_ROOT)
    const baseline = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, BASELINE_RELATIVE), 'utf8'))

    // Both enum-backed palette effects are checked.
    assert.ok(report.checkedEffects.includes('filter/palette'))
    assert.ok(report.checkedEffects.includes('filter3d/palette3d'))

    // Every core effect with a >8-choice dropdown passes cleanly.
    const coreFailures = report.failingEffects.filter(id => !id.startsWith('classicNoisedeck/'))
    assert.deepEqual(coreFailures, [], `Core dropdown failures: ${JSON.stringify(report.failuresByEffect, null, 2)}`)

    // Recorded expectedFailures.dropdowns equals the exact failing set.
    assert.deepEqual(waveFile.expectedFailures.dropdowns, report.failingEffects)

    // Verify all approved core exceptions are present and valid.
    assert.equal(APPROVED_DROPDOWN_EXCEPTIONS.has('classicNoisedeck/bitEffects.colorScheme'), false)
    for (const key of APPROVED_DROPDOWN_EXCEPTIONS) {
        const [id, param] = key.split('.')
        const def = baseline.metadata[id]?.definition
        assert.ok(def?.globals?.[param], `Approved exception ${key} missing from catalog`)
    }

    // Full CLI check (skipping git boundary check so unit test stays fast and hermetic;
    // test_w25_ratchet_live.mjs runs the full git-history ratchet).
    const cli = spawnSync(process.execPath, [CHECK_SCRIPT, '--skip-git-check'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    })
    assert.equal(cli.status, 0, `${cli.stdout}\n${cli.stderr}`)
})

test('approved exceptions and grouped dropdowns enforce exact declared order and reject invented headers', () => {
    const noiseDef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/synth/noise/definition.json'), 'utf8'))
    const reversedException = structuredClone(noiseDef.globals.type)
    reversedException.displayOrder = [...reversedException.displayOrder].reverse()
    const excRes = checkDropdownSpec('synth/noise', 'type', reversedException)
    assert.ok(excRes.problems.some(p => /approved semantic-order exception/.test(p)), excRes.problems.join('\n'))

    const textureDef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/filter/texture/definition.json'), 'utf8'))
    const inventedHeader = structuredClone(textureDef.globals.mode)
    inventedHeader.displayOrder = ['All:', ...[...inventedHeader.displayOrder].reverse()]
    const hdrRes = checkDropdownSpec('filter/texture', 'mode', inventedHeader)
    assert.ok(hdrRes.problems.some(p => /not present in choices/.test(p)), hdrRes.problems.join('\n'))

    const shape3dDef = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/effects/synth3d/shape3d/definition.json'), 'utf8'))
    const reorderedGroup = structuredClone(shape3dDef.globals.loopAOffset)
    const idx = reorderedGroup.displayOrder.indexOf('sphere')
    reorderedGroup.displayOrder.splice(idx, 1)
    reorderedGroup.displayOrder.splice(2, 0, 'sphere')
    const grpRes = checkDropdownSpec('synth3d/shape3d', 'loopAOffset', reorderedGroup)
    assert.ok(grpRes.problems.some(p => /grouped displayOrder must preserve/.test(p)), grpRes.problems.join('\n'))
})

const isEntry = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
if (isEntry) {
    // Allow running directly via `node shaders/tests/test_w25_dropdowns.mjs`.
}
