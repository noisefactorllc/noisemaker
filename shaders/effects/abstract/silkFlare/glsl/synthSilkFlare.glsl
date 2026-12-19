#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float motion;
uniform float ribbonWidth;
uniform float dispersion;
uniform float detail;
uniform float lighting;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

// Evaluate a pair of phase gradients as a stack of stretched sheets.
// Each layer bends the next one before its highlights are integrated.
vec4 scene(vec2 p, float t) {
    vec2 pulse = vec2(sin(t-2.2*p.x), 0.58*cos(2.0*t+1.2*p.y)) * motion;
    vec2 origin = vec2(0.061 * pulse.y, -0.038 * pulse.x);
    vec2 q = vec2(0.88 * p.x + 0.475 * p.y, 0.88 * p.y - 0.475 * p.x) + origin;
    vec3 night = vec3(0.0059, 0.0016, 0.021);
    vec3 color = night;
    float sum = 0.0;
    float depth = 0.0;
    vec2 bridge = q;
    float width = 0.027 + 0.037 * (ribbonWidth - 0.5) + 0.053 * (1.0 - detail);
    for (int i = 0; i < 21; i++) {
        float z = float(i) * 0.05;
        vec2 sheet = q * (1.1 + 0.63 * z);
        float twist = 3.7 * z + motion * (0.74 * sin(t - 4.2 * z - 2.1 * sheet.x) + 0.19 * sin(2.0 * t + 6.3 * z));
        sheet.y += 0.22 * sin(2.41 * sheet.x + twist) + 0.118 * pulse.y;
        sheet.x -= 0.091 * cos(5.04 * sheet.y + 4.0 * z - pulse.y * 1.77);
        sheet += 0.16 * vec2(bridge.y, -bridge.x);
        bridge = mix(bridge, sheet, 0.24);
        float a = 2.45 * sheet.x + 0.51 * sin(sheet.y * 3.83 - 1.74 * pulse.x);
        float b = 5.35 * sheet.y - 0.384 * cos(sheet.x * 3.31 + 2.17 * z - pulse.y * 1.73);
        float h = 0.52 * sin(a - pulse.y * 1.79) + 0.71 * cos(b + 1.91 * pulse.x) - z * 1.25 + 0.65;
        float soft = exp(-h * h * 4.7);
        float lace = width * width / (h * h + width * width);
        float transmission = 1.0 / (1.0 + 1.026 * sum);
        float weight = transmission * (soft * 0.064 + lace * (0.119 + detail * 0.075));
        float prism = (2.37 + 4.69 * (dispersion - 0.5)) * z + 0.41 * sin(b) + 1.03 * sin(a + pulse.y) + 0.81 * pulse.x;
        vec3 dyes = vec3(0.511) + 0.479 * cos(vec3(0.084, 4.43, 2.87) + vec3(prism));
        dyes *= dyes;
        color += (dyes * (1.086 + lighting * 0.93) + vec3(0.96, 0.709, 0.511) * lighting * lace * 0.573) * weight;
        sum += weight;
        depth += z * weight;
    }
    vec3 wash = vec3(0.004, 0.017, 0.045) * exp(-1.81 * dot(p, p));
    if (nmExtendedColor) { return vec4(sqrt(vec3(1.0) - exp(-1.27 * (color + wash))) + nmHighlight(1.27 * (color + wash)), (depth + 0.065) / (sum + 0.089)); }
    color = sqrt(vec3(1.0) - exp(-1.27 * (color + wash)));
    return vec4(color, (depth + 0.065) / (sum + 0.089));
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = rotation * PI / 180.0;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
