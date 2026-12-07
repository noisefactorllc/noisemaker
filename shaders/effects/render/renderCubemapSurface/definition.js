// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "RenderCubemapSurface",
    "namespace": "render",
    "func": "renderCubemapSurface",
    "description": "Sample a 3D volume into cubemap faces (raw true color, no lighting)",
    "tags": [
        "3d"
    ],
    "globals": {
        "volumeSize": {
            "type": "int",
            "default": 64,
            "uniform": "volumeSize",
            "choices": {
                "v16": 16,
                "v32": 32,
                "v64": 64,
                "v128": 128
            },
            "ui": {
                "control": false
            }
        },
        "density": {
            "type": "float",
            "default": 4,
            "min": 0,
            "max": 20,
            "uniform": "density",
            "ui": {
                "label": "density"
            }
        },
        "absorption": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 4,
            "uniform": "absorption",
            "ui": {
                "label": "absorption"
            }
        },
        "emission": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 4,
            "uniform": "emission",
            "ui": {
                "label": "emission"
            }
        },
        "cubeBasis": {
            "type": "mat3",
            "default": [
                1,
                0,
                0,
                0,
                1,
                0,
                0,
                0,
                1
            ],
            "uniform": "cubeBasis",
            "ui": {
                "control": false
            }
        },
        "bgColor": {
            "type": "color",
            "default": [
                0.02,
                0.02,
                0.02
            ],
            "uniform": "bgColor",
            "ui": {
                "label": "bg color",
                "control": "color"
            }
        },
        "bgAlpha": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 1,
            "uniform": "bgAlpha",
            "ui": {
                "label": "bg opacity"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "renderCubemapSurface",
            "drawBuffers": 2,
            "inputs": {
                "volumeCache": "inputTex3d"
            },
            "outputs": {
                "color": "outputTex",
                "geoOut": "screenGeoBuffer"
            }
        }
    ],
    "textures": {
        "screenGeoBuffer": {
            "width": "resolution",
            "height": "resolution",
            "format": "rgba16f"
        }
    },
    "outputTex3d": "inputTex3d",
    "outputGeo": "screenGeoBuffer",
    "tiling": "exact",
    "loopLevel": "exact"
})
