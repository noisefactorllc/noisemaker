// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Oil Paint",
    "namespace": "filter",
    "func": "oilPaint",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Painterly oil-paint effect covering Facet, Paint Daubs, Dry Brush, Fresco, Palette Knife, and Sponge modes over a sector-Kuwahara flattening core",
    "tags": [
        "blur",
        "edges",
        "artist"
    ],
    "globals": {
        "mode": {
            "type": "int",
            "default": 1,
            "define": "MODE",
            "choices": {
                "facet": 0,
                "daubs": 1,
                "dryBrush": 2,
                "fresco": 3,
                "knife": 4,
                "sponge": 5
            },
            "ui": {
                "label": "mode",
                "control": "dropdown"
            }
        },
        "size": {
            "type": "float",
            "default": 6,
            "uniform": "size",
            "min": 1,
            "max": 12,
            "step": 0.5,
            "ui": {
                "label": "size",
                "control": "slider"
            }
        },
        "detail": {
            "type": "float",
            "default": 50,
            "uniform": "detail",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "detail",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "neq": 0
                }
            }
        },
        "texture": {
            "type": "float",
            "default": 20,
            "uniform": "textureAmount",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "texture",
                "control": "slider"
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "uniform": "seed",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "seed",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "eq": 5
                }
            }
        }
    },
    "passes": [
        {
            "name": "flatten",
            "program": "oilFlatten",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "size": "size"
            },
            "outputs": {
                "fragColor": "_paintTmp"
            }
        },
        {
            "name": "post",
            "program": "oilPost",
            "inputs": {
                "inputTex": "inputTex",
                "flatTex": "_paintTmp"
            },
            "uniforms": {
                "size": "size",
                "detail": "detail",
                "textureAmount": "textureAmount",
                "seed": "seed"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "_paintTmp": {
            "width": "input",
            "height": "input",
            "format": "rgba8unorm"
        }
    },
    "tiling": "overlap",
    "samplingRadius": {
        "param": "size",
        "add": 1,
        "min": 2,
        "max": 13
    },
    "loopLevel": "exact"
})
