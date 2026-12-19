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

vec2 vault(vec3 pos, float t) {
    // Every rim and stud lies outside the inscribed cylinder.
    float clearance = 1.257 - length(pos.xy);
    if (clearance > 0.41) { return vec2(clearance, clearance + 0.19); }
    float k = floor(pos.z / 2.24 + 0.5);
    float z = pos.z - k * 2.24;
    vec2 q = rot(pos.xy, 0.097 * cos(t + 0.41 * k));
    float a = atan(q.y, q.x + 0.00001);
    float radius = length(q);
    float profile = 1.837 + 0.146 * cos(16.0 * a + t + 1.23 * sin(2.0 * t - 1.03 * k)) + 0.093 * sin(k - t);
    float contour = radius - profile;
    float race = abs(contour) - 0.132 - 0.064 * 0.18;
    float hoop = min(max(race, abs(z) - 0.156), length(vec2(race, abs(z) - 0.151)) - 0.036);
    float lip = length(vec2(contour + 0.294, z + 0.133)) - 0.042;
    float joint = TAU * cell(a * 16.0 / TAU) / 16.0;
    float stud = length(vec3(radius * sin(joint), contour + 0.198, z)) - 0.133;
    float post = length(vec2(joint * radius, contour - 0.27)) - 0.061;
    post = max(post, abs(z) - 2.24 * 0.427);
    float surface = min(min(hoop, lip), min(stud, post));
    float safe = 2.24 * 0.573 - abs(z);
    vec2 nearby = vec2(min(surface, safe), min(lip, stud));
    return mix(nearby, vec2(clearance, clearance + 0.19), smoothstep(0.11, 0.41, clearance));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ro = vec3(0.089 + 0.081 * sin(2.0 * t), 0.23, -1.32 + 0.461 * sin(t));
    vec3 rd = normalize(vec3(rot(p, 0.0), 1.31));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 directEye = ro;
    vec3 directRay = rd;
    float pool = 0.0;
    float splash = 0.0;
    float water = 99.0;
    if (ro.y > -0.76 && rd.y < -0.00001) { water = (ro.y + 0.76) / -rd.y; }
    float z = 0.026;
    float mist = 0.0;
    float light = 0.0;
    vec2 s = vec2(1.0);
    float width = 0.001;
    for (int i = 0; i < 60; i++) {
        vec3 pos = ro + rd * z;
        s = vault(pos, t);
        width = max(0.00092, 0.57 * z / (resolution.y * zoom));
        if (s.x < width || z > 23.0) { break; }
        mist += bell(13.0 * s.x) * s.x;
        light += bell(23.0 * s.y) * s.x;
        float advance = max(0.0007, s.x * 0.55);
        // Walk the direct ray before reflecting. An arch in front of
        // the water must win even on rays aimed below the horizon.
        if (pool == 0.0 && z + advance >= water) {
            vec3 impact = ro + water * rd;
            vec2 q = impact.xz;
            // Let discrete impacts send widening rings through the reflection.
            vec2 tile = q * 2.76;
            vec2 xy = floor(tile + vec2(0.5));
            float offset = fract(dot(xy, vec2(0.391, 0.651)));
            vec2 delta = tile - xy - 0.11 * sin(vec2(37.0, 13.0) * offset);
            float r = length(delta);
            float age = fract(3.0 * t / TAU + offset);
            float strength = sin(3.14159265 * age);
            strength *= strength * (1.0 - smoothstep(0.22, 0.389, r));
            float frequency = 66.0 * (r - 0.34 * age);
            float widthOnWater = water * 2.76 / (max(-rd.y, 0.024) * resolution.y * zoom);
            float resolved = 1.0 - smoothstep(0.021, 0.103, widthOnWater);
            splash = resolved * strength * bell(0.41 * frequency);
            vec2 slope = delta / max(0.01, r) * cos(frequency) * strength * resolved;
            // Long swells refract both the gate and the falling sheets beyond it.
            float swell = 2.0 * t + 2.41 * q.y + 0.81 * sin(3.1 * q.x - t);
            slope += 0.34 * sin(3.9 * q + vec2(2.0 * t, -t));
            slope += vec2(0.21 * cos(swell - 1.31 * q.x), 0.53 * sin(swell));
            vec2 tilt = slope * (0.086 + 0.143 * 0.18);
            float rise = max(0.001, -rd.y + tilt.y);
            rd = normalize(vec3(rd.x + tilt.x, rise, rd.z));
            ro = impact - water * rd;
            pool = 1.0;
            z = water;
        } else {
            z += advance;
        }
    }
    vec3 col = drift(rd, t, 0.131) * 0.6 + pigment(0.131 + 0.18) * bell(10.0 * length(rd.xy));
    if (z < 23.0 && s.x < width) {
        vec3 pos = ro + rd * z;
        float eps = max(0.001, width * 0.64);
        vec2 e = vec2(eps, -eps);
        vec3 raw = e.xyy * vault(pos + e.xyy, t).x + e.yyx * vault(pos + e.yyx, t).x
            + e.yxy * vault(pos + e.yxy, t).x + e.xxx * vault(pos + e.xxx, t).x;
        vec3 n = raw / max(length(raw), 0.0000001);
        vec3 refl = reflect(rd, n);
        float a = atan(pos.y, pos.x + 0.00001);
        float rim = 1.0 - abs(dot(rd, n));
        float etch = crest(cos(74.0 * a + 11.0 * sin(6.0 * a + 3.0 * pos.z) + 53.0 * pos.z));
        float fire = crest(cos(5.0 * a - 3.0 * t + pos.z * 1.37));
        float tint = 0.131 + 0.155 * sin(4.0 * a + t + 1.37 * pos.z);
        float stamp = 1.0 - smoothstep(0.003, 0.021, s.y);
        vec3 coat = 0.32 * drift(refl, t, tint);
        coat += pigment(tint) * (0.19 + etch * 0.48 + 0.16 * n.y + 0.29 * rim);
        coat += pigment(tint + 0.39) * (0.69 + fire + 0.16) * stamp;
        coat += vec3(crest(rim) * 0.36 + crest(cos(5.0 * refl.x + 3.0 * refl.z - t)) * 0.59);
        col = mix(col, coat, exp(-0.056 * z));
    }
    col += pigment(0.131 + 0.16) * mist * 0.163 + pigment(0.131 + 0.39) * light * (0.653 + glow);
    col *= 1.0 - 0.36 * pool;
    col += (pigment(0.841) + vec3(0.24)) * splash * (0.51 + 0.16);
    for (int j = 0; j < 3; j++) {
        float k = float(j) + 1.0;
        // Both ray segments advance along the same depth axis. Intersect a
        // sheet on the reflected segment only after crossing the water.
        float planeZ = -0.29 + 1.51 * float(j);
        if (abs(directRay.z) < 0.0001) { continue; }
        float planeDepth = (planeZ - directEye.z) / directRay.z;
        vec3 rainPos = directEye + directRay * planeDepth;
        float transmission = 1.0;
        if (pool > 0.0 && planeDepth > water) {
            if (abs(rd.z) < 0.0001) { continue; }
            planeDepth = (planeZ - ro.z) / rd.z;
            rainPos = ro + rd * planeDepth;
            transmission = 0.64;
        }
        if (planeDepth < 0.001 || planeDepth >= z) { continue; }
        float visible = smoothstep(0.001, 0.29, planeDepth) * smoothstep(0.0, 0.12, z - planeDepth);
        float gust = sin(t - 1.72 * k + 1.53 * rainPos.y);
        float lane = 10.6 * rainPos.x + 0.48 * gust + 0.71 * rainPos.y;
        float id = floor(lane + 0.5);
        float fall = 1.63 * rainPos.y + (9.0 - k) * t / TAU;
        fall += 0.24 * sin(9.34 * id) + 0.61 * sin(id * 3.72 - t) + 0.18 * sin(2.0 * t - 1.14 * k + id);
        float stream = fract(fall + 0.24) - 0.24;
        float trail = smoothstep(-0.09, 0.041, stream) * (1.0 - smoothstep(0.14, 0.54, stream));
        float line = lane - id;
        float footprint = 16.2 * planeDepth * rigFov() / (resolution.y * zoom * abs(directRay.z));
        float spread = max(0.058, footprint);
        float streak = (0.058 / spread) * bell(line / spread) * (1.0 - smoothstep(0.29, 0.5, abs(line)));
        float glint = 0.59 + 0.41 * cos(4.0 * t - 0.93 * id + 1.7 * k);
        float head = bell(19.0 * stream) * (1.0 - smoothstep(0.09, 0.23, abs(stream)));
        vec3 rain = pigment(0.519 + 0.123 * k) * (0.51 + 0.16 + glint) * trail;
        rain += (vec3(0.37) + pigment(0.63 + 0.09 * k)) * (0.41 + glint) * head;
        col += rain * (visible * streak * transmission);
    }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
