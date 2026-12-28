search synth
migration 12

scene(
  line(points: [[-1, 0, 0], [0, 1, 0], [1, 0, 0]], width: 0.1, closed: true),
  ribbon(points: [[0, -1, 0], [1, 0, 1], [2, 1, 0]], widths: [0.2, 0.4, 0.1], twist: 90)
    .material(solid().blend(mode: "add", opacity: 0.4))
).write(o0)

render(o0)
