// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "PixelSort",
    "namespace": "filter",
    "func": "pixelSort",
    "description": "Pixel sorting glitch effect",
    "tags": [
        "glitch",
        "pixel"
    ],
    "globals": {
        "angled": {
            "type": "int",
            "default": 0,
            "uniform": "angled",
            "min": -180,
            "max": 180,
            "step": 1,
            "ui": {
                "label": "angle",
                "control": "slider"
            }
        },
        "darkest": {
            "type": "boolean",
            "default": false,
            "uniform": "darkest",
            "ui": {
                "label": "darkest first",
                "control": "checkbox"
            }
        },
        "wrap": {
            "type": "int",
            "default": 0,
            "uniform": "wrap",
            "choices": {
                "mirror": 0,
                "repeat": 1,
                "clamp": 2
            },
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
                "label": "input mix",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "prepare",
            "program": "prepare",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "resolution": "resolution",
                "angled": "angled",
                "darkest": "darkest",
                "wrap": "wrap"
            },
            "outputs": {
                "fragColor": "prepared"
            }
        },
        {
            "name": "luminance",
            "program": "luminance",
            "inputs": {
                "inputTex": "prepared"
            },
            "outputs": {
                "fragColor": "luminance"
            }
        },
        {
            "name": "findBrightest",
            "program": "findBrightest",
            "inputs": {
                "lumTex": "luminance"
            },
            "outputs": {
                "fragColor": "brightest"
            }
        },
        {
            "name": "computeRank",
            "program": "computeRank",
            "inputs": {
                "lumTex": "luminance"
            },
            "outputs": {
                "fragColor": "rank"
            }
        },
        {
            "name": "gatherSorted",
            "program": "gatherSorted",
            "inputs": {
                "preparedTex": "prepared",
                "rankTex": "rank",
                "brightestTex": "brightest"
            },
            "outputs": {
                "fragColor": "sorted"
            }
        },
        {
            "name": "finalize",
            "program": "finalize",
            "inputs": {
                "inputTex": "sorted",
                "originalTex": "inputTex"
            },
            "uniforms": {
                "resolution": "resolution",
                "angled": "angled",
                "darkest": "darkest",
                "wrap": "wrap",
                "alpha": "alpha"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "prepared": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        },
        "luminance": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        },
        "brightest": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        },
        "rank": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        },
        "sorted": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "tiling": "none",
    "tilingReason": "sorts pixels across full rows and columns of the image",
    "loopLevel": "exact"
})
