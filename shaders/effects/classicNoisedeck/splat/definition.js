// Generated from definition.json by scripts/migrate-portable-effects.mjs. Do not edit.
import { Effect } from '../../../src/runtime/effect.js'

export default new Effect({
    "name": "Splat",
    "namespace": "classicNoisedeck",
    "func": "splat",
    "description": "Splatter paint effect",
    "tags": [
        "noise"
    ],
    "globals": {
        "enabled": {
            "type": "boolean",
            "default": true,
            "uniform": "enabled",
            "ui": {
                "label": "splats",
                "control": "checkbox"
            }
        },
        "mode": {
            "type": "int",
            "default": 2,
            "uniform": "mode",
            "choices": {
                "color": 0,
                "displace": 1,
                "invert": 2,
                "negative": 3
            },
            "ui": {
                "label": "splat mode",
                "control": "dropdown",
                "enabledBy": {
                    "param": "enabled",
                    "eq": true
                }
            }
        },
        "scale": {
            "type": "float",
            "default": 3,
            "uniform": "scale",
            "min": 1,
            "max": 5,
            "ui": {
                "label": "splat scale",
                "control": "slider",
                "enabledBy": {
                    "param": "enabled",
                    "eq": true
                }
            }
        },
        "seed": {
            "type": "int",
            "default": 1,
            "uniform": "seed",
            "min": 1,
            "max": 100,
            "ui": {
                "label": "splat seed",
                "control": "slider",
                "enabledBy": {
                    "param": "enabled",
                    "eq": true
                }
            }
        },
        "color": {
            "type": "color",
            "default": [
                1,
                1,
                1
            ],
            "uniform": "color",
            "ui": {
                "label": "splat color",
                "control": "color",
                "enabledBy": {
                    "and": [
                        {
                            "param": "enabled",
                            "eq": true
                        },
                        {
                            "param": "mode",
                            "eq": 0
                        }
                    ]
                }
            }
        },
        "cutoff": {
            "type": "float",
            "default": 25,
            "uniform": "cutoff",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "splat cutoff",
                "control": "slider",
                "enabledBy": {
                    "param": "enabled",
                    "eq": true
                }
            }
        },
        "speed": {
            "type": "int",
            "default": 1,
            "uniform": "speed",
            "min": 0,
            "max": 5,
            "ui": {
                "label": "splat speed",
                "control": "slider",
                "enabledBy": {
                    "param": "enabled",
                    "eq": true
                }
            }
        },
        "useSpecks": {
            "type": "boolean",
            "default": true,
            "uniform": "useSpecks",
            "ui": {
                "label": "specks",
                "control": "checkbox",
                "category": "specks"
            }
        },
        "speckMode": {
            "type": "int",
            "default": 0,
            "uniform": "speckMode",
            "choices": {
                "color": 0,
                "displace": 1,
                "invert": 2,
                "negative": 3
            },
            "ui": {
                "label": "speck mode",
                "control": "dropdown",
                "category": "specks",
                "enabledBy": {
                    "param": "useSpecks",
                    "eq": true
                }
            }
        },
        "speckScale": {
            "type": "float",
            "default": 5,
            "uniform": "speckScale",
            "min": 1,
            "max": 5,
            "ui": {
                "label": "speck scale",
                "control": "slider",
                "category": "specks",
                "enabledBy": {
                    "param": "useSpecks",
                    "eq": true
                }
            }
        },
        "speckSeed": {
            "type": "int",
            "default": 1,
            "uniform": "speckSeed",
            "inheritsSeed": true,
            "min": 1,
            "max": 100,
            "ui": {
                "label": "speck seed",
                "control": "slider",
                "category": "specks",
                "enabledBy": {
                    "param": "useSpecks",
                    "eq": true
                }
            }
        },
        "speckColor": {
            "type": "color",
            "default": [
                0.8,
                0.8,
                0.8
            ],
            "uniform": "speckColor",
            "ui": {
                "label": "speck color",
                "control": "color",
                "category": "specks",
                "enabledBy": {
                    "and": [
                        {
                            "param": "useSpecks",
                            "eq": true
                        },
                        {
                            "param": "speckMode",
                            "eq": 0
                        }
                    ]
                }
            }
        },
        "speckCutoff": {
            "type": "float",
            "default": 70,
            "uniform": "speckCutoff",
            "min": 0,
            "max": 100,
            "ui": {
                "label": "speck cutoff",
                "control": "slider",
                "category": "specks",
                "enabledBy": {
                    "param": "useSpecks",
                    "eq": true
                }
            }
        },
        "speckSpeed": {
            "type": "int",
            "default": 1,
            "uniform": "speckSpeed",
            "min": 0,
            "max": 5,
            "ui": {
                "label": "speck speed",
                "control": "slider",
                "category": "specks",
                "enabledBy": {
                    "param": "useSpecks",
                    "eq": true
                }
            }
        }
    },
    "passes": [
        {
            "name": "render",
            "program": "splat",
            "inputs": {
                "inputTex": "inputTex"
            },
            "uniforms": {
                "splatColor": "color"
            },
            "outputs": {
                "fragColor": "outputTex"
            }
        }
    ],
    "tiling": "none",
    "tilingReason": "displaces input sampling by resolution-proportional UV offsets",
    "loopLevel": "exact"
})
