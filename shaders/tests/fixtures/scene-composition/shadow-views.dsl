search synth
migration 12

scene(
  ambient: 0.05,
  ssao: 0,
  reflections: 1,
  reflectionProbe: [0, 1, 0.4],
  reflectionProbeSize: 64,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(fov: 45, near: 0.1, far: 60, pos: [1.5, 2.6, 6], target: [0, 0.6, 0]),
  light(type: "directional", dir: [-0.5, -1, -0.6], intensity: 2.4, shadow: true),
  gi(intensity: 1.2),
  mesh("plane", id: "mirror", width: 9, height: 9)
    .material(solid(color: [0.6, 0.6, 0.6]).pbr(metallic: 0.1, roughness: 0.1))
    .reflector(),
  mesh("box", id: "left", size: [0.6, 1.4, 0.6], pos: [-1.4, 0.75, -0.4])
    .material(solid(color: [0.85, 0.2, 0.15])),
  mesh("sphere", id: "chrome", radius: 0.5, pos: [0.2, 0.55, -0.6])
    .material(solid(color: [0.9, 0.9, 0.9]).pbr(metallic: 1, roughness: 0.25)),
  mesh("box", id: "lamp", size: [0.25, 0.9, 0.25], pos: [1.5, 0.6, 0.3], rot: [0, 30, 15])
    .material(solid(color: [0.4, 0.8, 1]).emit(strength: 3))
).write(o0)

render(o0)
