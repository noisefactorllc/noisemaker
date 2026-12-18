const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var inputSampler: sampler;
@group(0) @binding(11) var inputTex: texture_2d<f32>;

const TAU: f32 = 6.28318530718;

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    if (nmExtendedColor) { return nmP3Linear(dye * dye + vec3f(0.016, 0.008, 0.028)); }
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn densityAt(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var uv: vec2f = fract(p);
    var u: vec2f = uv * uv * (vec2f(3.0) - 2.0 * uv);
    var b: f32 = mix(seedAt(a), seedAt(a + vec2f(1.0, 0.0)), u.x);
    var c: f32 = mix(seedAt(a + vec2f(0.0, 1.0)), seedAt(a + vec2f(1.0)), u.x);
    return mix(b, c, u.y);
}

fn vaporAt(p: vec2f) -> f32 {
    var q: vec2f = p;
    var density: f32 = 0.0;
    var scale: f32 = 0.53;
    for (var j: i32 = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Mirror at the source edges before shading in straight color.
    var drift: f32 = 0.068 * sin(2.6 * p.x - 2.0 * t) + 0.024 * sin(8.3 * p.x + 3.0 * t);
    var bar: f32 = 1.74 * p.y - 4.0 * t / TAU + drift;
    var lane: f32 = floor(bar);
    var roll: f32 = bell(5.7 * cell(bar + 0.5));
    var q: vec2f = p;
    q.x += (0.23 + bass * 0.43) * sin(TAU * lane * 0.3 + 3.2 * t) * roll;
    q.y += mid * 0.12 * sin(p.x * 6.0 - t) * roll;
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = cell(bar + 0.5);
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.085 + 0.127 * treble);
    var faintUV: vec2f = vec2f(0.5) + (p - vec2f(0.25 + 0.15 * sin(2.0 * t), 0.081 * cos(3.0 * t))) * ratio * 0.5;
    var ghost: vec4f = textureSample(inputTex, inputSampler, vec2f(1.0) - abs(fract(faintUV * 0.5) * 2.0 - vec2f(1.0)));
    // An empty reflection contributes no pigment or attenuation.
    var ghostWeight: f32 = min(1.0, ghost.a / max(sampleColor.a, 0.000001));
    var reflection: vec3f = pigment(0.32 + 0.19 * sin(t)) * ghost.rgb / max(ghost.a, 0.000001);
    col = mix(col, reflection * 1.42, 0.56 * roll * ghostWeight);
    col += (0.21 + 0.36 * treble) * neon(boundary, 0.021, 0.17);

    var scan: f32 = 0.5 + 0.5 * cos(34.0 * TAU * bar);
    col += pigment(0.58) * (0.17 + 0.36 * scan) * roll * bell(11.0 * (boundary - 0.098));

    var tape: f32 = abs(boundary) - 0.137;
    var dust: f32 = densityAt(vec2f(37.0 * p.x + 3.0 * sin(t), 28.0 * p.y + cos(t)));
    var skip: f32 = smoothstep(0.31, 0.72, dust);
    var shift: f32 = bell(39.0 * tape) * skip;
    col *= 1.0 - ghostWeight * shift * 0.64;
    col += reflection * shift * (0.49 + treble) * ghostWeight;
    col += pigment(0.14) * (0.13 + 0.87 * scan) * bell(89.0 * (tape - 0.029)) * skip * ghostWeight;

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
