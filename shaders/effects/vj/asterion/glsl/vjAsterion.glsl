#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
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

// Fold a glowing dust lane back into shadow before adding the nearer stars.
vec3 nebula(vec2 uv, float t, float tint) {
    vec2 lane = rot(uv, 0.52) + vec2(0.11 * sin(t - 1.73 * uv.y), 0.06);
    float folds = vaporAt(lane * vec2(1.6, 2.7) + vec2(cos(2.0 * t - 1.71 * lane.y), sin(t + 1.13 * lane.x)) * 0.47);
    float strand = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    float gas = vaporAt(lane * vec2(4.7, 8.1) + vec2(3.0 * folds, strand));
    float rim = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    vec3 light = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(uv + vec2(0.34, 0.0), 8.0, t, tint + 0.31, 0.007);
    return light;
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

    vec2 q = rot(p, 0.18 * sin(t) + length(p) * (0.58 * 0.24 + 0.62 + 0.65 * sin(2.0 * t)));
    float weight = 1.0;
    for (int i = 0; i < 8; i++) {
        float k = float(i);
        q = fold(q, 5.0) * 1.71 - vec2(1.04 + 0.18 * 0.18, 0.21 + 0.164 * sin(2.0 * t - k + 0.96 * cos(t + 1.21 * k)));
        q = abs(q);
        float d = min(abs(q.y - 0.31), abs(length(q - vec2(0.2, 0.0)) - 0.28));
        float s = q.x + q.y + t;
        float tint = k * 0.125 + 0.087 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * 0.16) * neon(d, 0.012 + 0.011 * 0.16, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * pigment(tint - 0.08) * bell(18.0 * d) * 0.21;
        weight *= 0.64 * (0.38 + 0.62 * smoothstep(0.03, 0.12, d));
    }
    float tilt = 0.623 * sin(t + 0.23);
    float denom = max(0.48,cos(tilt) + 0.37 * p.x * sin(tilt));
    float spin = 0.31 * sin(t) + 0.12 * sin(2.0 * t);
    vec2 forward = vec2(p.x, p.y * cos(tilt)) / denom;
    vec2 back = 1.19 * forward + vec2(0.26 * sin(tilt) / denom,0.0);
    vec2 star = fold(rot(forward,spin),5.0);
    vec2 rear = fold(rot(back,spin),5.0);
    float hole = star.x + 1.79 * star.y - 0.59 - 0.163 * cos(3.0 * t) - 0.14 * 0.18;
    col *= smoothstep(0.0, 0.098, hole);
    col += enamel(hole, 0.037, 0.47, 8.0 * star.x + t);

    float inner = length(p) - 0.202 - 0.034 * cos(3.0 * t);
    col += pigment(0.48) * bell(hole * 8.0) * 0.48;
    col += (1.0 - smoothstep(-0.06, 0.01, hole)) * neon(inner, 0.008, 0.28);

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += nebula(rot(windowUV, 3.29), t, -0.25) * transmission;
    float flank = star.x + 1.79 * star.y;
    float wedge = smoothstep(0.0, 0.045, 0.22 * star.x - star.y);
    float facet = ridge(cos(8.1 * flank + 3.0 * t + wedge));
    vec3 onyx = pigment(0.46 + 0.17 * wedge) * (0.069 + 0.53 * facet) * (0.09 + wedge);
    onyx += pigment(0.083) * bell(86.0 * (hole + 0.082)) * (0.36 + facet);
    float endHole = hole - flank + rear.x + 1.79 * rear.y;
    float side = max(min(hole,endHole),-max(hole,endHole));
    float offset = abs(hole) / max(0.002,abs(hole - endHole));
    float ribs = bell(12.0 * cell(3.0 * offset));
    float flash = ridge(cos(8.0 * mix(star.x,rear.x,clamp(offset,0.0,1.0)) + t * 2.0));
    vec3 rim = pigment(0.19 + 0.21 * wedge) * (0.11 + 0.43 * ribs + 0.62 * flash) * (1.0 - 0.79 * clamp(offset,0.0,1.0));
    float crown = sqrt(max(0.0,1.0 - 9.0 * star.y * star.y - 2.01 * star.x * star.x));
    onyx += pigment(0.23) * crown * bell(12.0 * (star.x - 0.28 * crown - 0.13 * cos(t)));
    col = mix(onyx,col,smoothstep(-0.061,0.012,hole));
    col = mix(col,rim,1.0 - smoothstep(-0.008,0.016,side));
    float scale = length(p) - inner;
    col = mix(pearlLight(p / scale,0.17,t), col,smoothstep(-0.006,0.007,inner));
    col += pigment(0.28) * bell(96.0 * inner) * (0.53 + 0.16);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.16 * sin(2.0 * t - 1.37 * windowUV.y), 0.21 + 0.05 * cos(t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
