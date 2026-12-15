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

// Intersect three rows of box towers. Each street has its own facade depth.
vec3 district(vec3 sky, vec2 view, float t, float tint, float columns, float size) {
    vec3 scene = sky;
    float truck = 0.187 * sin(t) + 0.041 * cos(2.0 * t);
    for (int k = 0; k < 3; k++) {
        float row = float(k);
        float depth = 1.0 - 0.269 * row;
        float scale = columns * depth / (1.0 + row * 0.37);
        float longitude = (view.x * depth + truck) * scale + 17.2 * row;
        float id = floor(longitude);
        float u = longitude - id - 0.5;
        float r = seedAt(vec2(id, row + 37.0));
        float q = seedAt(vec2(id, row + 65.0));
        float h = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs((id + 0.5 - 17.2 * row) / scale)));
        float slope = view.x * 0.76;
        float side = 0.254 + 0.076 * q;
        float reach = (0.088 + 0.051 * q) / (1.0 + abs(slope));
        float depthIn = clamp((abs(u) - side) / max(0.003, -slope * sign(u)), 0.0, reach);
        float hitX = u + slope * depthIn;
        float hitY = (view.y + 0.481) * (depth + 0.76 * depthIn / scale) - 0.481 + 0.04 * q;
        float edge = max(hitY - h, (abs(hitX) - side) / scale);
        float roof = max(hitY - h - 0.046 - 0.034 * q, (abs(hitX) - side * 0.61) / scale);
        float mast = max(hitY - h - 0.131 * r, (abs(hitX + 0.047) - 0.039) / scale);
        float wall = min(edge, min(roof, mast));
        float facing = step(side, abs(u)) * step(0.0, -u * slope);
        float faceU = mix(hitX, depthIn * 2.9, facing);
        vec2 cells = vec2(faceU * 5.6 + id * 7.0, hitY * 26.0);
        vec2 slots = abs(fract(cells) - vec2(0.5));
        float lit = smoothstep(0.43, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.171, 0.44, max(slots.x, slots.y)));
        vec3 normal = vec3(sign(u) * facing, 0.0, facing - 1.0);
        float rake = max(0.0, dot(normal, normalize(vec3(0.81, 0.261, -0.27))));
        vec3 stone = pigment(tint - 0.11) * (0.061 + 0.56 * rake * q + 0.13 * bell(11.0 * (abs(hitX) - side))) * (1.0 - 0.27 * row);
        stone += pigment(tint + 0.096) * (0.39 + 0.81 * r) * lit;
        float cover = 1.0 - smoothstep(-0.0027, 0.0027, wall);
        float flank = smoothstep(0.0, 0.026, reach - depthIn) * step(0.0, -u * slope);
        cover = max(cover, flank * (1.0 - smoothstep(-0.0027, 0.0027, hitY - h)));
        scene = mix(scene, stone + sky * (0.32 - 0.134 * row), cover);
        scene += pigment(tint + 0.11) * bell(113.0 * (hitY - h)) * cover * (0.57 + treble);
    }
    return scene;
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

// Broad foreground flowers sway on fine stems, with a smaller row behind.
vec3 lotus(vec3 sky, vec2 uv, float t, float tint, float count) {
    vec3 result = sky;
    for (int k = 0; k < 2; k++) {
        float row = float(k);
        float z = 1.0 - row * 0.43;
        float grid = (uv.x * z + 0.091 * sin(t)) * count;
        float seed = seedAt(vec2(floor(grid), 3.0 + row));
        float height = (0.162 + 0.416 * seed) * smoothstep(0.24, 1.47, abs((floor(grid) + 0.5) / (count * z))) + 0.044;
        float y = uv.y + 0.29 * row - height;
        float sway = 0.124 * sin(1.3 * y + 5.1 * seed + 2.0 * t);
        float x = fract(grid) - 0.5 - sway;
        float stem = max(abs(x) - 0.021, y);
        float roll = sqrt(max(0.0, 1.0 - x * x * 2230.0));
        result = mix(result, pigment(tint - 0.28) * (0.071 + 0.43 * roll), 1.0 - smoothstep(-0.011, 0.014, stem));
        vec2 v = vec2(x, y * count * z);
        float cup = 0.54 + 0.22 * sin(3.0 * t + seed * TAU);
        vec2 petal = vec2(v.x, v.y / cup);
        float a = atan(petal.y, petal.x + 0.00001);
        float axis = floor(5.0 * a / TAU + 0.5) * TAU / 5.0;
        vec2 st = (rot(petal, -axis) - vec2(0.114, 0.0)) * vec2(7.13, 13.0);
        float d = length(st);
        float bulge = sqrt(max(0.0, 1.0 - d * d));
        vec3 n = vec3(rot(st, axis), bulge);
        float lit = max(0.0, dot(n, vec3(0.57, 0.51, 0.64)));
        vec3 flower = pigment(tint + 0.12 * seed) * (0.23 + 0.66 * lit + 1.137 * ridge(lit));
        result = mix(result, flower, 1.0 - smoothstep(0.847, 1.126, d));
        result += (vec3(0.431) + pigment(tint + 0.121)) * (1.7 + treble) * bell(21.0 * length(v));
    }
    return result;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 1.07;

    p = rot(p, 0.096 * sin(3.0 * t));
    float beat = ridge(cos(6.0 * t)) + 0.41 * ridge(cos(6.0 * t - 1.36));
    float phaseX = 4.3 * p.x - 5.0 * t;
    float ecg = p.y - 0.47 * ridge(cos(phaseX)) * sin(4.0 * phaseX);
    float drum = length(p * vec2(0.67, 1.0));
    float echo = ridge(cos(14.0 * drum - 6.0 * t));
    col = pigment(0.78 + 0.086 * p.x) * (0.082 + 0.28 * echo) * bell(drum);
    col += pigment(0.041) * bell(2.54 * drum) * (0.35 + 0.77 * beat);
    col += pigment(0.18) * (0.18 + 0.41 * beat) * bell(21.0 * ecg);
    col += vec3(0.27 * echo * bell(36.0 * ecg));
    // Lanterns mark a river crossing between two small cities.
    vec2 town = vista + vec2(0.0, 0.27);
    float festival = 0.5 + 0.5 * cos(5.0 * vista.x - 3.0 * t);
    vec3 river = pigment(0.071) * (0.18 + 0.86 * bell(3.4 * town.y));
    river += pigment(-0.19) * (0.11 + 0.39 * festival) * bell(1.42 * vista.y);
    river = district(river, town, t, 0.098, 26.0, 0.57);
    river = inlet(river, vista + vec2(0.0, 0.31), t, 0.133, 0.43 * sin(3.0 * t));
    col = 0.55 * col + river;
    vec2 lamps = vista * vec2(4.0, 2.27) + vec2(0.38 * cos(t), -2.0 * t / TAU);
    vec2 bulb = fract(lamps) - vec2(0.5);
    float lit = seedAt(vec2(floor(lamps.x), floor(2.0 * fract(0.5 * lamps.y))));
    bulb.x += 0.112 * cos(lit * 6.28 + t);
    bulb.y += 0.072 * sin(5.8 * lit + 2.0 * t);
    vec2 orb = bulb * vec2(1.0, 0.91);
    float paper = length(orb);
    float litFace = sqrt(max(0.0, 1.0 - paper * paper * 109.0));
    col += pigment(0.196) * (0.76 + 2.07 * lit) * (bell(11.0 * paper) + litFace * (0.51 + 0.37 * sin(58.0 * orb.y))) * (1.0 - smoothstep(0.11, 0.31, paper)) * smoothstep(0.17, 0.56, vista.y) * smoothstep(0.46, 0.89, lit);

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
        for (int i = 1; i <= 48; i++) {
            float u = float(i) / 48.0;
            vec3 next = texelFetch(pathTex, ivec2(i, j), 0).xyz;
            vec2 axis = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                vec3 samplePos = mix(prev, next, along);
                vec2 offset = p - samplePos.xy;
                float d = length(offset);
                float f = (float(i - 1) + along) / 48.0;
                float width = 1.26 * (0.056 + 0.015 * bass) * (1.0 + 0.31 * samplePos.z);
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
    float pulseLight = ridge(cos(TAU * flow * 2.0 - 6.0 * t + 0.5 * TAU * strand));
    float tint = strand * 0.247 + 0.069 * sin(TAU * flow + 2.0 * t) - 0.091;
    float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
    float grain = bell(6.0 * (radial - 0.46));
    float edge = bell((radial - 0.9) / max(aa, 0.086));
    vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
    tube += pigment(tint + 0.151) * (0.47 + 1.4 * treble) * pulseLight;
    tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
    tube += pigment(tint + 0.11) * (0.36 + beat) * grain;
    tube += vec3(0.65 * pulseLight * grain + 0.42 * beat * front);
    float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
    float polish = max(0.058, 0.74 * pixel / span);
    float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
    float lip = bell((bank - 0.71) / (0.67 * polish));
    tube *= 0.33 + 0.36 * front + 0.16 * specular;
    tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
    tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
    float stitch = sin(TAU * flow * 27.0 + 2.43 * abs(bank));
    float weave = bell(stitch / (0.22 + polish));
    tube += pigment(tint + 0.17) * weave * (0.16 + beat);
    tube += vec3(0.74 * beat * lip + 0.59 * pulseLight * ribbon);
    tube *= 0.37 + 0.51 * grain + 0.18 * weave;
    tube += pigment(0.23) * 1.47 * ribbon * beat;
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
    col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    col = lotus(col, vista + vec2(0.0, 0.97), t, 0.009, 4.9);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
