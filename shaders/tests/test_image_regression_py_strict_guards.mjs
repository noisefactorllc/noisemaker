import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/image_regression.py')

test('scripts/image_regression.py rejects NaN arrays, shape mismatches, and invalid CLI bounds', () => {
    const pyCheck = spawnSync('python3', ['-c', `
import importlib.util, math, sys
import numpy as np
spec = importlib.util.spec_from_file_location('image_regression', ${JSON.stringify(SCRIPT_PATH)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

def expect_error(fn, label):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError(f'expected ValueError for {label}')

expect_error(lambda: mod.compare(np.array([]), np.array([])), 'empty')
expect_error(lambda: mod.compare(np.zeros((2, 2)), np.zeros((2, 3))), 'shape mismatch')
expect_error(lambda: mod.compare(np.array([[float('nan')]]), np.array([[0.0]])), 'NaN left')
expect_error(lambda: mod.compare(np.array([[0.0]]), np.array([[float('inf')]])), 'Inf right')
assert math.isclose(mod.compare(np.array([[0.1, 0.5]]), np.array([[0.1, 0.7]])), 0.2, rel_tol=1e-6)
print('OK')
`], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 15000 })
    assert.equal(pyCheck.status, 0, `python compare checks failed:\n${pyCheck.stdout}\n${pyCheck.stderr}`)
    assert.equal(pyCheck.stdout.trim(), 'OK')

    for (const badArgs of [
        ['--width', '0'],
        ['--height', '-4'],
        ['--threshold', '-1'],
        ['--threshold', 'nan'],
        ['--time', 'nan'],
    ]) {
        const res = spawnSync('python3', [SCRIPT_PATH, ...badArgs], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 15000 })
        assert.equal(res.status, 2, `expected exit 2 from argparse for ${badArgs.join(' ')} (got ${res.status}): ${res.stderr}`)
    }
})
