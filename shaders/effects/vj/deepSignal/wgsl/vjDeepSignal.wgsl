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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // The upper and lower wavefronts travel in opposition around a live carrier.
    var advance: f32 = (13.0 * t + 1.51 * sin(3.0 * t)) / TAU;
    var roll: f32 = 0.19 * cos(2.0 * t);
    var eye: vec2f = p * cos(roll) + vec2f(-p.y, p.x) * sin(roll) - vec2f(0.26 * sin(2.0 * t), 0.104 * cos(3.0 * t));
    var impulse: f32 = ridge(cos(4.0 * eye.x - 4.0 * t));
    var carrier: f32 = eye.y - (0.016 + 0.059 * impulse + 0.018 * bass) * sin(21.0 * eye.x - 5.0 * t);
    col = pigment(0.126) * (0.013 + 0.34 * bell(6.0 * carrier));
    var mast: vec2f = eye - vec2f(0.37 * sin(2.0 * t), 0.0);
    var radius: f32 = (0.163 + 0.052 * bass) * (1.0 + 0.218 * sin(t + 0.29));
    var orb: f32 = length(mast) - radius;
    var lens: vec2f = mast / radius;
    var sag: f32 = sqrt(max(0.0,1.0 - dot(lens,lens)));
    var normal: vec3f = vec3f(lens,sag);
    var reflected: vec3f = 2.0 * normal * sag - vec3f(0.0,0.0,1.0);
    var refracted: vec2f = eye - mast * (0.53 + 1.82 * sag);
    var bent: f32 = refracted.y - (0.016 + 0.059 * impulse + 0.018 * bass) * sin(21.0 * refracted.x - 5.0 * t);
    var caustic: f32 = bell(11.0 * (reflected.y - 0.22 * sin(6.0 * reflected.x - t * 3.0)));
    var glint: f32 = ridge(dot(reflected,vec3f(-0.57,0.804,0.161)));
    col += (pigment(-0.096) + vec3f(0.39)) * bell(5.86 * orb) * (0.72 + impulse);
    var glass: vec3f = pigment(0.39 + 0.13 * sag) * (0.07 + 0.21 * sag + 0.8 * caustic + 0.47 * (1.0 - sag));
    glass += (pigment(-0.124) + vec3f(0.48)) * (0.63 + impulse) * bell(88.0 * bent) + vec3f(3.2 * glint);
    col += neon(carrier, 0.004, -0.113) * (0.21 + 0.95 * impulse);
    col = mix(glass,col,smoothstep(-0.005,0.004,orb));
    col += neon(orb, 0.004, 0.377) * (0.32 + impulse);
    for (var i: i32 = 0; i < 8; i++) {
        var z: f32 = (7.0 - f32(i) + fract(-advance)) / 8.0;
        var gate: f32 = smoothstep(0.0, 0.13, z) * (1.0 - smoothstep(0.762, 1.0, z));
        var yaw: f32 = 0.271 * sin(t + z * 6.3);
        var denom: f32 = max(0.41,1.0 + yaw * eye.x);
        var q: vec2f = eye * exp(4.36 * z - 1.53) / denom + vec2f(0.43 * cos(2.0 * t + 9.1 * z), 0.0);
        var bank: f32 = smoothstep(-0.13, 0.13, q.y);
        var rollPhase: f32 = 3.0 * t + 9.7 * z;
        var x: f32 = q.x * (1.0 - 2.0 * bank);
        var pulseWave: f32 = ridge(cos(3.7 * x - 4.0 * t + 10.7 * z));
        var wave: f32 = 0.14 * sin(3.21 * x + rollPhase) + 0.041 * sin(9.4 * x - 2.0 * t + 7.0 * z);
        var gap: f32 = 0.57 + 0.19 * mid + wave - (0.088 + 0.115 * bass) * pulseWave;
        var d: f32 = abs(q.y) - gap;
        var tide: f32 = 0.11 + 0.063 * sin(9.0 * x + 3.0 * t - 5.0 * z);
        var light: f32 = 4.8 * x + rollPhase;
        var tint: f32 = mix(0.214, -0.089, bank);
        var bars: f32 = cell(8.0 * q.x) * 0.125;
        var bar: f32 = max(abs(bars) - 0.009, abs(d - tide) - tide);
        var spike: f32 = length(vec2f(bars, d - 2.0 * tide));
        var trace: vec3f = pigment(tint) * (0.29 + 0.53 * pulseWave) * bell(5.6 * (d - 0.126));
        trace += enamel(d, 0.026 + 0.019 * bass, tint, light) * 0.68;
        trace += neon(bar, 0.005, tint + 0.093) * (0.15 + 0.47 * pulseWave);
        trace += neon(spike, 0.01 + 0.009 * treble, -0.45) * (0.34 + 0.95 * pulseWave);
        trace += neon(d + 0.089 + 0.047 * sin(19.0 * x - 3.0 * t), 0.005, tint) * (0.32 + 0.47 * treble);
        var dotTrack: f32 = length(vec2f(bars, d + 0.167 + 0.032 * sin(x * 12.0 - 3.0 * t)));
        trace += neon(dotTrack, 0.007, tint + 0.09) * (0.19 + 0.66 * pulseWave);
        var mesh: f32 = ridge(cos(61.0 * q.x)) * ridge(cos(74.0 * d));
        trace += pigment(tint + 0.043) * mesh * bell(4.6 * d) * (0.16 + 0.63 * pulseWave);
        var span: f32 = 1.0 - smoothstep(1.9, 3.81, abs(q.x));
        var wall: f32 = smoothstep(-0.065, 0.07, d) * (1.0 - smoothstep(0.23, 0.39, d));
        col *= 1.0 - 0.88 * gate * wall * span;
        var seam: f32 = cell(12.0 * x);
        var spire: f32 = d + 0.26 * ridge(cos(5.23 * floor(12.0 * x + 0.5) + 5.72 * z));
        var basalt: f32 = smoothstep(-0.06, 0.0, spire) * smoothstep(0.46, 0.65, 1.0 - abs(seam)) * bell(5.8 * d);
        col *= 1.0 - gate * 0.87 * basalt * span;
        var curve: f32 = sqrt(max(0.0,1.0 - 5.12 * seam * seam));
        var cap: f32 = bell(63.0 * (spire + 0.029 * curve));
        var hit: f32 = bell(8.0 * (seam - curve * 0.31 + yaw * 0.36));
        trace = trace * (0.49 + 0.28 * pulseWave) + pigment(tint) * basalt * (hit * 1.16 + 0.15 * curve + 0.86 * cap);
        col += gate * (1.21 - z) * trace * span;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            var layerNo: f32 = floor(fract((8.0 * z + advance + 0.25) / 13.0) * 13.0);
            var dustGrid: vec2f = q * 5.9 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
            var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
            var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
            var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
            var radiusDust: f32 = 0.041 * (0.43 + 0.86 * flicker.z);
            var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            var profile: f32 = (length(speck)) / (radiusDust + blur);
            var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            var twinkle: f32 = smoothstep(0.43, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.125) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
