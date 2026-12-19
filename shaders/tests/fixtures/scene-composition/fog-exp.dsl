search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.04, 0.08, 0.16],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 5], target: [0, 0, 0]),
  fog(mode: "exp", distance: "plane", color: [0.1, 0.7, 0.4], density: 0.2),
  mesh("plane", id: "near-center", width: 1.4, height: 1.4, pos: [0, 0, 1], rot: [90, 0, 0])
    .material(solid(color: [0.9, 0.2, 0.15]).emit(strength: 1)),
  mesh("plane", id: "off-axis-right", width: 1.4, height: 1.4, pos: [1.6, 0, 1], rot: [90, 0, 0])
    .material(solid(color: [0.9, 0.2, 0.15]).emit(strength: 1)),
  mesh("plane", id: "far-left", width: 2.6, height: 2.6, pos: [-2.4, 0, -3], rot: [90, 0, 0])
    .material(solid(color: [0.9, 0.2, 0.15]).emit(strength: 1))
).write(o0)

render(o0)
