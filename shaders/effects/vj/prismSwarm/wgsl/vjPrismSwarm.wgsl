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

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Mirror at the source edges before shading in straight color.
    var v: vec2f = rot(p, 0.42 * sin(2.0 * t));
    var grid: vec2f = vec2f(v.x + v.y * 0.57735, v.y * 1.1547) * (2.04 + 0.52 * cos(t));
    var pane: vec2f = fract(grid) - vec2f(0.5);
    var side: f32 = 2.0 * step(0.0, pane.x + pane.y) - 1.0;
    var wave: f32 = sin(dot(floor(grid), vec2f(1.37, 2.71)) - 3.0 * t);
    var q: vec2f = p + (0.23 + 0.42 * bass) * rot(pane, t + side * mid * 1.4);
    q += side * vec2f(0.18, 0.117) * wave;
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = min(0.5 - max(abs(pane.x), abs(pane.y)), abs(pane.x + pane.y));
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.079 + 0.16 * treble);
    col *= 0.84 + 0.21 * side + 0.14 * wave;
    col += pigment(0.12 * side) * 0.126 * ridge(cos(8.0 * pane.x - t)) * pulse(wave * 3.0);
    col += neon(boundary, 0.009 + 0.009 * treble, 0.175 * side + 0.15 * wave) * (0.172 + 0.82 * luma);

    // A second virtual facet is visible through the bevel.
    var faceUV: vec2f = sourceUV + vec2f(wave, -side) * ratio * 0.083;
    var face: vec4f = textureSample(inputTex, inputSampler, vec2f(1.0) - abs(fract(faceUV * 0.5) * 2.0 - vec2f(1.0)));
    var bevel: f32 = bell(17.0 * (boundary - 0.093));
    var vis: f32 = min(1.0, face.a / max(sampleColor.a, 0.000001));
    col = mix(col, face.rgb * (1.92 / max(face.a, 0.000001)), bevel * 0.51 * vis);

    var plane: f32 = min(0.5 - abs(pane.x), 0.5 - abs(pane.y));
    var diagonal: f32 = abs(pane.x + pane.y) * 0.707;
    var facet: f32 = min(plane, diagonal);
    var chamfer: f32 = 0.032 + 0.011 * wave;
    var rake: f32 = ridge(cos(3.3 * pane.y - 1.98 * pane.x + 4.0 * t + 2.2 * wave + side));
    var rim: f32 = bell(134.0 * (facet - chamfer));
    var catchLight: f32 = bell(47.0 * (plane - diagonal)) * bell(6.1 * (plane - 0.041));
    col *= 0.29 + 0.71 * smoothstep(0.0, chamfer, facet);
    col += (pigment(0.23 * side - 0.12 * wave) + vec3f(0.27)) * (rim + 2.5 * catchLight) * (0.064 + rake * (1.62 + treble));

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
