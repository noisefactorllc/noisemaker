#!/usr/bin/env python3
"""Generate a single top-level shader manifest for all effects.

Retired: it fails on start, before it reads or writes anything, and names the
replacement, `npm run manifest` (shaders/scripts/generate-shader-manifest.mjs),
which reads each effect's metadata from either form of its definition.
"""

import json
import re
import sys
from pathlib import Path

RETIRED = "\n".join([
    "generate_shader_manifest.py is retired: it reads definition.js text, and a generated definition.js is not the legacy form.",
    "Generate the manifest with",
    "  npm run manifest",
])

# Resolve paths relative to this script's location
SCRIPT_DIR = Path(__file__).parent.resolve()
PROJECT_ROOT = SCRIPT_DIR.parent.parent  # shaders/scripts -> shaders -> project root
EFFECTS_ROOT = PROJECT_ROOT / "shaders" / "effects"
OUTPUT_FILE = EFFECTS_ROOT / "manifest.json"

# Regex to extract description from definition.js
# Matches both object literal (description: "...") and class field (description = "...") syntax
# Handles escaped quotes within the string (e.g., "2D \"Boids\" flocking")
DESCRIPTION_RE = re.compile(r'description[:\s=]+"((?:[^"\\]|\\.)*)"|description[:\s=]+\'((?:[^\'\\]|\\.)*)\'')

# Regex to extract externalTexture from definition.js
# Matches both object literal (externalTexture: "...") and class field (externalTexture = "...") syntax
EXTERNAL_TEXTURE_RE = re.compile(r'externalTexture[:\s=]+"((?:[^"\\]|\\.)*)"|externalTexture[:\s=]+\'((?:[^\'\\]|\\.)*)\'')

# Regex to extract externalMesh from definition.js
# Matches both object literal (externalMesh: "...") and class field (externalMesh = "...") syntax
EXTERNAL_MESH_RE = re.compile(r'externalMesh[:\s=]+"((?:[^"\\]|\\.)*)"|externalMesh[:\s=]+\'((?:[^\'\\]|\\.)*)\'')

# Regex to extract tags array from definition.js
# Matches: tags: ["tag1", "tag2"] or tags = ["tag1", "tag2"]
TAGS_RE = re.compile(r'\btags\s*[:=]\s*\[([^\]]*)\]')

# Regex to detect tex global with type: "surface"
# Matches: tex: { ... type: "surface" ... } or tex = { ... type: "surface" ... }
TEX_SURFACE_RE = re.compile(r'\btex\s*[:=]\s*\{[^}]*type\s*[:=]\s*["\']surface["\']', re.DOTALL)

# Regex to detect explicit starter: true/false
STARTER_TRUE_RE = re.compile(r'\bstarter\s*[:=]\s*true\b')
STARTER_FALSE_RE = re.compile(r'\bstarter\s*[:=]\s*false\b')

# Known pipeline inputs that indicate a non-starter effect
PIPELINE_INPUTS = {
    'inputTex', 'inputColor', 'inputTex3d', 'inputGeo',
    'inputXyz', 'inputVel', 'inputRgba', 'src',  # Pipeline & agent state inputs
    'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7',
}

# Agent state surfaces - reading these without defining them means NOT a starter
AGENT_STATE_SURFACES = {
    'global_xyz0', 'global_vel0', 'global_rgba0',
}


def extract_description(effect_dir):
    """Extract description from definition.js."""
    definition_file = effect_dir / "definition.js"
    if not definition_file.exists():
        return None
    try:
        content = definition_file.read_text(encoding="utf-8")
        match = DESCRIPTION_RE.search(content)
        if match:
            # group(1) is double-quoted, group(2) is single-quoted
            raw = match.group(1) if match.group(1) is not None else match.group(2)
            # Unescape escaped quotes
            return raw.replace('\\"', '"').replace("\\'", "'") if raw else None
    except Exception:
        pass
    return None


def extract_external_texture(effect_dir):
    """Extract externalTexture from definition.js."""
    definition_file = effect_dir / "definition.js"
    if not definition_file.exists():
        return None
    try:
        content = definition_file.read_text(encoding="utf-8")
        match = EXTERNAL_TEXTURE_RE.search(content)
        if match:
            # group(1) is double-quoted, group(2) is single-quoted
            raw = match.group(1) if match.group(1) is not None else match.group(2)
            return raw.replace('\\"', '"').replace("\\'", "'") if raw else None
    except Exception:
        pass
    return None


def extract_external_mesh(effect_dir):
    """Extract externalMesh from definition.js."""
    definition_file = effect_dir / "definition.js"
    if not definition_file.exists():
        return None
    try:
        content = definition_file.read_text(encoding="utf-8")
        match = EXTERNAL_MESH_RE.search(content)
        if match:
            # group(1) is double-quoted, group(2) is single-quoted
            raw = match.group(1) if match.group(1) is not None else match.group(2)
            return raw.replace('\\"', '"').replace("\\'", "'") if raw else None
    except Exception:
        pass
    return None


def has_tex_surface(effect_dir):
    """Check if effect has globals.tex.type === 'surface'."""
    definition_file = effect_dir / "definition.js"
    if not definition_file.exists():
        return False
    try:
        content = definition_file.read_text(encoding="utf-8")
        return bool(TEX_SURFACE_RE.search(content))
    except Exception:
        pass
    return False


def extract_tags(effect_dir):
    """Extract tags array from definition.js."""
    definition_file = effect_dir / "definition.js"
    if not definition_file.exists():
        return None
    try:
        content = definition_file.read_text(encoding="utf-8")
        match = TAGS_RE.search(content)
        if match:
            # Parse the array contents - extract quoted strings
            array_content = match.group(1)
            tags = re.findall(r'["\']([^"\']+)["\']', array_content)
            return tags if tags else None
    except Exception:
        pass
    return None


def is_starter_effect(effect_dir):
    """
    Determine if an effect is a starter effect.

    A starter effect is one that doesn't require pipeline input - it generates
    its own output without needing inputTex, inputTex3d, or output surfaces.

    Returns True if starter, False if filter/non-starter, None if can't determine.
    """
    definition_file = effect_dir / "definition.js"
    if not definition_file.exists():
        return None

    try:
        content = definition_file.read_text(encoding="utf-8")

        # Check for explicit starter property first
        if STARTER_TRUE_RE.search(content):
            return True
        if STARTER_FALSE_RE.search(content):
            return False

        # Fall through to autodetection

        # Look for passes array
        # This is a simplified parse - look for inputs in passes
        # Support both object literal (passes: [) and class field (passes = [) syntax
        passes_match = re.search(r'passes\s*[=:]\s*\[', content)
        if not passes_match:
            # No passes = starter effect (or not properly defined)
            return True

        # Check if effect defines agent state surfaces (it's a starter/creator)
        # Look for textures: { global_xyz0: ... } pattern
        textures_match = re.search(r'textures\s*[:=]\s*\{[\s\S]*?\}', content)
        defines_agent_surfaces = False
        if textures_match:
            textures_section = textures_match.group(0)
            for surface in AGENT_STATE_SURFACES:
                if surface in textures_section:
                    defines_agent_surfaces = True
                    break

        # Find the passes section and check for pipeline inputs as VALUES
        # What matters is the VALUE being bound, not the key name
        # e.g., `someTex: "inputTex"` means reading from pipeline input
        # but `inputTex: "outputTex"` does NOT mean reading from pipeline input
        inputs_sections = re.findall(r'inputs:\s*\{[\s\S]*?\}', content)
        for inputs in inputs_sections:
            for pipeline_input in PIPELINE_INPUTS:
                # Check for input values like: someKey: "inputTex" or someKey: 'inputTex'
                # The pipeline input must be a quoted string VALUE, not a key
                pattern = rf':\s*["\']{pipeline_input}["\']'
                if re.search(pattern, inputs):
                    return False

            # Check for agent state surface inputs (only if effect doesn't define them)
            if not defines_agent_surfaces:
                for surface in AGENT_STATE_SURFACES:
                    pattern = rf':\s*["\']{surface}["\']'
                    if re.search(pattern, inputs):
                        return False

        # No pipeline inputs found in any pass
        return True

    except Exception:
        return None


def scan_effect(effect_dir):
    """Scan shader files for a single effect."""
    result = {"glsl": {}, "wgsl": {}}
    
    glsl_dir = effect_dir / "glsl"
    if glsl_dir.exists():
        for f in glsl_dir.iterdir():
            if f.suffix == ".glsl":
                result["glsl"][f.stem] = "combined"
            elif f.suffix == ".vert":
                if f.stem not in result["glsl"]:
                    result["glsl"][f.stem] = {}
                if isinstance(result["glsl"][f.stem], dict):
                    result["glsl"][f.stem]["v"] = 1
            elif f.suffix == ".frag":
                if f.stem not in result["glsl"]:
                    result["glsl"][f.stem] = {}
                if isinstance(result["glsl"][f.stem], dict):
                    result["glsl"][f.stem]["f"] = 1
    
    wgsl_dir = effect_dir / "wgsl"
    if wgsl_dir.exists():
        for f in wgsl_dir.iterdir():
            if f.suffix == ".wgsl":
                result["wgsl"][f.stem] = 1
    
    # Clean up empty dicts
    if not result["glsl"]:
        del result["glsl"]
    if not result["wgsl"]:
        del result["wgsl"]
    
    # Return empty dict for effects with no shaders (e.g., texture-only effects like render3d)
    # This allows them to be registered in the manifest even without shader files
    return result

def main():
    # Retired: it fails on start, before it reads or writes anything.
    print(RETIRED, file=sys.stderr)
    sys.exit(1)

    manifest = {}
    
    for namespace in ["classicNoisedeck", "filter", "filter3d", "mixer", "points", "render", "synth", "synth3d", "tiles", "vj"]:
        ns_dir = EFFECTS_ROOT / namespace
        if not ns_dir.exists():
            continue
        
        for effect_dir in sorted(ns_dir.iterdir()):
            if not effect_dir.is_dir():
                continue
            if not (effect_dir / "definition.js").exists():
                continue
            
            effect_id = f"{namespace}/{effect_dir.name}"
            effect_manifest = scan_effect(effect_dir)
            # Extract and include description if available
            description = extract_description(effect_dir)
            if description:
                effect_manifest["description"] = description
            # Check if this is a starter effect
            starter = is_starter_effect(effect_dir)
            if starter is not None:
                effect_manifest["starter"] = starter
            # Extract and include externalTexture if available
            external_texture = extract_external_texture(effect_dir)
            if external_texture:
                effect_manifest["externalTexture"] = external_texture
            # Extract and include externalMesh if available
            external_mesh = extract_external_mesh(effect_dir)
            if external_mesh:
                effect_manifest["externalMesh"] = external_mesh
            # Check if effect has tex global with type surface
            if has_tex_surface(effect_dir):
                effect_manifest["hasTex"] = True
            # Extract and include tags if available
            tags = extract_tags(effect_dir)
            if tags:
                effect_manifest["tags"] = tags
            # Include all effects that have a definition.js, even if they have no shaders
            manifest[effect_id] = effect_manifest
    
    with open(OUTPUT_FILE, "w") as f:
        json.dump(manifest, f, separators=(',', ':'), sort_keys=True)
    
    print(f"Generated {OUTPUT_FILE} ({len(manifest)} effects)")

if __name__ == "__main__":
    main()
