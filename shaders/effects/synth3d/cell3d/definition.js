// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "includes": [
        "shared/hash.glsl",
        "shared/hash.wgsl"
    ],
    "name": "Cell3D",
    "namespace": "synth3d",
    "func": "cell3d",
    "description": "3D cellular/Voronoi noise volume",
    "tags": [
        "3d",
        "noise"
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
        "metric": {
            "type": "int",
            "default": 0,
            "uniform": "metric",
            "choices": {
                "sphere": 0,
                "octahedron": 1,
                "cube": 2
            },
            "ui": {
                "label": "cell shape",
                "control": "dropdown"
            }
        },
        "scale": {
            "type": "float",
            "default": 10,
            "min": 1,
            "max": 15,
            "uniform": "scale",
            "ui": {
                "label": "cell scale"
            }
        },
        "variation": {
            "type": "float",
            "default": 100,
            "min": 0,
            "max": 100,
            "uniform": "cellVariation",
            "ui": {
                "label": "cell variation"
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "min": 0,
            "max": 100,
            "uniform": "seed",
            "ui": {
                "label": "seed"
            }
        },
        "colorMode": {
            "type": "int",
            "default": 1,
            "uniform": "colorMode",
            "choices": {
                "mono": 0,
                "rgb": 1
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
