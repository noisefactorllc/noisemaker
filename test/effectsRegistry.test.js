import assert from "assert"
import { register, EFFECTS, list } from "../js/noisemaker/effectsRegistry.js"

function valid(tensor, shape, time, speed, gain, bias) {
  assert.ok(tensor, "tensor is required for a valid effect")
  if (!Number.isFinite(gain)) {
    throw new TypeError(`gain must be finite, received ${gain}`)
  }
  if (!Number.isFinite(bias)) {
    throw new TypeError(`bias must be finite, received ${bias}`)
  }
  return {
    tensor,
    shape,
    time,
    speed,
    params: { gain, bias },
  }
}

register("valid", valid, { gain: 1, bias: 0 })
assert.strictEqual(EFFECTS.valid.func, valid)
assert.strictEqual(EFFECTS.valid.gain, 1)
assert.strictEqual(EFFECTS.valid.bias, 0)

function missingSpeed(tensor, shape, time) {
  if (tensor === undefined || shape === undefined || time === undefined) {
    throw new Error("signature guard")
  }
}
assert.throws(() => register("missingSpeed", missingSpeed, {}))

function wrongName(foo, shape, time, speed) {
  if (typeof foo === "object" && shape && time && speed) {
    throw new Error("signature guard")
  }
}
assert.throws(() => register("wrongName", wrongName, {}))

function badDefaultName(tensor, shape, time, speed) {
  if (tensor || shape || time || speed) {
    throw new Error(`unexpected execution ${tensor}`)
  }
}
assert.throws(() => register("badDefaultName", badDefaultName, { bias: 0 }))

function badDefaultCount(tensor, shape, time, speed) {
  if (tensor || shape || time || speed) {
    throw new Error(`unexpected execution ${tensor}`)
  }
}
assert.throws(() => register("badDefaultCount", badDefaultCount, { gain: 1 }))

assert.ok(list().includes("valid"))
assert.ok(EFFECTS.list().includes("valid"))
assert.strictEqual(list().includes("list"), false, "list() must not return 'list' as an effect")
assert.strictEqual(Object.keys(EFFECTS).includes("list"), false, "EFFECTS.list must be non-enumerable")

function defaultArrayAndCall(
  tensor,
  shape,
  time,
  speed,
  offset = [1, 2],
  bounds = Math.max(0, 1),
  opts = { a: 1, b: "x,y)" },
) {
  return { tensor, shape, time, speed, offset, bounds, opts }
}
register("defaultArrayAndCall", defaultArrayAndCall, {
  offset: [1, 2],
  bounds: 1,
  opts: { a: 1, b: "x,y)" },
})
assert.strictEqual(EFFECTS.defaultArrayAndCall.func, defaultArrayAndCall)
assert.deepStrictEqual(EFFECTS.defaultArrayAndCall.offset, [1, 2])
assert.strictEqual(EFFECTS.defaultArrayAndCall.bounds, 1)

function nullDefaults(tensor, shape, time, speed) {
  return { tensor, shape, time, speed }
}
register("nullDefaults", nullDefaults, null)
assert.strictEqual(EFFECTS.nullDefaults.func, nullDefaults)

assert.throws(() => register("nullFn", null), TypeError)
assert.throws(() => register("", nullDefaults, {}), TypeError)
assert.throws(() => register("   ", nullDefaults, {}), TypeError)
assert.throws(() => register(null, nullDefaults, {}), TypeError)
assert.throws(() => register("badDefaultsArr", nullDefaults, []), TypeError)
assert.throws(() => register("badDefaultsPrim", nullDefaults, 42), TypeError)
for (const reserved of ["__proto__", "constructor", "prototype", "list", "toString", "valueOf", "hasOwnProperty"]) {
  assert.throws(() => register(reserved, nullDefaults, {}), Error)
}
assert.strictEqual(EFFECTS.list, list)
assert.strictEqual(Object.getPrototypeOf(EFFECTS), Object.prototype)

console.log("effectsRegistry tests passed")
