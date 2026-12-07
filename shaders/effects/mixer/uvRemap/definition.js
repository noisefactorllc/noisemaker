// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "UvRemap",
    "namespace": "mixer",
    "func": "uvRemap",
    "description": "Remap UVs of one input using color channels of another",
    "tags": [
        "blend",
        "distort"
    ],
    "globals": {
        "uvTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "source b",
                "control": "surface",
                "category": "input"
            }
        },
        "mapSource": {
            "type": "int",
            "default": 0,
            "uniform": "mapSource",
            "choices": {
                "sourceA": 0,
                "sourceB": 1
            },
            "ui": {
                "label": "map source",
                "control": "dropdown"
            }
        },
        "channel": {
            "type": "int",
            "default": 0,
            "uniform": "channel",
            "choices": {
                "redGreen": 0,
                "redBlue": 1,
                "greenBlue": 2
            },
            "ui": {
                "label": "channel",
                "control": "dropdown"
            }
        },
        "scale": {
            "type": "float",
            "default": 100,
            "uniform": "scale",
            "min": 0,
            "max": 200,
            "randMin": 2,
            "randMax": 20,
            "ui": {
                "label": "scale",
                "control": "slider"
            }
        },
        "offset": {
            "type": "float",
            "default": 0,
            "uniform": "offset",
            "min": -1,
            "max": 1,
            "ui": {
                "label": "offset",
                "control": "slider"
            }
        },
        "wrap": {
            "type": "int",
            "default": 1,
            "uniform": "wrap",
            "choices": {
                "clamp": 0,
                "mirror": 1,
                "repeat": 2
            },
            "ui": {
                "label": "wrap",
                "control": "dropdown"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "uvRemap",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "uvTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "defaultProgram": "search mixer, synth\n\npattern()\n.write(o0)\n\nnoise(ridges: true)\n.uvRemap(uvTex: read(o0), scale: 25)\n.write(o1)",
    "tiling": "none",
    "tilingReason": "remaps arbitrary full-frame UV coordinates from the control texture",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "uvTex"
    }
})
