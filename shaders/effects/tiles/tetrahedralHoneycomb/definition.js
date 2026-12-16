// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Tetrahedral Honeycomb",
    "func": "tetrahedralHoneycomb",
    "namespace": "tiles",
    "description": "Tetrahedra and octahedra share triangular faces in an expanding honeycomb. Warm and cool facets trade places as the gap opens.",
    "starter": true,
    "tags": [
        "geometric"
    ],
    "globals": {
        "zoom": {
            "type": "float",
            "min": 0.35,
            "max": 3,
            "step": 0.001,
            "default": 1,
            "uniform": "zoom",
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "view"
            }
        },
        "angle": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "angle",
            "ui": {
                "label": "rotation",
                "control": "slider",
                "category": "view"
            }
        },
        "phase": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "phase",
            "ui": {
                "label": "loop phase",
                "control": "slider",
                "category": "view"
            }
        },
        "shape": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.5,
            "uniform": "shape",
            "ui": {
                "label": "cell clearance",
                "control": "slider",
                "category": "geometry"
            }
        },
        "relief": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.68,
            "uniform": "relief",
            "ui": {
                "label": "relief",
                "control": "slider",
                "category": "geometry"
            }
        },
        "motion": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.72,
            "uniform": "motion",
            "ui": {
                "label": "motion",
                "control": "slider",
                "category": "motion"
            }
        },
        "hue": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0,
            "uniform": "hue",
            "ui": {
                "label": "hue rotation",
                "control": "slider",
                "category": "color"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "tileTetrahedralHoneycomb",
            "inputs": {},
            "outputs": {
                "fragColor": "outputTex"
            },
            "blend": false
        }
    ],
    "defaultProgram": "search tiles\n\ntetrahedralHoneycomb().write(o0)\nrender(o0)",
    "loopLevel": "exact",
    "tiling": "exact"
})
