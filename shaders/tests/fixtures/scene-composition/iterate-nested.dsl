search synth
migration 12

scene(
  ambient: 0.25,
  background: [0.05, 0.06, 0.11],
  ssao: 0,
  reflections: 0,
  camera(fov: 50, pos: [0, 4.4, 5.4], target: [0, 0, 0]),
  light(type: "directional", dir: [-0.35, -0.9, -0.45], color: [1, 0.97, 0.92], intensity: 2.1),
  light(type: "point", pos: [0, 3.5, 3.5], color: [0.8, 0.88, 1], intensity: 14, falloff: 1),
  iterate(outer: 6,
    group(
      rot: [0, 360 * outer.index / outer.count, 0],
      group(
        pos: [1.35 + outer.pos * 0.85, 0, 0],
        iterate(inner: 5,
          group(
            rot: [0, 360 * inner.index / inner.count, 0],
            mesh("box", id: "ring_node", size: [0.24, 0.24, 0.24], pos: [0.38, 0, 0])
              .material(
                solid(color: [0.2 + outer.pos * 0.75, 0.3 + inner.pos * 0.6, 0.85 - outer.pos * 0.5])
                  .pbr(metallic: 0.25, roughness: 0.4)
              )
          )
        )
      )
    )
  )
).write(o0)

render(o0)
