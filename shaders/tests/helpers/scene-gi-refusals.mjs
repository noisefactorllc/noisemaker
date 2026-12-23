export const BOX = 'mesh("box").material(solid(color: [1, 1, 1]))'

/**
 * Programs that gi() refuses: the children of scene(), the message, the text that the
 * error points at, which occurrence of it, and what stands before scene().
 */
export const GI_REFUSALS = [
    [`gi(), ${BOX}, gi()`, /Only one gi\(\) per scene is supported/, 'gi()', 1],
    [`gi(mode: "space"), ${BOX}`, /Unknown gi mode 'space' \(expected: screen, world, full\)/, '"space"'],
    [`gi(mode: "world"), iterate(i: 4097, ${BOX})`, /gi\(\) with mode "world" takes at most 4096 meshes and copies, but this scene has 4097/, 'gi('],
    [`gi(mode: "full"), replicate(copies: 700, ${BOX}, mesh("sphere"), mesh("plane"), group(${BOX}, mesh("torus"), mesh("cone")))`, /takes at most 4096 meshes and copies, but this scene has 4200/, 'gi('],
    [`gi(intensity: 4.1), ${BOX}`, /intensity must be between 0 and 4/, '4.1'],
    [`gi(intensity: -0.1), ${BOX}`, /intensity must be between 0 and 4/, '0.1'],
    [`gi(radius: 0), ${BOX}`, /radius must be between 0.01 and 100/, '0)'],
    [`gi(radius: 101), ${BOX}`, /radius must be between 0.01 and 100/, '101'],
    [`gi(radius: "far"), ${BOX}`, /radius must be a finite number/, '"far"'],
    [`gi(strength: 1), ${BOX}`, /Unknown keyword 'strength'/, '1)'],
    [`gi("screen"), ${BOX}`, /keyword/, '"screen"'],
    [`gi().material(solid(color: [1, 1, 1])), ${BOX}`, /gi\(\) takes no links/, 'material'],
    [`group(gi(), ${BOX})`, /gi/, 'gi()'],
    [`replicate(copies: 2, gi(), ${BOX})`, /gi/, 'gi()'],
    [`iterate(i: 2, gi())`, /gi/, 'gi()'],
    [`iterate(i: 2, use(settings))`, /gi/, 'gi()', 0, 'part settings {\n  gi()\n}\n']
]
