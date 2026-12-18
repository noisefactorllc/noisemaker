search synth
migration 10

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.06, 0.06, 0.14],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 5], target: [0, 0, 0]),
  fog(mode: "exp2", distance: "planeAbs", color: [0.85, 0.65, 0.15], density: 0.18),
  mesh("plane", id: "near-center", width: 1.4, height: 1.4, pos: [0, 0, 1], rot: [90, 0, 0])
    .material(solid(color: [0.15, 0.25, 0.85]).emit(strength: 1)),
  mesh("plane", id: "off-axis-right", width: 1.4, height: 1.4, pos: [1.6, 0, 1], rot: [90, 0, 0])
    .material(solid(color: [0.15, 0.25, 0.85]).emit(strength: 1)),
  mesh("plane", id: "far-left", width: 2.6, height: 2.6, pos: [-2.4, 0, -3], rot: [90, 0, 0])
    .material(solid(color: [0.15, 0.25, 0.85]).emit(strength: 1))
).write(o0)

render(o0)
