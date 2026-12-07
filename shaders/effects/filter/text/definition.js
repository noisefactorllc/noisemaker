// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

class Text extends Effect {
    "name" = "Text"
    "namespace" = "filter"
    "func" = "text"
    "description" = "Overlay text onto the image"
    "tags" = [
        "text"
    ]
    "externalTexture" = "textTex"
    "globals" = {
        "text": {
            "type": "string",
            "default": "Hello World",
            "ui": {
                "label": "text",
                "multiline": true,
                "category": "general"
            }
        },
        "font": {
            "type": "string",
            "default": "Nunito",
            "choices": {
                "nunito": "Nunito",
                "sansSerif": "sans-serif",
                "serif": "serif",
                "monospace": "monospace",
                "cursive": "cursive",
                "fantasy": "fantasy"
            },
            "ui": {
                "label": "font",
                "control": "dropdown",
                "category": "general"
            }
        },
        "size": {
            "type": "float",
            "default": 0.1,
            "min": 0.01,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "size",
                "control": "slider",
                "category": "transform"
            }
        },
        "posX": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "pos x",
                "control": "slider",
                "category": "transform"
            }
        },
        "posY": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "pos y",
                "control": "slider",
                "category": "transform"
            }
        },
        "rotation": {
            "type": "int",
            "default": 0,
            "min": -180,
            "max": 180,
            "step": 1,
            "ui": {
                "label": "rotation",
                "control": "slider",
                "category": "transform"
            }
        },
        "color": {
            "type": "color",
            "default": "#ffffff",
            "ui": {
                "label": "color",
                "control": "color",
                "category": "general"
            }
        },
        "matteColor": {
            "type": "color",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "matteColor",
            "ui": {
                "label": "matte color",
                "control": "color",
                "category": "background"
            }
        },
        "matteOpacity": {
            "type": "float",
            "default": 0,
            "min": 0,
            "max": 1,
            "step": 0.01,
            "uniform": "matteOpacity",
            "ui": {
                "label": "matte opacity",
                "control": "slider",
                "category": "background"
            }
        },
        "justify": {
            "type": "string",
            "default": "center",
            "choices": {
                "left": "left",
                "center": "center",
                "right": "right"
            },
            "ui": {
                "label": "justify",
                "control": "dropdown",
                "category": "general"
            }
        },
        "style": {
            "type": "string",
            "default": "",
            "ui": {
                "label": "style",
                "hidden": true,
                "category": "general"
            }
        }
    }
    "defaultProgram" = "search filter, synth\n\nperlin(scale: 100)\n  .text()\n  .write(o0)"
    "passes" = [
        {
            "name": "overlay",
            "program": "text",
            "inputs": {
                "inputTex": "inputTex",
                "textTex": "textTex"
            },
            "uniforms": {
                "matteColor": "matteColor",
                "matteOpacity": "matteOpacity"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ]
    "tiling" = "exact"
    "loopLevel" = "exact"
}

export default Text
