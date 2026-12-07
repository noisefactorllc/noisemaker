// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

class ShapeMixer extends Effect {
    "name" = "ShapeMixer"
    "namespace" = "classicNoisedeck"
    "func" = "shapeMixer"
    "tags" = [
        "blend",
        "geometric"
    ]
    "description" = "Shape-based mixing"
    "globals" = {
        "tex": {
            "type": "surface",
            "default": "none",
            "ui": {
                "label": "source b"
            }
        },
        "blendMode": {
            "type": "int",
            "default": 2,
            "uniform": "blendMode",
            "choices": {
                "add": 0,
                "divide": 1,
                "max": 2,
                "min": 3,
                "mix": 4,
                "mod": 5,
                "multiply": 6,
                "reflect": 7,
                "refract": 8,
                "subtract": 9
            },
            "ui": {
                "label": "blend mode",
                "control": "dropdown"
            }
        },
        "loopOffset": {
            "type": "int",
            "default": 10,
            "define": "LOOP_OFFSET",
            "choices": {
                "none": 0,
                "Shapes:": null,
                "circle": 10,
                "triangle": 20,
                "diamond": 30,
                "square": 40,
                "pentagon": 50,
                "hexagon": 60,
                "heptagon": 70,
                "octagon": 80,
                "Directional:": null,
                "horizontalScan": 200,
                "verticalScan": 210,
                "Noise:": null,
                "noiseConstant": 300,
                "noiseLinear": 310,
                "noiseHermite": 320,
                "noiseBSpline3x3": 350,
                "noiseSimplex": 370,
                "noiseSine": 380,
                "Misc:": null,
                "rings": 400,
                "sine": 410
            },
            "ui": {
                "label": "shape",
                "control": "dropdown"
            }
        },
        "loopScale": {
            "type": "float",
            "default": 80,
            "uniform": "loopScale",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "shape scale",
                "control": "slider"
            }
        },
        "wrap": {
            "type": "boolean",
            "default": true,
            "uniform": "wrap",
            "ui": {
                "label": "noise wrap",
                "control": "checkbox",
                "enabledBy": {
                    "param": "loopOffset",
                    "in": [
                        300,
                        310,
                        320,
                        350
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
                "label": "noise seed",
                "control": "slider",
                "enabledBy": {
                    "param": "loopOffset",
                    "in": [
                        300,
                        310,
                        320,
                        350,
                        370,
                        380
                    ]
                }
            }
        },
        "animate": {
            "type": "int",
            "default": 1,
            "uniform": "animate",
            "choices": {
                "off": 0,
                "forward": 1,
                "backward": -1
            },
            "ui": {
                "label": "animate",
                "control": "dropdown"
            }
        },
        "palette": {
            "type": "palette",
            "default": 41,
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
        },
        "levels": {
            "type": "int",
            "default": 0,
            "uniform": "levels",
            "min": 0,
            "max": 32,
            "ui": {
                "label": "posterize",
                "control": "slider",
                "category": "palette"
            }
        }
    }
    "passes" = [
        {
            "name": "render",
            "program": "shapeMixer",
            "inputs": {
                "inputTex": "inputTex",
                "tex": "tex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ]
    "tiling" = "exact"
    "loopLevel" = "exact"
}

export default ShapeMixer
