import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('scripts/fix_wgsl_types.py anchors literal checks, handles parens/empty calls, and avoids identifier u32 misinference', () => {
    const py = `
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('fix_wgsl_types', pathlib.Path(${JSON.stringify(REPO_ROOT)}) / 'scripts' / 'fix_wgsl_types.py')
mod = importlib.util.module_from_spec(spec)
sys.modules['fix_wgsl_types'] = mod
spec.loader.exec_module(mod)

# Literal matchers must require full-string match
assert mod.is_int_literal('42') is True
assert mod.is_int_literal('1 + 2.5') is False
assert mod.is_uint_literal('42u') is True
assert mod.is_uint_literal('1use') is False
assert mod.is_uint_literal('1u + foo') is False
assert mod.is_float_literal('1.5f') is True
assert mod.is_float_literal('1.5 + foo') is False

env = mod.TypeEnv({}, {})
env.set('x', 'f32')
env.set('tau', 'f32')

# Compound float expressions starting with an int must infer f32, not i32
assert mod.infer_type('1 + 2.5', env) == 'f32'

# Identifiers ending in 'u' (tau, nu, mu) must NOT trigger u32 inference
assert mod.infer_type('x * tau', env) == 'f32'
assert mod.infer_type('nu + 1.0', env) == 'f32'
assert mod.infer_type('42u', env) == 'u32'
assert mod.infer_type('idx + 1u', env) == 'u32'

# Non-enclosing outer parens must not be stripped into broken syntax
assert mod.infer_type('(1.0) + (2.0)', env) == 'f32'
assert mod.infer_type('(x) + (tau)', env) == 'f32'

# A constructor or call prefix does not determine a compound expression's type.
assert mod.infer_type('f32(x) > 0.0', env) == 'bool'
assert mod.infer_type('sin(x) == sin(tau)', env) == 'bool'
assert mod.infer_type('vec2<f32>(x, tau).x', env) == 'f32'
assert mod.infer_type('vec2<f32>(x, tau)', env) == 'vec2<f32>'

# Zero-arg calls must not crash with IndexError
assert mod.guess_type_from_call('sin', [], env) == 'f32'
assert mod.guess_type_from_call('min', [], env) is None
print('OK')
`
    const res = spawnSync('python3', ['-c', py], { cwd: REPO_ROOT, encoding: 'utf8' })
    assert.equal(res.status, 0, `python3 check failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`)
    assert.equal(res.stdout.trim(), 'OK')
})
