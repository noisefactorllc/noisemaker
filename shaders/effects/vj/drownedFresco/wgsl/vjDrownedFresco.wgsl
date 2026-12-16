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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Surface ripples refract the submerged tilework at different depths.
    var yaw: f32 = 0.37 * sin(t);
    var pitch: f32 = 0.32 + 0.17 * cos(2.0 * t);
    var eye: vec2f = vec2f(0.37 * sin(t),0.29 * cos(2.0 * t));
    var water: vec2f = p;
    var wave: f32 = 0.141 + 0.064 * mid;
    for (var i: i32 = 0; i < 5; i++) {
        var f: f32 = f32(i) + 1.0;
        var clock: f32 = 2.0 * t + 0.623 * f;
        var origin: vec2f = vec2f(0.42 * cos(clock), 0.297 * sin(clock + t));
        var lens: f32 = sin((3.4 + f * 2.1) * length(water - origin) - 3.0 * t);
        water += wave * vec2f(cos(2.3 * f * water.y + clock), lens);
        wave *= 0.61;
    }
    var tide: vec2f = water - p;
    var sight: vec2f = p + 0.47 * tide;
    var depth: f32 = 1.0 / max(0.57,1.0 + 0.427 * (sight.x * yaw - sight.y * pitch));
    var q: vec2f = eye + sight * depth * (1.16 + 0.14 * cos(2.0 * t)) / vec2f(cos(yaw),cos(pitch));
    var cliff: f32 = sin(3.46 * q.x + 0.76 * sin(4.0 * q.y)) + 0.83 * cos(5.4 * q.y + 1.48 * cos(2.99 * q.x));
    var reef: f32 = 0.29 * cos(9.0 * q.x + 7.0 * q.y) + 0.11 * sin(24.0 * q.y - 4.1 * q.x);
    var coast: f32 = cliff + reef + 0.294 * bass - 0.36;
    var foam: f32 = pulse(4.66 * coast + 4.0 * t);
    var sand: f32 = smoothstep(-0.03, 0.006, coast);
    var shelf: f32 = smoothstep(-0.69, 0.08, coast);
    var sea: vec3f = mix(pigment(0.236) * 0.31, pigment(0.116) * 0.811, shelf);
    var strata: f32 = pulse(8.1 * coast + 0.45 * cos(12.0 * q.x));
    var earth: vec3f = pigment(-0.261 + 0.047 * strata) * (0.41 + 0.29 * strata);
    earth += vec3f(0.32, 0.23, 0.126) * (0.61 + reef);
    col = mix(sea, earth, sand);
    var tile: vec2f = q * vec2f(8.67,9.26);
    var laid: vec2f = tile + vec2f(0.36 * floor(tile.y), 0.0);
    var gap: vec2f = abs(fract(laid) - vec2f(0.5));
    var mortar: f32 = smoothstep(0.419, 0.495, max(gap.x, gap.y));
    var fleck: f32 = fract(dot(floor(laid), vec2f(0.428, 0.318)));
    col *= 0.72 + 0.39 * fleck - 0.28 * mortar;
    // A broken compass mosaic sits below the moving caustics.
    var plate: vec2f = q * 0.893;
    var bearing: f32 = angleOf(plate);
    var radial: f32 = length(plate);
    var mark: f32 = abs(cell(8.0 * bearing / TAU));
    var cardinal: f32 = pulse(4.0 * bearing);
    var spoke: f32 = radial * (0.86 + 3.84 * mark) - 0.386 - 0.177 * cardinal;
    var rim: f32 = abs(radial - 0.741) - 0.081;
    var etch: f32 = abs(cell(64.0 * bearing / TAU)) * 0.063;
    var carve: f32 = max(etch - 0.006, abs(radial - 0.741) - 0.046);
    var cracks: f32 = sin(11.9 * plate.x + 1.47 * cos(18.1 * plate.y)) + 0.72 * cos(14.2 * plate.y + 2.4 * plate.x);
    var chip: f32 = smoothstep(-1.3, -1.08, cracks + 0.096 * fleck);
    var cover: f32 = chip * (1.0 - smoothstep(0.819, 0.832, radial));
    var facets: f32 = smoothstep(-0.018, 0.018, sin(8.0 * bearing));
    var copper: vec3f = pigment(-0.266) * (0.49 + 0.26 * facets + 0.18 * fleck);
    var tileLight: vec3f = pigment(0.194) * (0.18 + 0.29 * fleck);
    var compass: vec3f = mix(copper, tileLight, smoothstep(-0.006, 0.006, min(rim, spoke)));
    compass *= 1.0 - 0.44 * mortar;
    compass += neon(rim, 0.004, -0.249) * 0.39;
    compass += neon(spoke, 0.004, -0.247) * 0.44;
    compass += neon(carve, 0.003, 0.192) * 0.33;
    compass += neon(radial - 0.143, 0.008, -0.216) * 0.42;
    var key: vec3f = normalize(vec3f(-0.36 + yaw,0.52,0.67));
    var high: f32 = sqrt(max(0.0,1.0 - 148.0 * (radial - 0.741) * (radial - 0.741)));
    var arm: vec2f = vec2f(cos(bearing),sin(bearing));
    var rimN: vec3f = normalize(vec3f(arm * (radial - 0.741) * 12.1,high + 0.001));
    var spokeN: vec3f = normalize(vec3f(vec2f(-arm.y,arm.x) * (facets - 0.5) * 1.77,0.79));
    var normal: vec3f = mix(spokeN,rimN,smoothstep(0.623,0.669,radial));
    var glimmer: f32 = ridge(dot(normal,key));
    compass *= 0.49 + 0.42 * max(0.0,dot(normal,key)) + 0.38 * high;
    compass += (pigment(-0.197) + vec3f(0.26)) * glimmer * glimmer * (0.66 + 0.79 * fleck);
    var st: vec2f = plate / 0.143;
    var gemZ: f32 = sqrt(max(0.0,1.0 - dot(st,st)));
    var specular: f32 = ridge(dot(vec3f(st,gemZ),key));
    var gem: vec3f = pigment(0.14 - 0.16 * gemZ) * (0.12 + 0.74 * gemZ) + vec3f(2.69 * specular * specular);
    compass = mix(gem,compass,smoothstep(0.139,0.146,radial));
    col *= 1.0 - 0.71 * bell(17.0 * (length(plate - vec2f(0.036,-0.09)) - 0.79)) * chip;
    col = mix(col,compass,cover);
    var corner: vec2f = fract(laid) - vec2f(0.5);
    var lip: vec2f = vec2f(smoothstep(0.28,0.45,gap.x),smoothstep(0.28,0.45,gap.y)) * sign(corner);
    var ceramic: vec3f = normalize(vec3f(lip + vec2f(yaw,-pitch),1.0));
    var mirror: f32 = ridge(dot(key,ceramic));
    col += vec3f(0.44,0.51,0.62) * mirror * mirror * (1.0 - mortar) * (0.23 + fleck);
    col += pigment(0.122) * 0.22 * bell(cracks * 17.0) * shelf;
    var current: f32 = sin(6.72 * water.x + 2.0 * t) + cos(7.71 * water.y - 3.0 * t) + 0.28 * sin(8.0 * water.x + 9.9 * water.y);
    var glint: f32 = bell(7.82 * current);
    var shaft: f32 = ridge(cos(6.7 * p.x + 1.6 * p.y + 0.51 * sin(p.y + 2.0 * t)));
    col += pigment(0.111) * (0.083 + 0.23 * shaft) * (1.0 - 0.66 * sand);
    col += neon(coast, 0.022, -0.182) * (0.16 + 0.33 * foam);
    col += vec3f(0.44, 0.76, 0.82) * (0.26 + 0.41 * treble + 0.32 * shaft) * glint;
    col += pigment(0.136) * bell(12.0 * cell(coast * 0.77 + t / TAU)) * 0.267 * (1.0 - sand);

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = p + 0.19 * vec2f(sin(t + depth), cos(2.0 * t + depth));
        var dustGrid: vec2f = stream * (3.17 * depth);
        var dustTile: vec3f = vec3f(floor(dustGrid), depth);
        var seed: vec3f = fract(dustTile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var dustFleck: vec2f = fract(dustGrid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.024 + 0.043 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(dustGrid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(dustFleck) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var hull: f32 = bell(6.8 * (distanceToFleck - 0.813));
        var internalGlint: f32 = bell(4.9 * length(dustFleck / (size + blur) - vec2f(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.142) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.12;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
