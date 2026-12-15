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

// Smooth lattice field. Integer corner products stay inside exact f32 range.
fn grit(p: vec2f) -> f32 {
    var base: vec2f = floor(p);
    var f: vec2f = fract(p);
    f = f * f * (vec2f(3.0) - 2.0 * f);
    var u: vec4f = vec4f(base.x) + vec4f(0.0, 1.0, 0.0, 1.0);
    var v: vec4f = vec4f(base.y) + vec4f(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    var z: vec4f = (u + vec4f(57.0)) * (v + vec4f(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

fn relief(p: vec2f) -> f32 {
    var q: vec2f = vec2f(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // A procession circles across the bay. The far arc passes behind the near arc.
    var horizon: f32 = p.y + 0.123 - 0.095 * bass + 0.024 * cos(4.0 * t);
    var h: f32 = abs(horizon);
    var water: f32 = 1.0 - smoothstep(-0.004, 0.004, horizon);
    var wave: f32 = sin(47.0 * h - 8.0 * t + 4.0 * p.x) + 0.42 * cos(119.0 * h - 7.0 * t - 11.0 * p.x);
    var x: f32 = p.x + water * wave * (0.009 + 0.052 * h) * (1.0 + treble);
    var shore: f32 = 0.044 * sin(x * 3.6 + t) + 0.017 * sin(19.0 * x) + 0.12;
    col = pigment(0.059) * (0.35 * bell((h - shore) * 4.7) + 0.023) * smoothstep(shore - 0.006, shore + 0.002, h);
    col += pigment(0.11) * (0.23 * bell(h * 15.0) + 0.15 * bell(12.0 * (h - shore)));
    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = vec2f(x,h) + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(2.3 * windPos.x - 0.32 * windPos.y, 12.7 * windPos.y + 0.21 * sin(5.7 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.32 * sin(t), 0.21 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(vec2f(x - sin(t), h - 0.41)) * 1.33);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.154), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.592), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    // The bases of the distant silhouettes disappear into the reflected mist.
    for (var bankIndex: i32 = 0; bankIndex < 3; bankIndex++) {
        var rank: f32 = f32(bankIndex);
        var bankUV: vec2f = vec2f(x, h);
        var bankX: f32 = bankUV.x + (0.101 + 0.12 * rank) * sin(t + 0.14 * rank);
        var sideWall: f32 = smoothstep(0.44, 1.71, abs(bankUV.x));
        var peakUV: f32 = relief(vec2f(bankX * 3.141 + rank, 10.81 * rank + 3.16));
        var detail: f32 = relief(vec2f(bankX * 14.1, bankUV.y * 25.16 + 7.31 * rank));
        var bankY: f32 = h + rank * 0.063 - (0.286 + sideWall * 0.391) * (peakUV + detail * 0.164) + 0.018;
        var density: f32 = (0.66 + 0.31 * lightReach) / (1.16 + rank * rank * 1.63);
        var cliff: vec3f = coldSky * (0.076 + 0.141 * detail + density) + sunlit * (0.33 + detail) * density;
        cliff += sunlit * (0.24 + 0.79 * detail) * bell(71.0 * bankY);
        var houseUV: f32 = bankX * (16.4 - 2.47 * rank);
        var slope: f32 = bankY + 0.039 * sin(floor(houseUV) * 15.06);
        var rooftop: f32 = max(abs(fract(houseUV) - 0.5) - 0.34, slope - 0.047 + 0.053 * abs(fract(houseUV) - 0.5));
        var chimney: f32 = max(abs(fract(houseUV) - 0.69) - 0.076, slope - 0.068);
        var loft: f32 = min(rooftop, chimney);
        var windowUV: f32 = min(abs(cell(houseUV * 2.1)), abs(cell(h * 34.0)));
        var lights: f32 = smoothstep(0.16, 0.38, windowUV) * pulse(floor(houseUV) * 2.71 + rank + 2.0 * t);
        cliff += sunlit * (1.37 + 0.5 * treble) * lights * bell(22.8 * bankY);
        bankY = min(bankY, loft);
        col = mix(col, cliff, 1.0 - smoothstep(-0.011, 0.004, bankY));
    }
    var lighthouse: f32 = max(abs(cell(4.9 * x + 0.13 * sin(t))) - 0.016, h - 0.143 - 0.043 * sin(11.3 * x + t));
    col += pigment(0.42) * bell(68.0 * lighthouse) * 0.37;
    var rippleField: f32 = relief(vec2f(8.47 * x + 0.87 * sin(t), h * 34.07 + 0.76 * cos(3.0 * t)));
    var sparkle: f32 = bell(23.46 * (rippleField - 0.69));
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        var orbit: f32 = k * TAU / 9.0 + t;
        var proximity: f32 = pulse(orbit);
        var s: f32 = 0.099 + 0.464 * proximity * proximity;
        var drift: f32 = (1.79 + 0.17 * mid) * sin(orbit);
        var q: vec2f = vec2f(x - drift, h - 0.062 * proximity) / s;
        var height: f32 = 0.837 + 0.171 * sin(4.0 * t + 1.41 * k);
        var lantern: vec2f = rot(q - vec2f(0.0, height), 0.23 * sin(3.0 * t + k));
        var r: f32 = length(lantern * vec2f(1.24, 0.91));
        var d: f32 = max(r - 0.384, abs(lantern.y) - 0.32);
        var ribs: f32 = cell(lantern.x * 9.0 / max(0.32, 1.0 - 2.3 * lantern.y * lantern.y));
        var inside: f32 = 1.0 - smoothstep(-0.016, 0.005, d);
        var tint: f32 = 0.035 * sin(orbit) + 0.52 * proximity;
        var paper: vec3f = pigment(tint) * (0.37 + 1.42 * bell(4.7 * r)) * (1.0 - 0.4 * bell(ribs * 13.0));
        paper += vec3f((1.7 + 0.74 * sin(8.0 * t + k)) * bell(11.0 * r));
        var vellum: f32 = grit(32.0 * lantern);
        var calligraphy: f32 = bell(11.0 * cell(4.61 * r + 0.184 * sin(29.0 * lantern.x + 8.63 * lantern.y)));
        paper *= (0.817 + 0.33 * vellum) * (1.0 - 0.346 * calligraphy);
        col = mix(col, paper, inside);
        col += enamel(d, 0.018, tint + 0.074, q.y * 6.0 + t);
        col += pigment(tint) * bell(r * 2.4) * (0.84 + treble * 0.56);
        var hull: f32 = abs(q.y - 0.18 - 0.17 * q.x * q.x) + 0.11 * abs(q.x) - 0.068;
        var timber: f32 = 0.67 * grit(q * vec2f(5.7, 41.7)) + 0.33 * pulse(q.y * 91.0);
        var craft: vec3f = mix(coldSky, sunlit, timber) * (0.079 + 0.41 * timber);
        col = mix(col, craft, 1.0 - smoothstep(-0.013, 0.003, hull));
        var stay: f32 = max(abs(abs(q.x) - 0.371 * (height - q.y)) - 0.004, max(q.y - height + 0.227, 0.197 - q.y));
        col += sunlit * 0.73 * bell(97.0 * stay);
        col += neon(hull, 0.012, tint) * 0.64;
        col += neon(max(abs(q.y - height * 0.47) - height * 0.28, abs(q.x) - 0.008), 0.007, 0.38) * 0.4;
    }
    col += water * pigment(0.164) * (0.12 + 0.25 * treble) * ridge(cos(71.0 * h - 10.0 * t + 1.8 * sin(x * 8.0 + 4.0 * t))) * bell(h * 3.6);
    col *= 1.0 - water * (0.47 + 0.26 * wave);
    col *= 1.0 + water * (rippleField - 0.517);
    col += sunlit * water * sparkle * (0.27 + 0.64 * lightReach) * (0.23 + 0.86 * ridge(cos(8.4 * x - 3.0 * t)));
    col += neon(horizon, 0.002, 0.01) * 0.18;
    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
