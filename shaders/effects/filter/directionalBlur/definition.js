// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Directional Blur",
    "namespace": "filter",
    "func": "directionalBlur",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Linear motion blur along a single direction (Motion Blur)",
    "tags": [
        "blur",
        "artist"
    ],
    "globals": {
        "angle": {
            "type": "float",
            "default": 0,
            "uniform": "angle",
            "min": -180,
            "max": 180,
            "ui": {
                "label": "angle",
                "control": "slider"
            }
        },
        "distance": {
            "type": "float",
            "default": 60,
            "uniform": "blurDistance",
            "min": 1,
            "max": 200,
            "ui": {
                "label": "distance",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "directionalBlur",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "overlap",
    "samplingRadius": {
        "param": "distance",
        "scale": 0.6
    },
    "loopLevel": "exact"
})
