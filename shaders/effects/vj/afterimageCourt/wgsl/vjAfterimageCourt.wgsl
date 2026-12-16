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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // A staggered stair runs along the walls. Paired ghost edges trail each landing.
    var advance: f32 = (14.0 * t + 1.54 * sin(3.0 * t)) / TAU;
    var pivot: vec2f = vec2f(0.21 * sin(2.0 * t), 0.152 * cos(2.0 * t));
    var eye: vec2f = p - pivot;
    var lamp: f32 = bell(6.1 * eye.x) * bell(8.7 * eye.y);
    col = pigment(0.345) * (0.062 + 0.51 * lamp);
    col += (pigment(0.194) + vec3f(0.13)) * bell(31.0 * eye.x) * bell(6.2 * eye.y);
    // Project a staggered bank of inset galleries down the sides of the shaft.
    var shaft: vec2f = rot(eye, 0.44 * sin(2.0 * t));
    var distanceToSide: f32 = max(0.051, max(abs(shaft.x), 1.55 * abs(shaft.y)));
    var along: f32 = mix(shaft.x, shaft.y, step(1.55 * abs(shaft.y), abs(shaft.x))) / distanceToSide;
    var stories: vec2f = vec2f(along * 12.6, -log(distanceToSide) * 5.93 + advance);
    stories.x += 0.5 * (floor(stories.y) - 2.0 * floor(0.5 * stories.y));
    var panels: vec2f = abs(fract(stories) - vec2f(0.5));
    var lampId: f32 = seedAt(floor(stories) + vec2f(0.0, 0.0 - 14.0 * floor(floor(stories.y) / 14.0)));
    var wall: f32 = max(panels.x, panels.y * 0.92);
    var gleam: f32 = bell(6.0 * (along - 0.59 * sin(2.0 * t)));
    col += pigment(0.362) * (0.024 + 0.23 * bell(22.0 * (wall - 0.424))) * (0.4 + gleam);
    col += pigment(-0.031) * smoothstep(0.59, 0.99, lampId) * (1.0 - smoothstep(0.17, 0.37, wall)) * (0.52 + mid + gleam);
    for (var i: i32 = 0; i < 7; i++) {
        var z: f32 = (6.0 - f32(i) + fract(-advance)) / 7.0;
        var gate: f32 = smoothstep(0.0, 0.133, z) * (1.0 - smoothstep(0.792, 1.0, z));
        var hinge: f32 = cos(0.5 * TAU * (7.0 * z + advance));
        var turn: f32 = 0.44 * sin(2.0 * t + 4.0 * z) + (0.63 + 0.6 * mid) * z;
        var stair: vec2f = vec2f(0.33 * sin(3.0 * t - 8.0 * z), 0.19 * cos(2.0 * t + 7.0 * z));
        var view: vec2f = rot(eye,turn);
        var tilt: vec2f = vec2f(0.36 * sin(1.03 + t + z * 5.4),0.17 * cos(2.0 * t - z * 4.8));
        var denom: f32 = max(0.48,1.0 + dot(tilt,view));
        var q: vec2f = view * exp(4.52 * z - 1.51) / denom - stair;
        var rear: vec2f = q + (view + tilt) * 0.246 / denom;
        var rise: f32 = 0.5 + 0.5 * sin(3.0 * t - 12.0 * z);
        var size: vec2f = vec2f(1.02 + 0.118 * hinge, 0.618 + 0.095 * rise + 0.096 * bass);
        var d: f32 = box(q, size) - 0.021;
        var lit: f32 = 3.4 * q.x + 3.0 * q.y - 3.0 * t;
        var tint: f32 = 0.254 + 0.19 * hinge;
        var chase: f32 = ridge(cos(lit));
        var band: f32 = 1.0 - smoothstep(0.044, 0.066, abs(d));
        var frame: vec3f = pigment(tint) * band * (0.31 + 0.52 * chase);
        frame += enamel(d + 0.046, 0.014, tint, lit);
        var endD: f32 = box(rear,size) - 0.021;
        var bound: f32 = max(min(d,endD) - 0.058,-max(d,endD) - 0.058);
        var depth: f32 = clamp((abs(d) - 0.058) / max(abs(endD - d),0.00001),0.0,1.0);
        var hit: vec2f = mix(q,rear,depth);
        var alongRail: f32 = mix(hit.x,hit.y,step(abs(hit.y) - size.y,abs(hit.x) - size.x));
        var flutes: f32 = bell(14.6 * cell(5.2 * alongRail));
        var lampRail: f32 = bell(24.0 * (depth - 0.73));
        var inside: f32 = 1.0 - smoothstep(-0.004,0.006,bound);
        var reveal: vec3f = pigment(tint + 0.185) * (0.087 + 0.29 * flutes + 0.43 * chase) * (1.0 - depth * 0.73);
        reveal += pigment(tint - 0.13) * lampRail * (0.89 + 1.61 * chase);
        frame += reveal * inside * (1.0 - band);
        var trail: f32 = endD - 0.071;
        frame += neon(trail, 0.009, tint + 0.24) * (0.23 + 0.47 * chase);
        frame += neon(d - 0.04, 0.006, 0.181) * (0.34 + chase);
        var joint: vec2f = rot(abs(q) - size, 0.48 * hinge * sin(3.0 * t + 6.0 * z));
        var clasp: f32 = box(joint, vec2f(0.098, 0.068)) - 0.018;
        frame *= smoothstep(-0.022, 0.0, clasp);
        frame += enamel(clasp, 0.023, 0.54, lit) * 0.71;
        frame += neon(box(joint, vec2f(0.044, 0.012)), 0.007, 0.163) * (0.52 + 0.75 * treble);
        var tread: f32 = box(vec2f(cell(q.x * 6.0) / 6.0, abs(q.y) - size.y - 0.124), vec2f(0.036, 0.014 + 0.044 * rise));
        frame += neon(tread, 0.008, 0.141) * (1.0 - smoothstep(0.74, 0.91, abs(q.x))) * (0.35 + treble);
        var sleeve: vec2f = abs(q) - size;
        var ledge: f32 = max(abs(sleeve.x - 0.112) - 0.044, abs(q.y) - 0.46);
        var louver: f32 = cos(49.0 * q.y - 3.0 * t * hinge);
        var cut: f32 = max(ledge, 0.049 * louver);
        frame += pigment(tint) * (0.14 + 0.57 * chase) * (1.0 - smoothstep(-0.003, 0.008, cut));
        frame += neon(cut, 0.005, tint - 0.137) * (0.17 + 0.32 * chase);
        var etching: f32 = ridge(cos(62.0 * q.y + 61.0 * q.x));
        frame += pigment(0.237) * etching * 0.35 * band;
        var mask: f32 = max(inside,1.0 - smoothstep(0.063, 0.122, min(abs(d), clasp)));
        col *= 1.0 - gate * mask * 0.975;
        col += gate * (1.19 - z) * frame;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            var layerNo: f32 = floor(fract((7.0 * z + advance + 0.25) / 14.0) * 14.0);
            var dustGrid: vec2f = q * 5.6 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
            var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
            var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
            var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
            var radiusDust: f32 = 0.038 * (0.43 + 0.86 * flicker.z);
            var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            var profile: f32 = (max(abs(speck.x), abs(speck.y))) / (radiusDust + blur);
            var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            var twinkle: f32 = smoothstep(0.62, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(0.165) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
