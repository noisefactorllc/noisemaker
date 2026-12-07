// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

class Shapes extends Effect {
    "name" = "Shapes"
    "namespace" = "classicNoisedeck"
    "func" = "shapes"
    "tags" = [
        "geometric"
    ]
    "description" = "Interference patterns from geometric shapes"
    "uniformLayout" = {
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
        "wrap": {
            "slot": 1,
            "components": "x"
        },
        "loopAScale": {
            "slot": 1,
            "components": "w"
        },
        "loopBScale": {
            "slot": 2,
            "components": "x"
        },
        "speedA": {
            "slot": 2,
            "components": "y"
        },
        "speedB": {
            "slot": 2,
            "components": "z"
        },
        "paletteMode": {
            "slot": 2,
            "components": "w"
        },
        "paletteOffset": {
            "slot": 3,
            "components": "xyz"
        },
        "cyclePalette": {
            "slot": 3,
            "components": "w"
        },
        "paletteAmp": {
            "slot": 4,
            "components": "xyz"
        },
        "rotatePalette": {
            "slot": 4,
            "components": "w"
        },
        "paletteFreq": {
            "slot": 5,
            "components": "xyz"
        },
        "repeatPalette": {
            "slot": 5,
            "components": "w"
        },
        "palettePhase": {
            "slot": 6,
            "components": "xyz"
        },
        "tileOffset": {
            "slot": 7,
            "components": "xy"
        },
        "fullResolution": {
            "slot": 7,
            "components": "zw"
        }
    }
    "globals" = {
        "loopAOffset": {
            "type": "int",
            "default": 40,
            "define": "LOOP_A_OFFSET",
            "choices": {
                "Shapes:": null,
                "circle": 10,
                "triangle": 20,
                "diamond": 30,
                "square": 40,
                "pentagon": 50,
                "hexagon": 60,
                "heptagon": 70,
                "octagon": 80,
                "nonagon": 90,
                "decagon": 100,
                "hendecagon": 110,
                "dodecagon": 120,
                "Directional:": null,
                "horizontalScan": 200,
                "verticalScan": 210,
                "Noise:": null,
                "noiseConstant": 300,
                "noiseLinear": 310,
                "noiseHermite": 320,
                "noiseCatmullRom3x3": 330,
                "noiseCatmullRom4x4": 340,
                "noiseBSpline3x3": 350,
                "noiseBSpline4x4": 360,
                "noiseSimplex": 370,
                "noiseSine": 380,
                "Misc:": null,
                "rings": 400,
                "sine": 410
            },
            "ui": {
                "label": "shape a",
                "control": "dropdown"
            }
        },
        "loopBOffset": {
            "type": "int",
            "default": 30,
            "define": "LOOP_B_OFFSET",
            "choices": {
                "Shapes:": null,
                "circle": 10,
                "triangle": 20,
                "diamond": 30,
                "square": 40,
                "pentagon": 50,
                "hexagon": 60,
                "heptagon": 70,
                "octagon": 80,
                "nonagon": 90,
                "decagon": 100,
                "hendecagon": 110,
                "dodecagon": 120,
                "Directional:": null,
                "horizontalScan": 200,
                "verticalScan": 210,
                "Noise:": null,
                "noiseConstant": 300,
                "noiseLinear": 310,
                "noiseHermite": 320,
                "noiseCatmullRom3x3": 330,
                "noiseCatmullRom4x4": 340,
                "noiseBSpline3x3": 350,
                "noiseBSpline4x4": 360,
                "noiseSimplex": 370,
                "noiseSine": 380,
                "Misc:": null,
                "rings": 400,
                "sine": 410
            },
            "ui": {
                "label": "shape b",
                "control": "dropdown"
            }
        },
        "loopAScale": {
            "type": "float",
            "default": 1,
            "uniform": "loopAScale",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "scale a",
                "control": "slider"
            }
        },
        "loopBScale": {
            "type": "float",
            "default": 1,
            "uniform": "loopBScale",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "scale b",
                "control": "slider"
            }
        },
        "speedA": {
            "type": "float",
            "default": 50,
            "uniform": "speedA",
            "min": -100,
            "max": 100,
            "zero": 0,
            "ui": {
                "label": "speed a",
                "control": "slider"
            }
        },
        "speedB": {
            "type": "float",
            "default": 50,
            "uniform": "speedB",
            "min": -100,
            "max": 100,
            "zero": 0,
            "ui": {
                "label": "speed b",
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
                "label": "noise seed",
                "control": "slider",
                "enabledBy": {
                    "or": [
                        {
                            "param": "loopAOffset",
                            "in": [
                                300,
                                310,
                                320,
                                330,
                                340,
                                350,
                                360,
                                370,
                                380
                            ]
                        },
                        {
                            "param": "loopBOffset",
                            "in": [
                                300,
                                310,
                                320,
                                330,
                                340,
                                350,
                                360,
                                370,
                                380
                            ]
                        }
                    ]
                }
            }
        },
        "wrap": {
            "type": "boolean",
            "default": true,
            "uniform": "wrap",
            "ui": {
                "label": "wrap",
                "control": "checkbox",
                "enabledBy": {
                    "or": [
                        {
                            "param": "loopAOffset",
                            "in": [
                                300,
                                310,
                                320,
                                330,
                                340,
                                350,
                                360
                            ]
                        },
                        {
                            "param": "loopBOffset",
                            "in": [
                                300,
                                310,
                                320,
                                330,
                                340,
                                350,
                                360
                            ]
                        }
                    ]
                }
            }
        },
        "palette": {
            "type": "palette",
            "default": 46,
            "uniform": "palette",
            "choices": {
                "none": 0,
                "seventiesShirt": 1,
                "fiveG": 2,
                "afterimage": 3,
                "barstow": 4,
                "bloob": 5,
                "blueSkies": 6,
                "brushedMetal": 7,
                "burningSky": 8,
                "california": 9,
                "columbia": 10,
                "cottonCandy": 11,
                "darkSatin": 12,
                "dealerHat": 13,
                "dreamy": 14,
                "eventHorizon": 15,
                "ghostly": 16,
                "grayscale": 17,
                "hazySunset": 18,
                "heatmap": 19,
                "hypercolor": 20,
                "jester": 21,
                "justBlue": 22,
                "justCyan": 23,
                "justGreen": 24,
                "justPurple": 25,
                "justRed": 26,
                "justYellow": 27,
                "mars": 28,
                "modesto": 29,
                "moss": 30,
                "neptune": 31,
                "netOfGems": 32,
                "organic": 33,
                "papaya": 34,
                "radioactive": 35,
                "royal": 36,
                "santaCruz": 37,
                "sherbet": 38,
                "sherbetDouble": 39,
                "silvermane": 40,
                "skykissed": 41,
                "solaris": 42,
                "spooky": 43,
                "springtime": 44,
                "sproingtime": 45,
                "sulphur": 46,
                "summoning": 47,
                "superhero": 48,
                "toxic": 49,
                "tropicalia": 50,
                "tungsten": 51,
                "vaporwave": 52,
                "vibrant": 53,
                "vintage": 54,
                "vintagePhoto": 55
            },
            "ui": {
                "label": "palette",
                "control": "dropdown",
                "category": "palette"
            }
        },
        "paletteMode": {
            "type": "int",
            "default": 0,
            "uniform": "paletteMode",
            "ui": {
                "control": false
            }
        },
        "paletteOffset": {
            "type": "vec3",
            "default": [
                0.83,
                0.6,
                0.63
            ],
            "uniform": "paletteOffset",
            "ui": {
                "label": "palette offset",
                "control": "slider",
                "hidden": true
            }
        },
        "paletteAmp": {
            "type": "vec3",
            "default": [
                0.5,
                0.5,
                0.5
            ],
            "uniform": "paletteAmp",
            "ui": {
                "label": "palette amplitude",
                "control": "slider",
                "hidden": true
            }
        },
        "paletteFreq": {
            "type": "vec3",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "paletteFreq",
            "ui": {
                "label": "palette frequency",
                "control": "slider",
                "hidden": true
            }
        },
        "palettePhase": {
            "type": "vec3",
            "default": [
                0.3,
                0.1,
                0
            ],
            "uniform": "palettePhase",
            "ui": {
                "label": "palette phase",
                "control": "slider",
                "hidden": true
            }
        },
        "cyclePalette": {
            "type": "int",
            "default": 1,
            "uniform": "cyclePalette",
            "choices": {
                "off": 0,
                "forward": 1,
                "backward": -1
            },
            "ui": {
                "label": "rotation",
                "control": "dropdown",
                "category": "palette"
            }
        },
        "rotatePalette": {
            "type": "float",
            "default": 0,
            "uniform": "rotatePalette",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "offset",
                "control": "slider",
                "category": "palette"
            }
        },
        "repeatPalette": {
            "type": "int",
            "default": 1,
            "uniform": "repeatPalette",
            "min": 1,
            "max": 10,
            "randMax": 5,
            "ui": {
                "label": "repeat",
                "control": "slider",
                "category": "palette"
            }
        }
    }
    "passes" = [
        {
            "name": "render",
            "program": "shapes",
            "inputs": {},
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ]
    "tiling" = "exact"
    "loopLevel" = "exact"
}

export default Shapes
