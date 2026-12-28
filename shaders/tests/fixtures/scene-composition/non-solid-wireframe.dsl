search synth
migration 12

scene(
  mesh("box").wireframe(width: 0.03).material(solid(color: [0, 1, 0])),
  iterate(i: 2, mesh("plane", pos: [i.index, 0, 1]).material(solid().blend()).wireframe(width: 0.01))
).write(o0)

render(o0)
