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

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
vec3 pinlights(vec2 uv, float scale, float t, float tint, float defocus) {
    vec2 q = uv * scale;
    vec2 id = floor(q);
    float depth = seedAt(id);
    float orbit = TAU * seedAt(id + vec2(11.0, 27.0));
    vec2 center = vec2(0.17) + 0.66 * vec2(seedAt(id + vec2(97.0, 0.0)), seedAt(id - vec2(23.0, 79.0)));
    vec2 wind = vec2(cos(orbit + t), sin(orbit + 2.0 * t));
    vec2 delta = fract(q) - center - 0.076 * wind;
    float d = length(delta);
    float dotSize = 0.013 + 0.012 * depth;
    float aperture = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    float normalized = d / aperture;
    float transmission = dotSize / aperture;
    float glint = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    float brightness = 8.0 * depth * depth * depth * glint * transmission * transmission;
    float light = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    float rays = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3(0.32)) * light * brightness;
}

// Individual reed crowns pass the camera faster than the illuminated mist.
vec3 bank(vec2 uv, float t, float tint) {
    float sway = 0.48 * sin(t + 3.72) + 0.22 * sin(2.0 * t);
    vec2 rays = vec2(uv.x + 0.38 * uv.y + 0.34 * sway, uv.y);
    float shaft = vaporAt(rays * vec2(4.35, 0.52));
    vec3 light = pigment(tint + 0.18 * shaft) * smoothstep(0.12, 0.87, shaft) * (0.32 + 0.37 * uv.y);
    for (int j = 0; j < 4; j++) {
        float z = float(j) * 0.33;
        float x = uv.x + sway * (0.17 + 0.51 * z * z);
        float lift = smoothstep(0.29, 1.92, abs(uv.x + 0.31 * sway));
        float h = uv.y + 0.91 - 0.56 * lift + 0.28 * z;
        float density = 23.0 - 14.0 * z;
        float phaseX = (x + 0.09 * h * sin(3.1 * h + 3.7 * x + 2.0 * t)) * density;
        float age = seedAt(vec2(floor(phaseX), float(j)));
        float height = 0.12 + (0.42 + 0.46 * lift) * age * age;
        float v = clamp(h / height, 0.0, 1.0);
        float u = abs(fract(phaseX) - 0.5);
        float blade = u - 0.049 - (0.093 + 0.31 * age) * sin(3.14 * v);
        float ribs = ridge(cos(55.0 * h - 9.0 * u + 1.2 * sin(t + x)));
        float edge = max(blade, (h - height) * 2.2);
        vec3 stem = pigment(tint - 0.13 * z) * (0.14 * (1.0 - z) + 0.28 * ribs) * v;
        stem += pigment(tint + 0.18) * 0.53 * bell(15.0 * edge) * v;
        light = mix(light, stem, 1.0 - smoothstep(0.01, 0.055, edge));
        light += (pigment(tint + 0.39) + vec3(0.12)) * age * age * 1.54 * bell(29.0 * length(vec2(u, 3.0 * (h - height))));
    }
    return max(light, vec3(0.0));
}

// A spherical surface with a moving band of reflected light and a dark limb.
vec3 pearlLight(vec2 st, float tint, float t) {
    float r2 = dot(st, st);
    float z = sqrt(max(0.0, 1.0 - r2));
    vec3 n = vec3(st, z);
    vec3 lamp = normalize(vec3(-0.7 + 0.49 * sin(t), 0.78, 0.6));
    float incidence = max(dot(n, lamp), 0.0);
    vec3 reflected = 2.0 * z * n - vec3(0.0, 0.0, 1.0);
    float band = reflected.y + 0.19 * cos(t + reflected.x * 4.6);
    float spec = max(dot(reflected, lamp), 0.0);
    float rim = 1.0 - z;
    vec3 body = pigment(tint + 0.08 * band) * (0.036 + 0.4 * incidence);
    body += pigment(tint + 0.32) * (0.48 + 0.5 * sin(t + st.x * 3.0)) * rim * rim;
    body += (vec3(0.29) + pigment(tint - 0.12)) * (0.6 * bell(18.0 * band) + 3.5 * pow(spec, 39.0));
    return body;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 1.41;

    p *= 0.82 + 0.19 * cos(2.0 * t);
    p -= vec2(0.21 * sin(t), 0.13 * cos(t));

    vec2 q = fold(rot(1.36 * p, -t / 3.0 + 0.24 * sin(3.0 * t)), 9.0);
    float weight = 1.0;
    for (int i = 0; i < 8; i++) {
        float k = float(i);
        q = vec2(q.x - 0.34 + 0.088 * sin(3.0 * t - k), abs(q.y)) * 1.31;
        q = rot(q, -0.38 - 0.37 * bass + (0.32 + 0.14 * mid) * sin(3.0 * t - 0.82 * k));
        float d = length((q - vec2(0.24, 0.0)) * vec2(0.62, 1.84)) - 0.14;
        float s = q.x * 2.7 + q.y;
        float tint = k * 0.106 + 0.103 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.019 + 0.013 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * (0.45 + treble) * neon(length(q - vec2(0.406, 0.0)), 0.018, tint + 0.19) * pulse(k - 2.0 * t);
        weight *= 0.85;
    }
    col *= 1.0 - smoothstep(0.841, 1.036, length(p));
    float pearl = length(fold(rot(p, -t / 3.0 + 0.24 * sin(3.0 * t)), 9.0) - vec2(0.858 + 0.128 * cos(3.0 * t), 0.0));
    col += (1.32 + treble) * neon(pearl - 0.028, 0.009, 0.26);

    // A second whorl opens behind the crown.
    float radius = length(p);
    float turn = atan(p.y, p.x + 0.00001) - t;
    vec2 bract = fold(rot(p, -t / 3.0 + 0.41 * radius + 0.17 * sin(2.0 * t)), 9.0);
    float thorn = bract.y - 0.048 * (1.0 + cos(13.4 * radius + t));
    float blade = max(thorn, abs(radius - 0.73) - 0.29);
    col *= 0.18 + 0.82 * smoothstep(-0.025, 0.013, blade);
    col += pigment(0.24) * bell(128.0 * blade) * (0.48 + ridge(cos(3.0 * t + 17.0 * radius)));
    float disk = 0.207 + 0.037 * sin(3.0 * t) + 0.054 * bass;
    float spiral = 8.0 * turn + 32.0 * radius;
    float bud = length(vec2(cell(spiral / TAU), cell(radius * 15.0 - 5.0 * turn / TAU)));
    vec3 core = pearlLight(p / disk, 0.35, t) * 0.35;
    core += pigment(0.12) * (1.36 + treble) * bell(9.2 * bud) * smoothstep(0.02, 0.1, radius);
    col = mix(core, col, smoothstep(-0.022, 0.007, radius - disk));
    col += pigment(0.09) * bell(98.0 * (radius - disk));
    float a = 9.0 * angleOf(p) - 4.0 * radius + t;
    float leaf = abs(cos(a)) + 0.6 * abs(radius - 0.92 - 0.14 * sin(3.0 * t - radius));
    col += pigment(0.44 + 0.12 * sin(a)) * bell(6.0 * leaf) * smoothstep(0.18, 0.83, radius);
    col += pigment(0.09) * (0.27 + 0.48 * pulse(3.0 * t)) * bell(4.0 * radius);

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += bank(windowUV, t, -0.14) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
