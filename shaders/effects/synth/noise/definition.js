// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Noise",
    "namespace": "synth",
    "func": "noise",
    "description": "Value noise with multiple interpolation types",
    "tags": [
        "noise"
    ],
    "globals": {
        "type": {
            "type": "int",
            "default": 10,
            "define": "NOISE_TYPE",
            "choices": {
                "constant": 0,
                "linear": 1,
                "hermite": 2,
                "catmullRom3x3": 3,
                "catmullRom4x4": 4,
                "bSpline3x3": 5,
                "bSpline4x4": 6,
                "simplex": 10,
                "sine": 11
            },
            "displayOrder": [
                "constant",
                "linear",
                "hermite",
                "catmullRom3x3",
                "catmullRom4x4",
                "bSpline3x3",
                "bSpline4x4",
                "simplex",
                "sine"
            ],
            "ui": {
                "label": "noise type",
                "control": "dropdown"
            }
        },
        "octaves": {
            "type": "int",
            "default": 2,
            "uniform": "octaves",
            "min": 1,
            "max": 8,
            "ui": {
                "label": "octaves",
                "control": "slider"
            }
        },
        "scaleX": {
            "type": "float",
            "default": 75,
            "uniform": "scaleX",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "horiz scale",
                "control": "slider",
                "category": "transform"
            }
        },
        "scaleY": {
            "type": "float",
            "default": 75,
            "uniform": "scaleY",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "vert scale",
                "control": "slider",
                "category": "transform"
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "uniform": "seed",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "seed",
                "control": "slider"
            }
        },
        "wrap": {
            "type": "boolean",
            "default": true,
            "uniform": "wrap",
            "ui": {
                "label": "wrap",
                "control": "checkbox",
                "enabledBy": {
                    "param": "type",
                    "notIn": [
                        10,
                        11
                    ]
                }
            }
        },
        "ridges": {
            "type": "boolean",
            "default": false,
            "uniform": "ridges",
            "ui": {
                "label": "ridges",
                "control": "checkbox"
            }
        },
        "loopOffset": {
            "type": "int",
            "default": 300,
            "define": "LOOP_OFFSET",
            "choices": {
                "Shapes:": null,
                "circle": 10,
                "triangle": 20,
                "diamond": 30,
                "square": 40,
                "pentagon": 50,
                "hexagon": 60,
                "heptagon": 70,
                "octagon": 80,
                "nonagon": 90,
                "decagon": 100,
                "hendecagon": 110,
                "dodecagon": 120,
                "Directional:": null,
                "horizontalScan": 200,
                "verticalScan": 210,
                "Misc:": null,
                "noise": 300,
                "rings": 400,
                "sine": 410
            },
            "displayOrder": [
                "Shapes:",
                "circle",
                "triangle",
                "diamond",
                "square",
                "pentagon",
                "hexagon",
                "heptagon",
                "octagon",
                "nonagon",
                "decagon",
                "hendecagon",
                "dodecagon",
                "Directional:",
                "horizontalScan",
                "verticalScan",
                "Misc:",
                "noise",
                "rings",
                "sine"
            ],
            "ui": {
                "label": "loop offset",
                "control": "dropdown",
                "category": "animation"
            }
        },
        "loopScale": {
            "type": "float",
            "default": 75,
            "uniform": "loopScale",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "loop scale",
                "control": "slider",
                "category": "animation"
            }
        },
        "speed": {
            "type": "int",
            "default": 25,
            "uniform": "speed",
            "min": -100,
            "max": 100,
            "zero": 0,
            "ui": {
                "label": "speed",
                "control": "slider",
                "category": "animation"
            }
        },
        "colorMode": {
            "type": "int",
            "default": 1,
            "define": "COLOR_MODE",
            "choices": {
                "mono": 0,
                "rgb": 1,
                "srgb": 2,
                "oklab": 3,
                "hsv": 4
            },
            "ui": {
                "label": "color mode",
                "control": "dropdown"
            }
        },
        "hueRotation": {
            "type": "float",
            "default": 179,
            "uniform": "hueRotation",
            "min": 0,
            "max": 360,
            "ui": {
                "label": "hue rotate",
                "control": "slider",
                "enabledBy": {
                    "param": "colorMode",
                    "in": [
                        2,
                        3,
                        4
                    ]
                }
            }
        },
        "hueRange": {
            "type": "float",
            "default": 25,
            "uniform": "hueRange",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "hue range",
                "control": "slider",
                "enabledBy": {
                    "param": "colorMode",
                    "eq": 4
                }
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "noise",
            "inputs": {},
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "uniformLayout": {
        "resolution": {
            "slot": 0,
            "components": "xy"
        },
        "time": {
            "slot": 0,
            "components": "z"
        },
        "aspectRatio": {
            "slot": 0,
            "components": "w"
        },
        "scaleX": {
            "slot": 1,
            "components": "x"
        },
        "scaleY": {
            "slot": 1,
            "components": "y"
        },
        "seed": {
            "slot": 1,
            "components": "z"
        },
        "loopScale": {
            "slot": 1,
            "components": "w"
        },
        "speed": {
            "slot": 2,
            "components": "x"
        },
        "octaves": {
            "slot": 2,
            "components": "w"
        },
        "ridges": {
            "slot": 3,
            "components": "x"
        },
        "wrap": {
            "slot": 3,
            "components": "y"
        },
        "hueRotation": {
            "slot": 3,
            "components": "z"
        },
        "hueRange": {
            "slot": 3,
            "components": "w"
        },
        "tileOffset": {
            "slot": 4,
            "components": "xy"
        },
        "fullResolution": {
            "slot": 4,
            "components": "zw"
        }
    },
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
