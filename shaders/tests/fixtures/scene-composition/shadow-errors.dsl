search synth
migration 12

scene(
  light(type: "directional", dir: [-1, -1, 0], shadow: true),
  light(type: "directional", dir: [1, -1, 0], shadow: true),
  mesh("box").material(solid(color: [1, 1, 1])),
  light(type: "directional", dir: [0, -1, 1], shadow: true)
).write(o0)

render(o0)
