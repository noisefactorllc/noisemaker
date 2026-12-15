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
    var moon: vec2f = p - vec2f(0.5 * sin(t), 0.054 + 0.071 * cos(3.0 * t));
    var r: f32 = length(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var stars: vec2f = rot(p, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    var h: f32 = -p.y - 0.15 + 0.057 * bass;
    var z: f32 = 1.0 / (0.224 + max(0.0, h));
    var x: f32 = moon.x - 0.183 * sin(5.7 * p.y - 3.0 * t) - 0.042 * sin(p.y * 11.0 - 5.0 * t);
    var width: f32 = 0.077 + 0.087 * mid + 0.46 * p.y * p.y;
    var passage: f32 = 8.0 * p.y - 5.0 * t;
    col += pigment(0.117 * p.y) * bell(x / width) * (0.71 + 0.92 * bass);
    col += vec3f(1.92 * bell(4.8 * x / width) * (0.57 + 0.78 * pulse(passage)));
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var ribbon: f32 = x + width * (1.0 + 0.36 * k) * sin(4.0 * p.y - 2.0 * t + 1.57 * k);
        col += neon(ribbon, 0.003 + 0.004 * treble, 0.108 * k) * (0.19 + 0.51 * pulse(passage + k));
    }
    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(3.16 * windPos.x - 0.56 * windPos.y, 8.2 * windPos.y + 0.49 * sin(3.3 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(-0.56 * sin(t), 0.49 * cos(t)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.33);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.384), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.97), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    if (h < 0.01 && h > -0.88) {
        // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
        var best: f32 = 1.0;
        var travel: f32 = 4.0;
        var prev: f32 = 0.24;
        var lastZ: f32 = 0.29;
        var offset: vec2f = vec2f(0.69 * sin(t), 0.17 * sin(t));
        for (var k: i32 = 0; k < 14; k++) {
            var depth: f32 = 0.41 + 0.083 * f32(k) + 0.0151 * f32(k * k);
            var footprint: vec2f = vec2f(p.x * depth, depth) + offset;
            var baseRock: f32 = grit(footprint * vec2f(2.21, 1.44));
            var rough: f32 = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
            var reliefY: f32 = (0.69 + smoothstep(0.17,1.42,abs(footprint.x)) * 0.36) * baseRock + 0.129 * rough - 0.531;
            var gap: f32 = ((-h) + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
            if (gap < best) {
                best = gap;
                travel = mix(lastZ, depth, clamp(prev / max(0.0001,prev - gap), 0.0, 1.0));
            }
            if (gap < -0.005) { break; }
            lastZ = depth;
            prev = gap;
        }
        if (best < 0.03) {
            var hit: vec2f = vec2f(p.x * travel,travel) + offset;
            var mapUV: vec2f = hit * vec2f(2.21, 1.44);
            var base: f32 = grit(mapUV);
            var slopeX: f32 = grit(mapUV + vec2f(0.047,0.0)) - base;
            var slopeZ: f32 = grit(mapUV + vec2f(0.0,0.054)) - base;
            var normal: vec3f = normalize(vec3f(-slopeX,0.02,-0.69 * slopeZ));
            var lit: f32 = max(0.0,dot(normal,vec3f(0.75,0.33,0.57)));
            var strata: f32 = grit(hit * 11.2 + vec2f(travel * 6.0,(-h) * travel * 39.0));
            var fade: f32 = smoothstep(0.47,4.9,travel);
            var rock: vec3f = coldSky * (0.059 + 0.14 * strata + 0.26 * fade);
            rock += sunlit * (0.13 + 0.93 * bell(1.7 * r)) * lit * (strata * 0.65 + 0.19);
            rock += sunlit * 0.35 * bell(91.0 * best) * strata;
            col = mix(col,rock,(1.0 - 0.56 * fade) * (1.0 - smoothstep(-0.006,0.005,best)));
        }
    }
    var wave: f32 = (0.012 + 0.023 * treble) * sin(17.0 * p.x * z + 7.0 * z + 3.0 * t) + 0.043 * sin(5.1 * p.x * z + 10.0 * z + 7.0 * t);
    var ripple: f32 = cell((z + wave) * 3.1 + 6.0 * t / TAU);
    var mask: f32 = bell((x + wave) * (2.1 + 0.66 * z));
    var sea: vec3f = (0.096 + mask * 0.637) * neon(ripple, 0.029 + 0.059 * treble, 0.16 + 0.052 * z);
    sea += pigment(0.043) * mask * 0.63 * bell(h * 2.0);
    var split: f32 = h + 0.118 + 0.174 * mid + 0.061 * sin(4.0 * t + p.x * 2.1);
    col += pigment(-0.07) * 0.97 * bell(split * 28.0) * bell(1.61 * p.x);
    col += vec3f(0.86 * bell(19.0 * h) * bell(x * 2.8));
    sea += pigment(0.035) * 0.91 * bell((x + 1.4 * wave) * 14.0) * bell(h * 1.8);
    var rippled: vec2f = vec2f(p.x * z, z * 2.51) + vec2f(0.24 * cos(t), 0.72 * sin(t));
    var surface: f32 = relief(rippled * vec2f(5.8, 9.1) + vec2f(wave * 4.93));
    var foam: f32 = bell(17.21 * (surface - 0.621)) * bell(3.83 * ripple);
    sea *= 0.37 + 1.13 * surface;
    sea += mix(coldSky, sunlit, mask) * (surface * 0.24 + foam * (0.71 + 1.31 * mask));
    sea += sunlit * (0.53 + 0.67 * mask) * bell(11.38 * h) * (0.261 + 1.08 * wisps);
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.003, 0.1) * 0.48;

    // Floating pads turn on the wake. Pale petals open toward the passing light.
    for (var leaf: i32 = 0; leaf < 2; leaf++) {
        var bank: f32 = f32(leaf);
        var depth: f32 = 1.0 / max(0.34,h + 0.11);
        var pond: vec2f = vec2f(p.x * depth * 0.944 + 0.31 * sin(t + bank), (h - 0.381 - 0.283 * bank) * (5.81 - 2.1 * bank));
        var id: f32 = floor(pond.x + 0.5);
        var key: f32 = sin(id * 3.77 + 1.91 * bank + 2.731);
        var centre: vec2f = vec2f(cell(pond.x), pond.y + 0.19 * key + 0.073 * cos(3.0 * t + id));
        var roll: f32 = 2.91 * key + 0.29 * sin(t + id);
        var rippleZ: f32 = 0.27 * cos(2.0 * t + key);
        var pad: vec2f = rot(centre + vec2f(0.0,0.313 * centre.x * centre.x + rippleZ * centre.x),roll);
        var disc: f32 = length(pad) - 0.34 - 0.061 * key - 0.014 * cos(5.0 * atan2(pad.y,pad.x + 0.00001));
        var slit: f32 = abs(pad.x) - 0.24 * pad.y;
        var edge: f32 = max(disc, -slit);
        var weight: f32 = smoothstep(0.136, 0.713, abs(id * 0.47 + 0.13 * bank));
        var spine: f32 = bell(9.31 * cell((19.0 / TAU) * atan2(pad.y, pad.x + 0.00001) + 0.17 * surface));
        var lotus: vec3f = coldSky * (0.071 + 0.33 * surface + 0.21 * spine);
        lotus += sunlit * (0.31 + mask) * bell(57.0 * edge);
        var padZ: f32 = sqrt(max(0.0,1.0 - dot(pad,pad) * 6.6));
        var gloss: f32 = bell(13.0 * (0.73 * pad.x - pad.y + 0.38 * padZ + rippleZ));
        lotus *= 0.27 + 0.87 * padZ;
        lotus += sunlit * (0.23 + mask) * gloss;
        col *= 1.0 - weight * 0.56 * bell(18.0 * (disc - 0.036));
        col = mix(col,lotus,weight * (1.0 - smoothstep(-0.017,0.011,edge)));
        var petals: vec2f = vec2f(centre.x,-centre.y * 0.37);
        var cover: f32 = smoothstep(-0.46,0.31,key) * weight;
        if (cover > 0.0 && dot(petals,petals) < 0.09) {
            var nearest: f32 = -1.0;
            var bloom: vec3f = vec3f(0.0);
            var contour: f32 = 1.0;
            for (var petal: i32 = 0; petal < 7; petal++) {
                var bearing: f32 = TAU * f32(petal) / 7.0 + roll;
                var spread: f32 = 0.13 + 0.051 * sin(t + key) + 0.034 * mask;
                var axis: vec2f = vec2f(spread * cos(bearing),0.119 + 0.058 * sin(bearing));
                var direction: vec2f = normalize(axis);
                var uv: vec2f = vec2f(dot(petals,vec2f(-direction.y,direction.x)) / 0.041,2.0 * dot(petals,axis) / dot(axis,axis) - 1.0);
                var thick: f32 = sqrt(max(0.0,1.0 - dot(uv,uv)));
                var distanceHere: f32 = 0.076 * thick - 0.119 * sin(bearing) * (1.0 + uv.y);
                var edgeHere: f32 = length(uv) - 1.0;
                contour = min(contour,edgeHere);
                if (edgeHere < 0.08 && distanceHere > nearest) {
                    nearest = distanceHere;
                    bloom = mix(pigment(0.781),sunlit,0.52 + 0.4 * uv.y) * (0.18 + thick * 0.84 + 0.23 * sin(bearing)) * (0.81 + mask);
                    bloom += sunlit * bell(7.0 * (uv.x + 0.33 * thick)) * 0.67;
                }
            }
            col = mix(col,bloom,cover * (1.0 - smoothstep(-0.096,0.079,contour)));
            col += vec3f(1.38 * cover * bell(43.0 * length(petals)));
        }
    }

    // Banks of silver reeds briefly catch the travelling light from the sky.
    for (var grass: i32 = 0; grass < 2; grass++) {
        var k: f32 = f32(grass);
        var shore: f32 = smoothstep(0.64, 1.66, abs(p.x));
        var reed: f32 = (p.x * (0.83 - 0.21 * p.y) + 0.212 * sin(t + k) + 0.073 * sin(2.47 * p.y + 2.0 * t + k)) * (21.9 - 11.47 * k);
        var height: f32 = -0.91 + shore * (0.61 + 0.36 * cos(7.41 * floor(reed + 0.5))) - k * 0.147;
        var stem: f32 = cell(reed) + 0.092 * sin(11.7 * p.y + 2.0 * t);
        var radius: f32 = 0.101 + 0.141 * bell(19.0 * (p.y - height + 0.081));
        var stalk: f32 = max(abs(stem) - radius,4.7 * (p.y - height));
        var arc: f32 = sqrt(max(0.0,radius * radius - stem * stem));
        var grassColor: vec3f = coldSky * (0.033 + arc) + sunlit * (0.26 + lightReach) * bell(29.6 * (p.y - height + 0.037)) * arc * 5.7;
        grassColor += sunlit * (0.077 + 0.21 * lightReach) * bell(22.0 * (stem + arc * 0.59));
        col = mix(col, grassColor, shore * (1.0 - smoothstep(-0.093, 0.083, stalk)));
    }

    var fireflies: vec2f = p * 4.7 + vec2f(0.41 * sin(2.0 * t + p.y), 0.33 * cos(t + p.x));
    var flash: f32 = grit(floor(fireflies));
    var gnat: vec2f = fract(fireflies) - vec2f(0.5) + 0.21 * vec2f(cos(11.4 * flash + t), sin(23.14 * flash + 2.0 * t));
    col += sunlit * (1.17 + 0.81 * treble) * ridge(cos(4.0 * t + 19.4 * flash)) * bell(length(gnat) * 21.2);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
