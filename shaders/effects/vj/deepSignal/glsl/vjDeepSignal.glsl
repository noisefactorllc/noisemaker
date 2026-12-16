#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
out vec4 fragColor;

const float TAU = 6.28318530718;

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // The upper and lower wavefronts travel in opposition around a live carrier.
    float advance = (13.0 * t + 1.51 * sin(3.0 * t)) / TAU;
    float roll = 0.19 * cos(2.0 * t);
    vec2 eye = p * cos(roll) + vec2(-p.y, p.x) * sin(roll) - vec2(0.26 * sin(2.0 * t), 0.104 * cos(3.0 * t));
    float impulse = ridge(cos(4.0 * eye.x - 4.0 * t));
    float carrier = eye.y - (0.016 + 0.059 * impulse + 0.018 * bass) * sin(21.0 * eye.x - 5.0 * t);
    col = pigment(0.126) * (0.013 + 0.34 * bell(6.0 * carrier));
    vec2 mast = eye - vec2(0.37 * sin(2.0 * t), 0.0);
    float radius = (0.163 + 0.052 * bass) * (1.0 + 0.218 * sin(t + 0.29));
    float orb = length(mast) - radius;
    vec2 lens = mast / radius;
    float sag = sqrt(max(0.0,1.0 - dot(lens,lens)));
    vec3 normal = vec3(lens,sag);
    vec3 reflected = 2.0 * normal * sag - vec3(0.0,0.0,1.0);
    vec2 refracted = eye - mast * (0.53 + 1.82 * sag);
    float bent = refracted.y - (0.016 + 0.059 * impulse + 0.018 * bass) * sin(21.0 * refracted.x - 5.0 * t);
    float caustic = bell(11.0 * (reflected.y - 0.22 * sin(6.0 * reflected.x - t * 3.0)));
    float glint = ridge(dot(reflected,vec3(-0.57,0.804,0.161)));
    col += (pigment(-0.096) + vec3(0.39)) * bell(5.86 * orb) * (0.72 + impulse);
    vec3 glass = pigment(0.39 + 0.13 * sag) * (0.07 + 0.21 * sag + 0.8 * caustic + 0.47 * (1.0 - sag));
    glass += (pigment(-0.124) + vec3(0.48)) * (0.63 + impulse) * bell(88.0 * bent) + vec3(3.2 * glint);
    col += neon(carrier, 0.004, -0.113) * (0.21 + 0.95 * impulse);
    col = mix(glass,col,smoothstep(-0.005,0.004,orb));
    col += neon(orb, 0.004, 0.377) * (0.32 + impulse);
    for (int i = 0; i < 8; i++) {
        float z = (7.0 - float(i) + fract(-advance)) / 8.0;
        float gate = smoothstep(0.0, 0.13, z) * (1.0 - smoothstep(0.762, 1.0, z));
        float yaw = 0.271 * sin(t + z * 6.3);
        float denom = max(0.41,1.0 + yaw * eye.x);
        vec2 q = eye * exp(4.36 * z - 1.53) / denom + vec2(0.43 * cos(2.0 * t + 9.1 * z), 0.0);
        float bank = smoothstep(-0.13, 0.13, q.y);
        float rollPhase = 3.0 * t + 9.7 * z;
        float x = q.x * (1.0 - 2.0 * bank);
        float pulseWave = ridge(cos(3.7 * x - 4.0 * t + 10.7 * z));
        float wave = 0.14 * sin(3.21 * x + rollPhase) + 0.041 * sin(9.4 * x - 2.0 * t + 7.0 * z);
        float gap = 0.57 + 0.19 * mid + wave - (0.088 + 0.115 * bass) * pulseWave;
        float d = abs(q.y) - gap;
        float tide = 0.11 + 0.063 * sin(9.0 * x + 3.0 * t - 5.0 * z);
        float light = 4.8 * x + rollPhase;
        float tint = mix(0.214, -0.089, bank);
        float bars = cell(8.0 * q.x) * 0.125;
        float bar = max(abs(bars) - 0.009, abs(d - tide) - tide);
        float spike = length(vec2(bars, d - 2.0 * tide));
        vec3 trace = pigment(tint) * (0.29 + 0.53 * pulseWave) * bell(5.6 * (d - 0.126));
        trace += enamel(d, 0.026 + 0.019 * bass, tint, light) * 0.68;
        trace += neon(bar, 0.005, tint + 0.093) * (0.15 + 0.47 * pulseWave);
        trace += neon(spike, 0.01 + 0.009 * treble, -0.45) * (0.34 + 0.95 * pulseWave);
        trace += neon(d + 0.089 + 0.047 * sin(19.0 * x - 3.0 * t), 0.005, tint) * (0.32 + 0.47 * treble);
        float dotTrack = length(vec2(bars, d + 0.167 + 0.032 * sin(x * 12.0 - 3.0 * t)));
        trace += neon(dotTrack, 0.007, tint + 0.09) * (0.19 + 0.66 * pulseWave);
        float mesh = ridge(cos(61.0 * q.x)) * ridge(cos(74.0 * d));
        trace += pigment(tint + 0.043) * mesh * bell(4.6 * d) * (0.16 + 0.63 * pulseWave);
        float span = 1.0 - smoothstep(1.9, 3.81, abs(q.x));
        float wall = smoothstep(-0.065, 0.07, d) * (1.0 - smoothstep(0.23, 0.39, d));
        col *= 1.0 - 0.88 * gate * wall * span;
        float seam = cell(12.0 * x);
        float spire = d + 0.26 * ridge(cos(5.23 * floor(12.0 * x + 0.5) + 5.72 * z));
        float basalt = smoothstep(-0.06, 0.0, spire) * smoothstep(0.46, 0.65, 1.0 - abs(seam)) * bell(5.8 * d);
        col *= 1.0 - gate * 0.87 * basalt * span;
        float curve = sqrt(max(0.0,1.0 - 5.12 * seam * seam));
        float cap = bell(63.0 * (spire + 0.029 * curve));
        float hit = bell(8.0 * (seam - curve * 0.31 + yaw * 0.36));
        trace = trace * (0.49 + 0.28 * pulseWave) + pigment(tint) * basalt * (hit * 1.16 + 0.15 * curve + 0.86 * cap);
        col += gate * (1.21 - z) * trace * span;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            float layerNo = floor(fract((8.0 * z + advance + 0.25) / 13.0) * 13.0);
            vec2 dustGrid = q * 5.9 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
            vec3 tileSeed = vec3(floor(dustGrid), layerNo);
            vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
            vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
            float radiusDust = 0.041 * (0.43 + 0.86 * flicker.z);
            float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            float profile = (length(speck)) / (radiusDust + blur);
            float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            float twinkle = smoothstep(0.43, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.125) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
