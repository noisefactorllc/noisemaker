search synth
migration 12

scene(
  mesh("box").deform(mode: "twist", strength: 1),
  mesh("box").deform(mode: "bend", strength: 0.5),
  mesh("box").deform(mode: "taper", strength: 0.3)
).write(o0)

render(o0)
