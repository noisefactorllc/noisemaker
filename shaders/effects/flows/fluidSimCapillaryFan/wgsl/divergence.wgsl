@group(0) @binding(0) var velocityTex: texture_2d<f32>;

// The outer faces are solid. Use backward differences on packed face
// velocities, paired with the forward pressure difference in project.
fn renderAt(coord: vec2f) -> vec4f {
    var p: vec2i = vec2i(coord);
    var faces: vec4f = textureLoad(velocityTex, p, 0);
    var west: f32 = 0.0;
    var south: f32 = 0.0;
    if (p.x > 0) { west = textureLoad(velocityTex, p - vec2i(1, 0), 0).x; }
    if (p.y > 0) { south = textureLoad(velocityTex, p - vec2i(0, 1), 0).y; }
    var divergence: f32 = (faces.x - west) + (faces.y - south);
    return vec4f(faces.z, divergence, 0.0, 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
