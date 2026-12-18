// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Color Drift",
    "func": "colorDrift",
    "namespace": "abstract",
    "description": "Translucent currents of color drift past each other.",
    "starter": true,
    "tags": [
        "color"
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
        "motion": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.7,
            "uniform": "motion",
            "ui": {
                "label": "motion",
                "control": "slider",
                "category": "motion"
            }
        },
        "currentScale": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.5,
            "uniform": "currentScale",
            "ui": {
                "label": "current scale",
                "control": "slider",
                "category": "geometry"
            }
        },
        "swirl": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.5,
            "uniform": "swirl",
            "ui": {
                "label": "swirl",
                "control": "slider",
                "category": "geometry"
            }
        },
        "detail": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.6,
            "uniform": "detail",
            "ui": {
                "label": "detail",
                "control": "slider",
                "category": "geometry"
            }
        },
        "lighting": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.65,
            "uniform": "lighting",
            "ui": {
                "label": "lighting",
                "control": "slider",
                "category": "light"
            }
        },
        "focus": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.45,
            "uniform": "focus",
            "ui": {
                "label": "focus plane",
                "control": "slider",
                "category": "lens"
            }
        },
        "aperture": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.21,
            "uniform": "aperture",
            "ui": {
                "label": "aperture",
                "control": "slider",
                "category": "lens"
            }
        },
        "tilt": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.5,
            "uniform": "tilt",
            "ui": {
                "label": "focus tilt",
                "control": "slider",
                "category": "lens"
            }
        },
        "rack": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.19,
            "uniform": "rack",
            "ui": {
                "label": "focus travel",
                "control": "slider",
                "category": "lens"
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
    "textures": {
        "exposure": {
            "width": "screen",
            "height": "screen",
            "format": "rgba16f"
        }
    },
    "passes": [
        {
            "name": "scene",
            "program": "synthColorDrift",
            "inputs": {},
            "outputs": {
                "fragColor": "exposure"
            },
            "blend": false
        },
        {
            "name": "objective",
            "program": "objective",
            "inputs": {
                "exposureTex": "exposure"
            },
            "outputs": {
                "fragColor": "outputTex"
            },
            "blend": false
        }
    ],
    "defaultProgram": "search abstract\n\ncolorDrift().write(o0)\nrender(o0)",
    "loopLevel": "exact",
    "tiling": "none",
    "tilingReason": "The lens samples neighboring depths across the frame."
})
