search synth
migration 10

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.05, 0.1, 0.2],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 5], target: [0, 0, 0]),
  fog(mode: "linear", distance: "radial", color: [0.2, 0.5, 0.9], near: 2, far: 10),
  mesh("plane", id: "near-center", width: 1.4, height: 1.4, pos: [0, 0, 1], rot: [90, 0, 0])
    .material(solid(color: [0.8, 0.2, 0.1]).emit(strength: 1)),
  mesh("plane", id: "mid-left", width: 2.2, height: 2.2, pos: [-2.4, 0, -1], rot: [90, 0, 0])
    .material(solid(color: [0.8, 0.2, 0.1]).emit(strength: 1)),
  mesh("plane", id: "off-axis-right", width: 1.4, height: 1.4, pos: [1.6, 0, 1], rot: [90, 0, 0])
    .material(solid(color: [0.8, 0.2, 0.1]).emit(strength: 1))
).write(o0)

render(o0)
