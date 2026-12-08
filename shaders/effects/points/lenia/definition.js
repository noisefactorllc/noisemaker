// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Lenia",
    "namespace": "points",
    "func": "lenia",
    "description": "Particle Lenia artificial life simulation",
    "tags": [
        "sim"
    ],
    "globals": {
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
        "muK": {
            "type": "float",
            "default": 25,
            "uniform": "muK",
            "min": 1,
            "max": 30,
            "step": 0.5,
            "ui": {
                "label": "kernel μ",
                "control": "slider",
                "category": "kernel"
            }
        },
        "sigmaK": {
            "type": "float",
            "default": 5,
            "uniform": "sigmaK",
            "min": 0.1,
            "max": 10,
            "step": 0.1,
            "ui": {
                "label": "kernel σ",
                "control": "slider",
                "category": "kernel"
            }
        },
        "muG": {
            "type": "float",
            "default": 0.25,
            "uniform": "muG",
            "min": 0.1,
            "max": 2,
            "step": 0.01,
            "ui": {
                "label": "growth μ",
                "control": "slider",
                "category": "growth"
            }
        },
        "sigmaG": {
            "type": "float",
            "default": 0.15,
            "uniform": "sigmaG",
            "min": 0.01,
            "max": 0.5,
            "step": 0.01,
            "ui": {
                "label": "growth σ",
                "control": "slider",
                "category": "growth"
            }
        },
        "repulsion": {
            "type": "float",
            "default": 0.5,
            "uniform": "repulsion",
            "min": 0,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "repulsion",
                "control": "slider",
                "category": "motion"
            }
        },
        "dt": {
            "type": "float",
            "default": 0.25,
            "uniform": "dt",
            "min": 0.01,
            "max": 0.5,
            "step": 0.01,
            "ui": {
                "label": "time step",
                "control": "slider",
                "category": "motion"
            }
        },
        "searchRadius": {
            "type": "int",
            "default": 25,
            "uniform": "searchRadius",
            "min": 5,
            "max": 40,
            "step": 1,
            "ui": {
                "label": "search radius",
                "control": "slider",
                "category": "kernel"
            }
        },
        "depositAmount": {
            "type": "float",
            "default": 3.6,
            "uniform": "depositAmount",
            "min": 0.1,
            "max": 5,
            "step": 0.1,
            "ui": {
                "label": "deposit",
                "control": "slider",
                "category": "kernel"
            }
        },
        "stateSize": {
            "type": "int",
            "default": 256,
            "uniform": "stateSize",
            "ui": {
                "control": false
            }
        }
    },
    "passes": [
        {
            "name": "clear",
            "program": "clear",
            "inputs": {},
            "outputs": {
                "fragColor": "global_lenia_density"
            }
        },
        {
            "name": "deposit",
            "program": "deposit",
            "drawMode": "points",
            "count": "input",
            "blend": true,
            "inputs": {
                "xyzTex": "global_xyz"
            },
            "uniforms": {
                "depositAmount": "depositAmount"
            },
            "outputs": {
                "fragColor": "global_lenia_density"
            }
        },
        {
            "name": "convolve",
            "program": "convolve",
            "inputs": {
                "densityTex": "global_lenia_density"
            },
            "uniforms": {
                "muK": "muK",
                "sigmaK": "sigmaK",
                "searchRadius": "searchRadius"
            },
            "outputs": {
                "fragColor": "global_lenia_field"
            }
        },
        {
            "name": "agent",
            "program": "agentField",
            "drawBuffers": 4,
            "inputs": {
                "xyzTex": "global_xyz",
                "velTex": "global_vel",
                "rgbaTex": "global_rgba",
                "diffuseTex": "diffuseTex",
                "baseColorTex": "global_lenia_base_color",
                "inputTex": "inputTex",
                "fieldTex": "global_lenia_field"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "muG": "muG",
                "sigmaG": "sigmaG",
                "repulsion": "repulsion",
                "dt": "dt"
            },
            "outputs": {
                "outXYZ": "global_xyz",
                "outVel": "global_vel",
                "outRGBA": "global_rgba",
                "outBaseColor": "global_lenia_base_color"
            }
        },
        {
            "name": "passthrough",
            "program": "passthrough",
            "inputs": {
                "inputTex": "inputTex"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "global_lenia_base_color": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba8"
        },
        "global_lenia_density": {
            "width": "50%",
            "height": "50%",
            "format": "rgba16f"
        },
        "global_lenia_field": {
            "width": "50%",
            "height": "50%",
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
    ]
})
