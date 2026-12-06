// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Wormhole",
    "namespace": "filter",
    "func": "wormhole",
    "description": "Luminance-driven scatter displacement field",
    "tags": [
        "distort"
    ],
    "globals": {
        "kink": {
            "type": "float",
            "default": 1,
            "uniform": "kink",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "kink",
                "control": "slider"
            }
        },
        "stride": {
            "type": "float",
            "default": 1,
            "uniform": "stride",
            "min": 0,
            "max": 2,
            "step": 0.01,
            "ui": {
                "label": "stride",
                "control": "slider"
            }
        },
        "rotation": {
            "type": "int",
            "default": 0,
            "uniform": "rotation",
            "min": -180,
            "max": 180,
            "step": 1,
            "ui": {
                "label": "rotation",
                "control": "slider"
            }
        },
        "wrap": {
            "type": "int",
            "default": 1,
            "uniform": "wrap",
            "choices": {
                "mirror": 0,
                "repeat": 1,
                "clamp": 2
            },
            "randChoices": [
                0,
                1
            ],
            "ui": {
                "label": "wrap",
                "control": "dropdown"
            }
        },
        "alpha": {
            "type": "float",
            "default": 1,
            "uniform": "alpha",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "alpha",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "clear",
            "program": "clear",
            "inputs": {},
            "outputs": {
                "fragColor": "wormhole_accum"
            }
        },
        {
            "name": "deposit",
            "program": "deposit",
            "drawMode": "points",
            "count": "input",
            "blend": true,
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "kink": "kink",
                "stride": "stride",
                "rotation": "rotation",
                "wrap": "wrap"
            },
            "outputs": {
                "fragColor": "wormhole_accum"
            }
        },
        {
            "name": "blend",
            "program": "blend",
            "inputs": {
                "inputTex": "inputTex",
                "accumTex": "wormhole_accum"
            },
            "uniforms": {
                "alpha": "alpha"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "wormhole_accum": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "tiling": "none",
    "tilingReason": "scatters points across the full frame (drawMode: points)"
})
