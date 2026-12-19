search synth
migration 10

scene(
  ambient: 0, ssao: 0, reflections: 0, background: [0, 0, 0],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], near: 0.5, far: 20),
  replicate(copies: 5, origin: [-1.5, 0, 0], translation: [3, 0, 0], scale: 0.5, curve: "linear",
    mesh("box", id: 0, size: [0.5, 0.5, 0.25]))
    .material(solid(color: [1, 0.25, 0]).emit(strength: 1))
).write(o0)

render(o0)
