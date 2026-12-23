search synth
migration 12

scene(
  ambient: 0.02,
  ssao: 0,
  reflections: 0,
  exposure: 1.4,
  background: [0.04, 0.05, 0.08],
  camera(fov: 48, near: 0.1, far: 100, pos: [2.8, 2.4, 4.4], target: [0, 0.6, 0]),
  light(type: "directional", dir: [0.5, -1, -0.45], intensity: 3),
  gi(mode: "full", intensity: 1, radius: 2),
  mesh("plane", id: "floor", width: 14, height: 14)
    .material(solid(color: [0.85, 0.85, 0.85])),
  mesh("box", id: "red", size: [1.2, 1.8, 1.2], pos: [-1.4, 0.9, -0.5])
    .material(solid(color: [0.85, 0.12, 0.08])),
  mesh("box", id: "shelf", size: [1.6, 0.08, 0.8], pos: [0.7, 0.8, 0.2])
    .material(solid(color: [0.75, 0.75, 0.75])),
  mesh("box", id: "leg", size: [0.08, 0.76, 0.6], pos: [1.4, 0.38, 0.2])
    .material(solid(color: [0.2, 0.5, 0.25])),
  mesh("icosphere", id: "rock", radius: 0.45, subdivisions: 1, pos: [0.3, 0.4, 1 + 0.3 * sin(6.2831853 * time)])
    .material(solid(color: [0.6, 0.6, 0.65])),
  mesh("torus", id: "ring", radius: 0.4, tube: 0.1, pos: [0.6, 1.3, 0.2], rot: [70, 0, 15])
    .material(solid(color: [0.2, 0.3, 0.9])),
  mesh("box", id: "lamp", size: [0.2, 0.2, 0.2], pos: [-0.2, 1.7, 1])
    .material(solid(color: [1, 0.8, 0.5]).emit(strength: 2))
).write(o0)

render(o0)
