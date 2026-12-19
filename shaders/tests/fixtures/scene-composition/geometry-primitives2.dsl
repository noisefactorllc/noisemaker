search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  camera(projection: "orthographic", height: 4, near: 0.5, far: 20),
  group(
    mesh("cone", id: "cone", pos: [-1.25, 0, 0], radius: 0.5, height: 1.75, segments: 32)
      .material(solid(color: [1, 0, 0]).emit(strength: 1)),
    mesh("capsule", id: "capsule", radius: 0.4, height: 1.8, segments: 32, rings: 8)
      .material(solid(color: [0.25, 1, 0]).emit(strength: 1)),
    mesh("icosphere", id: "icosphere", pos: [1.25, 0, 0], radius: 0.55, subdivisions: 2)
      .material(solid(color: [0.25, 0, 1]).emit(strength: 1))
  )
).write(o0)
render(o0)
