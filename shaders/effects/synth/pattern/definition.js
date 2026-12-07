// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Pattern",
    "namespace": "synth",
    "func": "pattern",
    "description": "Geometric pattern generator",
    "tags": [
        "geometric",
        "pattern"
    ],
    "globals": {
        "type": {
            "type": "int",
            "default": 7,
            "uniform": "patternType",
            "choices": {
                "checkerboard": 0,
                "concentricRings": 1,
                "dots": 2,
                "grid": 3,
                "hearts": 9,
                "hexagons": 4,
                "radialLines": 5,
                "spiral": 6,
                "stripes": 7,
                "triangularGrid": 8,
                "waves": 10,
                "zigzag": 11
            },
            "displayOrder": [
                "checkerboard",
                "concentricRings",
                "dots",
                "grid",
                "hearts",
                "hexagons",
                "radialLines",
                "spiral",
                "stripes",
                "triangularGrid",
                "waves",
                "zigzag"
            ],
            "ui": {
                "label": "pattern type",
                "control": "dropdown"
            }
        },
        "scale": {
            "type": "float",
            "default": 15,
            "min": 1,
            "max": 20,
            "uniform": "scale",
            "ui": {
                "label": "scale",
                "control": "slider"
            }
        },
        "thickness": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "uniform": "thickness",
            "ui": {
                "label": "thickness",
                "control": "slider"
            }
        },
        "smoothness": {
            "type": "float",
            "default": 0.02,
            "min": 0,
            "max": 1,
            "uniform": "smoothness",
            "ui": {
                "label": "smoothness",
                "control": "slider"
            }
        },
        "rotation": {
            "type": "float",
            "default": 0,
            "min": -180,
            "max": 180,
            "uniform": "rotation",
            "ui": {
                "label": "rotation",
                "control": "slider"
            }
        },
        "skew": {
            "type": "float",
            "default": 0,
            "min": -2,
            "max": 2,
            "uniform": "skew",
            "ui": {
                "label": "skew",
                "control": "slider"
            }
        },
        "animation": {
            "type": "int",
            "default": 0,
            "uniform": "animation",
            "choices": {
                "none": 0,
                "pan": 1,
                "rotate": 2
            },
            "ui": {
                "label": "animation",
                "control": "dropdown",
                "category": "animation",
                "enabledBy": {
                    "param": "type",
                    "notIn": [
                        1,
                        5,
                        6
                    ]
                }
            }
        },
        "speed": {
            "type": "int",
            "default": 1,
            "uniform": "speed",
            "min": -5,
            "max": 5,
            "zero": 0,
            "ui": {
                "label": "speed",
                "control": "slider",
                "category": "animation",
                "enabledBy": {
                    "or": [
                        {
                            "param": "type",
                            "in": [
                                1,
                                5,
                                6
                            ]
                        },
                        {
                            "and": [
                                {
                                    "param": "animation",
                                    "neq": 0
                                },
                                {
                                    "param": "type",
                                    "notIn": [
                                        1,
                                        5,
                                        6
                                    ]
                                }
                            ]
                        }
                    ]
                }
            }
        },
        "fgColor": {
            "type": "color",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "fgColor",
            "ui": {
                "label": "fg color",
                "control": "color",
                "category": "color"
            }
        },
        "bgColor": {
            "type": "color",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "bgColor",
            "ui": {
                "label": "bg color",
                "control": "color",
                "category": "color"
            }
        }
    },
    "passes": [
        {
            "name": "main",
            "program": "pattern",
            "inputs": {},
            "outputs": {
                "color": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
