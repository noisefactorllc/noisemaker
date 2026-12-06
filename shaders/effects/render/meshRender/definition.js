// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Mesh Render",
    "namespace": "render",
    "func": "meshRender",
    "description": "Render meshes with Blinn-Phong lighting",
    "tags": [
        "mesh",
        "geometry"
    ],
    "globals": {
        "scale": {
            "type": "float",
            "default": 1,
            "min": 0.01,
            "max": 10,
            "randMin": 0.1,
            "randMax": 1,
            "uniform": "meshScale",
            "ui": {
                "label": "mesh scale",
                "control": "slider",
                "category": "mesh"
            }
        },
        "offsetX": {
            "type": "float",
            "default": 0,
            "min": -5,
            "max": 5,
            "randChance": 0,
            "uniform": "offsetX",
            "ui": {
                "label": "mesh offset x",
                "control": "slider",
                "category": "mesh"
            }
        },
        "offsetY": {
            "type": "float",
            "default": 0,
            "min": -5,
            "max": 5,
            "randChance": 0,
            "uniform": "offsetY",
            "ui": {
                "label": "mesh offset y",
                "control": "slider",
                "category": "mesh"
            }
        },
        "offsetZ": {
            "type": "float",
            "default": 0,
            "min": -5,
            "max": 5,
            "randChance": 0,
            "uniform": "offsetZ",
            "ui": {
                "label": "mesh offset z",
                "control": "slider",
                "category": "mesh"
            }
        },
        "rotateX": {
            "type": "float",
            "default": 0,
            "min": -180,
            "max": 180,
            "step": 1,
            "uniform": "rotateX",
            "ui": {
                "label": "rotate x",
                "control": "slider",
                "category": "view"
            }
        },
        "rotateY": {
            "type": "float",
            "default": 0,
            "min": -180,
            "max": 180,
            "step": 1,
            "uniform": "rotateY",
            "ui": {
                "label": "rotate y",
                "control": "slider",
                "category": "view"
            }
        },
        "rotateZ": {
            "type": "float",
            "default": 0,
            "min": -180,
            "max": 180,
            "step": 1,
            "uniform": "rotateZ",
            "ui": {
                "label": "rotate z",
                "control": "slider",
                "category": "view"
            }
        },
        "viewScale": {
            "type": "float",
            "default": 1,
            "min": 0.1,
            "max": 10,
            "uniform": "viewScale",
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "view"
            }
        },
        "posX": {
            "type": "float",
            "default": 0,
            "min": -10,
            "max": 10,
            "randChance": 0,
            "uniform": "posX",
            "ui": {
                "label": "position x",
                "control": "slider",
                "category": "view"
            }
        },
        "posY": {
            "type": "float",
            "default": 0,
            "min": -10,
            "max": 10,
            "randChance": 0,
            "uniform": "posY",
            "ui": {
                "label": "position y",
                "control": "slider",
                "category": "view"
            }
        },
        "lightDirection": {
            "type": "vec3",
            "default": [
                0.5,
                0.7,
                0.5
            ],
            "uniform": "lightDirection",
            "ui": {
                "label": "direction",
                "control": "vector3",
                "category": "lighting"
            }
        },
        "diffuseColor": {
            "type": "color",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "diffuseColor",
            "ui": {
                "label": "color",
                "control": "color",
                "category": "diffuse"
            }
        },
        "diffuseIntensity": {
            "type": "float",
            "default": 0.7,
            "min": 0,
            "max": 2,
            "step": 0.01,
            "uniform": "diffuseIntensity",
            "ui": {
                "label": "intensity",
                "control": "slider",
                "category": "diffuse"
            }
        },
        "specularColor": {
            "type": "color",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "specularColor",
            "ui": {
                "label": "color",
                "control": "color",
                "category": "specular"
            }
        },
        "specularIntensity": {
            "type": "float",
            "default": 0.3,
            "min": 0,
            "max": 2,
            "step": 0.01,
            "uniform": "specularIntensity",
            "ui": {
                "label": "intensity",
                "control": "slider",
                "category": "specular"
            }
        },
        "shininess": {
            "type": "int",
            "default": 32,
            "min": 1,
            "max": 256,
            "step": 1,
            "uniform": "shininess",
            "ui": {
                "label": "shininess",
                "control": "slider",
                "category": "specular"
            }
        },
        "ambientColor": {
            "type": "color",
            "default": [
                0.1,
                0.1,
                0.1
            ],
            "uniform": "ambientColor",
            "ui": {
                "label": "ambient color",
                "control": "color",
                "category": "ambient"
            }
        },
        "rimIntensity": {
            "type": "float",
            "default": 0.15,
            "min": 0,
            "max": 1,
            "step": 0.01,
            "uniform": "rimIntensity",
            "ui": {
                "label": "rim intensity",
                "control": "slider",
                "category": "rim"
            }
        },
        "rimPower": {
            "type": "float",
            "default": 3,
            "min": 0.5,
            "max": 8,
            "step": 0.1,
            "uniform": "rimPower",
            "ui": {
                "label": "rim power",
                "control": "slider",
                "category": "rim"
            }
        },
        "meshColor": {
            "type": "color",
            "default": [
                0.8,
                0.8,
                0.8
            ],
            "uniform": "meshColor",
            "ui": {
                "label": "base color",
                "control": "color",
                "category": "material"
            }
        },
        "bgColor": {
            "type": "color",
            "default": [
                0.1,
                0.1,
                0.15
            ],
            "uniform": "bgColor",
            "ui": {
                "label": "bg color",
                "control": "color",
                "category": "material"
            }
        },
        "bgAlpha": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 1,
            "step": 0.01,
            "uniform": "bgAlpha",
            "ui": {
                "label": "bg opacity",
                "control": "slider",
                "category": "material"
            }
        },
        "wireframe": {
            "type": "int",
            "default": 0,
            "uniform": "wireframe",
            "choices": {
                "solid": 0,
                "wireframe": 1
            },
            "ui": {
                "label": "render mode",
                "control": "dropdown",
                "category": "material"
            }
        }
    },
    "passes": [
        {
            "name": "clear",
            "program": "clear",
            "inputs": {},
            "uniforms": {
                "bgColor": "bgColor",
                "bgAlpha": "bgAlpha"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        },
        {
            "name": "render",
            "program": "render",
            "drawMode": "triangles",
            "count": "input",
            "blend": false,
            "inputs": {
                "inputTex": "inputTex",
                "meshPositions": "global_mesh0_positions",
                "meshNormals": "global_mesh0_normals"
            },
            "uniforms": {
                "meshScale": "meshScale",
                "meshOffsetX": "offsetX",
                "meshOffsetY": "offsetY",
                "meshOffsetZ": "offsetZ",
                "rotateX": "rotateX",
                "rotateY": "rotateY",
                "rotateZ": "rotateZ",
                "viewScale": "viewScale",
                "posX": "posX",
                "posY": "posY",
                "lightDirection": "lightDirection",
                "diffuseColor": "diffuseColor",
                "diffuseIntensity": "diffuseIntensity",
                "specularColor": "specularColor",
                "specularIntensity": "specularIntensity",
                "shininess": "shininess",
                "ambientColor": "ambientColor",
                "rimIntensity": "rimIntensity",
                "rimPower": "rimPower",
                "meshColor": "meshColor",
                "wireframe": "wireframe"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "textures": {},
    "defaultProgram": "search render\n\nmeshLoader()\n  .meshRender(rotateX: 20, rotateY: -30, offsetX: 0.35, offsetY: 0.2, specularIntensity: 0.5, shininess: 16)\n  .write(o0)",
    "tiling": "none",
    "tilingReason": "reads shared mesh buffers and rasterizes triangles across the full frame"
})
