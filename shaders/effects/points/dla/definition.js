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
            "default": 0.01,
            "uniform": "anchorDensity",
            "min": 0.01,
            "max": 5,
            "step": 0.01,
            "ui": {
                "label": "anchors",
                "control": "slider",
                "category": "chemistry",
                "resetOnChange": true
            }
        },
        "stride": {
            "type": "int",
            "default": 8,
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
            "default": 0,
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
            "default": 0,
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
            "default": 0,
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
        },
        "iterations": {
            "type": "int",
            "default": 2,
            "uniform": "iterations",
            "min": 1,
            "max": 4,
            "step": 1,
            "ui": {
                "label": "iterations per tick",
                "control": "slider",
                "category": "agents"
            }
        },
        "padding": {
            "type": "int",
            "default": 2,
            "uniform": "cellSpacing",
            "min": 2,
            "max": 8,
            "step": 1,
            "ui": {
                "label": "cell spacing",
                "control": "slider",
                "category": "agents",
                "resetOnChange": true
            }
        },
        "density": {
            "type": "float",
            "default": 0.125,
            "uniform": "walkerDensity",
            "min": 0.001,
            "max": 1,
            "step": 0.001,
            "ui": {
                "label": "walker density",
                "control": "slider",
                "category": "agents",
                "resetOnChange": true
            }
        },
        "alpha": {
            "type": "float",
            "default": 0,
            "uniform": "alpha",
            "min": 0,
            "max": 1,
            "step": 0.01,
            "ui": {
                "label": "image blend",
                "control": "slider",
                "category": "output"
            }
        }
    },
    "passes": [
        {
            "name": "prepare",
            "program": "prepare",
            "inputs": {
                "xyzTex": "global_xyz",
                "walkTex": "global_dla_walk",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "anchorDensity": "anchorDensity",
                "walkerDensity": "density"
            },
            "outputs": {
                "fragColor": "global_dla_walk"
            }
        },
        {
            "name": "anchors",
            "program": "depositGrid",
            "drawMode": "points",
            "count": "input",
            "clear": true,
            "inputs": {
                "xyzTex": "global_dla_walk",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "decay": "decay",
                "initial": 1
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            }
        },
        {
            "name": "contact0",
            "program": "depositGrid",
            "drawMode": "points",
            "count": "input",
            "clear": true,
            "inputs": {
                "xyzTex": "global_dla_walk",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "decay": "decay",
                "initial": 0,
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            }
        },
        {
            "name": "reach0",
            "program": "reach",
            "inputs": {
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_reach"
            }
        },
        {
            "name": "walk0",
            "program": "walk",
            "inputs": {
                "walkTex": "global_dla_walk",
                "gridTex": "global_dla_grid",
                "reachTex": "global_dla_reach",
                "velTex": "global_vel",
                "inputTex": "inputTex",
                "heightTex": "heightTex"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "fieldActive": "fieldActive",
                "stride": "stride",
                "inputWeight": "inputWeight",
                "attrition": "attrition",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_walk"
            }
        },
        {
            "name": "contact1",
            "program": "depositGrid",
            "drawMode": "points",
            "count": "input",
            "clear": true,
            "inputs": {
                "xyzTex": "global_dla_walk",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "decay": "decay",
                "initial": 0,
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    }
                ]
            }
        },
        {
            "name": "reach1",
            "program": "reach",
            "inputs": {
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_reach"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    }
                ]
            }
        },
        {
            "name": "walk1",
            "program": "walk",
            "inputs": {
                "walkTex": "global_dla_walk",
                "gridTex": "global_dla_grid",
                "reachTex": "global_dla_reach",
                "velTex": "global_vel",
                "inputTex": "inputTex",
                "heightTex": "heightTex"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "fieldActive": "fieldActive",
                "stride": "stride",
                "inputWeight": "inputWeight",
                "attrition": "attrition",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_walk"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    }
                ]
            }
        },
        {
            "name": "contact2",
            "program": "depositGrid",
            "drawMode": "points",
            "count": "input",
            "clear": true,
            "inputs": {
                "xyzTex": "global_dla_walk",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "decay": "decay",
                "initial": 0,
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    },
                    {
                        "uniform": "iterations",
                        "equals": 2
                    }
                ]
            }
        },
        {
            "name": "reach2",
            "program": "reach",
            "inputs": {
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_reach"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    },
                    {
                        "uniform": "iterations",
                        "equals": 2
                    }
                ]
            }
        },
        {
            "name": "walk2",
            "program": "walk",
            "inputs": {
                "walkTex": "global_dla_walk",
                "gridTex": "global_dla_grid",
                "reachTex": "global_dla_reach",
                "velTex": "global_vel",
                "inputTex": "inputTex",
                "heightTex": "heightTex"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "fieldActive": "fieldActive",
                "stride": "stride",
                "inputWeight": "inputWeight",
                "attrition": "attrition",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_walk"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    },
                    {
                        "uniform": "iterations",
                        "equals": 2
                    }
                ]
            }
        },
        {
            "name": "contact3",
            "program": "depositGrid",
            "drawMode": "points",
            "count": "input",
            "clear": true,
            "inputs": {
                "xyzTex": "global_dla_walk",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "decay": "decay",
                "initial": 0,
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_grid"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    },
                    {
                        "uniform": "iterations",
                        "equals": 2
                    },
                    {
                        "uniform": "iterations",
                        "equals": 3
                    }
                ]
            }
        },
        {
            "name": "reach3",
            "program": "reach",
            "inputs": {
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_reach"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    },
                    {
                        "uniform": "iterations",
                        "equals": 2
                    },
                    {
                        "uniform": "iterations",
                        "equals": 3
                    }
                ]
            }
        },
        {
            "name": "walk3",
            "program": "walk",
            "inputs": {
                "walkTex": "global_dla_walk",
                "gridTex": "global_dla_grid",
                "reachTex": "global_dla_reach",
                "velTex": "global_vel",
                "inputTex": "inputTex",
                "heightTex": "heightTex"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "fieldActive": "fieldActive",
                "stride": "stride",
                "inputWeight": "inputWeight",
                "attrition": "attrition",
                "iterations": "iterations"
            },
            "outputs": {
                "fragColor": "global_dla_walk"
            },
            "conditions": {
                "skipIf": [
                    {
                        "uniform": "iterations",
                        "equals": 1
                    },
                    {
                        "uniform": "iterations",
                        "equals": 2
                    },
                    {
                        "uniform": "iterations",
                        "equals": 3
                    }
                ]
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
                "baseColorTex": "global_dla_base_color",
                "walkTex": "global_dla_walk"
            },
            "uniforms": {
                "diffuseActive": "diffuseActive",
                "fieldActive": "fieldActive",
                "cellSpacing": "padding",
                "deposit": "deposit",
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
            "name": "passthrough",
            "program": "passthrough",
            "inputs": {
                "inputTex": "inputTex",
                "gridTex": "global_dla_grid"
            },
            "uniforms": {
                "cellSpacing": "padding",
                "matteOpacity": "matteOpacity",
                "alpha": "alpha"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {
        "global_dla_walk": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba32f"
        },
        "global_dla_grid": {
            "width": "100%",
            "height": "100%",
            "format": "rgba16f"
        },
        "global_dla_reach": {
            "width": "50%",
            "height": "50%",
            "format": "rgba8"
        },
        "global_dla_base_color": {
            "width": {
                "param": "stateSize",
                "default": 256
            },
            "height": {
                "param": "stateSize",
                "default": 256
            },
            "format": "rgba8"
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
