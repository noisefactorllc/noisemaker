/**
 * Tetra Color Array Gradient - GLSL Fragment Shader
 *
 * Applies a discrete color gradient to the input image based on luminance.
 * Interpolates between 2-8 colors with optional custom positions.
 *
 * Supports RGB, HSV, OkLab, and OKLCH color modes.
 */

#ifdef GL_ES
precision highp float;
#endif

const bool nmExtendedColor = false;

uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform sampler2D inputTex;

// Color mode: 0=RGB, 1=HSV, 2=OkLab, 3=OKLCH
uniform int colorMode;

// Color count (2-8)
uniform int colorCount;

// Position mode: 0=auto, 1=manual
uniform int positionMode;

// Colors (up to 8)
uniform vec3 color0;
uniform vec3 color1;
uniform vec3 color2;
uniform vec3 color3;
uniform vec3 color4;
uniform vec3 color5;
uniform vec3 color6;
uniform vec3 color7;

// Positions (for manual mode)
uniform float pos0;
uniform float pos1;
uniform float pos2;
uniform float pos3;
uniform float pos4;
uniform float pos5;
uniform float pos6;
uniform float pos7;

// Mapping controls
uniform float repeat;
uniform float offset;
uniform float smoothness;
uniform float alpha;
uniform int rotation;   // -1 = backward, 0 = none, 1 = forward
uniform float time;

out vec4 fragColor;

const float TAU = 6.283185307179586;

// ============================================================================
// Color Space Conversions
// ============================================================================

// --- RGB <-> HSV ---

vec3 hsv2rgb(vec3 hsv) {
    float h = hsv.x;
    float s = hsv.y;
    float v = hsv.z;

    float c = v * s;
    float hp = h * 6.0;
    float x = c * (1.0 - abs(mod(hp, 2.0) - 1.0));
    float m = v - c;

    vec3 rgb;
    if (hp < 1.0) {
        rgb = vec3(c, x, 0.0);
    } else if (hp < 2.0) {
        rgb = vec3(x, c, 0.0);
    } else if (hp < 3.0) {
        rgb = vec3(0.0, c, x);
    } else if (hp < 4.0) {
        rgb = vec3(0.0, x, c);
    } else if (hp < 5.0) {
        rgb = vec3(x, 0.0, c);
    } else {
        rgb = vec3(c, 0.0, x);
    }

    return rgb + vec3(m);
}

vec3 rgb2hsv(vec3 c) {
    float cmax = max(c.r, max(c.g, c.b));
    float cmin = min(c.r, min(c.g, c.b));
    float delta = cmax - cmin;

    float h = 0.0;
    if (delta > 0.0) {
        if (cmax == c.r) h = mod((c.g - c.b) / delta, 6.0) / 6.0;
        else if (cmax == c.g) h = ((c.b - c.r) / delta + 2.0) / 6.0;
        else h = ((c.r - c.g) / delta + 4.0) / 6.0;
    }
    float s = (cmax > 0.0) ? delta / cmax : 0.0;
    return vec3(h, s, cmax);
}

// --- Gamma transfer ---

vec3 linear2srgb(vec3 lin) {
    if (nmExtendedColor) {
        vec3 magnitude = abs(lin);
        vec3 encoded = 1.055 * pow(magnitude, vec3(1.0 / 2.4)) - 0.055;
        return sign(lin) * mix(encoded, magnitude * 12.92, lessThanEqual(magnitude, vec3(0.0031308)));
    }
    vec3 low = lin * 12.92;
    vec3 high = 1.055 * pow(max(lin, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
    return mix(high, low, step(lin, vec3(0.0031308)));
}

vec3 srgb2linear(vec3 c) {
    if (nmExtendedColor) {
        vec3 magnitude = abs(c);
        vec3 decoded = pow((magnitude + 0.055) / 1.055, vec3(2.4));
        return sign(c) * mix(decoded, magnitude / 12.92, lessThanEqual(magnitude, vec3(0.04045)));
    }
    vec3 low = c / 12.92;
    vec3 high = pow((c + 0.055) / 1.055, vec3(2.4));
    return mix(high, low, step(c, vec3(0.04045)));
}

// --- OkLab core ---

vec3 oklab2linear(vec3 lab) {
    float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
    float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
    float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;

    float l = l_ * l_ * l_;
    float m = m_ * m_ * m_;
    float s = s_ * s_ * s_;

    return vec3(
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    );
}

vec3 linear2oklab(vec3 lin) {
    float l = 0.4122214708 * lin.r + 0.5363325363 * lin.g + 0.0514459929 * lin.b;
    float m = 0.2119034982 * lin.r + 0.6806995451 * lin.g + 0.1073969566 * lin.b;
    float s = 0.0883024619 * lin.r + 0.2817188376 * lin.g + 0.6299787005 * lin.b;

    float l_ = (nmExtendedColor ? sign(l) * pow(abs(l), 1.0 / 3.0) : pow(max(l, 0.0), 1.0 / 3.0));
    float m_ = (nmExtendedColor ? sign(m) * pow(abs(m), 1.0 / 3.0) : pow(max(m, 0.0), 1.0 / 3.0));
    float s_ = (nmExtendedColor ? sign(s) * pow(abs(s), 1.0 / 3.0) : pow(max(s, 0.0), 1.0 / 3.0));

    return vec3(
        0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
        1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
        0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    );
}

// --- RGB <-> OkLab ---

vec3 oklab2rgb(vec3 lab) {
    if (nmExtendedColor) { return linear2srgb(oklab2linear(lab)); }
    return clamp(linear2srgb(oklab2linear(lab)), 0.0, 1.0);
}

vec3 rgb2oklab(vec3 rgb) {
    return linear2oklab(srgb2linear(rgb));
}

// --- RGB <-> OKLCH (L, C, H where H is 0-1 fractional turns) ---

vec3 oklch2rgb(vec3 lch) {
    float a = lch.y * cos(lch.z * TAU);
    float b = lch.y * sin(lch.z * TAU);
    if (nmExtendedColor) { return linear2srgb(oklab2linear(vec3(lch.x, a, b))); }
    return clamp(linear2srgb(oklab2linear(vec3(lch.x, a, b))), 0.0, 1.0);
}

vec3 rgb2oklch(vec3 rgb) {
    vec3 lab = rgb2oklab(rgb);
    float C = length(lab.yz);
    float h = atan(lab.z, lab.y);
    return vec3(lab.x, C, fract(h / TAU));
}

// --- Dispatch by mode ---

vec3 rgbToColorSpace(vec3 rgb, int mode) {
    if (mode == 1) return rgb2hsv(rgb);
    if (mode == 2) return rgb2oklab(rgb);
    if (mode == 3) return rgb2oklch(rgb);
    return rgb;
}

vec3 colorSpaceToRgb(vec3 color, int mode) {
    if (mode == 1) return hsv2rgb(color);
    if (mode == 2) return oklab2rgb(color);
    if (mode == 3) return oklch2rgb(color);
    return color;
}

// ============================================================================
// Color Array Interpolation
// ============================================================================

vec3 getColor(int index) {
    if (index == 0) return color0;
    if (index == 1) return color1;
    if (index == 2) return color2;
    if (index == 3) return color3;
    if (index == 4) return color4;
    if (index == 5) return color5;
    if (index == 6) return color6;
    return color7;
}

float getPosition(int index, int count) {
    if (positionMode == 0) {
        // Auto mode: even spacing
        return float(index) / float(count - 1);
    }
    // Manual mode: use position uniforms
    if (index == 0) return pos0;
    if (index == 1) return pos1;
    if (index == 2) return pos2;
    if (index == 3) return pos3;
    if (index == 4) return pos4;
    if (index == 5) return pos5;
    if (index == 6) return pos6;
    return pos7;
}

// Interpolate in color space with shortest-path hue for HSV/OKLCH
vec3 mixInColorSpace(vec3 a, vec3 b, float f, int mode) {
    if (mode == 1) {
        // HSV: hue is .x
        float dh = b.x - a.x;
        if (dh > 0.5) dh -= 1.0;
        if (dh < -0.5) dh += 1.0;
        return vec3(fract(a.x + dh * f), mix(a.y, b.y, f), mix(a.z, b.z, f));
    } else if (mode == 3) {
        // OKLCH: hue is .z
        float dh = b.z - a.z;
        if (dh > 0.5) dh -= 1.0;
        if (dh < -0.5) dh += 1.0;
        return vec3(mix(a.x, b.x, f), mix(a.y, b.y, f), fract(a.z + dh * f));
    }
    return mix(a, b, f);
}

vec3 sampleColorArray(float t, int count, float smoothAmount) {
    t = clamp(t, 0.0, 1.0);
    int mode = colorMode;

    // Cascade blend: smoothstep at each transition boundary
    vec3 result = rgbToColorSpace(getColor(0), mode);

    for (int i = 1; i < count; i++) {
        float boundary, bw;

        if (positionMode == 0) {
            // Auto: equal-width bands, transitions at i/count
            boundary = float(i) / float(count);
            bw = smoothAmount * 0.5 / float(count);
        } else {
            // Manual: transition at midpoint between adjacent positions
            float pPrev = getPosition(i - 1, count);
            float pCurr = getPosition(i, count);
            boundary = (pPrev + pCurr) * 0.5;
            bw = smoothAmount * (pCurr - pPrev) * 0.25;
        }

        float blend = smoothstep(boundary - bw, boundary + bw, t);
        vec3 nextColor = rgbToColorSpace(getColor(i), mode);
        result = mixInColorSpace(result, nextColor, blend, mode);
    }

    // Wrap-around blend: smooth the seam between last and first color
    // when the palette repeats (fract causes a hard edge at t=0/1)
    if (smoothAmount > 0.0) {
        float bw;
        if (positionMode == 0) {
            bw = smoothAmount * 0.5 / float(count);
        } else {
            float pLast = getPosition(count - 1, count);
            float pFirst = getPosition(0, count);
            float gap = 1.0 - pLast + pFirst;
            bw = smoothAmount * gap * 0.25;
        }

        if (bw > 0.0) {
            // Signed cyclic distance from the wrap boundary (t=0 ≡ t=1)
            float d = (t > 0.5) ? (t - 1.0) : t;
            // Interpolation factor: 0 = last color, 1 = first color
            float wrapFactor = smoothstep(-bw, bw, d);
            vec3 lastColor = rgbToColorSpace(getColor(count - 1), mode);
            vec3 firstColor = rgbToColorSpace(getColor(0), mode);
            vec3 wrapColor = mixInColorSpace(lastColor, firstColor, wrapFactor, mode);

            // Mask: 1.0 at wrap point, fading to 0.0 at edge of zone
            float wrapMask = 1.0 - smoothstep(0.0, bw, abs(d));
            result = mixInColorSpace(result, wrapColor, wrapMask, mode);
        }
    }

    return colorSpaceToRgb(result, mode);
}

void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    // Calculate UV from gl_FragCoord
    vec2 texSize = vec2(textureSize(inputTex, 0));
    vec2 uv = gl_FragCoord.xy / texSize;

    // Get input color
    vec4 inputColor = texture(inputTex, uv);

    // Calculate luminance as the t value
    float lum = dot(inputColor.rgb, vec3(0.299, 0.587, 0.114));

    // Apply mapping: repeat, offset, and rotation (animation)
    float t = lum * (1.0 - 1e-4) * repeat + offset;

    if (rotation == -1) {
        t += time;
    } else if (rotation == 1) {
        t -= time;
    }

    t = fract(t);

    // Sample the color array gradient
    vec3 gradientColor = sampleColorArray(t, colorCount, smoothness);

    // Blend with original based on alpha
    vec3 blendedColor = mix(inputColor.rgb, (nmExtendedColor ? gradientColor * inputColor.a : gradientColor), alpha);

    fragColor = vec4(blendedColor, inputColor.a);
}
