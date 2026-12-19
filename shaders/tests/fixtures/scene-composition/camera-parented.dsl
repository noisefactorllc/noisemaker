search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  group(id: 0, pos: [2, 0, 0],
    group(id: "rig", scale: [-2, 1, 1],
      // The parent moves the eye and target together.
      camera(pos: [1, 0, 5], target: [1, 0, 0], up: [1, 1, 0])
    )
  ),
  mesh("box", size: [1, 1, 1], pos: [0.6, 0, 0])
    .material(solid(color: [0.9, 0.5, 0.1]).emit(strength: 1))
).write(o0)
render(o0)
