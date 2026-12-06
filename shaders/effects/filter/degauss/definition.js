// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Degauss",
    "namespace": "filter",
    "func": "degauss",
    "description": "CRT degauss effect",
    "tags": [
        "distort"
    ],
    "globals": {
        "displacement": {
            "type": "float",
            "default": 0.0625,
            "uniform": "displacement",
            "min": 0,
            "max": 0.25,
            "step": 0.001,
            "ui": {
                "label": "displacement",
                "control": "slider"
            }
        },
        "direction": {
            "type": "float",
            "default": 0,
            "uniform": "direction",
            "min": -180,
            "max": 180,
            "ui": {
                "label": "direction",
                "control": "slider"
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "uniform": "seed",
            "min": 1,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "seed",
                "control": "slider"
            }
        },
        "speed": {
            "type": "float",
            "default": 1,
            "uniform": "speed",
            "min": 0,
            "max": 2,
            "step": 0.1,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "degauss",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "displacement": "displacement",
                "speed": "speed",
                "seed": "seed",
                "direction": "direction"
            },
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
        "displacement": {
            "slot": 0,
            "components": "z"
        },
        "time": {
            "slot": 0,
            "components": "w"
        },
        "speed": {
            "slot": 1,
            "components": "x"
        },
        "seed": {
            "slot": 1,
            "components": "y"
        },
        "direction": {
            "slot": 1,
            "components": "z"
        },
        "tileOffset": {
            "slot": 2,
            "components": "xy"
        },
        "fullResolution": {
            "slot": 2,
            "components": "zw"
        }
    },
    "defaultProgram": "search filter, synth\n\ntestPattern()\n.degauss()\n.write(o0)",
    "tiling": "overlap",
    "samplingRadius": {
        "px": 256
    }
})
