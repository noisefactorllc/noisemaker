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
vec4 jewel(vec4 under, vec3 origin, vec3 ray, vec3 centre, vec3 axis, vec3 across, vec3 radii, float tint, float t, float marking) {
    vec3 w = cross(axis, across);
    vec3 p = origin - centre;
    // The longest semi-axis bounds the whole surface. Reject rays
    // outside that sphere before entering the ellipsoid frame.
    vec3 miss = cross(p, ray);
    float bound = max(radii.x, max(radii.y, radii.z));
    if (dot(miss, miss) > bound * bound) { return under; }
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
    float braid = sin(8.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(15.0 * uv.y - t);
    float groove = bell(9.2 * braid);
    float lint = crest(cos(53.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    float diffuse = 0.53 + 0.43 * dot(n, normalize(vec3(-0.48, 0.83, -0.41)));
    float lamp = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    float sparks = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    vec3 metal = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + 0.16) * groove + 0.87 * lamp);
    metal += vec3(0.91, 0.88, 1.0) * (0.846 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    if (marking > 0.0) {
        vec2 eye = vec2(1.63 * (uv.x - 0.38), uv.y);
        float ring = length(eye) + 0.025 * sin(12.0 * uv.x + t);
        float radials = crest(cos(17.0 * atan(eye.y, eye.x + 0.00001) + 23.0 * ring + t));
        float spokes = bell(12.0 * cell(11.0 * (uv.x + 0.34 * abs(uv.y)) + braid * 0.12));
        vec3 corona = pigment(tint + 0.31 + 0.17 * ring) * (0.41 + radials + 0.49 * groove);
        corona += pigment(tint - 0.16) * (bell(28.0 * (ring - 0.36)) + bell(48.0 * (ring - 0.55))) * 1.51;
        metal += pigment(tint + 0.08) * spokes * (0.31 + 0.49 * 0.16);
        metal = mix(metal, corona * smoothstep(0.09, 0.21, ring) + vec3(0.92 * lamp), (1.0 - smoothstep(0.45, 0.64, ring)) * marking);
    }
    return vec4(metal, depth);
}

vec4 bead(vec4 under, vec3 o, vec3 d, vec3 centre, vec3 radii, float tint, float t) {
    return jewel(under, o, d, centre, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), radii, tint, t, 0.0);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ray = normalize(vec3(p, 2.08));
    vec3 rayEye = vec3(0.0, 0.79, -3.27);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.27);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float yaw = 0.157 * sin(2.0 * t);
    float tilt = 0.28 + 0.18 * cos(t);
    vec3 o = turn(rayEye, yaw, tilt);
    vec3 d = turn(ray, yaw, tilt);
    vec4 hit = vec4(drift(ray, t, 0.342) * 0.62, 100.0);
    // Nested, independently opening rows sit on a curved crown.
    for (int i = 0; i < 36; i++) {
        float row = floor(float(i) / 12.0);
        float k = float(i) - row * 12.0 - 5.5;
        float fan = 0.219 + 0.091 * 0.18 + 0.057 * sin(t + 0.53 * row);
        float a = k * fan + 0.062 * sin(k - 2.0 * t - 1.73 * row) + 0.109 * row;
        float roll = 0.383 * cos(a + 2.0 * t + 1.12 * sin(t - 0.69 * k + 1.68 * row)) - 0.314 * row + 0.21 * 0.24;
        vec3 axis = vec3(sin(a) * cos(roll), cos(a) * cos(roll), sin(roll));
        vec3 across = vec3(cos(a), -sin(a), 0.0);
        float scale = 1.0 - 0.254 * row;
        vec3 root = vec3(0.0, 0.0, 0.139 - 0.19 * row);
        vec3 centre = root + axis * scale * (1.31 + 0.22 * sin(k * 0.54 + 2.0 * t - 1.37 * row));
        vec3 r = scale * vec3(0.786, 0.229 + 0.039 * 0.16, 0.102);
        hit = jewel(hit, o, d, centre, axis, across, r, 0.402 + k * 0.021 + 0.08 * row, t + k, 1.0);
    }
    hit = bead(hit, o, d, vec3(0.0, 0.0, -0.45), vec3(0.389), 0.54, t);
    vec3 col = hit.rgb;
    if (hit.w > 50.0) {
        float polar = atan(p.y + 0.52, p.x + 0.00001);
        float radial = length(p + vec2(0.0, 0.52));
        float rays = crest(cos(42.0 * polar + 5.07 * radial - t)) * bell(2.72 * (radial - 1.3));
        col += pigment(0.49 + 0.137 * sin(6.0 * polar + t)) * (0.13 + 0.77 * rays);
    }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
