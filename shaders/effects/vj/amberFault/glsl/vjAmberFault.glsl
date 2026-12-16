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

    // Amber strata shear above the slower, dark bed of the fissure.
    float shear = 0.18 * sin(2.0 * t);
    vec2 eye = vec2(p.x, p.y + shear * p.x - 0.152 * sin(2.46 * p.x - 2.0 * t));
    float vein = 0.04 * sin(7.2 * eye.x + 2.0 * t) + 0.017 * cos(16.0 * eye.x - 3.0 * t);
    float y = eye.y - vein;
    float side = 2.0 * smoothstep(-0.04, 0.04, y) - 1.0;
    float fault = abs(y) - 0.102 - 0.139 * bass - 0.046 * cos(5.1 * eye.x - 3.0 * t);
    col = pigment(0.636) * (0.026 + 0.072 * bell(8.0 * y));
    col += pigment(0.065) * 0.35 * bell(32.0 * (fault + 0.043));
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float z = 0.33333 * k;
        float drift = 2.0 * t + 1.318 * k;
        float x = p.x + side * (0.21 + 0.31 * z) * sin(drift) + 0.122 * mid;
        float bank = fault - 0.49 * z - 0.124 * z * cos(3.9 * x + drift);
        float crackle = sin(8.8 * x + drift) * cos(17.4 * x - 2.0 * t);
        bank += 0.053 * crackle + 0.013 * sin(49.0 * x + 3.0 * drift);
        float cap = 1.0 - smoothstep(-0.012, 0.012, -bank);
        float strata = 8.0 * bank + 0.47 * sin(7.1 * x + 1.51 * bank - 2.0 * t);
        float film = 0.43 + 0.57 * pulse(strata + 1.16 * crackle);
        float fleck = ridge(cos(17.37 * x - 3.0 * t + 4.0 * bank));
        float scratch = cell(4.1 * strata + 0.16 * cos(9.9 * x + drift));
        float line = bell(26.0 * scratch) * (1.0 - smoothstep(0.21, 0.51, fwidth(strata)));
        float flare = ridge(cos(2.4 * x + 4.0 * bank - 3.0 * t));
        vec3 stone = pigment(0.061 + 0.05 * film) * (0.123 + 0.37 * film + 0.19 * fleck);
        stone += pigment(0.712) * 0.102 * (1.0 - film);
        stone *= 0.53 + 0.51 * line + 0.23 * pulse(11.0 * strata);
        stone += pigment(0.133) * bell(16.0 * bank) * (0.28 + 0.66 * flare + 0.43 * fleck);
        stone += vec3(0.69, 0.43, 0.184) * bell(11.0 * (bank - 0.122)) * (0.23 + flare);
        float profile = clamp(bank * 9.3,0.0,1.0);
        float bevel = sqrt(max(0.0,profile * (2.0 - profile)));
        stone *= 0.36 + 0.64 * bevel;
        stone += pigment(0.137) * bell(11.0 * (bevel - 0.81)) * (0.41 + flare) * cap;
        col = mix(col, stone, cap * (0.83 + 0.14 * z));
        col += neon(bank, 0.005 + 0.003 * treble, 0.149) * (0.22 + 0.47 * flare + 0.38 * fleck);
    }

    // Unproject each membrane onto its own banked spar. The rear pair lags the forewings.
    vec2 center = vec2(0.29 * cos(t),0.061 + 0.18 * sin(2.0 * t));
    vec2 local = (p - center) * (0.94 + 0.19 * sin(t - 0.48));
    float roll = 0.391 * cos(2.0 * t) + 0.21 * mid;
    vec2 bug = local * cos(roll) + vec2(-local.y, local.x) * sin(roll);
    float bank = 0.38 * cos(t + 0.1);
    float pitch = 0.47 * sin(t - 0.66);
    float wingSide = sign(bug.x);
    float shaft = abs(bug.x);
    vec3 light = normalize(vec3(-0.63 + 0.43 * sin(t),0.62,0.68));
    col *= 1.0 - 0.78 * bell(6.4 * length(vec2(bug.x - 0.045,0.38 * bug.y + 0.06)));
    for (int wing = 0; wing < 2; wing++) {
        float pairIndex = float(wing);
        float beat = 4.0 * t - 0.83 * pairIndex;
        float hinge = bank * wingSide + 0.26 + (0.49 + 0.13 * bass) * sin(beat);
        float along = shaft / max(0.23,cos(hinge) + 0.38 * shaft * sin(hinge));
        float elevation = along * sin(hinge);
        float sag = 0.053 * along * along * sin(beat + 2.0 * along);
        float localY = (bug.y * (1.0 - 0.38 * elevation) + sin(pitch) * (elevation + sag)) / cos(pitch);
        float span = 0.337 + 0.052 * pairIndex;
        float slope = mix(-0.18,0.26,pairIndex) + 0.073 * sin(beat + 1.94);
        float chord = localY - slope * along + 0.077 - 0.139 * pairIndex;
        vec2 wingUV = vec2((along - span) / span,chord / 0.117);
        float outline = length(wingUV) - 1.0;
        float arch = sqrt(max(0.0,1.0 - dot(wingUV,wingUV)));
        float tissue = chord + 0.023 * arch;
        float veinU = cell(10.2 * along - 3.8 * tissue + 0.43 * sin(7.8 * along));
        float veinV = cell(19.0 * tissue - 0.47 * abs(veinU) + 0.17 * sin(14.1 * along));
        float lattice = bell(21.0 * veinU) + 0.52 * bell(19.0 * veinV);
        float corrugation = 0.09 * sin(veinU * TAU);
        vec3 normal = normalize(vec3(wingSide * (-sin(hinge) + 0.14 * wingUV.x + corrugation),-sin(pitch) + 0.42 * wingUV.y,cos(hinge) * cos(pitch)));
        float shine = ridge(clamp(dot(normal, light),0.0,1.0));
        float membrane = 1.0 - smoothstep(-0.034,0.038,outline);
        float film = pulse(24.0 * tissue + 9.3 * elevation - 3.9 * normal.z - beat);
        float lead = bell(14.0 * (outline + 0.114));
        vec3 resin = pigment(0.079 + 0.16 * film) * (0.12 + 0.19 * arch + 0.53 * film + 0.38 * lead);
        resin += (pigment(0.157) + vec3(0.3)) * (1.84 + treble) * shine * shine;
        float shadow = bell(18.0 * (outline - 0.32 - elevation));
        col *= 1.0 - 0.34 * shadow;
        col = mix(col,(0.41 * col + resin) * (1.0 - 0.58 * lattice),membrane);
        col += vec3(0.82,0.57,0.33) * (0.19 + 0.75 * shine) * bell(21.0 * outline);
    }
    // The abdomen flexes from the thorax. The eye facets take the same light as the wings.
    float v = bug.y / cos(pitch);
    float u = bug.x + 0.23 * v * v * sin(3.0 * t - 6.0 * v);
    float bestZ = -1.0;
    vec3 lacquer = vec3(0.0);
    float body = 1.0;
    for (int part = 0; part < 4; part++) {
        vec2 uv = vec2(u / 0.049,(v + 0.218) / 0.349);
        float radius = 0.049;
        float offset = 0.0;
        if (part == 1) {
            uv = vec2(u,v - 0.04) / vec2(0.089,0.126);
            radius = 0.092;
        }
        if (part == 2) {
            uv = vec2(u,v - 0.181) / 0.073;
            radius = 0.073;
        }
        if (part == 3) {
            uv = vec2(abs(u) - 0.051,v - 0.209) / 0.043;
            radius = 0.043;
            offset = 0.046;
        }
        float r2 = dot(uv,uv);
        float z = sqrt(max(0.0,1.0 - r2));
        float depth = radius * z + offset;
        body = min(body,(sqrt(r2) - 1.0) * radius);
        if (r2 < 1.28 && depth > bestZ) {
            bestZ = depth;
            vec3 n = vec3(uv,z);
            float reflectance = ridge(dot(n,light));
            float band = bell(12.0 * cell(19.0 * (v + depth * sin(pitch)) + 0.38 * z));
            lacquer = pigment(0.049) * (0.027 + 0.21 * z + 0.28 * band);
            if (part == 3) {
            lacquer = pigment(0.169) * (0.21 + z * 0.62 + 0.16 * cos(19.0 * uv.x) * cos(23.0 * uv.y));
        }
            lacquer += vec3(1.61,1.08,0.59) * reflectance * reflectance;
        }
    }
    col = mix(lacquer,col,smoothstep(-0.006,0.002,body));
    col += neon(body,0.003,0.142) * 0.19;
    float filmLight = bell(21.0 * (bug.y + 0.57 * shaft * shaft + 0.16 * sin(2.0 * t)));
    col += vec3(0.54,0.31,0.131) * filmLight * bell(2.58 * length(bug));

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + vec2(0.36 * side * sin(t + depth), 0.27 * sin(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(1.4, 0.66)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.122) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.31;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
