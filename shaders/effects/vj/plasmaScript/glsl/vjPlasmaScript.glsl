#version 300 es
precision highp float;
precision highp sampler2D;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform sampler2D pathTex;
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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
vec2 rigLayerUV(vec2 film, float lens, float depth) {
    vec3 eye = (transpose(viewMatrix) * vec4(-viewMatrix[3].xyz, 0.0)).xyz - vec3(0.0, 0.0, 5.0);
    vec3 ray = (transpose(viewMatrix) * vec4(film * rigFov(), -lens, 0.0)).xyz;
    float slope = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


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

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Sweep a pressure-sensitive nib across the plate, selecting the upper stroke at crossings.
    float yaw = 0.22 * sin(2.0 * t) + 0.15 * mid;
    vec2 eye = rot(p, yaw) - vec2(0.13 * cos(2.0 * t), 0.112 * sin(3.0 * t));
    vec2 q = eye + 0.074 * vec2(sin(4.22 * eye.y + 2.0 * t), cos(2.97 * eye.x - 2.0 * t));
    float wave = 3.8 * q.y + 1.39 * cos(q.x * 3.8 + 2.0 * t) + 0.47 * sin(5.1 * q.y + 3.0 * t);
    float film = pulse(1.67 * wave + 0.56 * sin(3.0 * q.x - t));
    float plate = cell(1.86 * wave);
    col = pigment(0.061 + 0.14 * film) * (0.037 + 0.14 * film + 0.14 * bell(16.0 * plate));
    col += pigment(-0.127) * 0.16 * ridge(cos(1.4 * q.x - 2.1 * q.y + t));
    // The lit stylus leaves its mark above an engraved ceremonial plate.
    vec2 table = eye + vec2(0.187 * sin(2.0 * t), 0.086 * cos(t));
    float a = angleOf(table) + t;
    float radius = length(table);
    float lip = abs(radius - 0.771) - 0.073;
    float tick = abs(cell(48.0 * a / TAU)) * 0.097;
    float sigil = max(tick - 0.011, abs(radius - 0.771) - 0.035 - 0.014 * cos(12.0 * a));
    float etched = abs(radius - 0.549 - 0.081 * cos(9.0 * a - 8.0 * t));
    float back = 0.38 + 0.55 * pulse(3.0 * a - 4.0 * t);
    float metal = 0.135 + 0.28 * pulse(38.0 * radius + 0.43 * sin(4.0 * a));
    col += pigment(0.135) * metal * (1.0 - smoothstep(0.82, 0.844, radius)) * 0.58;
    col += enamel(lip, 0.009, 0.459, 4.0 * a) * back * 0.43;
    col += neon(sigil, 0.004, 0.473) * back * 0.32;
    col += neon(etched, 0.003, -0.081) * back * 0.29;
    for (int j = 0; j < 4; j++) {
        float colNo = float(j);
        float x = abs(eye.x + 0.12 * cos(t + colNo)) - 0.99 - 0.208 * colNo - eye.y * 0.18;
        float groove = abs(x) - 0.074;
        float cut = cell(5.2 * eye.y + 0.33 * colNo + 0.46 * cos(t + colNo));
        float gate = 1.0 - smoothstep(-0.007, 0.007, max(groove, abs(cut) - 0.426));
        vec3 brass = pigment(0.157) * (0.057 + 0.23 * ridge(cos(43.0 * x + t)));
        brass += pigment(0.445) * 0.31 * bell(15.0 * cut);
        col = mix(col, brass, gate);
    }
    vec3 prev = texelFetch(pathTex, ivec2(0, 0), 0).xyz;
    float best = 8.0;
    float along = 0.0;
    float lift = 0.0;
    float width = 0.01;
    float ink = 9.0;
    for (int i = 1; i <= 80; i++) {
        vec3 next = texelFetch(pathTex, ivec2(i, 0), 0).xyz;
        vec2 delta = next.xy - prev.xy;
        // A segment cannot win if its box is farther than the best score plus
        // the largest possible pressure and depth adjustment.
        vec2 gap = abs(q - (prev.xy + next.xy) * 0.5) - abs(delta) * 0.5;
        if (max(gap.x, gap.y) <= best + 0.098) {
            float f = clamp(dot(q - prev.xy, delta) / max(0.00001, dot(delta, delta)), 0.0, 1.0);
            vec3 spot = mix(prev, next, f);
            float d = length(q - spot.xy);
            float arc = TAU * (float(i) - 1.0 + f) / 80.0;
            float pressure = 0.014 + 0.046 * pulse(4.0 * arc - 3.0 * t) + 0.013 * bass;
            if (rigChanged()) { pressure /= rigFov(); }
            float score = d - pressure - 0.027 * spot.z;
            float closer = 1.0 - step(best, score);
            along = mix(along, arc, closer);
            lift = mix(lift, spot.z, closer);
            width = mix(width, pressure, closer);
            ink = mix(ink, d, closer);
            best = min(best, score);
        }
        prev = next;
    }
    // Refine just the closest span to avoid faceted turns in the broad strokes.
    float sampleArc = along * (80.0 / TAU);
    int idx = int(clamp(floor(sampleArc), 0.0, 79.0));
    vec2 knotA = texelFetch(pathTex, ivec2((idx + 79) % 80, 0), 0).xy;
    vec2 knotB = texelFetch(pathTex, ivec2(idx, 0), 0).xy;
    vec2 knotC = texelFetch(pathTex, ivec2(idx + 1, 0), 0).xy;
    vec2 knotD = texelFetch(pathTex, ivec2((idx + 2) % 80, 0), 0).xy;
    vec2 firstTerm = 0.5 * (knotC - knotA);
    vec2 quadratic = knotA - 2.5 * knotB + 2.0 * knotC - 0.5 * knotD;
    vec2 cubic = 0.5 * (knotD - knotA) + 1.5 * (knotB - knotC);
    float u = sampleArc - float(idx);
    vec2 curve = knotB + u * (firstTerm + u * (quadratic + u * cubic));
    vec2 tangent = firstTerm + u * (2.0 * quadratic + 3.0 * u * cubic);
    u = clamp(u + dot(q - curve, tangent) / max(0.00001, dot(tangent, tangent)), 0.0, 1.0);
    curve = knotB + u * (firstTerm + u * (quadratic + u * cubic));
    ink = length(q - curve);
    along = TAU * (float(idx) + u) / 80.0;
    width = 0.014 + 0.046 * pulse(4.0 * along - 3.0 * t) + 0.013 * bass;
    float pen = ridge(cos(along - 3.0 * t));
    float light = 7.0 * along - 5.0 * t;
    float head = ridge(cos(light));
    float tint = 0.136 + 0.158 * sin(2.0 * along + t);
    float flank = ink - width;
    float mask = 1.0 - smoothstep(-0.005, 0.005, flank);
    col *= 0.29 + 0.71 * smoothstep(0.0, 0.078, flank);
    vec3 body = pigment(tint) * (0.29 + 0.68 * head + 0.47 * pen);
    body += pigment(tint - 0.141) * bell(2.7 * (ink / width - 0.44)) * 0.77;
    float tip = ridge(cos(3.0 * along - 9.0 * t)) * pen;
    body += (vec3(0.7) + pigment(0.452)) * 1.43 * tip * bell(1.42 * ink / width);
    col += body * mask * (0.78 + 0.41 * lift);
    col += enamel(flank, 0.006, tint, light) * 0.39;
    col += vec3(0.72, 0.63, 0.74) * bell(7.1 * (ink / width - 0.64)) * (0.27 + 0.34 * head);
    col += neon(ink, 0.005 + 0.003 * treble, 0.506) * (0.38 + 0.57 * pen + 0.28 * head);
    col += neon(flank - 0.039, 0.003, -0.138) * (0.11 + 0.41 * head);
    col += (pigment(0.481) + vec3(0.43)) * pen * pen * bell(ink * 17.0);

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 fleckWindow = eye;
        if (rigChanged()) { fleckWindow = rigLayerUV(eye, 1.0 / 0.114, 1.85 + depth); }
        vec2 stream = fleckWindow + vec2(0.18 * sin(t + depth), 0.17 * cos(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(0.91, 1.02)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.441) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * (0.38 + 1.71 * bell(4.6 * ink));
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
