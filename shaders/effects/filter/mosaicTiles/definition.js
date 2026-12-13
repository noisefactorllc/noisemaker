// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Mosaic Tiles",
    "namespace": "filter",
    "func": "mosaicTiles",
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "description": "Wavy grouted ceramic tiles with beveled relief, or pixelized squares sampled from randomly offset sources with gap fill (Mosaic Tiles, Tiles)",
    "tags": [
        "pixel",
        "noise",
        "artist"
    ],
    "globals": {
        "mode": {
            "type": "int",
            "default": 0,
            "define": "MODE",
            "choices": {
                "mosaic": 0,
                "shifted": 1
            },
            "ui": {
                "label": "mode",
                "control": "dropdown"
            }
        },
        "tileSize": {
            "type": "float",
            "default": 32,
            "uniform": "tileSize",
            "min": 4,
            "max": 128,
            "ui": {
                "label": "tile size",
                "control": "slider"
            }
        },
        "groutWidth": {
            "type": "float",
            "default": 12,
            "uniform": "groutWidth",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "grout width",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "relief": {
            "type": "float",
            "default": 40,
            "uniform": "relief",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "relief",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "maxOffset": {
            "type": "float",
            "default": 25,
            "uniform": "maxOffset",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "max offset",
                "control": "slider",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "gapFill": {
            "type": "int",
            "default": 0,
            "uniform": "gapFill",
            "choices": {
                "background": 0,
                "inverse": 1,
                "unaltered": 2
            },
            "ui": {
                "label": "gap fill",
                "control": "dropdown",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "backgroundColor": {
            "type": "color",
            "default": [
                0.1,
                0.1,
                0.1
            ],
            "uniform": "backgroundColor",
            "ui": {
                "label": "background color",
                "control": "color",
                "enabledBy": {
                    "and": [
                        {
                            "param": "mode",
                            "eq": 1
                        },
                        {
                            "param": "gapFill",
                            "eq": 0
                        }
                    ]
                }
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
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "mosaicTiles",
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
        "param": "tileSize",
        "scale": 2
    },
    "loopLevel": "exact"
})
