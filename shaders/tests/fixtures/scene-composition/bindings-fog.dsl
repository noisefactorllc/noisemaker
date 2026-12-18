search synth
migration 10

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.04, 0.06, 0.12],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 5], target: [0, 0, 0]),
  fog(
    mode: "linear",
    distance: "radial",
    color: [osc(type: sine, min: 0.15, max: 0.85, speed: 1), 0.4, 0.8],
    near: osc(type: sine, min: 0.0001, max: 0.0003, speed: 1),
    far: osc(type: sine, min: 0.0007, max: 0.0011, speed: 1)
  ),
  mesh("plane", id: "near-card", width: 1.8, height: 1.8, pos: [-1.1, 0, 0.5], rot: [90, 0, 0])
    .material(solid(color: [0.85, 0.25, 0.15]).emit(strength: 1)),
  mesh("plane", id: "far-card", width: 2.0, height: 2.0, pos: [1.3, 0, -2.0], rot: [90, 0, 0])
    .material(solid(color: [0.2, 0.75, 0.3]).emit(strength: 1))
).write(o0)

render(o0)
