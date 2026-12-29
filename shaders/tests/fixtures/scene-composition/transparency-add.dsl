search synth
migration 12

gradient().write(o2)
read(o2).write(o1)
scene(
  iterate(i: 3, mesh("box", pos: [i.index, 0, 0]).material(surface(o1).blend(mode: "add", opacity: i.pos)))
).write(o0)

render(o0)
