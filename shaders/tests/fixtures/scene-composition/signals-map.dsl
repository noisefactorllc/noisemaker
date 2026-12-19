search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("box", id: "ramp", size: [0.6, 1.5, 0.3],
    pos: [map(time, from: [0, 1], to: [-1, 1]), 0, 0])
    .material(solid(color: [0.05, map(time, to: [1, 0.2]), 0.8]).emit(strength: 1))
).write(o0)

render(o0)
