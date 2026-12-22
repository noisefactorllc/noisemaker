search synth
migration 12

scene(
  ambient: 0.05,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.02, 0.02, 0.03],
  camera(fov: 50, near: 0.1, far: 100, pos: [0, 2, 5], target: [0, 0.6, 0]),
  light(type: "directional", dir: [0.6, -1, -0.6], intensity: 1),
  gi(
    intensity: osc(type: sine, min: 0.1, max: 0.6, speed: 1),
    radius: osc(type: sine, min: 0.01, max: 0.12, speed: 1)
  ),
  mesh("plane", id: "floor", width: 8, height: 8)
    .material(solid(color: [0.8, 0.8, 0.8])),
  mesh("box", id: "block", size: [1, 1.2, 1], pos: [-0.9, 0.6, -0.5], rot: [0, 25, 0])
    .material(solid(color: [0.2, 0.5, 0.9])),
  mesh("sphere", id: "lamp", radius: 0.25, pos: [1, 0.6, 0.2])
    .material(solid(color: [1, 0.6, 0.3]).emit(strength: osc(type: sine, min: 0, max: 0.3, speed: 2)))
).write(o0)

render(o0)
