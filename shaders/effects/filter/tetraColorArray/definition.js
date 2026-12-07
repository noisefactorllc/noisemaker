// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "TetraColorArray",
    "namespace": "filter",
    "func": "tetraColorArray",
    "description": "Apply Tetra color array palettes based on luminance",
    "tags": [
        "color",
        "palette"
    ],
    "globals": {
        "colorMode": {
            "type": "int",
            "default": 0,
            "uniform": "colorMode",
            "choices": {
                "rgb": 0,
                "hsv": 1,
                "oklab": 2,
                "oklch": 3
            },
            "ui": {
                "label": "blend space",
                "control": "dropdown"
            }
        },
        "colorCount": {
            "type": "int",
            "default": 6,
            "uniform": "colorCount",
            "min": 2,
            "max": 8,
            "step": 1,
            "ui": {
                "label": "color count",
                "control": "slider"
            }
        },
        "positionMode": {
            "type": "int",
            "default": 0,
            "uniform": "positionMode",
            "choices": {
                "auto": 0,
                "manual": 1
            },
            "randChance": 0,
            "ui": {
                "label": "positioning",
                "control": "dropdown"
            }
        },
        "color0": {
            "type": "color",
            "default": [
                1,
                0,
                0
            ],
            "uniform": "color0",
            "ui": {
                "label": "color 1",
                "control": "color",
                "category": "colors"
            }
        },
        "color1": {
            "type": "color",
            "default": [
                1,
                0.5,
                0
            ],
            "uniform": "color1",
            "ui": {
                "label": "color 2",
                "control": "color",
                "category": "colors"
            }
        },
        "color2": {
            "type": "color",
            "default": [
                1,
                1,
                0
            ],
            "uniform": "color2",
            "ui": {
                "label": "color 3",
                "control": "color",
                "category": "colors",
                "enabledBy": {
                    "param": "colorCount",
                    "gt": 2
                }
            }
        },
        "color3": {
            "type": "color",
            "default": [
                0,
                1,
                0
            ],
            "uniform": "color3",
            "ui": {
                "label": "color 4",
                "control": "color",
                "category": "colors",
                "enabledBy": {
                    "param": "colorCount",
                    "gt": 3
                }
            }
        },
        "color4": {
            "type": "color",
            "default": [
                0,
                0,
                1
            ],
            "uniform": "color4",
            "ui": {
                "label": "color 5",
                "control": "color",
                "category": "colors",
                "enabledBy": {
                    "param": "colorCount",
                    "gt": 4
                }
            }
        },
        "color5": {
            "type": "color",
            "default": [
                0.58,
                0,
                0.83
            ],
            "uniform": "color5",
            "ui": {
                "label": "color 6",
                "control": "color",
                "category": "colors",
                "enabledBy": {
                    "param": "colorCount",
                    "gt": 5
                }
            }
        },
        "color6": {
            "type": "color",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "color6",
            "ui": {
                "label": "color 7",
                "control": "color",
                "category": "colors",
                "enabledBy": {
                    "param": "colorCount",
                    "gt": 6
                }
            }
        },
        "color7": {
            "type": "color",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "color7",
            "ui": {
                "label": "color 8",
                "control": "color",
                "category": "colors",
                "enabledBy": {
                    "param": "colorCount",
                    "gt": 7
                }
            }
        },
        "pos0": {
            "type": "float",
            "default": 0,
            "uniform": "pos0",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 1",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "param": "positionMode",
                    "eq": 1
                }
            }
        },
        "pos1": {
            "type": "float",
            "default": 0.14,
            "uniform": "pos1",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 2",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "param": "positionMode",
                    "eq": 1
                }
            }
        },
        "pos2": {
            "type": "float",
            "default": 0.29,
            "uniform": "pos2",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 3",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "and": [
                        {
                            "param": "positionMode",
                            "eq": 1
                        },
                        {
                            "param": "colorCount",
                            "gt": 2
                        }
                    ]
                }
            }
        },
        "pos3": {
            "type": "float",
            "default": 0.43,
            "uniform": "pos3",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 4",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "and": [
                        {
                            "param": "positionMode",
                            "eq": 1
                        },
                        {
                            "param": "colorCount",
                            "gt": 3
                        }
                    ]
                }
            }
        },
        "pos4": {
            "type": "float",
            "default": 0.57,
            "uniform": "pos4",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 5",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "and": [
                        {
                            "param": "positionMode",
                            "eq": 1
                        },
                        {
                            "param": "colorCount",
                            "gt": 4
                        }
                    ]
                }
            }
        },
        "pos5": {
            "type": "float",
            "default": 0.71,
            "uniform": "pos5",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 6",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "and": [
                        {
                            "param": "positionMode",
                            "eq": 1
                        },
                        {
                            "param": "colorCount",
                            "gt": 5
                        }
                    ]
                }
            }
        },
        "pos6": {
            "type": "float",
            "default": 0.86,
            "uniform": "pos6",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 7",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "and": [
                        {
                            "param": "positionMode",
                            "eq": 1
                        },
                        {
                            "param": "colorCount",
                            "gt": 6
                        }
                    ]
                }
            }
        },
        "pos7": {
            "type": "float",
            "default": 1,
            "uniform": "pos7",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "randChance": 0,
            "ui": {
                "label": "position 8",
                "control": "slider",
                "category": "positions",
                "enabledBy": {
                    "and": [
                        {
                            "param": "positionMode",
                            "eq": 1
                        },
                        {
                            "param": "colorCount",
                            "gt": 7
                        }
                    ]
                }
            }
        },
        "rotation": {
            "type": "float",
            "default": 0,
            "uniform": "rotation",
            "choices": {
                "none": 0,
                "fwd": 1,
                "back": -1
            },
            "ui": {
                "label": "rotation",
                "control": "dropdown"
            }
        },
        "repeat": {
            "type": "int",
            "default": 1,
            "uniform": "repeat",
            "min": 0,
            "max": 10,
            "randChoices": [
                1,
                2,
                3,
                4,
                5
            ],
            "step": 1,
            "ui": {
                "label": "repeat",
                "control": "slider",
                "category": "mapping"
            }
        },
        "offset": {
            "type": "float",
            "default": 0,
            "uniform": "offset",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "offset",
                "control": "slider",
                "category": "mapping"
            }
        },
        "alpha": {
            "type": "float",
            "default": 1,
            "uniform": "alpha",
            "min": 0,
            "max": 1,
            "randMin": 0.5,
            "step": 0.01,
            "ui": {
                "label": "alpha",
                "control": "slider"
            }
        },
        "smoothness": {
            "type": "float",
            "default": 1,
            "uniform": "smoothness",
            "min": 0,
            "max": 1,
            "ui": {
                "label": "smoothness",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "tetraColorArray",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "uniformLayout": {
        "colorMode": {
            "slot": 0,
            "components": "x"
        },
        "colorCount": {
            "slot": 0,
            "components": "y"
        },
        "positionMode": {
            "slot": 0,
            "components": "z"
        },
        "repeat": {
            "slot": 0,
            "components": "w"
        },
        "offset": {
            "slot": 1,
            "components": "x"
        },
        "alpha": {
            "slot": 1,
            "components": "y"
        },
        "smoothness": {
            "slot": 1,
            "components": "z"
        },
        "rotation": {
            "slot": 1,
            "components": "w"
        },
        "time": {
            "slot": 2,
            "components": "w"
        },
        "color0": {
            "slot": 2,
            "components": "xyz"
        },
        "color1": {
            "slot": 3,
            "components": "xyz"
        },
        "color2": {
            "slot": 4,
            "components": "xyz"
        },
        "color3": {
            "slot": 5,
            "components": "xyz"
        },
        "color4": {
            "slot": 6,
            "components": "xyz"
        },
        "color5": {
            "slot": 7,
            "components": "xyz"
        },
        "color6": {
            "slot": 8,
            "components": "xyz"
        },
        "color7": {
            "slot": 9,
            "components": "xyz"
        },
        "pos0": {
            "slot": 10,
            "components": "x"
        },
        "pos1": {
            "slot": 10,
            "components": "y"
        },
        "pos2": {
            "slot": 10,
            "components": "z"
        },
        "pos3": {
            "slot": 10,
            "components": "w"
        },
        "pos4": {
            "slot": 11,
            "components": "x"
        },
        "pos5": {
            "slot": 11,
            "components": "y"
        },
        "pos6": {
            "slot": 11,
            "components": "z"
        },
        "pos7": {
            "slot": 11,
            "components": "w"
        }
    },
    "openCategories": [
        "general",
        "mapping"
    ],
    "defaultProgram": "search filter, synth\n\nnoise()\n  .tetraColorArray(smoothness: 0)\n  .write(o0)",
    "tiling": "exact",
    "loopLevel": "exact"
})
