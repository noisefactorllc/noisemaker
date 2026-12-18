@group(0) @binding(0) var velocityTex: texture_2d<f32>;
@group(0) @binding(1) var pressureTex: texture_2d<f32>;

fn renderAt(coord: vec2f) -> vec4f {
    var p: vec2i = vec2i(coord);
    var hi: vec2i = vec2i(textureDimensions(pressureTex, 0)) - vec2i(1);
    var here: f32 = textureLoad(pressureTex, p, 0).x;
    var right: f32 = textureLoad(pressureTex, min(p + vec2i(1, 0), hi), 0).x;
    var above: f32 = textureLoad(pressureTex, min(p + vec2i(0, 1), hi), 0).x;
    var v: vec2f = textureLoad(velocityTex, p, 0).xy - vec2f(right - here, above - here);
    return vec4f(v, here, 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
