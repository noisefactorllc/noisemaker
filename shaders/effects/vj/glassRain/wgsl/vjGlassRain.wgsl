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

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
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
    var pane: f32 = 4.3 * p.x + 0.15 * sin(2.0 * t + 2.3 * p.y);
    var id: f32 = floor(pane);
    var surge: f32 = 3.0 * t + 4.13 * id + 1.26 * sin(t - 1.79 * id);
    var stride: f32 = 1.73 + 1.26 * pulse(8.16 * id);
    var flow: f32 = (2.0 + floor(4.0 * pulse(id * 7.17))) * (t + 0.37 * sin(2.0 * t + 2.9 * id)) / TAU;
    var run: f32 = p.y * stride + flow + 0.22 * sin(surge) + 0.079 * sin(2.0 * surge);
    var release: f32 = pulse(surge + 1.71 * sin(3.7 * id));
    var size: f32 = pulse(id * 7.45 + 1.38 * sin(2.0 * t));
    var bead: vec2f = vec2f(fract(pane) - 0.5, cell(run));
    var r0: f32 = 0.123 + 0.153 * size * size + 0.032 * release + 0.069 * 0.18f;
    var stretch: f32 = 0.87 + 0.327 * release + 0.181 * 0.24f;
    var taper: f32 = 1.0 + 0.333 * smoothstep(0.0, r0, bead.y);
    var lens: vec2f = vec2f(bead.x * stretch * taper, bead.y / stretch);
    var trailY: f32 = 0.175 + 0.19 * release;
    var bend: f32 = 0.041 * cos(surge);
    var trail: vec2f = (bead - vec2f(bend, trailY)) * (2.78 + 1.08 * release);
    var spray: vec2f = (bead - vec2f(0.281 + 0.056 * size, 0.241 * cos(id + t))) * 4.27;
    var drop: f32 = length(lens);
    var neck: f32 = clamp(0.5 + 6.0 * (drop - length(trail)), 0.0, 1.0);
    drop = mix(drop, length(trail), neck) - 0.082 * neck * (1.0 - neck);
    lens = mix(lens, trail, neck);
    if (length(spray) < drop) { lens = spray; drop = length(spray); }
    // Follow each bead across the vertical cell edge and let the film dry before the next one.
    var age: f32 = fract(run + 0.08) - 0.08;
    var track: f32 = bead.x - bend * smoothstep(0.0, 0.14, age);
    var wet: f32 = bell(track / (0.042 + 0.052 * size)) * smoothstep(0.09, trailY, age);
    wet *= (1.0 - smoothstep(0.38 + 0.23 * release, 0.91, age)) * (1.0 - smoothstep(0.24, 0.42, abs(track)));
    var q: vec2f = p - lens * (0.51 + 0.29 * 0.24f) * (1.0 - smoothstep(r0 - 0.065, r0, drop));
    q -= vec2f(1.81 * track, 0.093 * sin(9.1 * age - surge)) * wet;
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = drop - r0;
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * 0.16f);
    var spot: f32 = length(lens + r0 * vec2f(0.41 + 0.13 * sin(t), -0.53));
    col += neon(boundary, 0.016, 0.031 + 0.34 * size) * (0.14 + 0.29 * 0.16f);
    col += vec3f(1.73 * bell(spot / 0.042)) * (1.0 - smoothstep(-0.03, 0.0, boundary));

    var caustic: f32 = length(lens - r0 * vec2f(0.34, -0.46));
    col += pigment(0.53) * (1.16 * bell(27.0 * caustic) + (0.27 + 0.32 * release) * wet);

    var n: vec2f = lens / r0;
    var z: f32 = sqrt(max(0.0, 1.0 - dot(n,n)));
    var highlight: f32 = bell(24.0 * (n.y + 0.61 * z + 0.14 * n.x));
    var edge: f32 = abs(drop / r0 - 0.87);
    var shade: f32 = smoothstep(0.23, 0.96, n.y + 0.17) * smoothstep(0.01, 0.34, z);
    col *= 1.0 - 0.61 * shade - 0.27 * bell(22.0 * edge);
    col += (pigment(0.11 + size * 0.26) + vec3f(0.26)) * highlight * z * (0.33 + 1.79 * luma);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
