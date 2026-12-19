search synth
migration 12

scene(
  ambient: 0, ssao: 0, reflections: 0, background: [0, 0, 0],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], near: 0.5, far: 20),
  group(rot: [0, 0, 90],
    replicate(copies: 2, origin: [-0.5, 0, 0], translation: [1, 0, 0],
      group(rot: [0, 90, 0],
        replicate(copies: 3, origin: [0, -1, 0], translation: [0, 1, 0], scale: [-1, 1, 1], mode: "step",
          mesh("box", size: [0.25, 0.375, 0.375])))))
    .material(solid(color: [1, 0.25, 0]).emit(strength: 1))
).write(o0)

render(o0)
