// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Heightmap 3D",
    "namespace": "synth3d",
    "func": "heightmap3d",
    "description": "Voxel heightfield from separate 2D height and color surfaces",
    "tags": [
        "3d"
    ],
    "globals": {
        "heightTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "height image",
                "control": "surface",
                "category": "input"
            }
        },
        "colorTex": {
            "type": "surface",
            "default": "none",
            "unset": "black",
            "ui": {
                "label": "color image",
                "control": "surface",
                "category": "input"
            }
        },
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
        "heightScale": {
            "type": "float",
            "default": 0.35,
            "min": 0,
            "max": 1,
            "uniform": "heightScale",
            "ui": {
                "label": "height scale",
                "control": "slider"
            }
        },
        "baseHeight": {
            "type": "float",
            "default": 0,
            "min": 0,
            "max": 1,
            "uniform": "baseHeight",
            "ui": {
                "label": "base height",
                "control": "slider"
            }
        }
    },
    "passes": [
        {
            "name": "precompute",
            "program": "precompute",
            "type": "compute",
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
            "inputs": {
                "heightTex": "heightTex",
                "tex": "colorTex"
            },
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
    "defaultProgram": "search synth, synth3d, render\n\nnoise(scaleX: 90, scaleY: 90, colorMode: mono, speed: 0).write(o1)\ngradient(type: fourCorners, color1: #006e94, color2: #24e4ff, color3: #bcff46, color4: #efffff).write(o2)\nheightmap3d(heightTex: read(o1), colorTex: read(o2)).renderLandscape3d(panY: -0.18).write(o0)\nrender(o0)",
    "tiling": "none",
    "tilingReason": "samples the full 2D height and color input textures across all 3D volume columns",
    "loopLevel": "exact",
    "paramAliases": {
        "tex": "colorTex"
    }
})
