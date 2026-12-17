// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "name": "Reaction-Diffusion 3D",
    "namespace": "synth3d",
    "func": "reactionDiffusion3d",
    "description": "3D reaction-diffusion simulation",
    "tags": [
        "3d",
        "sim"
    ],
    "globals": {
        "volumeSize": {
            "type": "int",
            "default": 32,
            "uniform": "volumeSize",
            "choices": {
                "x16": 16,
                "x32": 32,
                "x64": 64,
                "x128": 128
            },
            "randChoices": [
                16,
                32,
                64
            ],
            "ui": {
                "label": "volume size",
                "control": "dropdown"
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "min": 0,
            "max": 100,
            "uniform": "seed",
            "ui": {
                "control": false
            }
        },
        "iterations": {
            "type": "int",
            "default": 8,
            "uniform": "iterations",
            "min": 1,
            "max": 32,
            "ui": {
                "label": "iterations",
                "control": "slider"
            }
        },
        "feed": {
            "type": "float",
            "default": 110,
            "uniform": "feed",
            "min": 10,
            "max": 110,
            "ui": {
                "label": "feed rate",
                "control": "slider",
                "category": "rules"
            }
        },
        "kill": {
            "type": "float",
            "default": 62,
            "uniform": "kill",
            "min": 45,
            "max": 70,
            "ui": {
                "label": "kill rate",
                "control": "slider",
                "category": "rules"
            }
        },
        "rate1": {
            "type": "float",
            "default": 120,
            "uniform": "rate1",
            "min": 50,
            "max": 120,
            "ui": {
                "label": "diffuse rate a",
                "control": "slider",
                "category": "rules"
            }
        },
        "rate2": {
            "type": "float",
            "default": 30,
            "uniform": "rate2",
            "min": 20,
            "max": 80,
            "ui": {
                "label": "diffuse rate b",
                "control": "slider",
                "category": "rules"
            }
        },
        "speed": {
            "type": "int",
            "default": 100,
            "uniform": "speed",
            "min": 10,
            "max": 200,
            "ui": {
                "label": "sim speed",
                "control": "slider"
            }
        },
        "colorMode": {
            "type": "int",
            "default": 0,
            "uniform": "colorMode",
            "choices": {
                "mono": 0,
                "gradient": 1
            },
            "ui": {
                "label": "color mode",
                "control": "dropdown"
            }
        },
        "resetState": {
            "type": "boolean",
            "default": false,
            "uniform": "resetState",
            "ui": {
                "label": "reset",
                "control": "button",
                "buttonLabel": "reset"
            }
        },
        "seedVol": {
            "type": "volume",
            "default": "vol0",
            "unset": "named",
            "ui": {
                "label": "source vol",
                "category": "input",
                "control": "surface"
            }
        },
        "seedGeo": {
            "type": "geometry",
            "default": "geo0",
            "unset": "named",
            "ui": {
                "label": "source geo",
                "category": "input",
                "control": "surface"
            }
        },
        "weight": {
            "type": "float",
            "default": 0,
            "min": 0,
            "max": 100,
            "uniform": "weight",
            "ui": {
                "label": "input weight",
                "control": "slider",
                "category": "input"
            }
        }
    },
    "passes": [
        {
            "name": "simulate",
            "program": "simulate",
            "repeat": "iterations",
            "viewport": {
                "width": {
                    "param": "volumeSize",
                    "default": 32
                },
                "height": {
                    "param": "volumeSize",
                    "power": 2,
                    "default": 1024
                }
            },
            "inputs": {
                "stateTex": "global_rd_state",
                "seedTex": "seedVol"
            },
            "outputs": {
                "color": "global_rd_state"
            }
        }
    ],
    "textures": {
        "volumeCache": {
            "width": {
                "param": "volumeSize",
                "default": 32
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 1024
            },
            "format": "rgba16f"
        },
        "geoBuffer": {
            "width": {
                "param": "volumeSize",
                "default": 32
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 1024
            },
            "format": "rgba16f"
        },
        "global_rd_state": {
            "width": {
                "param": "volumeSize",
                "default": 32
            },
            "height": {
                "param": "volumeSize",
                "power": 2,
                "default": 1024
            },
            "format": "rgba16f"
        }
    },
    "outputTex3d": "global_rd_state",
    "outputGeo": "geoBuffer",
    "tiling": "none",
    "tilingReason": "reads previous-frame 3D reaction-diffusion state (global_rd_state)",
    "paramAliases": {
        "source": "seedVol",
        "geoSource": "seedGeo"
    }
})
