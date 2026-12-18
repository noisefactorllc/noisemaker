struct Uniforms {
    particleDepth: f32,
    cellSpacing: i32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var gridTex: texture_2d<f32>;

// Preserve the canvas aspect and the cell budget as the source gains depth.
// Pack more Z layers at production sizes to avoid stretching the branches.
fn lattice() -> vec3i {
    let canvas = vec2i(textureDimensions(gridTex));
    if (u.particleDepth > 0.0 && min(canvas.x, canvas.y) >= 4) {
        if (min(canvas.x, canvas.y) >= 256) {
            return vec3i(max(canvas / (4 * u.cellSpacing), vec2i(1)), 64);
        }
        return vec3i(max(canvas / (2 * u.cellSpacing), vec2i(1)), 16);
    }
    return vec3i(max(canvas / u.cellSpacing, vec2i(1)), 1);
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
    let dims = lattice();
    let pixel = vec2i(fragCoord.xy);
    let size = dims.xy;
    // Horizontal dilation. For a volume each output byte packs the
    // occupancy of a group of adjacent Z layers at the same XY.
    if (dims.z > 1) {
        let group = pixel / size;
        if (group.x >= 2 || group.y >= dims.z / 16) { return vec4f(0.0); }
        let p = pixel % size;
        let start = (group.x + group.y * 2) * 8;
        let columns = select(4, 8, dims.z == 64);
        var mask: u32 = 0u;
        for (var layer: i32 = start; layer < start + 8; layer++) {
            let tile = vec2i(layer % columns, layer / columns) * size;
            for (var dx: i32 = -8; dx <= 8; dx++) {
                let q = tile + vec2i((p.x + dx + 8 * size.x) % size.x, p.y);
                if (textureLoad(gridTex, q, 0).x > 0.0) {
                    mask |= 1u << u32(layer - start);
                    break;
                }
            }
        }
        return vec4f(f32(mask) / 255.0, 0.0, 0.0, 1.0);
    }

    if (any(pixel >= size)) { return vec4f(0.0); }
    var seed: f32 = 0.0;
    for (var dx: i32 = -8; dx <= 8; dx++) {
        let x = pixel.x + dx;
        let address = vec2i((x + 8 * size.x) % size.x, pixel.y);
        let node = textureLoad(gridTex, address, 0);
        if (node.x == 0.0) { continue; }
        if (node.w == 0.0) { return vec4f(1.0, 0.0, 0.0, 1.0); }
        if (x >= 0 && x < size.x) { seed = 1.0; }
    }
    return vec4f(0.0, seed, 0.0, 1.0);
}
