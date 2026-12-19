search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("sphere", id: "drift", radius: 0.7,
    pos: [snoise(2 * time, y: -0.5, z: 0.25, seed: 4294967295),
          snoise(2 * time, y: -0.5, z: 0.25, seed: 4294967294), 0])
    .material(solid(color: [0.3, 0.1, 1]).emit(strength: 1))
).write(o0)

render(o0)
