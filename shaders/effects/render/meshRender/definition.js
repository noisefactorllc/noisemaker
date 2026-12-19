// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'
import { composeCatalogCapabilities } from '../../../src/portable/instantiate.js'
import { defaultCapabilityRegistry } from '../../../src/portable/capabilities.js'
import { programCameraProvider } from '../../../src/portable/providers/program-camera.js'

if (!defaultCapabilityRegistry.get(programCameraProvider.id, programCameraProvider.version)) defaultCapabilityRegistry.register(programCameraProvider)

const capabilities = composeCatalogCapabilities({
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
        "offset": {
            "type": "vec3",
            "default": [
                0,
                0,
                0
            ],
            "min": -5,
            "max": 5,
            "step": 0.01,
            "randChance": 0,
            "uniform": "meshOffset",
            "ui": {
                "label": "mesh offset",
                "control": "vector3",
                "category": "mesh"
            }
        },
        "rotation": {
            "type": "vec3",
            "default": [
                0,
                0,
                0
            ],
            "min": -180,
            "max": 180,
            "step": 0.1,
            "uniform": "rotation",
            "ui": {
                "label": "rotation",
                "control": "vector3",
                "category": "view"
            }
        },
        "translation": {
            "type": "vec3",
            "default": [
                0,
                0,
                0
            ],
            "min": -100,
            "max": 100,
            "step": 0.01,
            "randChance": 0,
            "uniform": "translation",
            "ui": {
                "label": "translation",
                "control": "vector3",
                "category": "view"
            }
        },
        "zoom": {
            "type": "float",
            "default": 1,
            "min": 0.01,
            "max": 100,
            "step": 0.01,
            "uniform": "zoom",
            "ui": {
                "label": "zoom",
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
                "meshOffset": "meshOffset",
                "rotation": "rotation",
                "translation": "translation",
                "zoom": "zoom",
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
    "defaultProgram": "search render\nmigration 12\ncamera(pos: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n\nmeshLoader()\n  .meshRender(offset: vec3(0.35, 0.2, 0), rotation: vec3(-20, 30, 0), translation: vec3(0, 0, 0), zoom: 1, specularIntensity: 0.5, shininess: 16)\n  .write(o0)",
    "capabilities": [
        {
            "id": "noisemaker/program-camera",
            "version": 1
        }
    ],
    "tiling": "none",
    "tilingReason": "reads shared mesh buffers and rasterizes triangles across the full frame",
    "cooperatingGroups": [
        {
            "group": "mesh",
            "role": "reader",
            "resources": {
                "global_mesh0_positions": "read",
                "global_mesh0_normals": "read"
            }
        }
    ],
    "loopLevel": "exact"
})

const effect = new class extends Effect {
    constructor() {
        super()
        Object.assign(this, structuredClone(capabilities.fields))
        capabilities.attach(this)
    }

    onUpdate(...args) {
        return capabilities.hooks.onUpdate.apply(this, args)
    }
}()

export default effect
