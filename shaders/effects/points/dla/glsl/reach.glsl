#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D gridTex;
uniform float particleDepth;
uniform int cellSpacing;

out vec4 fragColor;
// Preserve the canvas aspect and the cell budget as the source gains depth.
// Pack more Z layers at production sizes to avoid stretching the branches.
ivec3 lattice() {
    ivec2 canvas = ivec2(textureSize(gridTex, 0));
    if (particleDepth > 0.0 && min(canvas.x, canvas.y) >= 4) {
        if (min(canvas.x, canvas.y) >= 256) {
            return ivec3(max(canvas / (4 * cellSpacing), ivec2(1)), 64);
        }
        return ivec3(max(canvas / (2 * cellSpacing), ivec2(1)), 16);
    }
    return ivec3(max(canvas / cellSpacing, ivec2(1)), 1);
}

void main() {
    ivec3 dims = lattice();
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    ivec2 size = dims.xy;
    // Horizontal dilation. For a volume each output byte packs the
    // occupancy of a group of adjacent Z layers at the same XY.
    if (dims.z > 1) {
        ivec2 group = pixel / size;
        if (group.x >= 2 || group.y >= dims.z / 16) { fragColor = vec4(0.0); return; }
        ivec2 p = pixel % size;
        int start = (group.x + group.y * 2) * 8;
        int columns = (dims.z == 64 ? 8 : 4);
        uint mask = 0u;
        for (int layer = start; layer < start + 8; layer++) {
            ivec2 tile = ivec2(layer % columns, layer / columns) * size;
            for (int dx = -8; dx <= 8; dx++) {
                ivec2 q = tile + ivec2((p.x + dx + 8 * size.x) % size.x, p.y);
                if (texelFetch(gridTex, q, 0).x > 0.0) {
                    mask |= 1u << uint(layer - start);
                    break;
                }
            }
        }
        fragColor = vec4(float(mask) / 255.0, 0.0, 0.0, 1.0); return;
    }

    if (any(greaterThanEqual(pixel, size))) { fragColor = vec4(0.0); return; }
    float seed = 0.0;
    for (int dx = -8; dx <= 8; dx++) {
        int x = pixel.x + dx;
        ivec2 address = ivec2((x + 8 * size.x) % size.x, pixel.y);
        vec4 node = texelFetch(gridTex, address, 0);
        if (node.x == 0.0) { continue; }
        if (node.w == 0.0) { fragColor = vec4(1.0, 0.0, 0.0, 1.0); return; }
        if (x >= 0 && x < size.x) { seed = 1.0; }
    }
    fragColor = vec4(0.0, seed, 0.0, 1.0);
}
