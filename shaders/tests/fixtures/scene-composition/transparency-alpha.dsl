search synth
migration 12

scene(
  reflections: 0,
  mesh("box", pos: [0, 0, 0]),
  mesh("plane", pos: [0, 0, -1]).material(solid(color: [1, 0, 0]).blend()),
  mesh("plane", pos: [0, 0, 1]).material(solid(color: [0, 1, 0]).blend(mode: "alpha", opacity: 0.5))
).write(o0)

render(o0)
