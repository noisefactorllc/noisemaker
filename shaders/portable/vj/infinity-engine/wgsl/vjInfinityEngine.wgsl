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

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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
    var windowUV: vec2f = p;

    // The two foci trade the camera as the lemniscate pinches in two.
    p -= vec2f(0.68 * sin(t), 0.34 * sin(2.0 * t));
    p = rot(p, 0.21 * cos(3.0 * t));
    p *= 0.82 + 0.16 * sin(2.0 * t);

    // Recycle one layer at a time. Both ends of its orbit fade to zero.
    for (var i: i32 = 0; i < 6; i++) {
        var z: f32 = (5.0 - f32(i) + fract(-7.0 * t / TAU)) / 6.0;
        var gate: f32 = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        var u: f32 = TAU * z;
        var bank: f32 = 0.79 * sin(u + t) + 0.218 * cos(2.0 * t);
        var axis: vec2f = vec2f(cos(u + 2.0 * t), sin(u + 2.0 * t));
        var lateral: f32 = dot(p, axis);
        var projection: f32 = 1.0 + 0.31 * lateral * sin(bank);
        var depth: f32 = exp(4.3 * z - 1.7) / max(projection, 0.28);
        var hit: vec2f = p * depth;
        var q: vec2f = hit + axis * dot(hit, axis) * (1.0 / cos(bank) - 1.0);
        q = rot(q, 0.89 * sin(2.0 * t - u) + 0.34 * mid * sin(2.0 * u));
        gate *= smoothstep(0.28, 0.53, projection);
        q.y *= 1.42;
        var d: f32 = length(vec2f(q.x * q.x - q.y * q.y - 0.56 - 0.22 * sin(u + 3.0 * t), 2.0 * q.x * q.y)) - 0.648 - 0.052 * cos(u + t);
        d /= max(0.64, 2.0 * length(q));
        var light: f32 = 4.0 * q.x + 3.0 * q.y + 2.0 * u - 4.0 * t;
        var glass: vec3f = enamel(d, 0.041 + 0.039 * bass, 0.52 * z + 0.083 * sin(light), light);
        var chase: f32 = ridge(cos(light - 2.0 * t));
        glass += (0.12 + 0.57 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * treble, -0.03 - 0.13 * z);
        var returnPath: f32 = d + 0.098 + 0.024 * sin(5.0 * q.x - light);
        glass += (0.2 + 1.4 * ridge(cos(12.0 * q.x - 8.0 * t + q.y * 5.0))) * neon(returnPath, 0.011, 0.26 + 0.14 * smoothstep(-0.19, 0.19, q.y));
        glass += pigment(0.22 + 0.12 * sin(q.x)) * 0.65 * bell(d * 13.0);
        var bearing: vec2f = vec2f(abs(q.x) - 0.721, q.y);
        var teeth: f32 = 0.5 + 0.5 * cos(31.0 * atan2(bearing.y, bearing.x + 0.00001) + 5.0 * t);
        var stanchion: f32 = max(abs(d - 0.167) - 0.057, 0.137 * (0.42 - teeth));
        var flange: f32 = abs(d + 0.182) - 0.033;
        var belt: f32 = abs(d - 0.021) - 0.052;
        var link: f32 = max(belt, 0.15 * (0.56 - teeth));
        glass *= (0.48 + 0.33 * teeth) * smoothstep(-0.02, 0.033, belt);
        glass += pigment(0.087 + 0.19 * z) * bell(194.0 * link) * (0.59 + 1.42 * chase);
        glass += (pigment(0.23) + vec3f(0.23)) * bell(73.0 * (belt - 0.047)) * (0.19 + chase) * teeth;
        glass += pigment(0.273) * bell(89.0 * stanchion) * (0.45 + 0.96 * chase);
        glass += pigment(-0.057) * bell(86.0 * flange) * (0.52 + teeth);
        var tube: f32 = clamp(d / (0.119 + 0.029 * bass), -1.0, 1.0);
        var side: f32 = sqrt(max(0.0, 1.0 - tube * tube));
        var n: vec3f = normalize(vec3f(normalize(q + vec2f(0.000001)) * tube, side));
        var lamp: vec3f = normalize(vec3f(rot(vec2f(0.38,0.86), t + bank), 0.43));
        var shine: f32 = ridge(dot(n, lamp)) * side;
        var occlusion: f32 = 1.0 - smoothstep(0.0, 0.144, abs(d + 0.13));
        glass = glass * (1.0 - 0.46 * occlusion) + (pigment(z + 0.17) + vec3f(0.33)) * (shine + 0.194 * side * side);
        var housing: f32 = 1.0 - smoothstep(0.095, 0.13, abs(d));
        col *= 1.0 - 0.94 * max(housing, 1.0 - smoothstep(0.0, 0.02, min(stanchion, flange))) * gate;
        col += gate * (1.18 - 1.04 * z) * glass;
    }

    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.35), t, 0.49, 5.0) * transmission;

    var flux: vec2f = windowUV * 4.01 + vec2f(sin(t),cos(2.0 * t));
    var filings: f32 = vaporAt(flux);
    var iron: f32 = ridge(cos(51.0 * filings + 4.0 * t + 17.0 * windowUV.y));
    col *= 0.52 + 0.69 * filings;
    col += pigment(0.32) * iron * transmission * 0.066;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
