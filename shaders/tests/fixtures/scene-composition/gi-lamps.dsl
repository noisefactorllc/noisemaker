search synth
migration 12

scene(
  ambient: 0.02,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.02, 0.02, 0.03],
  camera(fov: 50, near: 0.1, far: 100, pos: [0, 2.2, 6], target: [0, 0.7, 0]),
  gi(),
  mesh("plane", id: "floor", width: 12, height: 12)
    .material(solid(color: [0.8, 0.8, 0.8])),
  mesh("box", id: "wall", size: [7, 3, 0.2], pos: [0, 1.5, -2.2])
    .material(solid(color: [0.75, 0.75, 0.75])),
  mesh("box", id: "bar", size: [1.2, 0.08, 0.08], pos: [-1.6, 1.6, -1.6], rot: [0, 0, 20])
    .material(solid(color: [1, 0.35, 0.2]).emit(strength: 5)),
  mesh("torus", id: "ring", radius: 0.5, tube: 0.04, pos: [0.2, 1.5, -1.9], rot: [90, 0, 0])
    .material(solid(color: [0.3, 0.6, 1]).emit(strength: 5)),
  mesh("sphere", id: "bulb", radius: 0.2, pos: [1.8, 0.4, 0.4])
    .material(solid(color: [1, 0.85, 0.6]).emit(strength: 3)),
  mesh("plane", id: "panel", width: 0.9, height: 0.5, pos: [2, 2, -1], rot: [160, 0, 0])
    .material(solid(color: [0.5, 1, 0.6]).emit(strength: 4)),
  replicate(copies: 5, origin: [-2.2, 0.15, 1.2], translation: [0.55, 0, 0],
    mesh("cylinder", id: "peg", radius: 0.06, height: 0.3)
      .material(solid(color: [1, 0.5, 0.9]).emit(strength: 3)))
).write(o0)

render(o0)
