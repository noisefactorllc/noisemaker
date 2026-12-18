#version 300 es
precision highp float;

const bool nmExtendedColor = false;

uniform sampler2D inputTex;
uniform sampler2D tex;
uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform int mode;
uniform float mixAmt;
out vec4 fragColor;

float map(float value, float inMin, float inMax, float outMin, float outMax) {
    return outMin + (outMax - outMin) * (value - inMin) / (inMax - inMin);
}

float blendOverlay(float a, float b) {
    return a < 0.5 ? (2.0 * a * b) : (1.0 - 2.0 * (1.0 - a) * (1.0 - b));
}

// Evaluate the ratio in each channel's available range. Even at the pole,
// feedback cannot amplify a channel beyond the stronger input or white.
vec4 nmDodge(vec4 base, vec4 light) {
    vec4 peak = max(vec4(1.0), max(abs(base), abs(light)));
    vec4 numerator = base / peak;
    vec4 divisor = max(1.0 - light / peak, vec4(0.001));
    return peak * clamp(numerator / divisor, vec4(-1.0), vec4(1.0));
}

float blendSoftLight(float base, float blend) {
    // A wide-gamut primary may have negative components in working RGB.
    if (nmExtendedColor && base < 0.0) {
        if (blend < 0.5) {
            return 2.0 * base * blend - base * base * (1.0 - 2.0 * blend);
        }
        return -sqrt(-base) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend);
    }
    return (blend < 0.5)
        ? (2.0 * base * blend + base * base * (1.0 - 2.0 * blend))
        : (sqrt(base) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend));
}

vec4 applyBlendMode(vec4 color1, vec4 color2, int m) {
    // 0: add, 1: burn, 2: darken, 3: diff, 4: dodge, 5: exclusion,
    // 6: hardLight, 7: lighten, 8: mix, 9: multiply, 10: negation,
    // 11: overlay, 12: phoenix, 13: screen, 14: softLight, 15: subtract

    if (m == 0) {
        // add
        if (nmExtendedColor) { return vec4(color1.rgb + color2.rgb, min(color1.a + color2.a, 1.0)); }
        return min(color1 + color2, vec4(1.0));
    }
    if (m == 1) {
        // burn
        return 1.0 - min((1.0 - color1) / max(color2, vec4(0.001)), vec4(1.0));
    }
    if (m == 2) {
        // darken
        return min(color1, color2);
    }
    if (m == 3) {
        // diff
        return abs(color1 - color2);
    }
    if (m == 4) {
        // dodge
        if (nmExtendedColor) { return nmDodge(color1, color2); }
        return min(color1 / max(1.0 - color2, vec4(0.001)), vec4(1.0));
    }
    if (m == 5) {
        // exclusion
        return color1 + color2 - 2.0 * color1 * color2;
    }
    if (m == 6) {
        // hardLight (overlay with swapped args)
        return vec4(
            blendOverlay(color2.r, color1.r),
            blendOverlay(color2.g, color1.g),
            blendOverlay(color2.b, color1.b),
            1.0
        );
    }
    if (m == 7) {
        // lighten
        return max(color1, color2);
    }
    if (m == 8) {
        // mix (average)
        return (color1 + color2) * 0.5;
    }
    if (m == 9) {
        // multiply
        return color1 * color2;
    }
    if (m == 10) {
        // negation
        return vec4(1.0) - abs(vec4(1.0) - color1 - color2);
    }
    if (m == 11) {
        // overlay
        return vec4(
            blendOverlay(color1.r, color2.r),
            blendOverlay(color1.g, color2.g),
            blendOverlay(color1.b, color2.b),
            1.0
        );
    }
    if (m == 12) {
        // phoenix
        return min(color1, color2) - max(color1, color2) + vec4(1.0);
    }
    if (m == 13) {
        // screen
        return vec4(1.0) - (vec4(1.0) - color1) * (vec4(1.0) - color2);
    }
    if (m == 14) {
        // softLight
        return vec4(
            blendSoftLight(color1.r, color2.r),
            blendSoftLight(color1.g, color2.g),
            blendSoftLight(color1.b, color2.b),
            1.0
        );
    }
    // 15: subtract
    if (nmExtendedColor) { return vec4(color1.rgb - color2.rgb, max(color1.a - color2.a, 0.0)); }
    return max(color1 - color2, vec4(0.0));
}

void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    vec2 st = globalCoord / fullResolution;

    vec4 color1 = texture(inputTex, gl_FragCoord.xy / vec2(textureSize(inputTex, 0)));
    vec4 color2 = texture(tex, gl_FragCoord.xy / vec2(textureSize(tex, 0)));

    float amt = map(mixAmt, -100.0, 100.0, 0.0, 1.0);

    // The normal mixer axis is source opacity. Other modes reach the full
    // blend at the midpoint, then transition to normal source-over at +100.
    float opacity = mode == 8 ? amt : min(amt * 2.0, 1.0);
    float sourceAlpha = color2.a * opacity;
    vec3 source = color2.rgb * opacity;
    if (mode != 8) {
        // Surfaces are premultiplied. Blend functions operate on straight RGB
        // only where both inputs cover the pixel; uncovered source stays intact.
        vec4 baseColor = vec4(color1.a > 0.0 ? color1.rgb / color1.a : vec3(0.0), 1.0);
        vec4 sourceColor = vec4(color2.a > 0.0 ? color2.rgb / color2.a : vec3(0.0), 1.0);
        vec3 blended = applyBlendMode(baseColor, sourceColor, mode).rgb;
        blended = mix(blended, sourceColor.rgb, max(amt * 2.0 - 1.0, 0.0));
        source = source * (1.0 - color1.a) + blended * sourceAlpha * color1.a;
    }

    fragColor = vec4(source + color1.rgb * (1.0 - sourceAlpha),
        sourceAlpha + color1.a * (1.0 - sourceAlpha));
}
