#!/bin/bash
#
# Update the shader bundles in the documentation static directory.
# This script should be run whenever the shader bundles are updated.
#

set -eo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATIC_DIR="$REPO_ROOT/docs/_static"

echo "Updating Noisemaker Shader bundles in docs..."

# Copy core shader bundle
CORE_SRC="$REPO_ROOT/dist/shaders/noisemaker-shaders-core.min.js"
CORE_DEST="$STATIC_DIR/noisemaker-shaders-core.min.js"

if [ ! -s "$CORE_SRC" ]; then
    echo "Error: Core bundle not found at $CORE_SRC"
    echo "Run 'npm run bundle:shaders' first to generate the bundles."
    exit 1
fi

# Copy effect bundles
EFFECTS_SRC="$REPO_ROOT/dist/effects"
EFFECTS_DEST="$STATIC_DIR/effects"

if [ ! -s "$EFFECTS_SRC/manifest.json" ]; then
    echo "Error: Bundled effect manifest not found at $EFFECTS_SRC/manifest.json"
    echo "Run 'npm run bundle:effects' first to generate the bundles."
    exit 1
fi

# Stage both copies on the destination filesystem before replacing either.
stage=$(mktemp -d "$STATIC_DIR/.shader-bundle.XXXXXXXX")
cleanup() {
    if [ -e "$stage/previous" ]; then
        echo "Previous effects retained in $stage/previous" >&2
    else
        rm -rf "$stage"
    fi
}
trap cleanup EXIT
cp "$CORE_SRC" "$stage/core"
cp -R "$EFFECTS_SRC" "$stage/effects"
test -s "$stage/core"
test -s "$stage/effects/manifest.json"
if [ -e "$EFFECTS_DEST" ]; then
    mv "$EFFECTS_DEST" "$stage/previous"
fi
if ! mv "$stage/effects" "$EFFECTS_DEST" || ! mv "$stage/core" "$CORE_DEST"; then
    if [ ! -e "$stage/effects" ]; then
        mv "$EFFECTS_DEST" "$stage/effects"
    fi
    if [ -e "$stage/previous" ]; then
        mv "$stage/previous" "$EFFECTS_DEST"
    fi
    exit 1
fi
rm -rf "$stage/previous"
echo "✓ Copied core and effect bundles"

# Show sizes
CORE_SIZE=$(du -h "$CORE_DEST" | cut -f1)
EFFECTS_SIZE=$(du -sh "$EFFECTS_DEST" | cut -f1)
echo ""
echo "Bundle sizes:"
echo "  Core:    $CORE_SIZE"
echo "  Effects: $EFFECTS_SIZE"

echo ""
echo "Shader bundles updated successfully!"
echo "You can now rebuild the documentation with 'cd docs && make dirhtml'"
