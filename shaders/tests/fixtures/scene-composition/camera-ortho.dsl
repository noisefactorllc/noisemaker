search synth
migration 11

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  camera(projection: "orthographic", height: 4, fov: 60, near: 0.5, far: 20),
  fog(mode: "linear", distance: "plane", color: [0, 0, 0], near: 2, far: 12),
  mesh("box", id: "left", size: [1, 1, 1], pos: [-1, 0, 1])
    .material(solid(color: [1, 0, 0]).emit(strength: 1)),
  mesh("box", id: "right", size: [1, 1, 1], pos: [1, 0, -2])
    .material(solid(color: [1, 0, 0]).emit(strength: 1)),
  mesh("box", size: [0.5, 0.5, 0.5], pos: [-1, 0, -2])
    .material(solid(color: [0, 1, 0]).emit(strength: 1)),
  mesh("box", size: [0.5, 0.5, 0.1], pos: [0, 1, 4.8])
    .material(solid(color: [0, 0, 1]).emit(strength: 1))
).write(o0)
render(o0)
