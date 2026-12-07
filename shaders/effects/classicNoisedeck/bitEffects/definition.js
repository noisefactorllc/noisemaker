// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "BitEffects",
    "namespace": "classicNoisedeck",
    "func": "bitEffects",
    "description": "Bit field and bit mask effects",
    "tags": [
        "geometric",
        "pattern"
    ],
    "globals": {
        "mode": {
            "type": "int",
            "default": 1,
            "define": "MODE",
            "choices": {
                "bitField": 0,
                "bitMask": 1
            },
            "ui": {
                "label": "mode",
                "control": "dropdown"
            }
        },
        "speed": {
            "type": "float",
            "default": 50,
            "uniform": "speed",
            "min": 0,
            "max": 100,
            "zero": 0,
            "ui": {
                "label": "speed",
                "control": "slider"
            }
        },
        "formula": {
            "type": "int",
            "default": 0,
            "define": "FORMULA",
            "choices": {
                "alien": 0,
                "sierpinski": 1
            },
            "ui": {
                "label": "formula",
                "control": "dropdown",
                "category": "bit field",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "n": {
            "type": "int",
            "default": 1,
            "uniform": "n",
            "min": 1,
            "max": 200,
            "ui": {
                "label": "mod",
                "control": "slider",
                "category": "bit field",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "scale": {
            "type": "float",
            "default": 75,
            "uniform": "scale",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "scale",
                "control": "slider",
                "category": "bit field",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "rotation": {
            "type": "float",
            "default": 0,
            "uniform": "rotation",
            "min": -180,
            "max": 180,
            "ui": {
                "label": "rotate",
                "control": "slider",
                "category": "bit field",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "colorScheme": {
            "type": "int",
            "default": 20,
            "define": "COLOR_SCHEME",
            "choices": {
                "blue": 0,
                "cyan": 1,
                "green": 2,
                "magenta": 3,
                "red": 4,
                "white": 5,
                "yellow": 6,
                "blueAndGreen": 10,
                "blueAndRed": 11,
                "blueAndYellow": 12,
                "greenAndMagenta": 13,
                "greenAndRed": 14,
                "redAndCyan": 15,
                "redGreenAndBlue": 20
            },
            "ui": {
                "label": "colors",
                "control": "dropdown",
                "category": "bit field",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "interp": {
            "type": "int",
            "default": 0,
            "define": "INTERP",
            "choices": {
                "constant": 0,
                "linear": 1
            },
            "ui": {
                "label": "blend",
                "control": "dropdown",
                "category": "bit field",
                "enabledBy": {
                    "param": "mode",
                    "eq": 0
                }
            }
        },
        "maskFormula": {
            "type": "int",
            "default": 10,
            "define": "MASK_FORMULA",
            "choices": {
                "invaders": 10,
                "wideInvaders": 11,
                "glyphs": 20,
                "areciboNumber": 30
            },
            "ui": {
                "label": "formula",
                "control": "dropdown",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "tiles": {
            "type": "int",
            "default": 5,
            "uniform": "tiles",
            "min": 1,
            "max": 40,
            "ui": {
                "label": "tiles",
                "control": "slider",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "complexity": {
            "type": "float",
            "default": 57,
            "uniform": "complexity",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "complexity",
                "control": "slider",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "maskColorScheme": {
            "type": "int",
            "default": 1,
            "define": "MASK_COLOR_SCHEME",
            "choices": {
                "blackWhite": 0,
                "justHue": 3,
                "hueSaturation": 2,
                "hsv": 1
            },
            "ui": {
                "label": "color space",
                "control": "dropdown",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "baseHueRange": {
            "type": "float",
            "default": 50,
            "uniform": "baseHueRange",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "hue variants",
                "control": "slider",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "hueRotation": {
            "type": "float",
            "default": 180,
            "uniform": "hueRotation",
            "min": 0,
            "max": 360,
            "ui": {
                "label": "hue rotate",
                "control": "slider",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "hueRange": {
            "type": "float",
            "default": 25,
            "uniform": "hueRange",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "hue range",
                "control": "slider",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        },
        "seed": {
            "type": "int",
            "default": 63,
            "uniform": "seed",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "seed",
                "control": "slider",
                "category": "bit mask",
                "enabledBy": {
                    "param": "mode",
                    "eq": 1
                }
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "bitEffects",
            "inputs": {},
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "uniformLayout": {
        "resolution": {
            "slot": 0,
            "components": "xy"
        },
        "time": {
            "slot": 0,
            "components": "z"
        },
        "seed": {
            "slot": 0,
            "components": "w"
        },
        "n": {
            "slot": 1,
            "components": "z"
        },
        "scale": {
            "slot": 2,
            "components": "x"
        },
        "rotation": {
            "slot": 2,
            "components": "y"
        },
        "speed": {
            "slot": 2,
            "components": "z"
        },
        "tiles": {
            "slot": 3,
            "components": "y"
        },
        "complexity": {
            "slot": 3,
            "components": "z"
        },
        "hueRange": {
            "slot": 4,
            "components": "x"
        },
        "hueRotation": {
            "slot": 4,
            "components": "y"
        },
        "baseHueRange": {
            "slot": 4,
            "components": "z"
        },
        "tileOffset": {
            "slot": 5,
            "components": "xy"
        },
        "fullResolution": {
            "slot": 5,
            "components": "zw"
        }
    },
    "openCategories": [
        "general",
        "bit mask"
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
