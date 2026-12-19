search synth
migration 12

scene(
  ambient: 0, ssao: 0, reflections: 0, background: [0, 0, 0],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], near: 0.5, far: 20),
  replicate(copies: 4, origin: [1, 0, 0], rotation: [0, 0, 90], orientation: [0, 0, -90], mode: "step",
    mesh("box", id: false, size: [0.5, 0.25, 0.25]))
    .material(solid(color: [1, 0.25, 0]).emit(strength: 1))
).write(o0)

render(o0)
