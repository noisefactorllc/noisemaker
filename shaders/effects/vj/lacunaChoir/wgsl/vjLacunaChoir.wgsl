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

    // Travel around the shared throat as the lobes open and close.
    p -= vec2f(0.41 * sin(2.0 * t), 0.26 * cos(t));
    var throat: f32 = length(p);
    var ray: f32 = angleOf(p) + 0.31 * sin(t + 2.0 * throat);
    col += pigment(0.42) * bell(4.2 * throat) * (0.24 + 1.36 * ridge(cos(16.0 * ray - 3.0 * t)));

    // Recycle one layer at a time. Both ends of its orbit fade to zero.
    for (var i: i32 = 0; i < 7; i++) {
        var z: f32 = (6.0 - f32(i) + fract(-8.0 * t / TAU)) / 7.0;
        var gate: f32 = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        var u: f32 = TAU * z;
        var bank: f32 = 0.79 * sin(u + t) + 0.218 * cos(2.0 * t);
        var axis: vec2f = vec2f(cos(u + 2.0 * t), sin(u + 2.0 * t));
        var lateral: f32 = dot(p, axis);
        var projection: f32 = 1.0 + 0.31 * lateral * sin(bank);
        var depth: f32 = exp(4.3 * z - 1.7) / max(projection, 0.28);
        var hit: vec2f = p * depth;
        var q: vec2f = hit + axis * dot(hit, axis) * (1.0 / cos(bank) - 1.0);
        q = rot(q, 0.68 * sin(u + t) - t + 0.18 * sin(3.0 * t));
        gate *= smoothstep(0.28, 0.53, projection);
        var separation: f32 = 0.58 + mid * 0.19 + 0.24 * cos(u - 2.0 * t);
        q.x = abs(q.x) - separation;
        var d: f32 = length(q * vec2f(1.25, 0.84)) - 0.71;
        d += 0.09 * cos(5.0 * angleOf(q) + t + u);
        var light: f32 = 6.0 * angleOf(q) + 3.0 * u + t;
        var glass: vec3f = enamel(d, 0.049 + 0.027 * bass, 0.53 * z + 0.095 * sin(light), light);
        var chase: f32 = ridge(cos(light - 2.0 * t));
        glass += (0.12 + 0.57 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * treble, 0.52 - 0.24 * z);
        var veins: f32 = 0.034 * cos(14.0 * angleOf(q) + 5.0 * t - 2.0 * u);
        glass += 0.52 * neon(d - 0.129 + veins, 0.009, 0.16);
        glass += pigment(0.03) * (0.18 + 0.28 * pulse(26.0 * angleOf(q) + u)) * bell(8.0 * d);
        glass += 0.82 * neon(length(vec2f(q.x + separation, q.y)) - 0.043, 0.011, 0.38);
        var scallop: f32 = 0.5 + 0.5 * cos(42.0 * angleOf(q) + 4.0 * t);
        var bulb: f32 = length(vec2f(d - 0.163, 0.11 * sin(light))) - 0.044;
        var gasket: f32 = abs(d + 0.148) - 0.036 - 0.043 * scallop;
        var inlay: f32 = abs(d - 0.022) - 0.054;
        var flute: f32 = max(inlay + 0.011, 0.041 * (0.31 - scallop));
        glass *= 0.61 * (0.06 + 0.94 * smoothstep(-0.029, 0.021, inlay));
        glass += (pigment(0.21) + vec3f(0.13)) * bell(162.0 * flute) * (0.11 + chase + 0.19 * treble);
        glass += pigment(0.068 + 0.38 * z) * bell(146.0 * inlay) * (0.38 + 0.37 * scallop);
        glass += pigment(-0.1) * bell(106.0 * gasket) * (0.46 + 0.47 * scallop);
        glass += (pigment(0.062) + vec3f(0.21)) * bell(93.0 * bulb) * (0.69 + chase);
        var tube: f32 = clamp(d / (0.119 + 0.029 * bass), -1.0, 1.0);
        var side: f32 = sqrt(max(0.0, 1.0 - tube * tube));
        var n: vec3f = normalize(vec3f(normalize(q + vec2f(0.000001)) * tube, side));
        var lamp: vec3f = normalize(vec3f(rot(vec2f(0.38,0.86), t + bank), 0.43));
        var shine: f32 = ridge(dot(n, lamp)) * side;
        var occlusion: f32 = 1.0 - smoothstep(0.0, 0.144, abs(d + 0.13));
        glass = glass * (1.0 - 0.46 * occlusion) + (pigment(z + 0.17) + vec3f(0.33)) * (shine + 0.194 * side * side);
        var housing: f32 = 1.0 - smoothstep(0.085, 0.15, abs(d));
        col *= 1.0 - 0.94 * max(housing, 1.0 - smoothstep(0.0, 0.017, min(bulb, gasket))) * gate;
        col += gate * (1.41 - 1.17 * z) * glass;
    }

    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.0), t, 0.417, 8.0) * transmission;

    var breath: f32 = vaporAt(windowUV * 3.1 + vec2f(cos(t),sin(2.0 * t)));
    col *= 0.39 + 0.74 * breath;
    col += pigment(-0.08) * 0.26 * breath * bell(6.1 * (throat - 0.21));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
