struct Uniforms {
    particleDepth: f32,
    rotation: vec3<f32>,      // radians (the host converts the parameter's degrees), about the content's centre, X then Y then Z
    translation: vec3<f32>,   // world units
    viewMatrix: mat4x4<f32>,  // the program camera's view
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;

// Rotate about X, then Y, then Z (R = Rz * Ry * Rx), angles in radians.
fn rotateXYZ(q: vec3f, a: vec3f) -> vec3f {
    var p = vec3f(q.x, q.y * cos(a.x) - q.z * sin(a.x), q.y * sin(a.x) + q.z * cos(a.x));
    p = vec3f(p.x * cos(a.y) + p.z * sin(a.y), p.y, -p.x * sin(a.y) + p.z * cos(a.y));
    return vec3f(p.x * cos(a.z) - p.y * sin(a.z), p.x * sin(a.z) + p.y * cos(a.z), p.z);
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
    let coord = vec2i(fragCoord.xy);
    let dims = vec2i(textureDimensions(xyzTex, 0));
    let pos = textureLoad(xyzTex, coord, 0);
    var p = pos.xyz;
    if (u.particleDepth > 0.0) {
        p = (p - vec3f(0.5, 0.5, 0.0)) * 80.0;
    } else if (VIEW_MODE == 1 && abs(p.z) < 1.0 && p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0) {
        p = vec3f(p.xy - 0.5, 0.0);
    }
    // The deposit's own transform: content to world, then into the view. The
    // camera looks down its view -Z, so ascending view z is back to front.
    let world = rotateXYZ(p / 40.0, u.rotation) + u.translation;
    let depth = (u.viewMatrix * vec4f(world, 1.0)).z;
    let key = select(3.402823466e38, depth, pos.w >= 0.5 && abs(depth) <= 3.402823466e38);
    return vec4f(key, f32(coord.y * dims.x + coord.x), 0.0, 1.0);
}
