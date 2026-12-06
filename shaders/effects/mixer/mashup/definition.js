// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Mashup",
    "namespace": "mixer",
    "func": "mashup",
    "description": "Posterize a control input by luminance and route each band to a different surface",
    "tags": [
        "blend"
    ],
    "globals": {
        "source": {
            "type": "surface",
            "default": "none",
            "ui": {
                "label": "input"
            }
        },
        "layers": {
            "type": "int",
            "default": 4,
            "uniform": "layers",
            "min": 2,
            "max": 8,
            "step": 1,
            "ui": {
                "label": "layers",
                "control": "slider"
            }
        },
        "smoothness": {
            "type": "float",
            "default": 0.1,
            "uniform": "smoothness",
            "min": 0,
            "max": 0.5,
            "zero": 0,
            "ui": {
                "label": "smoothness",
                "control": "slider"
            }
        },
        "layer0_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer0_active",
            "ui": {
                "label": "layer 1 source",
                "category": "layer 1",
                "enabledBy": {
                    "param": "layers",
                    "gt": 0
                }
            }
        },
        "layer1_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer1_active",
            "ui": {
                "label": "layer 2 source",
                "category": "layer 2",
                "enabledBy": {
                    "param": "layers",
                    "gt": 1
                }
            }
        },
        "layer2_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer2_active",
            "ui": {
                "label": "layer 3 source",
                "category": "layer 3",
                "enabledBy": {
                    "param": "layers",
                    "gt": 2
                }
            }
        },
        "layer3_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer3_active",
            "ui": {
                "label": "layer 4 source",
                "category": "layer 4",
                "enabledBy": {
                    "param": "layers",
                    "gt": 3
                }
            }
        },
        "layer4_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer4_active",
            "ui": {
                "label": "layer 5 source",
                "category": "layer 5",
                "enabledBy": {
                    "param": "layers",
                    "gt": 4
                }
            }
        },
        "layer5_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer5_active",
            "ui": {
                "label": "layer 6 source",
                "category": "layer 6",
                "enabledBy": {
                    "param": "layers",
                    "gt": 5
                }
            }
        },
        "layer6_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer6_active",
            "ui": {
                "label": "layer 7 source",
                "category": "layer 7",
                "enabledBy": {
                    "param": "layers",
                    "gt": 6
                }
            }
        },
        "layer7_tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer7_active",
            "ui": {
                "label": "layer 8 source",
                "category": "layer 8",
                "enabledBy": {
                    "param": "layers",
                    "gt": 7
                }
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "mashup",
            "inputs": {
                "source": "source",
                "layer0_tex": "layer0_tex",
                "layer1_tex": "layer1_tex",
                "layer2_tex": "layer2_tex",
                "layer3_tex": "layer3_tex",
                "layer4_tex": "layer4_tex",
                "layer5_tex": "layer5_tex",
                "layer6_tex": "layer6_tex",
                "layer7_tex": "layer7_tex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "uniformLayout": {
        "layers": {
            "slot": 0,
            "components": "x"
        },
        "smoothness": {
            "slot": 0,
            "components": "y"
        },
        "resolution": {
            "slot": 0,
            "components": "zw"
        },
        "layer0_active": {
            "slot": 1,
            "components": "x"
        },
        "layer1_active": {
            "slot": 1,
            "components": "y"
        },
        "layer2_active": {
            "slot": 1,
            "components": "z"
        },
        "layer3_active": {
            "slot": 1,
            "components": "w"
        },
        "layer4_active": {
            "slot": 2,
            "components": "x"
        },
        "layer5_active": {
            "slot": 2,
            "components": "y"
        },
        "layer6_active": {
            "slot": 2,
            "components": "z"
        },
        "layer7_active": {
            "slot": 2,
            "components": "w"
        }
    },
    "defaultProgram": "search mixer, synth\n\nnoise(\n  type: constant,\n  octaves: 4,\n  ridges: true,\n  loopScale: 100,\n  speed: 100\n)\n  .write(o0)\n\nsolid(color: #006d4c)\n  .write(o1)\n\nperlin(ridges: true)\n  .write(o2)\n\ngradient(\n  type: noiseGradient,\n  color1: #ffffffff,\n  color2: #a9a9a9ff,\n  color3: #515151ff,\n  color4: #000000ff,\n  colorCount: 3\n)\n  .write(o3)\n\nmashup(\n  source: read(o3),\n  layers: 3,\n  smoothness: 0.22,\n  layer0_tex: read(o0),\n  layer1_tex: read(o1),\n  layer2_tex: read(o2)\n)\n  .write(o4)",
    "tiling": "exact"
})
