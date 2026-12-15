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

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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
    float sway = 0.48 * sin(t + 2.48) + 0.22 * sin(2.0 * t);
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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 0.85;

    // The canopy leads the trunk. Ripples move away from its root.
    float ripple = length((p + vec2(0.0, 0.76)) * vec2(1.0, 5.8));
    float water = ridge(cos(18.0 * ripple - 5.0 * t));
    col += pigment(0.13) * (0.13 + 0.91 * water) * bell(1.73 * ripple);
    float altitude = p.y + 0.76;
    p.x -= 0.24 * altitude * sin(t + 1.5 * altitude);
    p.y -= 0.12 * altitude * cos(2.0 * t);
    float pollen = ridge(cos(21.0 * p.x + sin(9.0 * p.y + t))) * ridge(cos(24.0 * p.y - 5.0 * t + 4.0 * sin(p.x * 3.0)));
    col += pigment(0.4) * (0.022 + pollen * (0.08 + 0.23 * treble)) * bell(p.x * 1.3);

    vec2 q = p + vec2(0.0, 0.753);
    float weight = 1.0;
    for (int i = 0; i < 10; i++) {
        float k = float(i);
        q = vec2(abs(q.x), q.y - 0.49) * 1.43;
        q = rot(q, 0.68 + 0.14 * bass + (0.34 + 0.08 * mid) * sin(2.0 * t - 0.81 * k));
        float d = segment(q, vec2(0.0), vec2(0.0, 0.47));
        float s = q.y + t;
        float tint = k * 0.05 + 0.09 * sin(3.0 * t - k) + 0.052 * cos(s);
        float spark = ridge(cos(7.0 * q.y - 4.0 * t + k * 1.8));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.58 + 2.0 * spark + 0.37 * treble) * neon(d, 0.032 + 0.016 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * (0.78 + 1.5 * treble) * neon(length(q - vec2(0.0, 0.47)), 0.038, tint + 0.16);
        weight *= 0.939;
    }
    float trunk = segment(p, vec2(0.0, -0.77), vec2(0.0, -0.263));
    col += enamel(trunk - 0.017, 0.019, 0.04, 6.0 * p.y - t);
    col += neon(length((p + vec2(0.0, 0.76)) * vec2(1.0, 0.64)) - 0.057, 0.01, 0.17);
    col += pigment(0.27) * 0.41 * bell(7.0 * length(p + vec2(0.0, 0.76)));

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += bank(windowUV, t, 0.15) * transmission;
    // Carry the tree light along the water instead of drawing over the trunk.
    float waterline = windowUV.y + 0.73;
    float chop = densityAt(vec2(windowUV.x * 13.0 + 1.4 * sin(t), waterline * 134.0 + 3.1 * cos(t)));
    float wake = windowUV.x + (chop - 0.5) * (0.16 + 1.4 * abs(waterline));
    vec3 pond = pigment(0.14 + 0.17 * chop) * bell(8.0 * wake) * (0.49 + bass + 1.2 * water);
    pond += pigment(0.36) * bell(4.0 * wake) * ridge(chop) * 2.6;
    col = mix(0.29 * col + pond, col, smoothstep(-0.071, 0.01, waterline));
    for (int j = 0; j < 3; j++) {
        float h = float(j);
        float side = sign(windowUV.x);
        float shoot = windowUV.y + 0.92 - 0.16 * h;
        float sway = (0.13 + 0.052 * h) * sin(2.0 * t + 3.4 * shoot + h + side);
        float stalk = abs(windowUV.x) - 1.14 - 0.192 * h - shoot * sway + 0.17 * sin(4.0 * shoot + h);
        float tip = shoot - 0.82 - 0.127 * sin(t + h + side);
        float leaf = abs(cell(5.1 * shoot - abs(stalk) * 2.4)) - 0.146;
        float reed = max(tip, min(abs(stalk) - 0.021, max(0.22 * leaf, abs(stalk) - 0.14 + 0.09 * shoot)));
        col *= mix(0.06, 1.0, smoothstep(-0.014, 0.018, reed));
        col += pigment(0.23 + 0.08 * h) * bell(156.0 * reed) * (0.12 + 0.55 * water + 0.47 * ridge(cos(4.7 * tip + 2.0 * t)));
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
