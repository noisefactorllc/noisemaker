search synth
migration 12

scene(
  iterate(i: 2,
    iterate(i: 3,
      mesh("box", pos: [i.index, j.index, 0])
    )
  ),
  mesh("sphere", pos: [i.index, 0, 0])
).write(o0)

render(o0)
