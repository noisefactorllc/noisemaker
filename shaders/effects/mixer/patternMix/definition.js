// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "PatternMix",
    "namespace": "mixer",
    "func": "patternMix",
    "description": "Mix inputs using geometric patterns",
    "tags": [
        "blend",
        "pattern"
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
                "sourceA": 1,
                "sourceB": 0
            },
            "ui": {
                "label": "fg source",
                "control": "dropdown"
            }
        },
        "type": {
            "type": "int",
            "default": 7,
            "uniform": "patternType",
            "choices": {
                "checkerboard": 0,
                "concentricRings": 1,
                "dots": 2,
                "grid": 3,
                "hexagons": 4,
                "radialLines": 5,
                "spiral": 6,
                "stripes": 7,
                "triangularGrid": 8
            },
            "displayOrder": [
                "checkerboard",
                "concentricRings",
                "dots",
                "grid",
                "hexagons",
                "radialLines",
                "spiral",
                "stripes",
                "triangularGrid"
            ],
            "ui": {
                "label": "pattern type",
                "control": "dropdown"
            }
        },
        "scale": {
            "type": "float",
            "default": 18,
            "uniform": "scale",
            "min": 1,
            "max": 20,
            "ui": {
                "label": "scale",
                "control": "slider"
            }
        },
        "thickness": {
            "type": "float",
            "default": 0.5,
            "uniform": "thickness",
            "min": 0,
            "max": 1,
            "ui": {
                "label": "thickness",
                "control": "slider"
            }
        },
        "smoothness": {
            "type": "float",
            "default": 0.01,
            "uniform": "smoothness",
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
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "patternMix",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "blendTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search mixer, synth\n\nnoise(ridges: true, colorMode: mono)\n.write(o0)\n\nnoise(ridges: true)\n.patternMix(blendTex: read(o0))\n.write(o1)",
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "blendTex"
    }
})
