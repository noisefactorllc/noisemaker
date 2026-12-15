@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> backdrop: f32;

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

fn pathPoint(a: f32, t: f32) -> vec3f {
    var h: f32 = 7.0 * a + t;
    var arms: vec2f = rot(vec2f((0.682 + 0.146 * bass) * cos(h), 0.258), a + mid);
    var q: vec3f = vec3f(arms, 0.464 * sin(h));
    q = vec3f(q.x, rot(q.yz, 0.572 + 0.414 * sin(t)));
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var sun: f32 = length(p);
    col = pigment(0.048) * 0.8 * bell(6.0 * sun) + vec3f(1.82 * bell(14.0 * sun));
    col += enamel(sun - 0.146, 0.022, 0.024, t + 7.0 * p.x);

    // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
    var aura: f32 = 0.0;
    var nearest: f32 = 1000.0;
    var radial: f32 = 10.0;
    var span: f32 = 1.0;
    var z: f32 = 0.0;
    var flow: f32 = 0.0;
    var local: vec2f = vec2f(0.0);
    var prev: vec3f = pathPoint(0.0, t);
    for (var i: i32 = 1; i <= 103; i++) {
        var u: f32 = f32(i) / 103.0;
        var next: vec3f = pathPoint(TAU * u, t);
        var axis: vec2f = next.xy - prev.xy;
        // Skip spans outside the support of the widest halo.
        var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
        if (max(gapToBox.x, gapToBox.y) < 0.313) {
            var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
            var samplePos: vec3f = mix(prev, next, along);
            var offset: vec2f = p - samplePos.xy;
            var d: f32 = length(offset);
            var f: f32 = (f32(i - 1) + along) / 103.0;
            var width: f32 = (0.028 + 0.015 * bass) * (1.0 + 0.29 * samplePos.z);
            var gap: f32 = d - width;
            var falloff: f32 = 1.0 / (1.0 + 75.0 * dot(offset, offset));
            aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
            var score: f32 = gap - (0.013 + 0.056 * (1.0 - smoothstep(-0.014, 0.0, gap))) * samplePos.z;
            if (score < nearest) {
                nearest = score;
                radial = d / width;
                span = width;
                z = samplePos.z;
                flow = f;
                local = offset / width;
            }
        }
        prev = next;
    }
    var pixel: f32 = 2.0 / (resolution.y * zoom);
    var aa: f32 = max(0.018, 0.68 * pixel / span);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
    var key: f32 = max(0.0, 0.74 * front + dot(local, vec2f(-0.41, 0.53)));
    var specular: f32 = ridge(min(1.0, key));
    var pulseLight: f32 = ridge(cos(TAU * flow * 7.0 - 2.0 * t));
    var tint: f32 = 0.064 * sin(TAU * flow) + 0.051 * z;
    var weight: f32 = 0.19 + 0.92 * smoothstep(-0.69, 0.4, z);
    var tube: vec3f = pigment(tint) * (0.51 + 0.77 * front + 1.32 * specular);
    tube += pigment(tint + 0.177) * (0.54 + 1.41 * treble) * pulseLight;
    tube += vec3f(0.91 * specular + 0.54 * pulseLight * front);
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.066) * (0.32 + 0.54 * glow) * bell((radial - 1.0) / max(aa, 0.13));
    // A continuous halo follows arc length across strand boundaries.
    col += pigment(0.13 + 0.081 * sin(t + 3.0 * p.x)) * (0.21 + 1.24 * glow) * aura;
    col += pigment(tint) * (0.24 + 0.41 * glow) * (0.21 + pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
