// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "ShapeMask",
    "namespace": "mixer",
    "func": "shapeMask",
    "description": "Composite inputs inside and outside a geometric shape",
    "tags": [
        "blend",
        "geometric"
    ],
    "globals": {
        "blendTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "source b",
                "control": "surface",
                "category": "input"
            }
        },
        "invert": {
            "type": "int",
            "default": 0,
            "uniform": "invert",
            "choices": {
                "sourceA": 0,
                "sourceB": 1
            },
            "ui": {
                "label": "shape source",
                "control": "dropdown"
            }
        },
        "shape": {
            "type": "int",
            "default": 0,
            "uniform": "shape",
            "choices": {
                "circle": 0,
                "triangle": 1,
                "square": 2,
                "pentagon": 3,
                "hexagon": 4,
                "flower": 5,
                "ring": 6,
                "star": 7
            },
            "ui": {
                "label": "shape",
                "control": "dropdown"
            }
        },
        "radius": {
            "type": "float",
            "default": 0.7,
            "uniform": "radius",
            "min": 0,
            "max": 1,
            "randMin": 0.25,
            "randMax": 0.75,
            "ui": {
                "label": "radius",
                "control": "slider"
            }
        },
        "edgeSmooth": {
            "type": "float",
            "default": 0.01,
            "uniform": "edgeSmooth",
            "min": 0,
            "max": 0.25,
            "zero": 0,
            "ui": {
                "label": "smoothness",
                "control": "slider"
            }
        },
        "rotation": {
            "type": "float",
            "default": 0,
            "uniform": "rotation",
            "min": -180,
            "max": 180,
            "ui": {
                "label": "rotation",
                "control": "slider",
                "enabledBy": {
                    "param": "shape",
                    "notIn": [
                        0,
                        6
                    ]
                }
            }
        },
        "posX": {
            "type": "float",
            "default": 0,
            "uniform": "posX",
            "min": -1,
            "max": 1,
            "randChance": 0,
            "ui": {
                "label": "position x",
                "control": "slider",
                "category": "position"
            }
        },
        "posY": {
            "type": "float",
            "default": 0,
            "uniform": "posY",
            "min": -1,
            "max": 1,
            "randChance": 0,
            "ui": {
                "label": "position y",
                "control": "slider",
                "category": "position"
            }
        },
        "speed": {
            "type": "int",
            "default": 0,
            "uniform": "speed",
            "min": 0,
            "max": 4,
            "zero": 0,
            "randMax": 2,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "shapeMask",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "blendTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search mixer, synth\n\nnoise(ridges: true, colorMode: mono)\n.write(o0)\n\nnoise(ridges: true)\n.shapeMask(blendTex: read(o0))\n.write(o1)",
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "blendTex"
    }
})
