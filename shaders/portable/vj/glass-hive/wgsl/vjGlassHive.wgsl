@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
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
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Recessed wall panels, grilles, and travelling lights at successive depths.
fn gallery(uv: vec2f, t: f32, tint: f32, corners: f32) -> vec3f {
    var ray: vec2f = rot(uv, 0.19 * sin(t));
    var a: f32 = atan2(ray.y, ray.x + 0.000001);
    var sector: f32 = TAU / corners;
    var local: f32 = fract(a / sector + 0.5) - 0.5;
    var span: f32 = max(0.045, length(ray) * cos(sector * local));
    var travel: f32 = 2.6 / span + 0.77 * sin(t);
    var panel: vec2f = vec2f((local + floor(a / sector + 0.5)) * 5.0, travel);
    var id: vec2f = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    var depth: f32 = seedAt(floor(id + vec2f(0.1)));
    var seam: vec2f = abs(fract(panel) - vec2f(0.5));
    var gap: f32 = max(seam.x, seam.y);
    var light: f32 = ridge(cos(2.0 * travel - 5.0 * t));
    var gate: f32 = smoothstep(0.24, 0.84, span);
    var groove: f32 = bell(71.0 * (gap - 0.435));
    var slit: f32 = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    var plate: vec3f = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3f(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;

    // A field of hexagonal baffles turns behind the growing cells.
    var farCell: vec2f = fold(rot(p, -0.33 * sin(2.0 * t)), 6.0);
    var depth: f32 = log(0.12 + farCell.x);
    var tier: f32 = cell(2.2 * depth + 4.0 * t / TAU);
    var edge: f32 = abs(farCell.y) / (farCell.x + 0.01);
    col += pigment(0.51) * (0.06 + 0.78 * bell(12.0 * tier)) * (0.12 + ridge(cos(11.0 * edge))) * smoothstep(0.38, 1.06, farCell.x);

    var q: vec2f = rot(p * (1.12 + 0.39 * cos(2.0 * t)), t + 0.29 * sin(2.0 * t));
    var qBase: vec2f = q;
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 7; i++) {
        var k: f32 = f32(i);
        q = (1.7 + 0.18 * sin(2.0 * t - k)) * fold(q, 6.0) - vec2f(1.0 + 0.13 * bass, 0.26);
        q = rot(q, 0.3 + 0.16 * mid + 0.42 * sin(2.0 * t - 0.5 * k));
        var v: vec2f = abs(q);
        var d: f32 = max(v.y, dot(v, vec2f(0.8660254, 0.5))) - 0.41;
        var s: f32 = angleOf(q);
        var tint: f32 = 0.13 * k + 0.122 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.026 + 0.021 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.16 + 0.63 * spark);
        col += weight * pigment(tint) * (1.0 - smoothstep(-0.025, 0.0, d)) * (0.09 + 0.22 * pulse(4.0 * q.x - t));
        var bezel: f32 = bell(47.0 * (d + 0.061));
        var cut: f32 = ridge(cos(6.0 * s + t + 0.4 * k));
        col += weight * pigment(tint - 0.13) * bezel * (0.13 + cut);
        weight *= 0.74 * (0.38 + 0.62 * smoothstep(0.031, 0.131, abs(d)));
    }
    var portal: f32 = fold(qBase, 6.0).x - 0.204 - 0.071 * sin(3.0 * t) - 0.047 * bass;
    col *= smoothstep(0.0, 0.046, portal);
    col += enamel(portal, 0.033, 0.31, t + angleOf(qBase) * 6.0);

    col *= 0.76;
    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.35), t, 0.052, 6.0) * transmission;
    col *= 0.66;

    var gem: vec2f = rot(qBase, -3.0 * t) / max(0.02, fold(qBase, 6.0).x - portal);
    var face: vec2f = fold(gem, 6.0);
    var sector: f32 = angleOf(gem);
    var facet: f32 = cos(sector * 6.0 + 3.2 * face.x);
    var crown: f32 = face.x + 0.51 * face.y;
    var split: f32 = step(0.38, crown);
    var shine: f32 = ridge(cos(3.0 * sector - t + 0.71 * split));
    var jewel: vec3f = pigment(0.37 + 0.13 * facet + 0.27 * split) * (0.19 + 1.62 * shine);
    jewel += (vec3f(0.32) + pigment(0.16)) * (bell(61.0 * face.y) + 2.1 * bell(48.0 * (crown - 0.38))) * (0.108 + shine);
    col = mix(jewel, col, smoothstep(0.56, 0.63, face.x));
    col += pigment(0.32) * bell(22.0 * (face.x - 0.61));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
