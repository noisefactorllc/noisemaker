@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var pathTex: texture_2d<f32>;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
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

// Fractures in the obsidian pavement catch glancing light from above.
fn tessellate(sky: vec3f, uv: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    var z: f32 = 1.0 / (max(-uv.y, 0.0) + 0.17);
    var p: vec2f = vec2f(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    var id: vec2f = floor(p);
    var v: f32 = seedAt(id);
    var gap: vec2f = fract(p) - vec2f(0.5);
    var cut: f32 = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    var d: f32 = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    var aa: f32 = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    var groove: f32 = bell(d / aa) * min(1.0, 0.037 / aa);
    var spec: f32 = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    var wave: f32 = ridge(cos(3.56 * length(p) - 5.0 * t));
    var shine: f32 = 0.04 + 0.47 * spec + 0.37 * wave;
    var glass: vec3f = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3f(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

// Repeated stone bays, lit keystones and the narrow windows above the arches.
fn arcade(sky: vec3f, uv: vec2f, t: f32, tint: f32, density: f32) -> vec3f {
    var x: f32 = uv.x * density;
    var u: f32 = abs(fract(x) - 0.5);
    var y: f32 = uv.y * density;
    var key: f32 = seedAt(vec2f(floor(x), 37.0));
    var vault: f32 = length(vec2f(u, max(0.0, y - 0.49))) - 0.381;
    var door: f32 = min(vault, y + 0.083);
    var cap: f32 = 0.98 + 0.091 * (1.0 - smoothstep(0.21, 0.46, u)) + 0.052 * key;
    var top: f32 = max(y - cap, -door);
    var base: f32 = top;
    var angle: f32 = atan2(y - 0.49, u + 0.000001);
    var rib: f32 = bell(7.0 * sin(13.0 * angle)) * smoothstep(0.48, 0.61, y);
    var pillar: f32 = bell(69.0 * (u - 0.421)) + 0.67 * bell(121.0 * (u - 0.481));
    var lamp: f32 = bell(23.0 * length(vec2f(u, y - 0.942)));
    var light: f32 = 0.18 + 0.85 * ridge(cos(2.0 * t + 6.3 * key));
    var edge: f32 = bell(92.0 * vault) + bell(79.0 * (vault - 0.071));
    var brick: vec3f = pigment(tint - 0.122 + 0.09 * key) * (0.057 + 0.17 * rib + 0.26 * pillar);
    var mask: f32 = 1.0 - smoothstep(-0.005, 0.005, base);
    var col: vec3f = mix(sky, brick + sky * 0.07, mask);
    col += pigment(tint) * (light * edge * 0.72 + 0.35 * pillar) * smoothstep(-0.09, 0.03, y) * (1.0 - smoothstep(1.01, 1.04, y));
    return col + (pigment(tint + 0.12) + vec3f(0.36)) * (3.2 * light * lamp + 0.32 * bell(79.0 * (y - cap)));
}

// Parallax separates long glowing splinters from the soft lights behind.
fn fragments(view: vec2f, t: f32, tint: f32) -> vec3f {
    var result: vec3f = vec3f(0.0);
    for (var j: i32 = 0; j < 2; j++) {
        var depth: f32 = f32(j);
        var v: vec2f = view * (5.42 - 2.02 * depth) + vec2f(0.47 * sin(t + depth), (2.0 + depth) * t / TAU);
        var id: vec2f = floor(v);
        id.y = floor(0.01 + fract(id.y / (2.0 + depth)) * (2.0 + depth));
        var r: f32 = seedAt(id);
        var q: f32 = seedAt(id - vec2f(3.0, 23.0));
        var delta: vec2f = fract(v) - vec2f(0.22 + 0.56 * q, 0.37 + 0.25 * r);
        var shard: vec2f = rot(delta, 0.41 * sin(5.3 * q + 2.0 * t));
        var d: f32 = abs(shard.x) + 0.27 * abs(shard.y);
        var pulse: f32 = ridge(cos(3.0 * t + 6.28 * r));
        var flare: f32 = bell(32.0 * d) * (1.0 - smoothstep(0.025, 0.096, d));
        var core: f32 = 1.0 - smoothstep(0.019, 0.032, d);
        result += (pigment(tint + 0.19 * r) + vec3f(0.35)) * (core + 0.51 * flare) * (0.32 + 2.48 * pulse) * q * q;
    }
    return result;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;

    var drift: vec2f = vec2f(0.39 * sin(2.0 * t), 0.031 * cos(3.0 * t));
    p = (p - drift) * (1.043 + 0.1 * bass);
    var vault: vec2f = rot(p + 0.57 * drift, -0.44 * cos(2.0 * t));
    var shaft: f32 = abs(vault.x + 0.158 * sin(4.23 * vault.y - 3.0 * t));
    var ladder: f32 = ridge(cos(19.0 * vault.y - 8.0 * t + 3.36 * shaft));
    var beacon: f32 = ridge(cos(4.7 * shaft + 3.0 * t));
    col = pigment(0.211) * (0.069 + 0.28 * beacon) * (0.46 + ladder);
    col += pigment(-0.11) * (0.11 + 0.35 * glow) * bell(8.0 * (shaft - 0.85));
    col += pigment(0.063) * 0.27 * bell(2.11 * shaft);
    for (var j: i32 = 1; j < 18; j++) {
        var rung: f32 = TAU * f32(j) / 18.0;
        var left: vec2f = textureLoad(pathTex, vec2i(48 + j, 0), 0).xy;
        var right: vec2f = textureLoad(pathTex, vec2i(48 + j, 1), 0).xy;
        var spark: f32 = ridge(cos(1.83 * rung - 5.0 * t));
        var pearl: vec2f = mix(left, right, pulse(2.0 * rung - 5.0 * t));
        col += neon(segment(p, left, right), 0.008, 0.15 + 0.041 * rung) * (0.44 + spark);
        col += neon(length(p - pearl), 0.019 + 0.016 * spark, -0.13) * (0.79 + 0.84 * spark);
    }
    // A lift suspended between the fluted pillars of a power station.
    var shaftUV: vec2f = vista + vec2f(0.13 * cos(t), 0.64);
    var hall: vec3f = pigment(0.119) * (0.18 + 0.66 * bell(1.8 * shaftUV.x));
    hall += gallery(rot(windowUV, 0.0), t, -0.021, 4.0) * 0.31;
    hall = arcade(hall, shaftUV * vec2f(1.41, 0.703), t, -0.122, 0.81);
    hall = tessellate(hall, vista + vec2f(0.0, 0.51), t, -0.048, drift.x);
    col = 0.64 * col + hall;
    var track: vec2f = vec2f(abs(shaftUV.x) - 0.971, shaftUV.y);
    var strips: f32 = bell(112.0 * track.x) + 0.5 * bell(94.0 * (track.x - 0.09));
    col += pigment(0.376) * strips * (0.17 + 1.52 * ridge(cos(8.0 * track.y - 7.0 * t)));

    if (length(p) < 1.59) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        var aura: f32 = 0.0;
        var nearest: f32 = 1000.0;
        var radial: f32 = 10.0;
        var span: f32 = 1.0;
        var z: f32 = 0.0;
        var flow: f32 = 0.0;
        var local: vec2f = vec2f(0.0);
        var tangent: vec2f = vec2f(1.0, 0.0);
        var strand: f32 = 0.0;
        for (var j: i32 = 0; j < 2; j++) {
            var side: f32 = f32(j);
            var prev: vec3f = textureLoad(pathTex, vec2i(0, j), 0).xyz;
            for (var i: i32 = 1; i <= 47; i++) {
                var next: vec3f = textureLoad(pathTex, vec2i(i, j), 0).xyz;
                var axis: vec2f = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    var samplePos: vec3f = mix(prev, next, along);
                    var offset: vec2f = p - samplePos.xy;
                    var d: f32 = length(offset);
                    var f: f32 = (f32(i - 1) + along) / 47.0;
                    var width: f32 = 1.33 * (0.044 + 0.014 * bass) * (1.0 + 0.393 * samplePos.z);
                    var gap: f32 = d - width;
                    var falloff: f32 = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                    aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                    var score: f32 = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
                    // Make a shared endpoint choose the same tangent on both backends.
                    if (score + 0.000001 < nearest) {
                        nearest = score;
                        radial = d / width;
                        span = width;
                        z = samplePos.z;
                        flow = f;
                        local = offset / width;
                        tangent = axis;
                        strand = side;
                    }
                }
                prev = next;
            }
        }
        var pixel: f32 = 2.0 / (resolution.y * zoom);
        var aa: f32 = max(0.018, 0.68 * pixel / span);
        var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
        var key: f32 = max(0.0, 0.76 * front + dot(local, vec2f(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        var specular: f32 = ridge(min(1.0, key));
        var pulseLight: f32 = ridge(cos(TAU * flow * 3.0 - 8.0 * t + 0.5 * TAU * strand));
        var tint: f32 = strand * 0.407 + 0.081 * sin(TAU * flow + 3.0 * t) + 0.067 * z;
        var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = ridge(cos(TAU * flow * 18.0 + 2.11 * local.x));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.22) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.093) * (0.68 + 1.27 * pulseLight) * grain;
        tube += vec3f(0.57 * grain * front);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var joint: f32 = bell(sin(TAU * flow * 9.0) / (0.148 + polish));
        var seal: f32 = bell((abs(bank) - 0.49) / polish);
        tube += pigment(tint + 0.48) * joint * (0.31 + 1.54 * seal);
        tube += vec3f(0.41 * seal * pulseLight);
        tube *= 0.27 + 0.38 * joint + 0.41 * seal;
        tube += pigment(-0.184) * 0.61 * joint;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    col += fragments(vec2f(vista.x, -vista.y), t, 0.013) * 0.74 * smoothstep(0.44, 1.34, abs(vista.x));
    var lift: f32 = abs(track.x - 0.046) - 0.039;
    var ribs: f32 = bell(5.3 * sin(19.4 * track.y - 5.0 * t));
    var cable: vec3f = pigment(0.391) * (0.043 + 0.69 * ribs + 1.71 * bell(152.0 * lift));
    col = mix(col, cable, 1.0 - smoothstep(-0.002, 0.004, lift));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
