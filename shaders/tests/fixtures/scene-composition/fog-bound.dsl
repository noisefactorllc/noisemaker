search synth

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.05, 0.08, 0.15],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 5], target: [0, 0, 0]),
  fog(
    mode: "linear",
    distance: "radial",
    color: [osc(type: oscKind.sine, min: 0.1, max: 0.9, speed: 1), 0.3, 0.7],
    near: osc(type: oscKind.sine, min: 0.0001, max: 0.0003, speed: 1),
    far: osc(type: oscKind.sine, min: 0.0008, max: 0.0012, speed: 1)
  ),
  mesh("plane", id: "center-card", width: 2.0, height: 2.0, pos: [0, 0, 0], rot: [90, 0, 0])
    .material(solid(color: [0.8, 0.2, 0.1]).emit(strength: 1))
).write(o0)

render(o0)
