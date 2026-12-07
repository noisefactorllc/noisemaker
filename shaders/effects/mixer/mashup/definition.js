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
        "baseTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "input",
                "control": "surface",
                "category": "input"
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
        "layer0Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer0_active",
            "unset": "own",
            "ui": {
                "label": "layer 1 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 0
                },
                "control": "surface"
            }
        },
        "layer1Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer1_active",
            "unset": "own",
            "ui": {
                "label": "layer 2 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 1
                },
                "control": "surface"
            }
        },
        "layer2Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer2_active",
            "unset": "own",
            "ui": {
                "label": "layer 3 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 2
                },
                "control": "surface"
            }
        },
        "layer3Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer3_active",
            "unset": "own",
            "ui": {
                "label": "layer 4 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 3
                },
                "control": "surface"
            }
        },
        "layer4Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer4_active",
            "unset": "own",
            "ui": {
                "label": "layer 5 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 4
                },
                "control": "surface"
            }
        },
        "layer5Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer5_active",
            "unset": "own",
            "ui": {
                "label": "layer 6 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 5
                },
                "control": "surface"
            }
        },
        "layer6Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer6_active",
            "unset": "own",
            "ui": {
                "label": "layer 7 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 6
                },
                "control": "surface"
            }
        },
        "layer7Tex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "layer7_active",
            "unset": "own",
            "ui": {
                "label": "layer 8 source",
                "category": "input",
                "enabledBy": {
                    "param": "layers",
                    "gt": 7
                },
                "control": "surface"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "mashup",
            "inputs": {
                "source": "baseTex",
                "layer0_tex": "layer0Tex",
                "layer1_tex": "layer1Tex",
                "layer2_tex": "layer2Tex",
                "layer3_tex": "layer3Tex",
                "layer4_tex": "layer4Tex",
                "layer5_tex": "layer5Tex",
                "layer6_tex": "layer6Tex",
                "layer7_tex": "layer7Tex"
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
    "defaultProgram": "search mixer, synth\n\nnoise(\n  type: constant,\n  octaves: 4,\n  ridges: true,\n  loopScale: 100,\n  speed: 100\n)\n  .write(o0)\n\nsolid(color: #006d4c)\n  .write(o1)\n\nperlin(ridges: true)\n  .write(o2)\n\ngradient(\n  type: noiseGradient,\n  color1: #ffffffff,\n  color2: #a9a9a9ff,\n  color3: #515151ff,\n  color4: #000000ff,\n  colorCount: 3\n)\n  .write(o3)\n\nmashup(\n  baseTex: read(o3),\n  layers: 3,\n  smoothness: 0.22,\n  layer0Tex: read(o0),\n  layer1Tex: read(o1),\n  layer2Tex: read(o2)\n)\n  .write(o4)",
    "tiling": "exact",
    "loopLevel": "exact",
    "paramAliases": {
        "source": "baseTex",
        "layer0_tex": "layer0Tex",
        "layer1_tex": "layer1Tex",
        "layer2_tex": "layer2Tex",
        "layer3_tex": "layer3Tex",
        "layer4_tex": "layer4Tex",
        "layer5_tex": "layer5Tex",
        "layer6_tex": "layer6Tex",
        "layer7_tex": "layer7Tex"
    }
})
