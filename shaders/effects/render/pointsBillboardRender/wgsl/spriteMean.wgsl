struct Uniforms {
    shapeMode: i32,
    aperture: f32,
    viewMode: i32,
}
@group(0) @binding(0) var tilesTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: Uniforms;

fn proceduralCoverage() -> f32 {
    // Unit-square integrals of the sharp coverage functions in deposit.wgsl.
    // The pixel-filtered circle conserves the area of the underlying disc.
    if (u.shapeMode == 1) { return 0.636172512; }
    if (u.shapeMode == 2) { return 0.351858377; }
    if (u.shapeMode == 3) { return 0.640320005; }
    if (u.shapeMode == 4) { return 0.405159995; }
    if (u.shapeMode == 5) { return 0.108586684; }
    if (u.shapeMode == 6) { return 0.144569251; }
    return 0.288160070;
}

@fragment
fn main(@builtin(position) coord: vec4f) -> @location(0) vec4f {
    if (u.aperture <= 0.0 || u.viewMode == 0) { return vec4f(0.0); }
    if (u.shapeMode != 0) {
        return vec4f(proceduralCoverage());
    }
    let origin = vec2i(coord.xy) * 32;
    var total = vec4f(0.0);
    for (var y = 0; y < 32; y++) {
        for (var x = 0; x < 32; x++) {
            total += textureLoad(tilesTex, origin + vec2i(x, y), 0);
        }
    }
    return total;
}
