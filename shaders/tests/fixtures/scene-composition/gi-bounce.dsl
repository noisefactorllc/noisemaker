search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1.5,
  background: [0.05, 0.08, 0.12],
  camera(fov: 50, near: 0.1, far: 100, pos: [0.5, 2, 5.5], target: [0, 0.8, 0]),
  light(type: "directional", dir: [0, -0.05, -1], color: [1, 0.95, 0.85], intensity: 3),
  fog(mode: "linear", distance: "radial", color: [0.05, 0.08, 0.12], near: 4, far: 20),
  gi(mode: "screen", intensity: 1.5, radius: 8),
  mesh("plane", id: "floor", width: 12, height: 12)
    .material(solid(color: [0.9, 0.9, 0.9])),
  mesh("box", id: "wall", size: [4, 2.4, 0.2], pos: [-0.4, 1.2, -1.8])
    .material(solid(color: [0.9, 0.12, 0.08])),
  mesh("box", id: "post", size: [0.08, 1.4, 0.08], pos: [-1.4, 0.7, -0.6])
    .material(solid(color: [0.6, 0.6, 0.6])),
  mesh("box", id: "slab", size: [1.2, 0.8, 0.1], pos: [0.9, 0.4, -0.5])
    .material(solid(color: [0.3, 0.6, 0.9]))
).write(o0)

render(o0)
