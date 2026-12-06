// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Roll",
    "namespace": "synth",
    "func": "roll",
    "description": "MIDI piano roll visualizer",
    "tags": [
        "midi"
    ],
    "globals": {
        "color": {
            "type": "color",
            "default": [
                0,
                1,
                0
            ],
            "uniform": "lineColor",
            "ui": {
                "label": "color",
                "control": "color"
            }
        },
        "gain": {
            "type": "float",
            "default": 1,
            "min": 0.1,
            "max": 5,
            "step": 0.1,
            "uniform": "gain",
            "ui": {
                "label": "gain",
                "control": "slider"
            }
        },
        "speed": {
            "type": "float",
            "default": 1,
            "min": 0.5,
            "max": 5,
            "step": 0.1,
            "uniform": "speed",
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "scroll",
            "program": "roll",
            "inputs": {
                "feedbackTex": "_rollFb",
                "noteGridTex": "midiNoteGrid"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        },
        {
            "name": "feedback",
            "program": "copy",
            "inputs": {
                "inputTex": "outputTex"
            },
            "outputs": {
                "fragColor": "_rollFb"
            }
        }
    ],
    "textures": {
        "_rollFb": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "tiling": "none",
    "tilingReason": "reads previous-frame scrolling feedback buffer (_rollFb)"
})
