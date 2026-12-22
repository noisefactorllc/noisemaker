search synth
migration 12

scene(
  ambient: 0.05,
  ssao: 0,
  reflections: 1,
  reflectionProbe: [0, 1, 0],
  reflectionProbeSize: 64,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  group(pos: [0, 1, 0], rot: [-20, 15, 0],
    camera(projection: "orthographic", height: 4.5, near: 0.1, far: 60, pos: [0, 0, 8], target: [0, 0, 0])),
  light(type: "directional", dir: [0.5, -0.6, -1], intensity: 1.4),
  gi(intensity: 1.2),
  mesh("plane", id: "mirror", width: 6, height: 6)
    .material(solid(color: [0.5, 0.5, 0.5]).pbr(metallic: 0.1, roughness: 0.1))
    .reflector(),
  mesh("box", id: "left", size: [0.6, 1.4, 0.6], pos: [-1.4, 0.75, -0.4])
    .material(solid(color: [0.85, 0.2, 0.15])),
  mesh("sphere", id: "chrome", radius: 0.5, pos: [0.2, 0.55, -0.6])
    .material(solid(color: [0.9, 0.9, 0.9]).pbr(metallic: 1, roughness: 0.25)),
  mesh("box", id: "lamp", size: [0.25, 0.9, 0.25], pos: [1.5, 0.6, 0.3], rot: [0, 30, 15])
    .material(solid(color: [0.4, 0.8, 1]).emit(strength: 3))
).write(o0)

render(o0)
