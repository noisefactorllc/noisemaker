search synth, filter
migration 12

scene(
  ssao: 0, reflections: 0,
  mesh("box", pos: [smooth(time, tau: 0.2, _id: "slide"), 0, 0])
).smooth(strength: 0.5).write(o0)

render(o0)
