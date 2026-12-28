search synth
migration 12

scene(
  ssao: 0, reflections: 0,
  mesh("box", id: "movement",
    pos: [
      smooth(interp(-1, 1, time, curve: "quadIn", _id: "sweep"), tau: 0.1, _id: "slide"),
      inertia(time, stiffness: 8, damping: 3, _id: "spring"),
      integrate(0.25, min: 0, max: 1, wrap: true, _id: "drift")
    ],
    rot: [
      select(counter(pulse(sin(time * 12), _id: "beat"), max: 2, wrap: true, _id: "count"), [0, 45, 90], _id: "angle"),
      hold(180 * time, sin(time * 6), _id: "tilt"),
      0
    ])
).write(o0)

render(o0)
