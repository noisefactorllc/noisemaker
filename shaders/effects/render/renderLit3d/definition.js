// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'
import { composeCatalogCapabilities } from '../../../src/portable/instantiate.js'
import { defaultCapabilityRegistry } from '../../../src/portable/capabilities.js'
import { programCameraProvider } from '../../../src/portable/providers/program-camera.js'

if (!defaultCapabilityRegistry.get(programCameraProvider.id, programCameraProvider.version)) defaultCapabilityRegistry.register(programCameraProvider)

const capabilities = composeCatalogCapabilities({
    "name": "RenderLit3D",
    "namespace": "render",
    "func": "renderLit3d",
    "description": "Universal 3D volume raymarcher with advanced lighting",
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
        "shape": {
            "type": "int",
            "default": 0,
            "uniform": "shape",
            "choices": {
                "cube": 0,
                "sphere": 1
            },
            "ui": {
                "label": "shape bounds",
                "control": "dropdown"
            }
        },
        "threshold": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "randMax": 0.5,
            "uniform": "threshold",
            "ui": {
                "label": "threshold"
            }
        },
        "invert": {
            "type": "boolean",
            "default": false,
            "randChance": 0,
            "uniform": "invert",
            "ui": {
                "label": "invert thresh"
            }
        },
        "orbitSpeed": {
            "type": "int",
            "default": 1,
            "min": -5,
            "max": 5,
            "randMin": -1,
            "randMax": 1,
            "zero": 0,
            "uniform": "orbitSpeed",
            "ui": {
                "label": "orbit speed"
            }
        },
        "rotation": {
            "type": "vec3",
            "default": [
                8.110048,
                0,
                0
            ],
            "min": 0,
            "max": 360,
            "step": 0.1,
            "randChance": 0,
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
                1.464643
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
            "default": 1.154701,
            "min": 0.01,
            "max": 100,
            "step": 0.01,
            "randChance": 0,
            "uniform": "zoom",
            "ui": {
                "label": "zoom",
                "control": "slider",
                "category": "view"
            }
        },
        "bgColor": {
            "type": "color",
            "default": [
                0,
                0,
                0
            ],
            "uniform": "bgColor",
            "ui": {
                "label": "bg color",
                "control": "color",
                "category": "background"
            }
        },
        "bgAlpha": {
            "type": "float",
            "default": 1,
            "min": 0,
            "max": 1,
            "randChance": 0,
            "uniform": "bgAlpha",
            "ui": {
                "label": "bg opacity",
                "category": "background"
            }
        },
        "lightDirection": {
            "type": "vec3",
            "default": [
                0.408248,
                0.288978,
                0.865924
            ],
            "uniform": "lightDirection",
            "ui": {
                "label": "light dir",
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
        "rimIntensity": {
            "type": "float",
            "default": 0.15,
            "min": 0,
            "max": 1,
            "step": 0.01,
            "uniform": "rimIntensity",
            "ui": {
                "label": "intensity",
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
                "label": "power",
                "control": "slider",
                "category": "rim"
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
                "category": "lighting"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "renderLit3d",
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
    "defaultProgram": "search synth3d, filter3d, render\nmigration 5\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n\nnoise3d()\n.renderLit3d(specularIntensity: 2, shininess: 64, rotation: vec3(8.110048, 0, 0), translation: vec3(0, 0, -1.535357), zoom: 1.154701, lightDirection: vec3(0.408248, 0.288978, 0.865924))\n.write(o0)",
    "capabilities": [
        {
            "id": "noisemaker/program-camera",
            "version": 1
        }
    ],
    "tiling": "exact"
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
