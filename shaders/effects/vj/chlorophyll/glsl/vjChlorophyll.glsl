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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Backlit blades overlap. The lateral veins divide into finer capillaries.
    vec2 light = vec2(-0.54 + 0.48 * cos(2.0 * t), 0.38 + 0.26 * sin(3.0 * t));
    float back = bell(1.72 * length(p - light));
    col = pigment(0.192) * (0.064 + 0.17 * back);
    col += pigment(-0.046) * back * (0.24 + 0.27 * pulse(4.74 * p.x - 1.8 * p.y + t));
    // Out-of-focus seed heads behind the sunlit canopy.
    for (int j = 0; j < 5; j++) {
        float row = float(j);
        float xRear = p.x - 0.79 * (row - 2.0) + 0.16 * cos(3.22 * p.y + t + row);
        float sprig = abs(xRear) - 0.107 * sin(8.0 * p.y - row);
        float bud = cell(4.1 * p.y + 0.163 * row);
        float tuft = bell(6.47 * length(vec2(5.5 * sprig, 1.4 * bud)));
        col += pigment(-0.077) * (0.21 * bell(xRear * 27.0) + 0.37 * tuft);
    }
    float flare = bell(8.0 * length(p - light));
    col += (pigment(-0.147) + vec3(0.5)) * flare * 1.47;
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float z = 0.5 * k;
        float side = cos(0.5 * TAU * k);
        float sway = 2.0 * t + 0.98 * k + 0.84 * cos(t - 1.66 * k);
        float turn = 0.32 * sin(sway) + 0.31 * 0.24 + 0.73 * (1.0 - z) * side;
        vec2 drift = vec2(0.14 * sin(sway), side * 0.82 * (1.0 - z));
        vec2 view = rot(p - drift,turn);
        float yaw = 0.29 * cos(sway + 1.2);
        vec2 q = view / max(0.55,1.0 + yaw * view.x);
        float x = q.x / (1.19 + 0.29 * z + 0.12 * sin(sway));
        float yAxis = q.y + 0.16 * sin(3.72 * x - 3.0 * t + 1.03 * sin(t + 0.86 * k)) + 0.082 * sin(5.0 * x + sway);
        float width = 0.546 + 0.081 * cos(sway) + 0.098 * 0.18;
        float gap = width * (1.0 - x * x) * (1.0 + 0.081 * sin(6.1 * x + sway));
        // Invert the projected arc of a leaf turning about the central rib.
        float tilt = 0.58 * sin(3.74 * x + sway) + 0.21 * side;
        float camber = 0.19 + 0.104 * cos(4.8 * x - sway);
        float ratio = yAxis / max(0.041,gap);
        float v = clamp(ratio / cos(tilt),-2.0,2.0);
        for (int solve = 0; solve < 3; solve++) {
            float error = v * (cos(tilt) + v * camber * sin(tilt)) - ratio;
            v = clamp(v - error / max(0.21,cos(tilt) + 2.0 * v * camber * sin(tilt)),-1.63,1.63);
        }
        float y = v * max(0.041,gap);
        float surfaceRoll = tilt - atan(2.0 * camber * v,1.0);
        float incline = 0.43 * cos(3.72 * x - 3.0 * t + 1.03 * sin(t + 0.86 * k)) + 0.31 * cos(5.0 * x + sway);
        vec3 normal = normalize(vec3(yaw + incline * sin(surfaceRoll),-sin(surfaceRoll),cos(surfaceRoll)));
        vec3 lamp = normalize(vec3(rot(light - p,turn),0.56));
        float glintBlade = ridge(max(0.0,dot(normal,lamp)));
        float blade = abs(y) - gap + 0.012 * cos(48.0 * x - 1.2 * y);
        float cord = abs(y) / max(0.043, gap);
        float stem = 5.18 * x - 3.09 * abs(y) + 0.33 * cos(5.1 * y + x);
        float rib = cell(stem);
        float branch = cell(16.0 * y + 1.21 * abs(rib) + 0.26 * sin(11.0 * x));
        float tissue = ridge(cos(9.0 * rib + 1.1 * sin(4.26 * branch)));
        float link = 0.28 + 0.72 * pulse(5.2 * x - 4.0 * t - 5.1 * abs(y) + 1.33 * cos(t + k));
        float ray = bell(4.0 * (cord - 0.39 - 0.184 * sin(6.1 * x + sway)));
        vec3 leaf = pigment(0.063) * (0.15 + 0.29 * tissue + 0.29 * link);
        leaf += pigment(-0.063) * ray * (0.19 + 0.79 * back + 0.25 * 0.18);
        leaf *= 0.66 + 0.19 * sin(7.3 * y) + 0.31 * back;
        leaf += pigment(-0.107) * (0.39 + 0.43 * link) * bell(15.0 * rib);
        leaf += pigment(-0.076) * (0.066 + 0.32 * 0.16) * bell(9.0 * branch);
        leaf += neon(y, 0.007, -0.129) * (0.19 + 0.38 * link);
        leaf *= 0.43 + 0.69 * normal.z + 0.33 * dot(normal,lamp);
        leaf += (pigment(-0.121) + vec3(0.14)) * glintBlade * (0.3 + 0.61 * tissue);
        float stemY = clamp(y / 0.033,-1.0,1.0);
        float stemZ = sqrt(max(0.0,1.0 - stemY * stemY));
        leaf += pigment(-0.114) * stemZ * (0.19 + 0.71 * bell(6.0 * (stemY - 0.35 * stemZ)));
        vec2 bubble = vec2(x + 0.247 + 0.149 * cos(sway),y - 0.137);
        vec2 waterUV = bubble * vec2(1.39,cos(surfaceRoll)) / 0.059;
        float bead = length(waterUV);
        float sag = sqrt(max(0.0,1.0 - bead * bead));
        vec3 lens = vec3(waterUV,sag);
        vec3 env = 2.0 * sag * lens - vec3(0.0,0.0,1.0);
        float shine = ridge(dot(env,lamp));
        float focus = bell(9.0 * (env.y + 0.16 * sin(5.4 * env.x)));
        vec3 dropLight = 0.39 * leaf + vec3(2.8 * shine) + pigment(-0.104) * (0.51 * focus + 0.36 * (1.0 - sag));
        leaf = mix(dropLight,leaf,smoothstep(0.94,1.07,bead));
        float network = abs(cell(stem * 2.0)) + abs(cell(y * 13.0 + x));
        float sapCell = bell((network - 0.38) * 21.0);
        leaf *= 0.68 + 0.23 * z + 0.16 * sapCell;
        leaf += pigment(0.016) * sapCell * 0.21 * link;
        for (int j = 0; j < 5; j++) {
            float id = float(j);
            float dropX = x + 0.496 - 0.244 * id;
            float dropY = y - 0.183 * cos(id * 2.16 + 0.42 * sin(sway));
            float dropSize = 0.026 + 0.015 * cos(id * 4.21);
            vec2 drop = vec2(dropX * 1.31, dropY) / dropSize;
            float dome = length(drop);
            float curvature = sqrt(max(0.0,1.0 - dome * dome));
            float glint = ridge(dot(vec3(drop,curvature),normalize(lamp + vec3(0.0,0.0,1.0))));
            float refracted = bell(4.6 * length(drop + lamp.xy * 0.49));
            vec3 sphere = 0.29 * leaf + vec3(2.18 * glint * glint) + pigment(-0.112) * refracted;
            leaf = mix(sphere, leaf, smoothstep(0.91, 1.08, dome));
            leaf += vec3(0.18, 0.44, 0.27) * bell(9.0 * (dome - 1.0));
        }
        // Outside the leaf, use the unclamped distance for penumbra and glints.
        float falloff = abs(yAxis) - gap;
        float mask = 1.0 - smoothstep(-0.009, 0.009, blade);
        col *= 1.0 - 0.47 * bell(8.3 * (falloff - 0.07)) * (0.29 + 0.69 * z);
        col = mix(col, leaf * (0.39 + 0.71 * z), mask);
        col += neon(blade, 0.004, -0.067) * (1.0 - smoothstep(0.041, 0.172, falloff)) * (0.073 + 0.26 * back);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = p + 0.19 * vec2(cos(t + depth), sin(2.0 * t - depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(0.88, 1.04)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        dust += 0.24 * bell(0.8 * distanceToFleck);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.15) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.31;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
