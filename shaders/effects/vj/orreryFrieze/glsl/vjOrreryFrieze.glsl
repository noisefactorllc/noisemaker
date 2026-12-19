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

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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

vec3 turn(vec3 q, float yaw, float pitch) {
    vec2 v = rot(q.xz, yaw);
    return vec3(v.x, rot(vec2(q.y, v.y), pitch));
}

// A local orthonormal frame gives the same ray parameter for every shell.
// Intersect the scaled sphere and transform its normal by the inverse radii.
vec4 jewel(vec4 under, vec3 origin, vec3 ray, vec3 centre, vec3 axis, vec3 across, vec3 radii, float tint, float t) {
    vec3 w = cross(axis, across);
    vec3 p = origin - centre;
    vec3 ro = vec3(dot(p, axis), dot(p, across), dot(p, w)) / radii;
    vec3 rd = vec3(dot(ray, axis), dot(ray, across), dot(ray, w)) / radii;
    float inv = 1.0 / dot(rd, rd);
    float along = -dot(rd, ro) * inv;
    if (along <= 0.0) { return under; }
    vec3 foot = ro + along * rd;
    float disc = 1.0 - dot(foot, foot);
    if (disc <= 0.0) { return under; }
    float chord = sqrt(disc * inv);
    float depth = along - chord;
    if (depth > under.w || depth < 0.0) { return under; }
    vec3 uv = foot - chord * rd;
    vec3 local = uv / radii;
    vec3 n = normalize(local.x * axis + local.y * across + local.z * w);
    float facing = max(0.0, -dot(n, ray));
    vec3 r = reflect(ray, n);
    float view = 1.0 - facing;
    float bend = dot(uv, vec3(2.73, 6.12, 1.82));
    float braid = sin(27.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(39.0 * uv.y - t);
    float groove = bell(9.2 * braid);
    float lint = crest(cos(43.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    float diffuse = 0.53 + 0.43 * dot(n, normalize(vec3(-0.48, 0.83, -0.41)));
    float lamp = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    float sparks = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    vec3 metal = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + 0.16) * groove + 0.87 * lamp);
    metal += vec3(0.91, 0.88, 1.0) * (0.388 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4(metal, depth);
}

vec4 bead(vec4 under, vec3 o, vec3 d, vec3 centre, vec3 radii, float tint, float t) {
    return jewel(under, o, d, centre, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), radii, tint, t);
}



void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ray = normalize(vec3(p, 2.13));
    vec3 ro = vec3(0.26 + 0.113 * cos(t), 0.069 * sin(2.0 * t), -3.2);
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.2);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 col = drift(ray, t, 0.622) * 0.67;
    vec4 hit = vec4(col, 100.0);
    for (int i = 0; i < 5; i++) {
        float k = float(i) - 2.0;
        float wave = t - 1.14 * k + 0.62 * sin(2.0 * t - 1.71 * k);
        vec3 centre = vec3(k * 1.723, 0.348 * sin(wave), 0.713 * cos(wave));
        vec3 o = turn(ro - centre, 0.651 * sin(t + k), 0.517 * cos(wave));
        vec3 d = turn(ray, 0.651 * sin(t + k), 0.517 * cos(wave));
        hit = bead(hit, o, d, vec3(0.0), vec3(0.326 + 0.137 * 0.18), 0.579 + 0.213 * k, t);
        for (int j = 0; j < 3; j++) {
            float f = float(j);
            float a = wave + f * 2.09;
            vec3 eye = turn(o, 0.617 * f + 0.28 * cos(a + 0.24), 0.823 * sin(a));
            vec3 dir = turn(d, 0.617 * f + 0.28 * cos(a + 0.24), 0.823 * sin(a));
            float radius = 0.57 + 0.243 * f + 0.1 * sin(2.0 * wave - 1.21 * f);
            vec2 spin = rot(vec2(radius, 0.0), a * (f + 1.0));
            hit = bead(hit, eye, dir, vec3(spin, 0.0), vec3(0.129 + 0.043 * 0.16), 0.158 + f * 0.166, t);
            // Intersect each inclined brass track from both sides.
            if (abs(dir.z) < 0.003) { continue; }
            float z = -eye.z / dir.z;
            if (z < 0.0 || z >= hit.a) { continue; }
            vec2 uv = eye.xy + z * dir.xy;
            float groove = length(uv) - radius;
            float theta = atan(uv.y, uv.x + 0.00001);
            float stud = crest(cos(23.0 * theta - t));
            float h = 0.021 + 0.021 * stud;
            if (abs(groove) < h) {
                float glint = crest(cos(2.36 * groove / h + 2.0 * theta + t));
                vec3 band = pigment(0.143 + f * 0.061) * (0.47 + 0.616 * stud + 0.72 * glint);
                hit = vec4(band + vec3(0.81 * glint), z);
            }
        }
    }
    col = hit.rgb;
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
