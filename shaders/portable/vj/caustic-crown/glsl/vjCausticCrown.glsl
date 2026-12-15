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

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

// Repeated stone bays, lit keystones and the narrow windows above the arches.
vec3 arcade(vec3 sky, vec2 uv, float t, float tint, float density) {
    float x = uv.x * density;
    float u = abs(fract(x) - 0.5);
    float y = uv.y * density;
    float key = seedAt(vec2(floor(x), 37.0));
    float vault = length(vec2(u, max(0.0, y - 0.49))) - 0.381;
    float door = min(vault, y + 0.083);
    float cap = 0.98 + 0.091 * (1.0 - smoothstep(0.21, 0.46, u)) + 0.052 * key;
    float top = max(y - cap, -door);
    float base = top;
    float angle = atan(y - 0.49, u + 0.000001);
    float rib = bell(7.0 * sin(13.0 * angle)) * smoothstep(0.48, 0.61, y);
    float pillar = bell(69.0 * (u - 0.421)) + 0.67 * bell(121.0 * (u - 0.481));
    float lamp = bell(23.0 * length(vec2(u, y - 0.942)));
    float light = 0.18 + 0.85 * ridge(cos(2.0 * t + 6.3 * key));
    float edge = bell(92.0 * vault) + bell(79.0 * (vault - 0.071));
    vec3 brick = pigment(tint - 0.122 + 0.09 * key) * (0.057 + 0.17 * rib + 0.26 * pillar);
    float mask = 1.0 - smoothstep(-0.005, 0.005, base);
    vec3 col = mix(sky, brick + sky * 0.07, mask);
    col += pigment(tint) * (light * edge * 0.72 + 0.35 * pillar) * smoothstep(-0.09, 0.03, y) * (1.0 - smoothstep(1.01, 1.04, y));
    return col + (pigment(tint + 0.12) + vec3(0.36)) * (3.2 * light * lamp + 0.32 * bell(79.0 * (y - cap)));
}

// Foreshortened ripples interrupt the pillars of light at the waterline.
vec3 inlet(vec3 sky, vec2 view, float t, float tint, float lamp) {
    float sea = max(0.0, -view.y);
    float z = 1.0 / (0.09 + sea);
    vec2 p = vec2(view.x * z, z);
    float swell = sin(3.6 * p.x - 3.0 * t + 4.72 * z) + 0.39 * sin(9.41 * p.x + 7.0 * t);
    float chop = sin(24.0 * z + 2.3 * swell + 5.0 * t) + 0.58 * sin(33.2 * z + 4.0 * p.x - 4.0 * t);
    float x = view.x - 0.088 * swell - 0.041 * chop;
    float caustic = ridge(clamp(0.7 * chop, 0.0, 1.0));
    float lampPath = bell((x - lamp) * (4.27 + 0.51 * z));
    float bounce = bell(2.36 * (x + 0.18 * sin(2.0 * t)));
    float foil = bell(5.64 * (chop - 0.39)) * smoothstep(0.02, 0.18, sea);
    vec3 surface = pigment(tint - 0.16) * (0.045 + 0.126 * caustic + 0.17 * bounce);
    surface += pigment(tint) * (0.09 + 1.62 * lampPath + 0.87 * bounce) * (0.14 + foil + 1.14 * caustic);
    surface += vec3(0.67 * lampPath * caustic);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 1.41;

    p = rot(p - vec2(0.178 * sin(2.0 * t), -0.041), 0.138 * sin(3.0 * t));
    float rip = 0.019 * sin(49.0 * p.y - 5.0 * t + 3.0 * p.x);
    float pool = length(vec2(p.x + rip, (p.y + 0.614) * 3.41));
    float wake = ridge(cos(16.0 * pool - 7.0 * t));
    float beam = cos(9.0 * p.x + 0.82 * sin(5.0 * p.x + 3.0 * t) + 2.74 * p.y);
    float palace = smoothstep(-0.81, 0.37, p.y) * bell(0.98 * p.x);
    col = pigment(-0.426) * (0.091 + palace * (0.31 + 0.36 * ridge(beam)));
    col += pigment(0.056) * (0.27 + 1.02 * wake) * bell(4.9 * (pool - 0.84));
    col += pigment(-0.109) * (0.15 + 0.41 * glow) * bell(3.7 * p.y) * bell(p.x);
    for (int j = 0; j < 7; j++) {
        float post = (TAU * float(j) + 4.0 * t) / 7.0;
        vec3 root = texelFetch(pathTex, ivec2(85 + j, 0), 0).xyz;
        vec3 tip = texelFetch(pathTex, ivec2(85 + j, 1), 0).xyz;
        float flare = ridge(cos(3.0 * post + 3.0 * t));
        vec2 jewel = mix(root.xy, tip.xy, 0.49 + 0.39 * cos(4.0 * t + post));
        col += (0.51 + 0.43 * tip.z) * neon(segment(p, root.xy, tip.xy), 0.026, -0.181);
        col += (0.6 + 0.41 * tip.z) * neon(length(p - jewel), 0.032, -0.51);
        col += (0.82 + 0.48 * tip.z + flare) * neon(length(p - tip.xy) - 0.042, 0.01, -0.078);
    }
    // A flooded throne room catches the reflected light of the jewels.
    vec2 temple = vista + vec2(0.13 * cos(t), 0.29);
    float halo = length(vista - vec2(-0.51, 0.28));
    vec3 throne = pigment(0.48) * (0.16 + 0.96 * palace);
    throne += pigment(0.017) * (0.91 * bell(2.52 * halo) + 1.61 * (1.0 - smoothstep(0.176, 0.186, halo)));
    throne = arcade(throne, temple * vec2(1.0, 0.791), t, -0.112, 0.91);
    throne = inlet(throne, vista + vec2(0.0, 0.37), t, -0.042, 0.28 * sin(3.0 * t));
    col = 0.94 * col + throne;

    if (abs(p.x) < 1.67) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        float aura = 0.0;
        float nearest = 1000.0;
        float radial = 10.0;
        float span = 1.0;
        float z = 0.0;
        float flow = 0.0;
        vec2 local = vec2(0.0);
        vec2 tangent = vec2(1.0, 0.0);
        float strand = 0.0;
        for (int j = 0; j < 2; j++) {
            float side = float(j);
            vec3 prev = texelFetch(pathTex, ivec2(0, j), 0).xyz;
            int steps = 46 + 38 * j;
            for (int i = 1; i <= steps; i++) {
                float u = float(i) / float(steps);
                vec3 next = texelFetch(pathTex, ivec2(i, j), 0).xyz;
                vec2 axis = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    vec3 samplePos = mix(prev, next, along);
                    vec2 offset = p - samplePos.xy;
                    float d = length(offset);
                    float f = (float(i - 1) + along) / float(steps);
                    float width = 1.67 * (0.038 + 0.011 * bass) * (1.0 + 0.38 * samplePos.z) * (1.27 - side * 0.44);
                    float gap = d - width;
                    float falloff = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                    aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                    float score = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
                    // Make a shared endpoint choose the same tangent on both backends.
                    if (score + 0.000001 < nearest) {
                        nearest = score;
                        radial = d / width;
                        span = width;
                        z = samplePos.z;
                        flow = f;
                        local = offset / width;
                        tangent = axis;
                        strand = side;
                    }
                }
                prev = next;
            }
        }
        float pixel = 2.0 / (resolution.y * zoom);
        float aa = max(0.018, 0.68 * pixel / span);
        float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        float front = sqrt(max(0.0, 1.0 - radial * radial));
        float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        float specular = ridge(min(1.0, key));
        float pulseLight = ridge(cos(TAU * flow * 7.0 - 4.0 * t + 0.5 * TAU * strand));
        float tint = -0.046 + 0.074 * strand + 0.044 * sin(TAU * flow + t) + 0.052 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 14.0 - 8.0 * t + 1.08 * front));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.066) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.53) * (0.18 + 1.11 * grain) * (1.0 - strand);
        tube += vec3(1.46 * grain * specular);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float jewels = ridge(cos(TAU * flow * 7.0 - 4.0 * t));
        float gold = bell((bank + 0.33 * cos(TAU * flow * 14.0 - 8.0 * t)) / polish);
        tube += pigment(0.044) * gold * (0.41 + 1.47 * jewels);
        tube += vec3(1.63 * jewels * front * strand);
        tube *= 0.37 + 0.41 * jewels + 0.26 * gold;
        tube += pigment(-0.084) * (0.42 + 0.83 * jewels) * lip;
        tube += pigment(-0.046) * (0.25 + 0.63 * ribbon) * front;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    float rail = abs(vista.y + 0.96 - 0.24 * abs(vista.x));
    col += pigment(0.023) * 0.67 * bell(112.0 * rail) * smoothstep(0.82, 1.43, abs(vista.x));

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
