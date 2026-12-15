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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Backlit blades overlap. The lateral veins divide into finer capillaries.
    var light: vec2f = vec2f(-0.54 + 0.48 * cos(2.0 * t), 0.38 + 0.26 * sin(3.0 * t));
    var back: f32 = bell(1.72 * length(p - light));
    col = pigment(0.192) * (0.064 + 0.17 * back);
    col += pigment(-0.046) * back * (0.24 + 0.27 * pulse(4.74 * p.x - 1.8 * p.y + t));
    // Out-of-focus seed heads behind the sunlit canopy.
    for (var j: i32 = 0; j < 5; j++) {
        var row: f32 = f32(j);
        var xRear: f32 = p.x - 0.79 * (row - 2.0) + 0.16 * cos(3.22 * p.y + t + row);
        var sprig: f32 = abs(xRear) - 0.107 * sin(8.0 * p.y - row);
        var bud: f32 = cell(4.1 * p.y + 0.163 * row);
        var tuft: f32 = bell(6.47 * length(vec2f(5.5 * sprig, 1.4 * bud)));
        col += pigment(-0.077) * (0.21 * bell(xRear * 27.0) + 0.37 * tuft);
    }
    var flare: f32 = bell(8.0 * length(p - light));
    col += (pigment(-0.147) + vec3f(0.5)) * flare * 1.47;
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var z: f32 = 0.5 * k;
        var side: f32 = cos(0.5 * TAU * k);
        var sway: f32 = 2.0 * t + 0.98 * k;
        var turn: f32 = 0.32 * sin(sway) + 0.31 * mid + 0.73 * (1.0 - z) * side;
        var drift: vec2f = vec2f(0.14 * sin(sway), side * 0.82 * (1.0 - z));
        var view: vec2f = rot(p - drift,turn);
        var yaw: f32 = 0.29 * cos(sway + 1.2);
        var q: vec2f = view / max(0.55,1.0 + yaw * view.x);
        var x: f32 = q.x / (1.19 + 0.29 * z + 0.12 * sin(sway));
        var yAxis: f32 = q.y + 0.16 * sin(3.72 * x - 3.0 * t) + 0.082 * sin(5.0 * x + sway);
        var width: f32 = 0.546 + 0.081 * cos(sway) + 0.098 * bass;
        var gap: f32 = width * (1.0 - x * x) * (1.0 + 0.081 * sin(6.1 * x + sway));
        // Invert the projected arc of a leaf turning about the central rib.
        var tilt: f32 = 0.58 * sin(3.74 * x + sway) + 0.21 * side;
        var camber: f32 = 0.19 + 0.104 * cos(4.8 * x - sway);
        var ratio: f32 = yAxis / max(0.041,gap);
        var v: f32 = clamp(ratio / cos(tilt),-2.0,2.0);
        for (var solve: i32 = 0; solve < 3; solve++) {
            var error: f32 = v * (cos(tilt) + v * camber * sin(tilt)) - ratio;
            v = clamp(v - error / max(0.21,cos(tilt) + 2.0 * v * camber * sin(tilt)),-1.63,1.63);
        }
        var y: f32 = v * max(0.041,gap);
        var surfaceRoll: f32 = tilt - atan2(2.0 * camber * v,1.0);
        var incline: f32 = 0.43 * cos(3.72 * x - 3.0 * t) + 0.31 * cos(5.0 * x + sway);
        var normal: vec3f = normalize(vec3f(yaw + incline * sin(surfaceRoll),-sin(surfaceRoll),cos(surfaceRoll)));
        var lamp: vec3f = normalize(vec3f(rot(light - p,turn),0.56));
        var glintBlade: f32 = ridge(max(0.0,dot(normal,lamp)));
        var blade: f32 = abs(y) - gap + 0.012 * cos(48.0 * x - 1.2 * y);
        var cord: f32 = abs(y) / max(0.043, gap);
        var stem: f32 = 5.18 * x - 3.09 * abs(y) + 0.33 * cos(5.1 * y + x);
        var rib: f32 = cell(stem);
        var branch: f32 = cell(16.0 * y + 1.21 * abs(rib) + 0.26 * sin(11.0 * x));
        var tissue: f32 = ridge(cos(9.0 * rib + 1.1 * sin(4.26 * branch)));
        var link: f32 = 0.28 + 0.72 * pulse(5.2 * x - 4.0 * t - 5.1 * abs(y));
        var ray: f32 = bell(4.0 * (cord - 0.39 - 0.184 * sin(6.1 * x + sway)));
        var leaf: vec3f = pigment(0.063) * (0.15 + 0.29 * tissue + 0.29 * link);
        leaf += pigment(-0.063) * ray * (0.19 + 0.79 * back + 0.25 * bass);
        leaf *= 0.66 + 0.19 * sin(7.3 * y) + 0.31 * back;
        leaf += pigment(-0.107) * (0.39 + 0.43 * link) * bell(15.0 * rib);
        leaf += pigment(-0.076) * (0.066 + 0.32 * treble) * bell(9.0 * branch);
        leaf += neon(y, 0.007, -0.129) * (0.19 + 0.38 * link);
        leaf *= 0.43 + 0.69 * normal.z + 0.33 * dot(normal,lamp);
        leaf += (pigment(-0.121) + vec3f(0.14)) * glintBlade * (0.3 + 0.61 * tissue);
        var stemY: f32 = clamp(y / 0.033,-1.0,1.0);
        var stemZ: f32 = sqrt(max(0.0,1.0 - stemY * stemY));
        leaf += pigment(-0.114) * stemZ * (0.19 + 0.71 * bell(6.0 * (stemY - 0.35 * stemZ)));
        var bubble: vec2f = vec2f(x + 0.247 + 0.149 * cos(sway),y - 0.137);
        var waterUV: vec2f = bubble * vec2f(1.39,cos(surfaceRoll)) / 0.059;
        var bead: f32 = length(waterUV);
        var sag: f32 = sqrt(max(0.0,1.0 - bead * bead));
        var lens: vec3f = vec3f(waterUV,sag);
        var env: vec3f = 2.0 * sag * lens - vec3f(0.0,0.0,1.0);
        var shine: f32 = ridge(dot(env,lamp));
        var focus: f32 = bell(9.0 * (env.y + 0.16 * sin(5.4 * env.x)));
        var dropLight: vec3f = 0.39 * leaf + vec3f(2.8 * shine) + pigment(-0.104) * (0.51 * focus + 0.36 * (1.0 - sag));
        leaf = mix(dropLight,leaf,smoothstep(0.94,1.07,bead));
        var network: f32 = abs(cell(stem * 2.0)) + abs(cell(y * 13.0 + x));
        var sapCell: f32 = bell((network - 0.38) * 21.0);
        leaf *= 0.68 + 0.23 * z + 0.16 * sapCell;
        leaf += pigment(0.016) * sapCell * 0.21 * link;
        for (var j: i32 = 0; j < 5; j++) {
            var id: f32 = f32(j);
            var dropX: f32 = x + 0.496 - 0.244 * id;
            var dropY: f32 = y - 0.183 * cos(id * 2.16 + 0.42 * sin(sway));
            var dropSize: f32 = 0.026 + 0.015 * cos(id * 4.21);
            var drop: vec2f = vec2f(dropX * 1.31, dropY) / dropSize;
            var dome: f32 = length(drop);
            var curvature: f32 = sqrt(max(0.0,1.0 - dome * dome));
            var glint: f32 = ridge(dot(vec3f(drop,curvature),normalize(lamp + vec3f(0.0,0.0,1.0))));
            var refracted: f32 = bell(4.6 * length(drop + lamp.xy * 0.49));
            var sphere: vec3f = 0.29 * leaf + vec3f(2.18 * glint * glint) + pigment(-0.112) * refracted;
            leaf = mix(sphere, leaf, smoothstep(0.91, 1.08, dome));
            leaf += vec3f(0.18, 0.44, 0.27) * bell(9.0 * (dome - 1.0));
        }
        // Outside the leaf, use the unclamped distance for penumbra and glints.
        var falloff: f32 = abs(yAxis) - gap;
        var mask: f32 = 1.0 - smoothstep(-0.009, 0.009, blade);
        col *= 1.0 - 0.47 * bell(8.3 * (falloff - 0.07)) * (0.29 + 0.69 * z);
        col = mix(col, leaf * (0.39 + 0.71 * z), mask);
        col += neon(blade, 0.004, -0.067) * (1.0 - smoothstep(0.041, 0.172, falloff)) * (0.073 + 0.26 * back);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var stream: vec2f = p + 0.19 * vec2f(cos(t + depth), sin(2.0 * t - depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(0.88, 1.04)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        dust += 0.24 * bell(0.8 * distanceToFleck);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.15) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.31;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
