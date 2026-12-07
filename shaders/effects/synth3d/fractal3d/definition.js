// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Fractal3D",
    "namespace": "synth3d",
    "func": "fractal3d",
    "description": "3D Mandelbulb/Mandelcube fractals",
    "tags": [
        "3d"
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
        "type": {
            "type": "int",
            "default": 0,
            "uniform": "noiseType",
            "choices": {
                "mandelbulb": 0,
                "mandelcube": 1,
                "juliaBulb": 2,
                "juliaCube": 3
            },
            "ui": {
                "label": "type",
                "control": "dropdown"
            }
        },
        "power": {
            "type": "float",
            "default": 8,
            "min": 2,
            "max": 16,
            "randMax": 8,
            "uniform": "power",
            "ui": {
                "label": "power",
                "control": "slider"
            }
        },
        "iterations": {
            "type": "int",
            "default": 10,
            "min": 1,
            "max": 20,
            "uniform": "iterations",
            "ui": {
                "label": "iterations",
                "control": "slider"
            }
        },
        "bailout": {
            "type": "float",
            "default": 2,
            "min": 1,
            "max": 8,
            "uniform": "bailout",
            "ui": {
                "label": "bailout",
                "control": "slider"
            }
        },
        "juliaX": {
            "type": "float",
            "default": 0,
            "min": -100,
            "max": 100,
            "uniform": "juliaX",
            "ui": {
                "label": "julia x",
                "control": "slider",
                "category": "julia",
                "enabledBy": {
                    "param": "type",
                    "in": [
                        2,
                        3
                    ]
                }
            }
        },
        "juliaY": {
            "type": "float",
            "default": 0,
            "min": -100,
            "max": 100,
            "uniform": "juliaY",
            "ui": {
                "label": "julia y",
                "control": "slider",
                "category": "julia",
                "enabledBy": {
                    "param": "type",
                    "in": [
                        2,
                        3
                    ]
                }
            }
        },
        "juliaZ": {
            "type": "float",
            "default": 0,
            "min": -100,
            "max": 100,
            "uniform": "juliaZ",
            "ui": {
                "label": "julia z",
                "control": "slider",
                "category": "julia",
                "enabledBy": {
                    "param": "type",
                    "in": [
                        2,
                        3
                    ]
                }
            }
        },
        "colorMode": {
            "type": "int",
            "default": 0,
            "uniform": "colorMode",
            "choices": {
                "mono": 0,
                "orbitTrap": 1,
                "iteration": 2
            },
            "ui": {
                "label": "color mode",
                "control": "dropdown"
            }
        }
    },
    "passes": [
        {
            "name": "precompute",
            "program": "precompute",
            "drawBuffers": 2,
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
            "inputs": {},
            "outputs": {
                "color": "volumeCache",
                "geoOut": "geoBuffer"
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
        },
        "geoBuffer": {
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
    "outputGeo": "geoBuffer",
    "tiling": "exact",
    "loopLevel": "exact"
})
