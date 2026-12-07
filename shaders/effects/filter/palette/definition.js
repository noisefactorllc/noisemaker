// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Palette",
    "namespace": "filter",
    "func": "palette",
    "description": "Apply cosine color palettes based on luminance",
    "tags": [
        "color",
        "palette"
    ],
    "globals": {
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
            "program": "palette",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "exact",
    "loopLevel": "exact"
})
