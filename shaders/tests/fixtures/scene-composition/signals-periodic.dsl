search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 5, pos: [0, 0, 5], target: [0, 0, 0]),
  light(type: "directional", dir: [0.3, -0.5, -1], intensity: 1.5 + 0.5 * sin(2 * Math.PI * (time + 0.25))),
  // A closed ring has no repeated last spoke.
  iterate(i: 24,
    mesh("box", size: [0.8, 0.12, 0.15], id: "spoke",
      pos: [1.7 * cos(2 * Math.PI * i.index / i.count),
            1.7 * sin(2 * Math.PI * i.index / i.count), 0],
      rot: [0, 0, 360 * i.index / i.count],
      scale: [1 + 0.4 * sin(2 * Math.PI * (time - i.index / i.count)), 1, 1])
      .material(solid(color: hsl(h: i.index / i.count, s: 0.8, l: 0.55))
        .pbr(metallic: 0.25, roughness: 0.5 + 0.3 * cos(2 * Math.PI * (time - i.index / i.count))))),
  group(scale: [0.6, 0.6, 0.6],
    mesh("box", id: "wave", size: [0.7, 0.3, 0.1],
      pos: [1.2 * cos(-2 * Math.PI * time), 1.2 * sin(-2 * Math.PI * time), 0],
      rot: [0, 0, -360 * time],
      scale: [1 + 0.4 * sin(2 * Math.PI * time), 1, 1])
      .material(solid(color: [1, 0.4, 0.05]).emit(strength: 1)),
    mesh("sphere", id: "orbit", radius: 0.3,
      pos: [0, 0.4 * snoise(0.25 + cos(2 * Math.PI * time), y: 0.5 + sin(2 * Math.PI * time), seed: 17), 0])
      .material(solid(color: [0.2, 0.8, 1]).emit(strength: 1)))
).write(o0)

render(o0)
