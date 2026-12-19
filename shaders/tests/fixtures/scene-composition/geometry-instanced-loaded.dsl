search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  camera(projection: "orthographic", height: 4, near: 0.5, far: 20),
  group(
    mesh(mesh0, id: "left", pos: [-0.87109375, 0, 0], scale: [0.75, 0.75, 1]),
    mesh(mesh0, id: "right", pos: [0.87890625, 0, 0], scale: [0.75, 0.75, 1])
  ).material(solid(color: [1, 0.5, 0.25]).emit(strength: 1))
).write(o0)
render(o0)
