search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  camera(projection: "orthographic", height: 4, near: 0.5, far: 20),
  mesh("grid", id: "tiles", width: 2.75, height: 1.75, segX: 5, segY: 3)
    .material(solid(color: [1, 0.5, 0]).emit(strength: 1))
).write(o0)
render(o0)
