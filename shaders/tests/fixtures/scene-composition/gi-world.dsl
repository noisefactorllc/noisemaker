search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1.5,
  background: [0.03, 0.04, 0.06],
  camera(fov: 55, near: 0.1, far: 100, pos: [0.6, 1.5, 2.6], target: [0.9, 0.8, -1]),
  light(type: "directional", dir: [-0.6, -1, -0.15], color: [1, 0.95, 0.85], intensity: 3, shadow: true),
  gi(mode: "world", intensity: 1.2),
  mesh("box", id: "floor", size: [9, 0.1, 6], pos: [0, -0.05, 0])
    .material(solid(color: [0.85, 0.85, 0.85])),
  mesh("box", id: "back", size: [9, 3, 0.1], pos: [0, 1.5, -3])
    .material(solid(color: [0.8, 0.8, 0.8])),
  mesh("box", id: "behind", size: [0.1, 3, 6], pos: [-4.5, 1.5, 0])
    .material(solid(color: [0.9, 0.12, 0.08])),
  mesh("box", id: "roof", size: [6, 0.1, 6], pos: [1.5, 3.05, 0])
    .material(solid(color: [0.8, 0.8, 0.8])),
  mesh("cone", id: "pyramid", radius: 0.6, height: 0.9, segments: 4, pos: [0.2, 0.45, -1.4])
    .material(solid(color: [0.9, 0.7, 0.2])),
  iterate(i: 5, mesh("sphere", id: "balls", radius: 0.2, segments: 32, pos: [1 + i.index * 0.5, 0.2 + 0.4 * sin(3.14159265 * (time + i.pos)), -0.6])
    .material(solid(color: [0.3, 0.5 + i.pos * 0.4, 0.9]))),
  group(id: "tilted", pos: [2.6, 0.7, -2], rot: [0, 25, 20], scale: [1, 1.4, 0.6],
    mesh("cylinder", id: "drum", radius: 0.4, height: 0.8).material(solid(color: [0.7, 0.7, 0.7])))
).write(o0)

render(o0)
