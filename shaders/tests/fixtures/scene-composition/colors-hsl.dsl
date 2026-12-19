search synth
migration 11

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("plane", width: 2, height: 2, rot: [90, 0, 0])
    .material(solid(color: hsl(h: time, s: 1, l: 0.5)).emit(strength: 1))
).write(o0)

render(o0)
