search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  camera(projection: "orthographic", height: 4, near: 0.5, far: 20),
  mesh(mesh0, id: "obj", pos: [-0.24609375, 0, 0])
    .material(solid(color: [1, 0.25, 0]).emit(strength: 1))
).write(o0)
render(o0)
