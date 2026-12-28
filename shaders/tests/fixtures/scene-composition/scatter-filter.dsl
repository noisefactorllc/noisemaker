search synth, filter
migration 12
seed 42

gradient().scatter(radius: 2).write(o1)
scene(scatter(layout: "cloud", count: 3, mesh("box").material(surface(o1)))).write(o0)

render(o0)
