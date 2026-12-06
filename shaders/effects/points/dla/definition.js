// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Dla",
    "namespace": "points",
    "func": "dla",
    "description": "Diffusion-limited aggregation",
    "tags": [
        "sim"
    ],
    "globals": {
        "heightTex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "fieldActive",
            "unset": "chain",
            "ui": {
                "label": "height map",
                "category": "input",
                "control": "surface"
            }
        },
        "diffuseTex": {
            "type": "surface",
            "default": "none",
            "colorModeUniform": "diffuseActive",
            "unset": "own",
            "ui": {
                "label": "diffuse map",
                "category": "input",
                "control": "surface"
            }
        },
        "stateSize": {
            "type": "int",
            "default": 256,
            "uniform": "stateSize",
            "ui": {
                "control": false
            }
        },
        "anchorDensity": {
            "type": "float",
            "default": 0.5,
            "uniform": "anchorDensity",
            "min": 0.01,
            "max": 5,
            "step": 0.01,
            "ui": {
                "label": "anchors",
                "control": "slider",
                "category": "chemistry"
            }
        },
        "stride": {
            "type": "int",
            "default": 15,
            "uniform": "stride",
            "min": 1,
            "max": 50,
            "step": 1,
            "ui": {
                "label": "stride",
                "control": "slider",
                "category": "agents"
            }
        },
        "inputWeight": {
            "type": "int",
            "default": 15,
            "uniform": "inputWeight",
            "min": 0,
            "max": 100,
            "step": 1,
            "ui": {
                "label": "input weight",
                "control": "slider",
                "category": "agents"
            }
        },
        "decay": {
            "type": "float",
            "default": 0.25,
            "uniform": "decay",
            "min": 0,
            "max": 0.5,
            "step": 0.01,
            "ui": {
                "label": "decay",
                "control": "slider",
                "category": "chemistry"
            }
        },
        "deposit": {
            "type": "float",
            "default": 17.5,
            "uniform": "deposit",
            "min": 0.5,
            "max": 20,
            "step": 0.5,
            "ui": {
                "label": "deposit",
                "control": "slider",
                "category": "chemistry"
            }
        },
        "attrition": {
            "type": "float",
            "default": 7.5,
            "uniform": "attrition",
            "min": 0,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "attrition",
                "control": "slider",
                "category": "agents"
            }
        },
        "matteOpacity": {
            "type": "float",
            "default": 1,
            "uniform": "matteOpacity",
            "min": 0,
            "max": 1,
            "ui": {
                "label": "bg opacity",
                "control": "slider",
                "category": "output"
            }
        }
    },
    "passes": [
        {
            "name": "initGrid",
            "program": "initGrid",
            "inputs": {
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "decay": "decay",
                "anchorDensity": "anchorDensity"
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            }
        },
        {
            "name": "copyGrid",
            "program": "copyGrid",
            "inputs": {
                "gridTex": "global_dla_grid"
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            }
        },
        {
            "name": "agent",
            "program": "agent",
            "drawBuffers": 4,
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "rgbaTex": "global_rgba",
                "gridTex": "global_dla_grid",
                "inputTex": "inputTex",
                "heightTex": "heightTex",
                "diffuseTex": "diffuseTex",
                "baseColorTex": "global_dla_base_color"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "fieldActive": "fieldActive",
                "stride": "stride",
                "inputWeight": "inputWeight",
                "attrition": "attrition",
                "stateSize": "stateSize"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_dla_base_color"
            }
        },
        {
            "name": "depositGrid",
            "program": "depositGrid",
            "drawMode": "points",
            "count": "input",
            "blend": [
                "one",
                "one"
            ],
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "rgbaTex": "global_rgba"
            },
            "uniforms": {
                "deposit": "deposit"
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            }
        },
        {
            "name": "passthrough",
            "program": "passthrough",
            "inputs": {
                "inputTex": "inputTex",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "matteOpacity": "matteOpacity"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "global_dla_base_color": {
            "width": {
                "param": "stateSize",
                "inherit": true,
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "inherit": true,
                "default": 256
            },
            "format": "rgba8"
        },
        "global_dla_grid": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        }
    },
    "outputXyz": "global_xyz",
    "outputVel": "global_vel",
    "outputRgba": "global_rgba",
    "tiling": "none",
    "tilingReason": "reads and writes shared particle state buffers and scatters points",
    "cooperatingGroups": [
        {
            "group": "particles",
            "role": "reader-writer",
            "resources": {
                "global_xyz": "read-write",
                "global_vel": "read-write",
                "global_rgba": "read-write"
            }
        }
    ],
    "paramAliases": {
        "fieldTex": "heightTex"
    }
})
