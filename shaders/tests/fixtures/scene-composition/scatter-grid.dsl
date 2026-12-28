search synth
migration 12

scene(
  scatter(layout: "grid", count: 4, cells: [2, 2, 1], extent: [4, 4, 0],
    group(mesh("box"), sprite(pos: [0, 0, 1]))
  )
).write(o0)

render(o0)
