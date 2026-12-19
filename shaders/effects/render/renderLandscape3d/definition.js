// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'
import { composeCatalogCapabilities } from '../../../src/portable/instantiate.js'
import { defaultCapabilityRegistry } from '../../../src/portable/capabilities.js'
import { programCameraProvider } from '../../../src/portable/providers/program-camera.js'

if (!defaultCapabilityRegistry.get(programCameraProvider.id, programCameraProvider.version)) defaultCapabilityRegistry.register(programCameraProvider)

const capabilities = composeCatalogCapabilities({
    "name": "Render Landscape 3D",
    "namespace": "render",
    "func": "renderLandscape3d",
    "description": "Isometric and perspective voxel renderer with face lighting",
    "tags": [
        "3d"
    ],
    "globals": {
        "volumeSize": {
            "type": "int",
            "default": 64,
            "uniform": "volumeSize",
            "ui": {
                "label": "volume size",
                "control": false
            }
        },
        "threshold": {
            "type": "float",
            "default": 0.5,
            "min": 0,
            "max": 1,
            "uniform": "threshold",
            "ui": {
                "label": "density threshold",
                "control": false
            }
        },
        "densitySource": {
            "type": "int",
            "default": 0,
            "choices": {
                "geometry": 0
            },
            "ui": {
                "label": "density source",
                "control": false
            }
        },
        "zoom": {
            "type": "float",
            "default": 0.567012,
            "min": 0.01,
            "max": 100,
            "uniform": "zoom",
            "ui": {
                "label": "zoom",
                "control": "slider"
            }
        },
        "panX": {
            "type": "float",
            "default": 0,
            "min": -1,
            "max": 1,
            "uniform": "panX",
            "ui": {
                "label": "pan x",
                "control": "slider"
            }
        },
        "panY": {
            "type": "float",
            "default": 0,
            "min": -1,
            "max": 1,
            "uniform": "panY",
            "ui": {
                "label": "pan y",
                "control": "slider"
            }
        },
        "lightDirection": {
            "type": "vec3",
            "default": [
                -0.634361,
                0.549373,
                0.543852
            ],
            "uniform": "lightDirection",
            "min": -1,
            "max": 1,
            "ui": {
                "label": "light direction",
                "control": "vector3"
            }
        },
        "ambient": {
            "type": "float",
            "default": 0.35,
            "min": 0,
            "max": 1,
            "uniform": "ambient",
            "ui": {
                "label": "ambient light",
                "control": "slider"
            }
        },
        "diffuseIntensity": {
            "type": "float",
            "default": 0.85,
            "min": 0,
            "max": 2,
            "uniform": "diffuseIntensity",
            "ui": {
                "label": "diffuse light",
                "control": "slider"
            }
        },
        "specularIntensity": {
            "type": "float",
            "default": 0.12,
            "min": 0,
            "max": 1,
            "uniform": "specularIntensity",
            "ui": {
                "label": "specular light",
                "control": "slider"
            }
        },
        "bgColor": {
            "type": "color",
            "default": [
                0.025,
                0.045,
                0.075
            ],
            "uniform": "bgColor",
            "ui": {
                "label": "background color",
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
                "label": "background opacity",
                "control": "slider"
            }
        },
        "viewMode": {
            "type": "int",
            "default": 1,
            "define": "VIEW_MODE",
            "choices": {
                "ortho": 1,
                "perspective": 2
            },
            "ui": {
                "label": "view",
                "control": "dropdown",
                "category": "view"
            }
        },
        "rotation": {
            "type": "vec3",
            "default": [
                45,
                324.73561,
                330
            ],
            "min": 0,
            "max": 360,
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
            "uniform": "translation",
            "ui": {
                "label": "translation",
                "control": "vector3",
                "category": "view"
            }
        },
        "filtering": {
            "type": "int",
            "default": 1,
            "define": "FILTERING",
            "choices": {
                "isosurface": 0,
                "voxel": 1
            },
            "ui": {
                "label": "filtering",
                "control": "dropdown"
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "landscape",
            "type": "compute",
            "drawBuffers": 2,
            "inputs": {
                "volumeCache": "inputTex3d",
                "analyticalGeo": "inputGeo"
            },
            "outputs": {
                "color": "outputTex",
                "geoOut": "screenGeoBuffer"
            }
        }
    ],
    "textures": {
        "screenGeoBuffer": {
            "width": "screen",
            "height": "screen",
            "format": "rgba16f"
        }
    },
    "outputTex3d": "inputTex3d",
    "outputGeo": "screenGeoBuffer",
    "defaultProgram": "search synth, synth3d, render\nmigration 11\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n\nnoise(scaleX: 90, scaleY: 90, colorMode: mono, speed: 0).write(o1)\ngradient(type: fourCorners, color1: #006e94, color2: #24e4ff, color3: #bcff46, color4: #efffff).write(o2)\nheightmap3d(heightTex: read(o1), colorTex: read(o2)).renderLandscape3d(rotation: vec3(44.11775, 324.294112, 330.596648), translation: vec3(0, 0, -1), zoom: 1.12, lightDirection: vec3(-0.4, 0.85, 0.6), panY: -0.31, viewMode: perspective).write(o0)\nrender(o0)",
    "capabilities": [
        {
            "id": "noisemaker/program-camera",
            "version": 1
        }
    ],
    "tiling": "exact",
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
