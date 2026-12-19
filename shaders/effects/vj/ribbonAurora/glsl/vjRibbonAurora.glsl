#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float TAU = 6.28318530718;

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float crest(float x) {
    float u = clamp(x, 0.0, 1.0);
    float q = u * u * u;
    return q * q;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Continuous caustics in world space keep the reflected pattern attached.
float cascade(vec3 point, float t) {
    vec3 q = point;
    float f = 0.0;
    float a = 0.58;
    for (int i = 0; i < 4; i++) {
        q = q.yzx * 1.73 + sin(q.zxy + t) * 0.91 + vec3(0.81, 1.39, 2.62);
        f += a * dot(sin(q), cos(q.yzx)) * 0.47;
        a *= 0.56;
    }
    return f;
}

vec3 drift(vec3 d, float t, float tint) {
    vec3 v = 2.7 * d + vec3(0.19 * sin(2.0 * t + 1.56 * d.y), 0.28, 0.57 * sin(t - 1.83 * d.x));
    float a = cascade(v, t);
    float b = cascade(v * 1.86 + a, -t);
    float dust = bell(5.71 * (d.y + 0.53 * a - 0.27 * b));
    vec3 light = pigment(tint + 0.18 * b) * (0.17 + 0.14 * a + 0.48 * dust);
    light += pigment(tint + 0.41 + 0.13 * a) * (0.21 + 0.55 * dust) * (0.34 + b * b);
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        vec2 grid = d.xy * (31.0 + 46.0 * k) + vec2(sin(k + t), cos(t - k)) * (1.21 + k * 0.81);
        vec2 id = floor(grid);
        float seed = fract(dot(id, vec2(0.43521, 0.7813)) + 0.076 * k);
        vec2 off = 0.5 + 0.33 * sin(vec2(131.0, 248.0) * seed);
        vec2 q = fract(grid) - off;
        float sparkle = crest(cos(41.0 * seed - t));
        light += (vec3(0.35) + pigment(tint + seed)) * (0.34 + 0.16) * sparkle * bell(28.0 * length(q));
    }
    return light;
}

float terrain(vec2 v, float t) {
    vec2 q = v;
    float h = 0.0;
    float s = 0.52;
    for (int i = 0; i < 5; i++) {
        float x = sin(q.x) * cos(q.y) + 0.39 * sin(1.86 * q.y + sin(q.x * 0.74));
        h += s * (1.0 - abs(x));
        q = vec2(1.38 * q.x + 1.12 * q.y, -1.12 * q.x + 1.38 * q.y) + vec2(10.64, 2.74);
        s *= 0.499;
    }
    float bank = smoothstep(0.12, 3.49, abs(v.x - 0.86 * sin(v.y * 0.61 + 0.43 * sin(t))));
    return 0.11 * h + (2.84 + 0.48 * 0.18) * h * h * bank - 0.17;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ro = vec3(0.16 * sin(2.0 * t), 0.953, -2.31 + 0.52 * cos(t));
    vec3 rd = normalize(vec3(p.x, p.y - 0.117, 1.39));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 sun = normalize(vec3(0.39 * cos(t), 0.237 + 0.11 * sin(t), 1.0));
    float halo = length(rd - sun);
    vec3 col = drift(rd, t, 0.61) * 0.41;
    // Trace the folds of a luminous curtain through the sky above the valley.
    if (ro.y + 10.58 * rd.y > 1.46) {
        for (int j = 0; j < 24; j++) {
            float k = 1.38 + 0.4 * float(j);
            vec3 pos = ro + rd * k;
            if (pos.y <= 1.46) { continue; }
            float path = pos.z + 1.3 * sin(1.83 * pos.x - t) + 0.57 * sin(pos.x * 3.31 + t * 2.0) - (2.3 + 1.61 * 0.24);
            float height = pos.y - 2.41 - 0.71 * sin(0.8 * pos.x + t + 0.47 * cos(1.1 * pos.z - 2.0 * t));
            float streak = 0.53 + 0.376 * cos(16.0 * pos.x + 0.67 * pos.y - 3.0 * t + 1.67 * sin(t - 1.67 * pos.x + 1.1 * pos.z));
            float veil = bell(2.27 * path) * smoothstep(-0.24, 0.113, height) * exp(-max(height, 0.0) * 0.67);
            col += (pigment(0.071 + height * 0.113) + vec3(0.047)) * veil * (0.51 + streak * (0.531 + 0.16));
        }
    }
    float z = 0.12;
    float err = 1.0;
    float previous = z;
    // Bound the crest by the sum of the terrain amplitudes and its square.
    float ceiling = 0.11 * 1.007 + (2.84 + 0.48 * 0.18) * 1.015 - 0.17;
    for (int i = 0; i < 69; i++) {
        vec3 pos = ro + z * rd;
        if (z > 32.0 || pos.y > ceiling) { break; }
        err = pos.y - terrain(pos.xz, t);
        if (err < 0.0) { break; }
        previous = z;
        z += max(0.051 + 0.013 * z, 0.39 * err);
    }
    if (err < 0.0) {
        for (int j = 0; j < 6; j++) {
            float probe = 0.5 * (previous + z);
            vec3 pos = ro + probe * rd;
            if (pos.y < terrain(pos.xz, t)) { z = probe; } else { previous = probe; }
        }
        vec3 pos = ro + z * rd;
        vec2 q = pos.xz;
        vec2 ep = vec2(0.003 + 1.12 * z / (resolution.y * zoom), 0.0);
        vec3 n = normalize(vec3(terrain(q - ep, t) - terrain(q + ep, t), 2.0 * ep.x, terrain(q - ep.yx, t) - terrain(q + ep.yx, t)));
        vec3 r = reflect(rd, n);
        float light = max(0.0, dot(n, sun));
        float spark = crest(dot(r, sun));
        float grit = cascade(pos * 4.6, t);
        float snow = smoothstep(0.49, 1.31, n.y * 0.78 + pos.y + grit * 0.24);
        float ice = crest(sin(q.x * 7.0 + 6.0 * q.y + 7.18 * grit));
        vec3 surface = pigment(0.28 + 0.051 * grit) * (0.19 + 0.47 * light + 0.213 * snow);
        surface += vec3(0.58, 0.81, 0.97) * snow * (0.183 + 0.63 * light);
        surface += pigment(0.111 + 0.119 * r.y) * (0.93 * spark + 0.29 * ice * (0.36 + 0.16)) * (1.0 - snow);
        col = mix(col, surface, exp(-0.053 * z));
    }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
