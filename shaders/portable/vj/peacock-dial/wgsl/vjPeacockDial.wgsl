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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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

    // The span breathes at the base and the tips ripple through the opening fan.
    var origin: vec2f = p + vec2f(0.126 * sin(2.0 * t), 0.564 + 0.043 * cos(4.0 * t));
    var azimuth: f32 = angleOf(vec2f(origin.y, origin.x));
    var radius: f32 = length(origin * vec2f(0.83, 1.0));
    var bow: f32 = 0.79 + 0.22 * sin(3.0 * t) + 0.13 * bass;
    var spread: f32 = azimuth / bow + 0.091 * sin(5.0 * t - 4.3 * radius + 3.0 * azimuth + mid);
    var fan: f32 = (1.0 - smoothstep(1.57, 1.71, abs(spread))) * smoothstep(-0.27, 0.02, origin.y);
    var sector: f32 = floor(spread * 3.89 + 0.5);
    var wave: f32 = 4.0 * t - 1.19 * sector + mid;
    var plume: f32 = 0.932 + 0.126 * sin(wave) + 0.061 * bass;
    var v: vec2f = vec2f(radius - plume, cell(spread * 3.89) * radius * 0.258);
    var shell: f32 = length((v + vec2f(0.122, 0.0)) * vec2f(0.265, 1.09)) - 0.13;
    var inside: f32 = 1.0 - smoothstep(-0.021, 0.0, shell);
    var quill: f32 = segment(v, vec2f(-0.934, 0.0), vec2f(0.122, 0.0));
    var barb: f32 = cell(22.0 * v.x - 18.0 * abs(v.y) + 0.23 * sin(wave + 12.0 * v.x));
    var gloss: f32 = pulse(14.0 * v.x + wave);
    col += pigment(0.107 + 0.109 * gloss) * (0.16 + 0.77 * gloss) * inside;
    col += neon(quill, 0.005, 0.055) * 0.59 + neon(barb, 0.046, 0.24) * inside * (0.42 + 0.82 * treble);
    col += neon(shell, 0.005, -0.094) * (0.23 + gloss);
    var lens: vec2f = v - vec2f(0.099, 0.0);
    var iris: f32 = length(lens) * 1.09;
    var spoke: f32 = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    var pupil: f32 = 0.026 + 0.022 * gloss + 0.012 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3f(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2f(0.016, 0.033)));

    var wisps: f32 = relief(vec2f(14.3 * v.x, 37.6 * v.y));
    var barbule: f32 = bell(7.91 * cell(36.0 * v.x - 24.1 * abs(v.y) + 0.27 * wisps));
    col += pigment(0.763 + 0.13 * gloss) * (0.191 + 0.68 * barbule) * (wisps + 0.3 * gloss) * inside * smoothstep(0.098, 0.158, iris);

    col *= fan * smoothstep(0.23, 0.33, radius);
    var pollenUV: vec2f = p * vec2f(2.41, 1.69) + vec2f(0.38 * sin(t), 0.29 * cos(t));
    var pollen: f32 = relief(pollenUV);
    var sunSpot: f32 = relief(vec2f(6.37 * p.x + 1.59 * p.y + 0.67 * cos(t), 0.77 * p.y + pollen));
    var leafDust: f32 = grit(pollenUV * 13.7 + vec2f(0.47 * sin(t), 1.33 * cos(t)));
    var honey: vec3f = mix(pigment(0.826), vec3f(1.0, 0.91, 0.79), 0.147);
    var forest: vec3f = mix(pigment(0.291), vec3f(0.83, 0.94, 1.0), 0.093);
    var canopy: vec3f = vec3f(0.0);

    // A brocade of overlapping scallops hangs behind the live plumage.
    var velvetUV: vec2f = p * vec2f(1.52, 2.13) + vec2f(0.28 * sin(t), 0.11 * cos(t));
    var pleating: f32 = 7.1 * velvetUV.x + 0.57 * cos(2.13 * velvetUV.y - t);
    var pleat: f32 = pulse(pleating + 0.19 * sin(2.0 * pleating));
    velvetUV += vec2f(0.037 * sin(pleating), 0.084 * cos(pleating));
    var silk: vec3f = pigment(0.44) * (0.047 + 0.314 * pleat) * (0.341 + pollen);
    for (var row: i32 = 0; row < 2; row++) {
        var rank: f32 = f32(row);
        var panel: vec2f = velvetUV + vec2f(rank * 0.5);
        var arch: vec2f = vec2f(cell(panel.x), cell(panel.y));
        var arc: f32 = length(arch);
        var angle: f32 = angleOf(arch);
        var scallop: f32 = arc - 0.383 + 0.052 * cos(7.0 * angle) + 0.02 * leafDust;
        var trim: f32 = bell(41.31 * scallop);
        var threadGold: f32 = bell(16.32 * cell(angle * 11.0 / TAU + 0.43 * cos(21.0 * arc)));
        var cut: f32 = bell(24.6 * (arc - 0.21));
        silk += (honey * (0.31 * trim + 0.22 * cut) + forest * 0.31 * threadGold * cut) * (0.27 + 0.93 * pleat);
    }
    canopy = silk + honey * 0.29 * ridge(cos(5.0 * azimuth + 2.0 * t)) * bell(1.8 * (radius - 1.29));

    col += canopy * (1.0 - 0.91 * fan * smoothstep(0.17, 0.36, radius) * (1.0 - smoothstep(1.13, 1.41, radius)));
    var ornament: f32 = length(origin) - 0.272;
    var enamelled: f32 = relief(origin * 23.74);
    var rosette: f32 = cell(azimuth * 11.0 / TAU + radius * 1.72 + 2.0 * t / TAU);
    var filigree: f32 = bell(13.4 * rosette) * (0.24 + enamelled);
    var oval: f32 = length(origin * vec2f(1.03, 0.94));
    var inlay: vec3f = honey * (0.26 + filigree) + forest * (0.37 + 0.63 * enamelled);
    col = mix(col, inlay, 1.0 - smoothstep(0.167, 0.261, oval));
    var pearl: f32 = length(origin - vec2f(0.019 * cos(3.0 * t), 0.04 * sin(2.0 * t)));
    col *= smoothstep(0.079, 0.119, pearl);
    col += enamel(pearl - 0.086, 0.014, 0.741, 4.0 * t) + vec3f(1.17 * bell(74.13 * length(origin - vec2f(0.018, 0.047))));
    col += enamel(ornament, 0.062, 0.14, 9.0 * azimuth + 6.0 * t);
    col += neon(ornament + 0.106, 0.014, 0.27) + pigment(0.25) * ridge(cos(13.0 * azimuth + 5.0 * t)) * bell(9.0 * ornament);
    var rays: f32 = ridge(cos(21.0 * azimuth - 2.0 * t + 2.7 * radius));
    col += pigment(0.2) * (0.096 + 0.163 * rays) * bell(2.9 * (radius - 0.83));

    // The smaller coverts ripple in front of the long tail feathers.
    var coverSpread: f32 = azimuth + 0.061 * sin(3.0 * t + 3.1 * radius);
    var fanCell: f32 = cell(coverSpread * 21.0 / TAU);
    var covert: f32 = length(vec2f(fanCell * radius * 0.32, 0.38 * (radius - 0.43))) - 0.069;
    var filaments: f32 = bell(9.7 * cell(19.71 * radius + abs(fanCell) + 0.27 * sin(4.0 * t)));
    var covertSkin: vec3f = mix(honey, forest, 0.48 + 0.39 * cos(2.83 * coverSpread + 3.0 * t)) * (0.37 + 0.61 * filaments);
    covertSkin += honey * (0.37 + sunSpot) * bell(113.0 * covert);
    var coverts: f32 = smoothstep(0.29, 0.37, radius) * fan * (1.0 - smoothstep(-0.006, 0.004, covert));
    col = mix(col, covertSkin, coverts);
    var pointer: vec2f = vec2f(cos(2.0 * t), sin(2.0 * t));
    var dial: f32 = segment(origin, -0.072 * pointer, 0.209 * pointer);
    col += honey * 1.78 * bell(136.0 * dial);

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
