// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Remap",
    "namespace": "synth",
    "func": "remap",
    "description": "Polygon zones routed to engine surfaces (companion to the Remap zone-editor app)",
    "tags": [
        "geometric",
        "blend"
    ],
    "globals": (() => {
        const o = {
            "zoneCount": {
                "type": "int",
                "default": 0,
                "uniform": "zoneCount",
                "min": 0,
                "max": 8,
                "step": 1,
                "ui": {
                    "label": "zone count",
                    "control": "slider"
                }
            },
            "bgColor": {
                "type": "color",
                "default": [
                    0,
                    0,
                    0
                ],
                "uniform": "bgColor",
                "ui": {
                    "label": "background",
                    "control": "color"
                }
            },
            "bgAlpha": {
                "type": "float",
                "default": 1,
                "uniform": "bgAlpha",
                "min": 0,
                "max": 1,
                "ui": {
                    "label": "background alpha",
                    "control": "slider"
                }
            },
            "smoothEdge": {
                "type": "float",
                "default": 0.04,
                "uniform": "smoothEdge",
                "min": 0,
                "max": 1,
                "step": 0.01,
                "ui": {
                    "label": "edge smoothing",
                    "control": "slider"
                }
            }
        }
        for (let i = 0; i < 8; i++) {
            o[`zone${i}Tex`] = {
                "type": "surface",
                "default": "none",
                "colorModeUniform": `zone${i}_active`,
                "unset": "own",
                "ui": {
                    "label": `zone ${1 + i} source`,
                    "category": "input",
                    "enabledBy": {
                        "param": "zoneCount",
                        "gt": i
                    },
                    "control": "surface"
                }
            }
            o[`zone${i}_count`] = {
                "type": "int",
                "default": 0,
                "uniform": `zone${i}_count`,
                "min": 0,
                "max": 64,
                "ui": {
                    "label": "vertices",
                    "control": "slider",
                    "hidden": true,
                    "category": `zone ${1 + i}`,
                    "enabledBy": {
                        "param": "zoneCount",
                        "gt": i
                    }
                }
            }
            o[`zone${i}_alpha`] = {
                "type": "float",
                "default": 1,
                "uniform": `zone${i}_alpha`,
                "min": 0,
                "max": 1,
                "ui": {
                    "label": "alpha",
                    "control": "slider",
                    "category": `zone ${1 + i}`,
                    "enabledBy": {
                        "param": "zoneCount",
                        "gt": i
                    }
                }
            }
            o[`zone${i}_bounds`] = {
                "type": "vec4",
                "default": [
                    0,
                    0,
                    1,
                    1
                ],
                "uniform": `zone${i}_bounds`,
                "ui": {
                    "label": "bounds",
                    "control": "slider",
                    "hidden": true,
                    "format": "vector",
                    "category": `zone ${1 + i}`
                }
            }
            for (let j = 0; j < 32; j++) {
                o[`zone${i}_v${j}`] = {
                    "type": "vec4",
                    "default": [
                        0,
                        0,
                        0,
                        0
                    ],
                    "uniform": `zone${i}_v${j}`,
                    "ui": {
                        "label": `verts ${2 * j}–${1 + 2 * j}`,
                        "control": "slider",
                        "hidden": true,
                        "format": "vector",
                        "category": `zone ${1 + i}`
                    }
                }
            }
        }
        return o
    })(),
    "passes": [
        {
            "name": "render",
            "program": "remap",
            "inputs": {
                "zone0_tex": "zone0Tex",
                "zone1_tex": "zone1Tex",
                "zone2_tex": "zone2Tex",
                "zone3_tex": "zone3Tex",
                "zone4_tex": "zone4Tex",
                "zone5_tex": "zone5Tex",
                "zone6_tex": "zone6Tex",
                "zone7_tex": "zone7Tex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "uniformLayout": (() => {
        const o = {
            "bgColor": {
                "slot": 0,
                "components": "xyz"
            },
            "bgAlpha": {
                "slot": 0,
                "components": "w"
            },
            "zoneCount": {
                "slot": 1,
                "components": "x"
            },
            "smoothEdge": {
                "slot": 1,
                "components": "y"
            },
            "time": {
                "slot": 1,
                "components": "w"
            },
            "resolution": {
                "slot": 266,
                "components": "xy"
            }
        }
        for (let i = 0; i < 8; i++) {
            o[`zone${i}_count`] = {
                "slot": 2 + i,
                "components": "x"
            }
            o[`zone${i}_active`] = {
                "slot": 2 + i,
                "components": "y"
            }
            o[`zone${i}_alpha`] = {
                "slot": 2 + i,
                "components": "w"
            }
            o[`zone${i}_bounds`] = {
                "slot": 267 + i,
                "components": "xyzw"
            }
            for (let j = 0; j < 32; j++) {
                o[`zone${i}_v${j}`] = {
                    "slot": 10 + 32 * i + j,
                    "components": "xyzw"
                }
            }
        }
        return o
    })(),
    "openCategories": [
        "general"
    ],
    "defaultProgram": "search synth\n\nnoise(ridges: true).write(o1)\nperlin(scale: 50).write(o2)\n\nremap(bgColor: #336699, bgAlpha: 1, zoneCount: 8, smoothEdge: 0.1,\n  zone0Tex: read(o1), zone0_count: 4, zone0_v0: [0.2, 0.44, 0.04, 0.46], zone0_v1: [0.06, 0.06, 0.22, 0.04],\n  zone1Tex: read(o2), zone1_count: 4, zone1_v0: [0.46, 0.44, 0.28, 0.44], zone1_v1: [0.28, 0.06, 0.46, 0.06],\n  zone2Tex: read(o1), zone2_count: 4, zone2_v0: [0.72, 0.44, 0.52, 0.42], zone2_v1: [0.5, 0.06, 0.7, 0.08],\n  zone3Tex: read(o2), zone3_count: 4, zone3_v0: [0.92, 0.44, 0.76, 0.46], zone3_v1: [0.78, 0.06, 0.94, 0.04],\n  zone4Tex: read(o1), zone4_count: 4, zone4_v0: [0.22, 0.94, 0.04, 0.94], zone4_v1: [0.04, 0.56, 0.22, 0.56],\n  zone5Tex: read(o2), zone5_count: 4, zone5_v0: [0.48, 0.94, 0.28, 0.92], zone5_v1: [0.26, 0.56, 0.46, 0.58],\n  zone6Tex: read(o1), zone6_count: 4, zone6_v0: [0.68, 0.94, 0.52, 0.96], zone6_v1: [0.54, 0.56, 0.7, 0.54],\n  zone7Tex: read(o2), zone7_count: 4, zone7_v0: [0.94, 0.94, 0.76, 0.94], zone7_v1: [0.76, 0.56, 0.94, 0.56]\n).write(o0)\nrender(o0)",
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "zone0_tex": "zone0Tex",
        "zone1_tex": "zone1Tex",
        "zone2_tex": "zone2Tex",
        "zone3_tex": "zone3Tex",
        "zone4_tex": "zone4Tex",
        "zone5_tex": "zone5Tex",
        "zone6_tex": "zone6Tex",
        "zone7_tex": "zone7Tex"
    }
})
