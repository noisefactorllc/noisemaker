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
    float braid = sin(4.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(11.0 * uv.y - t);
    float groove = bell(9.2 * braid);
    float lint = crest(cos(47.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    float diffuse = 0.53 + 0.43 * dot(n, normalize(vec3(-0.48, 0.83, -0.41)));
    float lamp = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    float sparks = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    vec3 metal = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + 0.16) * groove + 0.87 * lamp);
    metal += vec3(0.91, 0.88, 1.0) * (0.922 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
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



vec3 segment(float k, float t) {
    return vec3(0.047 * sin(1.34 * k - 3.0 * t), 0.526 - 0.161 * k, -0.126 - 0.128 * cos(0.7 * k - t));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 eye = vec3(0.0, 0.0, -3.31);
    vec3 ray = normalize(vec3(p, 2.06));
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.31);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 hub = vec3(0.14 * sin(3.0 * t), 0.11 * sin(2.0 * t + 0.4), 0.24 * cos(t));
    float surround = smoothstep(0.37, 1.81, length(cross(eye - hub, ray)));
    vec3 col = drift(ray, t, 0.376) * (0.29 + 0.37 * surround);
    for (int j = 0; j < 14; j++) {
        float z = float(j) * 0.389 + 4.962;
        vec3 pos = eye + z * ray;
        pos.x += 0.49 * sin(t + z * 0.346);
        float a = 3.7 * pos.x + 0.45 * sin(2.31 * pos.y + t);
        float radial = 2.91 + sin(pos.x * 2.341 + t) * sin(7.84 * pos.y + z);
        float f = radial - 3.67 - 0.937 * cos(5.0 * a + t + z) - 0.476 * cos(8.0 * a + z);
        float filaments = 8.0 * a + 3.0 * f - t;
        float contrast = 1.0 - smoothstep(0.71, 2.81, fwidth(filaments));
        float wisp = mix(0.15625, crest(cos(filaments)), contrast);
        col += pigment(0.376 + 0.213 + 0.131 * sin(z)) * (0.031 + 0.17 * wisp) * (0.13 + 0.87 * surround) * bell(4.2 * f);
    }
    float swing = -0.46 + 0.36 * sin(t - 1.37);
    float beat = cos(2.0 * t + 0.83 * sin(t));
    vec3 o = turn(eye - hub, swing, 0.33 * sin(2.0 * t));
    vec3 d = turn(ray, swing, 0.33 * sin(2.0 * t));
    float roll = 0.25 * sin(t - 0.19);
    o = vec3(rot(o.xy, roll), o.z);
    d = vec3(rot(d.xy, roll), d.z);
    // Every extremity lies inside this object-space sphere.
    vec4 hit = vec4(col, 99.0);
    if (length(cross(o, d)) <= 2.07) {
        for (int j = 0; j < 2; j++) {
            float s = 2.0 * float(j) - 1.0;
            // The hinge turns through depth. Resolve the far wing against the thorax.
            for (int i = 0; i < 3; i++) {
                float k = float(i);
                float hinge = 0.092 + 0.22 * k + 0.36 * sin(t + k) - 0.61 * 0.18;
                float fan = -0.811 - 0.263 * k + 0.398 * beat + 0.39 * 0.24;
                vec3 span = vec3(s * cos(hinge), 0.0, sin(hinge));
                vec3 up = vec3(0.0, 1.0, 0.0);
                vec3 axis = span * cos(fan) + up * sin(fan);
                vec3 rib = up * cos(fan) - span * sin(fan);
                vec3 root = segment(1.0 + 1.5 * k, t) + vec3(0.057 * s, 0.0, 0.051);
                vec3 rad = vec3(0.76 - 0.134 * k, 0.291 - 0.048 * k, 0.164 - 0.043 * k);
                hit = jewel(hit, o, d, root + rad.x * axis * 0.93, axis, rib, rad, 0.342 + 0.144 * k, t, 0.31);
            }
            // Three pairs of legs fold under the armour.
            for (int leg = 0; leg < 3; leg++) {
                float k = float(leg);
                float a = 1.061 - 0.977 * k + 0.27 * cos(2.0 * t + 3.14159 * k + 1.5708 * s);
                vec3 axis = normalize(vec3(s * cos(a), sin(a), 0.35));
                vec3 root = segment(1.0 + 2.0 * k, t) + vec3(0.046 * s, 0.0, 0.067);
                vec3 toe = normalize(vec3(s * 0.91, sin(a) - 0.71, 0.18 * sin(2.0 * t + 3.14159 * k + 1.5708 * s)));
                vec3 knee = root + axis * 0.78;
                hit = jewel(hit, o, d, root + axis * 0.39, axis, normalize(cross(axis, vec3(0.0, 0.0, 1.0))), vec3(0.42, 0.056, 0.061), 0.316, t, 0.0);
                hit = jewel(hit, o, d, knee + toe * 0.22, toe, normalize(cross(toe, vec3(0.0, 0.0, 1.0))), vec3(0.256, 0.038, 0.03), 0.13, t, 0.0);
            }
            vec3 head = segment(0.0, t);
            vec3 start = head + vec3(0.091 * s, 0.0, 0.0);
            for (int i = 0; i < 5; i++) {
                float k = 0.2 * float(i + 1);
                float curl = 0.35 + 0.106 * sin(3.0 * t + s);
                vec3 tip = head + vec3(s * (0.091 + curl * k * k), 0.49 * k, -0.22 * k);
                vec3 antenna = normalize(tip - start);
                vec3 normal = normalize(cross(antenna, vec3(0.0, 0.0, 1.0)));
                hit = jewel(hit, o, d, 0.5 * (start + tip), antenna, normal, vec3(0.57 * length(tip - start), 0.017, 0.019), 0.123, t, 0.0);
                start = tip;
            }
            hit = bead(hit, o, d, start, vec3(0.036), 0.123, t);
        }
        for (int i = 0; i < 9; i++) {
            float k = float(i);
            float r = 0.141 + 0.094 * sin(0.37 * k + 0.51);
            vec3 centre = segment(k, t);
            hit = bead(hit, o, d, centre, vec3(r, 0.146, r), 0.414 + 0.043 * sin(k + t), t);
        }
    }
    col = hit.rgb + pigment(0.876) * (0.157 + 0.24 * 0.18) * bell(1.63 * length(p));
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
