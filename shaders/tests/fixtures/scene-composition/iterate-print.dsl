search synth, filter
migration 12

cell(scale: 78, speed: 0, seed: 3).halftone(mode: 1, frequency: 12, monoAngle: 15).write(o2)

scene(
  ambient: 0.12, ssao: 0, reflections: 0,
  background: [0.025, 0.045, 0.08], exposure: 1,
  camera(pos: [0, 0, 5], target: [0, 0, 0], projection: "orthographic", height: 4, near: 0.5, far: 12),
  light(type: "directional", dir: [0.4, -0.6, -1], intensity: 2),
  // Keep both ends of the open row.
  iterate(row: 5,
    mesh("box", size: [0.46, 0.46, 0.22], id: "line-print",
      pos: [-1.5 + 3 * row.pos, -1.4375, 0])
      .material(surface(o2, tint: [0.9, 0.65, 0.35]).pbr(metallic: 0, roughness: 0.7))),
  // Exclude the duplicate endpoint on the ring.
  iterate(ring: 9,
    mesh("box", size: [0.46, 0.46, 0.22], id: "ring-print",
      pos: [cos(2 * Math.PI * ring.index / ring.count),
            0.45 + sin(2 * Math.PI * ring.index / ring.count), 0],
      rot: [0, 0, 360 * ring.index / ring.count])
      .material(surface(o2, tint: [0.9, 0.65, 0.35]).pbr(metallic: 0, roughness: 0.7)))
).write(o0)

render(o0)
