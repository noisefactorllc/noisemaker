const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> glow: f32;
@group(0) @binding(1) var<uniform> backdrop: f32;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;
@group(0) @binding(3) var veilTex: texture_2d<f32>;

fn fetchPixel(tex: texture_2d<f32>, p: vec2f, dims: vec2f) -> vec4f {
    return textureLoad(tex, vec2i(clamp(p, vec2f(0.0), dims - vec2f(1.0))), 0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var screen: vec2f = vec2f(textureDimensions(sceneTex, 0));
    var uv: vec2f = position.xy / screen;
    var surface: vec4f = fetchPixel(sceneTex, floor(position.xy), screen);
    // Reconstruct the scattered light continuously across the reduced buffer.
    var dims: vec2f = vec2f(textureDimensions(veilTex, 0));
    var coords: vec2f = uv * dims - vec2f(0.5);
    var base: vec2f = floor(coords);
    var weight: vec2f = fract(coords);
    var a: vec4f = mix(fetchPixel(veilTex, base, dims), fetchPixel(veilTex, base + vec2f(1.0, 0.0), dims), weight.x);
    var b: vec4f = mix(fetchPixel(veilTex, base + vec2f(0.0, 1.0), dims), fetchPixel(veilTex, base + vec2f(1.0), dims), weight.x);
    var veil: vec4f = mix(a, b, weight.y);
    // Divide after spreading both light and coverage. A sparse, faint source
    // cannot illuminate a solid neighbor as strongly as an opaque emitter.
    var haze: vec3f = veil.rgb / max(0.000001, max(veil.a, surface.a));
    var source: vec3f = surface.rgb;
    var fieldUV: vec2f = uv * 2.0 - vec2f(1.0);
    var vignette: f32 = 1.0 - 0.22 * smoothstep(0.41, 1.91, dot(fieldUV, fieldUV));
    // An isolated specular glint carries farther than an evenly lit panel.
    var head: f32 = max(source.r, max(source.g, source.b));
    var ambient: f32 = max(haze.r, max(haze.g, haze.b));
    if (nmExtendedColor) { head = max(0.0, head); ambient = max(0.0, ambient); }
    var glint: f32 = head / (0.35 + head + 5.0 * ambient);
    var col: vec3f = vignette * (source * (0.9 + 0.69 * glint) + glow * haze * (0.93 + 0.58 * glint));
    if (nmExtendedColor) {
        var energy: vec3f = abs(col);
        var peak: f32 = max(energy.r, max(energy.g, energy.b));
        var white: f32 = 1.0 - exp(-0.82 * peak);
        var roll: f32 = 0.29 * smoothstep(1.3, 6.2, peak);
        var alpha: f32 = mix(mix(1.0 - exp(-1.12 * peak), white, roll), 1.0, backdrop);
        var mapped: vec3f = sign(col) * (vec3f(1.0) - exp(-1.12 * energy));
        var rgb: vec3f = mix(mapped, vec3f(white), roll) + sign(col) * nmHighlight(1.12 * energy);
        return vec4f(rgb, alpha) * surface.a;
    }
    // Keep shadow separation and reserve the white shoulder for the brightest emitters.
    var level: f32 = max(col.r, max(col.g, col.b));
    var rgb: vec3f = vec3f(1.0) - exp(-1.12 * col);
    rgb = mix(rgb, vec3f(1.0 - exp(-0.82 * level)), 0.29 * smoothstep(1.3, 6.2, level));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha) * surface.a;
}
