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
    return 0.49 * h + (2.37 + 0.36 * 0.18) * bank * h * h - 0.46;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ro = vec3(0.12 * sin(3.0 * t), 1.06 + 0.11 * sin(2.0 * t), -2.21 + 0.42 * cos(t));
    vec3 rd = normalize(vec3(p.x, p.y - 0.239, 1.39));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 sun = normalize(vec3(0.39 * cos(t), 0.237 + 0.11 * sin(t), 1.0));
    float halo = length(rd - sun);
    float cloud = cascade(rd * vec3(2.47, 8.9, 3.0), t);
    vec3 col = pigment(0.017 + 0.06 * cloud) * (0.31 + cloud * 0.37) + pigment(0.084) * bell(2.68 * halo);
    col += vec3(1.0, 0.48, 0.16) * (3.43 * bell(9.0 * halo) + 1.6 * bell(21.0 * halo));
    float z = 0.12;
    float err = 1.0;
    float previous = z;
    // Bound the crest by the sum of the terrain amplitudes and its square.
    float ceiling = 0.49 * 1.007 + (2.37 + 0.36 * 0.18) * 1.015 - 0.46;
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
        vec2 flow = q * vec2(2.37, 1.72) + vec2(sin(t - 0.91 * q.y), cos(2.0 * t + 0.76 * q.x)) * (0.58 + 0.24);
        flow += 0.37 * sin(flow.yx * 2.32 + t + grit * 0.38 + 0.81 * sin(1.89 * grit - 2.0 * t));
        float gap = abs(sin(flow.x) * cos(flow.y) + 0.318 * sin(3.69 * flow.y + t));
        float crack = bell((11.7 - 5.3 * 0.18) * gap);
        float heat = (0.113 + 2.22 * crack) * exp(-max(pos.y + 0.18, 0.0) * 2.76);
        vec3 surface = pigment(0.679 + 0.06 * grit) * (0.049 + 0.113 * light + 0.15 * spark);
        surface += pigment(0.048 + 0.034 * grit) * (heat + light * 0.38 + 0.18 * spark);
        surface += vec3(1.0, 0.61, 0.13) * heat * heat * (0.41 + 0.51 * 0.16);
        col = mix(col, surface, exp(-0.039 * z));
    }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
