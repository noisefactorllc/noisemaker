// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Magnetic Domains",
    "func": "magneticDomains",
    "namespace": "nano",
    "description": "A polished ferrite splits into winding magnetization bands. The domain walls move in opposite directions under a periodic field.",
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
                "label": "bias",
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
            "default": 0.75,
            "uniform": "motion",
            "ui": {
                "label": "motion",
                "control": "slider",
                "category": "motion"
            }
        },
        "focus": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.58,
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
            "default": 0.56,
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
            "default": 0.56,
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
            "default": 0.4,
            "uniform": "rack",
            "ui": {
                "label": "focus travel",
                "control": "slider",
                "category": "lens"
            }
        },
        "parallax": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.34,
            "uniform": "parallax",
            "ui": {
                "label": "parallax",
                "control": "slider",
                "category": "lens"
            }
        },
        "detector": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.64,
            "uniform": "detector",
            "ui": {
                "label": "edge response",
                "control": "slider",
                "category": "light"
            }
        },
        "azimuth": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.34,
            "uniform": "azimuth",
            "ui": {
                "label": "light angle",
                "control": "slider",
                "category": "light"
            }
        },
        "stain": {
            "type": "float",
            "min": 0,
            "max": 1,
            "step": 0.001,
            "default": 0.72,
            "uniform": "stain",
            "ui": {
                "label": "false color",
                "control": "slider",
                "category": "color"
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
        "section": {
            "width": "screen",
            "height": "screen",
            "format": "rgba32f"
        },
        "exposure": {
            "width": "screen",
            "height": "screen",
            "format": "rgba16f"
        }
    },
    "passes": [
        {
            "name": "specimen",
            "program": "nanoMagneticDomains",
            "inputs": {},
            "outputs": {
                "fragColor": "section"
            },
            "blend": false
        },
        {
            "name": "detector",
            "program": "illuminate",
            "inputs": {
                "surfaceTex": "section"
            },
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
    "defaultProgram": "search nano\n\nmagneticDomains().write(o0)\nrender(o0)",
    "loopLevel": "exact",
    "tiling": "none",
    "tilingReason": "Shadows and lens blur sample the surrounding surface over distances that depend on the full frame."
})
