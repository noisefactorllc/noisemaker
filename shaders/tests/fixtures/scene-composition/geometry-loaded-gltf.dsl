search synth
migration 10

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  camera(projection: "orthographic", height: 4, near: 0.5, far: 20),
  mesh(mesh7, id: "gltf", pos: [0.25390625, 0, 0])
    .material(solid(color: [1, 0, 0.5]).emit(strength: 1))
).write(o0)
render(o0)
