// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Palette3D",
    "namespace": "filter3d",
    "func": "palette3d",
    "description": "Apply cosine color palettes to a 3D volume based on luminance",
    "tags": [
        "3d",
        "color",
        "palette"
    ],
    "globals": {
        "volumeSize": {
            "type": "int",
            "default": 64,
            "uniform": "volumeSize",
            "choices": {
                "x16": 16,
                "x32": 32,
                "x64": 64,
                "x128": 128
            },
            "ui": {
                "label": "volume size",
                "control": "dropdown"
            }
        },
        "index": {
            "type": "member",
            "default": "palette.brushedMetal",
            "enum": "palette",
            "displayOrder": [
                "none",
                "afterimage",
                "barstow",
                "bloob",
                "blueSkies",
                "brushedMetal",
                "burningSky",
                "california",
                "columbia",
                "cottonCandy",
                "darkSatin",
                "dealerHat",
                "dreamy",
                "eventHorizon",
                "fiveG",
                "ghostly",
                "grayscale",
                "hazySunset",
                "heatmap",
                "hypercolor",
                "jester",
                "justBlue",
                "justCyan",
                "justGreen",
                "justPurple",
                "justRed",
                "justYellow",
                "mars",
                "modesto",
                "moss",
                "neptune",
                "netOfGems",
                "organic",
                "papaya",
                "radioactive",
                "royal",
                "santaCruz",
                "seventiesShirt",
                "sherbet",
                "sherbetDouble",
                "silvermane",
                "skykissed",
                "solaris",
                "spooky",
                "springtime",
                "sproingtime",
                "sulphur",
                "summoning",
                "superhero",
                "toxic",
                "tropicalia",
                "tungsten",
                "vaporwave",
                "vibrant",
                "vintage",
                "vintagePhoto"
            ],
            "uniform": "paletteIndex",
            "ui": {
                "label": "palette",
                "control": "dropdown"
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
        "offset": {
            "type": "int",
            "default": 0,
            "uniform": "offset",
            "min": 0,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "offset",
                "control": "slider"
            }
        },
        "repeat": {
            "type": "int",
            "default": 1,
            "uniform": "repeat",
            "min": 1,
            "max": 10,
            "randMax": 5,
            "ui": {
                "label": "repeat",
                "control": "slider"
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
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "palette3d",
            "viewport": {
                "width": {
                    "param": "volumeSize",
                    "default": 64
                },
                "height": {
                    "param": "volumeSize",
                    "power": 2,
                    "default": 4096
                }
            },
            "inputs": {
                "inputTex3d": "inputTex3d"
            },
            "outputs": {
                "fragColor": "volumeCache"
            }
        }
    ],
    "textures": {
        "volumeCache": {
            "width": {
                "param": "volumeSize",
                "default": 64
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 4096
            },
            "format": "rgba16f"
        }
    },
    "outputTex3d": "volumeCache",
    "outputGeo": "inputGeo",
    "tiling": "exact",
    "loopLevel": "exact"
})
