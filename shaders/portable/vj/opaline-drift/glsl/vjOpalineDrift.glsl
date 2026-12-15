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

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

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
    vec3 v = 2.7 * d + vec3(0.45 * sin(t), 0.28 * cos(t), 0.48 * sin(2.0 * t));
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
        light += (vec3(0.35) + pigment(tint + seed)) * (0.34 + treble) * sparkle * bell(28.0 * length(q));
    }
    return light;
}

vec3 turn(vec3 q, float yaw, float pitch) {
    vec2 v = rot(q.xz, yaw);
    return vec3(v.x, rot(vec2(q.y, v.y), pitch));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 ray = normalize(vec3(p, 1.86));
    float yaw = 0.67 * sin(t) + 0.241 * cos(3.0 * t + mid);
    vec3 o = turn(vec3(0.38 * sin(2.0 * t), -0.21 - 0.34 * cos(t), -3.03), yaw, 0.32 + 0.321 * sin(2.0 * t));
    vec3 d = turn(ray, yaw, 0.32 + 0.321 * sin(2.0 * t));
    vec3 col = drift(ray * vec3(1.8, 0.68, 1.17), t, 0.067) * 0.238;
    // Accumulate iridescence through the curved bell and the spiral of tentacles.
    float tr = 1.0;
    vec3 light = vec3(0.0);
    float wave = 0.59 + 0.13 * sin(3.0 * t) + 0.27 * bass;
    // The bell and curling arms have compact support. Skip empty space
    // before evaluating either set of angular harmonics.
    float radialLimit = wave + 0.62;
    for (int i = 0; i < 61; i++) {
        float z = 1.43 + 0.048 * float(i);
        vec3 q = o + z * d;
        if (q.y > 1.38 || q.y < -1.89 || dot(q.xz, q.xz) > radialLimit * radialLimit) { continue; }
        float a = atan(q.x, q.z + 0.00001);
        float ring = length(q.xz);
        float lip = wave + 0.06 * cos(11.0 * a + 2.0 * t + 2.1 * q.y);
        float cap = length(vec2(ring, 1.38 * q.y)) - lip;
        float skin = bell(21.0 * cap) * smoothstep(-0.18, 0.018, q.y);
        float threads = crest(cos(16.0 * a + 2.7 * q.y));
        float y = min(q.y, 0.0);
        vec2 trail = q.xz + y * vec2(0.267 * cos(4.2 * y + t), 0.232 * sin(4.7 * y + t));
        float az = atan(trail.y, trail.x + 0.00001);
        float arm = length(trail) - (wave + 0.21 * sin(3.1 * y + 2.0 * t)) * exp(0.69 * y);
        float vein = 0.11 * sin(6.0 * az + 4.71 * y - t);
        float silk = bell(581.0 * (arm * arm + vein * vein)) * (1.0 - smoothstep(-0.16, 0.0, q.y)) * smoothstep(-1.87, -1.24, q.y);
        float core = bell(7.71 * length(q - vec3(0.0, 0.17, 0.0)));
        float support = 1.0 - smoothstep(radialLimit - 0.26, radialLimit, ring);
        support *= smoothstep(-1.89, -1.47, q.y) * (1.0 - smoothstep(0.87, 1.38, q.y));
        float density = skin * (0.044 + threads * 0.084) + 0.261 * silk + 0.47 * core;
        density *= support;
        vec3 ink = pigment(0.186 + 0.187 * sin(a * 3.0 + 3.2 * y + t));
        ink += pigment(0.941) * (0.39 + 0.77 * threads + 0.31 * mid);
        float pulse = crest(cos(11.0 * q.y + 3.0 * t + az * 2.0));
        light += tr * density * (ink * (1.18 + 0.86 * pulse) + vec3((0.47 + treble) * (pulse + threads)));
        tr *= 1.0 - min(0.79, density);
    }
    col = col * tr + light + pigment(0.171) * 0.071 * bell(2.61 * length(p));
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
