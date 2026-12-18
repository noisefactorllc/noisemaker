/*
 * Feedback post-processing shader.
 * Offers blend modes alongside hue, distortion, and brightness controls for the accumulated feedback buffer.
 * Mix factors are normalized to avoid runaway amplification when combining the live input with the recirculated image.
 */

#ifdef GL_ES
precision highp float;
precision highp int;
#endif

const bool nmExtendedColor = false;

uniform sampler2D inputTex;   // Live input from previous effect
uniform sampler2D selfTex;    // Feedback buffer (previous frame output)
uniform vec2 resolution;
uniform float time;
uniform int seed;

// Transform uniforms
uniform float scaleAmt;
uniform float rotation;

// Feedback uniforms  
uniform int blendMode;
uniform float mixAmt;

// Color uniforms
uniform float hueRotation;
uniform float intensity;

// Lens uniforms
uniform float distortion;
uniform float aberration;

// Refraction uniforms
uniform float refractAAmt;
uniform float refractBAmt;
uniform float refractADir;
uniform float refractBDir;
uniform bool resetState;

out vec4 fragColor;

// The min/max clamp keeps the value it wraps from being rearranged or fused
// into the next operation. Its bound comes from the resolution uniform (at
// least one pixel), so it is value-exact for every value this shader computes,
// and the compiler cannot prove it away.
float pin(float x) {
    float bound = 1e30 * resolution.x;
    return min(max(x, -bound), bound);
}

// Error of the product a * b against its rounded value p (Dekker). The clamps
// keep the splitting exact.
float productError(float a, float b, float p) {
    float sa = pin(4097.0 * a);
    float ah = pin(sa - pin(sa - a));
    float al = a - ah;
    float sb = pin(4097.0 * b);
    float bh = pin(sb - pin(sb - b));
    float bl = b - bh;
    return pin(pin(pin(pin(ah * bh) - p) + pin(ah * bl)) + pin(al * bh)) + pin(al * bl);
}

// a / b with correct rounding, computed in the same steps as the WGSL shader.
float divRound(float a, float b) {
    float q = pin(a / b);
    float p = pin(q * b);
    float r = pin(pin(a - p) - productError(q, b, p));
    return pin(q + pin(r / b));
}

#define PI 3.14159265359
#define TAU 6.28318530718
#define aspectRatio (resolution.x / resolution.y)

float map(float value, float inMin, float inMax, float outMin, float outMax) {
    return outMin + (outMax - outMin) * (value - inMin) / (inMax - inMin);
}

float blendOverlay(float a, float b) {
    return a < 0.5 ? (2.0 * a * b) : (1.0 - 2.0 * (1.0 - a) * (1.0 - b));
}

// Guard singular channels independently in color burn.
vec4 blendDivisor(vec4 d) {
    if (!nmExtendedColor) { return d; }
    vec4 magnitude = max(abs(d), vec4(0.001));
    return mix(magnitude, -magnitude, lessThan(d, vec4(0.0)));
}

// Evaluate the ratio in each channel's available range. Even at the pole,
// feedback cannot amplify a channel beyond the stronger input or white.
vec4 nmDodge(vec4 base, vec4 light, bool squareBase) {
    if (light == vec4(1.0)) { return max(base, light); }
    vec4 peak = max(vec4(1.0), max(abs(base), abs(light)));
    vec4 numerator = base / peak;
    if (squareBase) { numerator *= abs(numerator); }
    vec4 divisor = max(1.0 - light / peak, vec4(0.001));
    return peak * clamp(numerator / divisor, vec4(-1.0), vec4(1.0));
}

// The cloak multiplies separately sampled colors. Normalize before both products.
vec4 nmCloakReflection(vec4 base, vec4 baseTap, vec4 light, vec4 lightTap) {
    vec4 peak = max(vec4(1.0), max(max(abs(base), abs(baseTap)), max(abs(light), abs(lightTap))));
    vec4 numerator = (base / peak) * abs(baseTap / peak);
    vec4 weight = (light / peak) * abs(lightTap / peak);
    vec4 divisor = max(1.0 - weight, vec4(0.00000001));
    vec4 result = peak * clamp(numerator / divisor, vec4(-1.0), vec4(1.0));
    if (weight.a == 1.0) { result.a = 1.0; }
    return result;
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

vec4 cloak(vec2 st) {
    float m = map(mixAmt, 0.0, 100.0, 0.0, 1.0);
    float ra = map(refractAAmt, 0.0, 100.0, 0.0, 0.125);
    float rb = map(refractBAmt, 0.0, 100.0, 0.0, 0.125);

    vec4 leftColor = texture(inputTex, st);
    vec4 rightColor = texture(selfTex, st);

    // When the mixer is all the way to the left, we see left refracted by right
    vec2 leftUV = vec2(st);
    float rightLen = length(rightColor.rgb);
    leftUV.x += cos(rightLen * TAU) * ra;
    leftUV.y += sin(rightLen * TAU) * ra;

    vec4 leftRefracted = texture(inputTex, fract(leftUV));

    // When the mixer is all the way to the right, we see right refracted by left
    vec2 rightUV = vec2(st);
    float leftLen = length(leftColor.rgb);
    rightUV.x += cos(leftLen * TAU) * rb;
    rightUV.y += sin(leftLen * TAU) * rb;

    vec4 rightRefracted = texture(selfTex, fract(rightUV));

    // As the mixer approaches midpoint, mix the two refracted outputs using the same
    // logic as the "reflect" mode in coalesce.
    vec4 leftReflected;
    vec4 rightReflected;
    if (nmExtendedColor) {
        leftReflected = nmCloakReflection(rightRefracted, rightColor, leftRefracted, leftColor);
        rightReflected = nmCloakReflection(leftRefracted, leftColor, rightRefracted, rightColor);
    } else {
        leftReflected = min(rightRefracted * rightColor / (1.0 - leftRefracted * leftColor), vec4(1.0));
        rightReflected = min(leftRefracted * leftColor / (1.0 - rightRefracted * rightColor), vec4(1.0));
    }

    vec4 left = vec4(1.0);
    vec4 right = vec4(1.0);
    if (mixAmt < 50.0) {
        left = mix(leftRefracted, leftReflected, map(mixAmt, 0.0, 50.0, 0.0, 1.0));
        right = rightReflected;
    } else {
        left = leftReflected;
        right = mix(rightReflected, rightRefracted, map(mixAmt, 50.0, 100.0, 0.0, 1.0));
    }

    return mix(left, right, m);
}

vec4 blend(vec4 color1, vec4 color2, int mode, float factor) {
    vec4 color;
    vec4 middle;

    float amt = map(mixAmt, 0.0, 100.0, 0.0, 1.0);

    if (mode == 0) {
        // add
        middle = (nmExtendedColor ? vec4(color1.rgb + color2.rgb, min(color1.a + color2.a, 1.0)) : min(color1 + color2, 1.0));
    } else if (mode == 2) {
        // color burn
        middle = (color2 == vec4(0.0)) ? color2 : max((1.0 - ((1.0 - color1) / blendDivisor(color2))), vec4(0.0));
    } else if (mode == 3) {
        // color dodge
        if (nmExtendedColor) {
            middle = nmDodge(color1, color2, false);
        } else {
            middle = (color2 == vec4(1.0)) ? color2 : min(color1 / (1.0 - color2), vec4(1.0));
        }
    } else if (mode == 4) {
        // darken
        middle = min(color1, color2);
    } else if (mode == 5) {
        // difference
        middle = abs(color1 - color2);
        middle.a = max(color1.a, color2.a);
    } else if (mode == 6) {
        // exclusion
        middle = color1 + color2 - 2.0 * color1 * color2;
        middle.a = max(color1.a, color2.a);
    } else if (mode == 7) {
        // glow
        if (nmExtendedColor) {
            middle = nmDodge(color1, color2, true);
        } else {
            middle = (color2 == vec4(1.0)) ? color2 : min(color1 * color1 / (1.0 - color2), vec4(1.0));
        }
    } else if (mode == 8) {
        // hard light
        middle = vec4(blendOverlay(color2.r, color1.r), blendOverlay(color2.g, color1.g), blendOverlay(color2.b, color1.b), mix(color1.a, color2.a, 0.5));
    } else if (mode == 9) {
        // lighten
        middle = max(color1, color2);
    } else if (mode == 10) {
        // mix
        middle = mix(color1, color2, 0.5);
    } else if (mode == 11) {
        // multiply
        middle = color1 * color2;
    } else if (mode == 12) {
        // negation
        middle = vec4(1.0) - abs(vec4(1.0) - color1 - color2);
        middle.a = max(color1.a, color2.a);
    } else if (mode == 13) {
        // overlay
        middle = vec4(blendOverlay(color1.r, color2.r), blendOverlay(color1.g, color2.g), blendOverlay(color1.b, color2.b), mix(color1.a, color2.a, 0.5));
    } else if (mode == 14) {
        // phoenix
        middle = min(color1, color2) - max(color1, color2) + vec4(1.0);
    } else if (mode == 15) {
        // reflect
        if (nmExtendedColor) {
            middle = nmDodge(color2, color1, true);
        } else {
            middle = (color1 == vec4(1.0)) ? color1 : min(color2 * color2 / (1.0 - color1), vec4(1.0));
        }
    } else if (mode == 16) {
        // screen
        middle = 1.0 - ((1.0 - color1) * (1.0 - color2));
    } else if (mode == 17) {
        // soft light
        middle = vec4(blendSoftLight(color1.r, color2.r), blendSoftLight(color1.g, color2.g), blendSoftLight(color1.b, color2.b), mix(color1.a, color2.a, 0.5));
    } else if (mode == 18) {
        // subtract
        middle = (nmExtendedColor ? vec4(color1.rgb + color2.rgb - 1.0, max(color1.a + color2.a - 1.0, 0.0)) : max(color1 + color2 - 1.0, 0.0));
    } else {
        // fallback to mix
        middle = mix(color1, color2, 0.5);
    }

    if (factor == 0.5) {
        color = middle;
    } else if (factor < 0.5) {
        factor = map(amt, 0.0, 0.5, 0.0, 1.0);
        color = mix(color1, middle, factor);
    } else if (factor > 0.5) {
        factor = map(amt, 0.5, 1.0, 0.0, 1.0);
        color = mix(middle, color2, factor);
    }

    return color;
}

vec3 brightnessContrast(vec3 color) {
    float bright = map(intensity * 0.1, -100.0, 100.0, -0.5, 0.5);
    float cont = map(intensity * 0.1, -100.0, 100.0, 0.5, 1.5);
    // Fade positive gain in highlights so the feedback loop cannot keep
    // boosting the same light. A brighter live source still passes through.
    if (nmExtendedColor && cont > 1.0 && (blendMode == 3 || blendMode == 7 || blendMode == 15 || blendMode == 100)) {
        vec3 adjusted = (color - 0.5) * cont + 0.5 + bright;
        return mix(adjusted, color, smoothstep(vec3(1.0), vec3(2.0), abs(color)));
    }
    color = (color - 0.5) * cont + 0.5 + bright;
    return color;
}

vec2 rotate2D(vec2 st, float rot) {
    st.x *= aspectRatio;
    rot = map(rot, 0.0, 360.0, 0.0, 2.0);
    float angle = rot * PI;
    st -= vec2(0.5 * aspectRatio, 0.5);
    st = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * st;
    st += vec2(0.5 * aspectRatio, 0.5);
    st.x /= aspectRatio;
    return st;
}

vec3 hsv2rgb(vec3 hsv) {
    float h = fract(hsv.x);
    float s = hsv.y;
    float v = hsv.z;
    
    float c = v * s;
    float x = c * (1.0 - abs(mod(h * 6.0, 2.0) - 1.0));
    float m = v - c;

    vec3 rgb;
    if (0.0 <= h && h < 1.0/6.0) {
        rgb = vec3(c, x, 0.0);
    } else if (1.0/6.0 <= h && h < 2.0/6.0) {
        rgb = vec3(x, c, 0.0);
    } else if (2.0/6.0 <= h && h < 3.0/6.0) {
        rgb = vec3(0.0, c, x);
    } else if (3.0/6.0 <= h && h < 4.0/6.0) {
        rgb = vec3(0.0, x, c);
    } else if (4.0/6.0 <= h && h < 5.0/6.0) {
        rgb = vec3(x, 0.0, c);
    } else {
        // The last sector also takes h = 1.0, which fract() returns for a hue
        // just below a whole number. There x is 0, the colour of h = 0.0, so
        // the hue wraps whatever range the compiler assumes for fract().
        rgb = vec3(c, 0.0, x);
    }

    return rgb + vec3(m, m, m);
}

vec3 rgb2hsv(vec3 rgb) {
    float r = rgb.r;
    float g = rgb.g;
    float b = rgb.b;
    
    float maxC = max(r, max(g, b));
    float minC = min(r, min(g, b));
    float delta = maxC - minC;

    float h = 0.0;
    if (delta != 0.0) {
        if (maxC == r) {
            h = mod((g - b) / delta, 6.0) / 6.0;
        } else if (maxC == g) {
            h = ((b - r) / delta + 2.0) / 6.0;
        } else if (maxC == b) {
            h = ((r - g) / delta + 4.0) / 6.0;
        }
    }
    
    float s = (maxC == 0.0) ? 0.0 : delta / maxC;
    float v = maxC;

    return vec3(h, s, v);
}

vec4 getImage(vec2 st) {
    st = rotate2D(st, rotation);

    // aberration and lensing
    vec2 diff = 0.5 - st;
    float centerDist = length(diff);

    float distort = 0.0;
    float zoom = 0.0;
    if (distortion < 0.0) {
        distort = map(distortion, -100.0, 0.0, -2.0, 0.0);
        zoom = map(distortion, -100.0, 0.0, 0.04, 0.0);
    } else {
        distort = map(distortion, 0.0, 100.0, 0.0, 2.0);
        zoom = map(distortion, 0.0, 100.0, 0.0, -1.0);
    }

    st = (st - diff * zoom) - diff * centerDist * centerDist * distort;

    // scale
    float scale = 100.0 / scaleAmt;
    if (scale == 0.0) {
        scale = 1.0;
    }
    st *= scale;
    
    // center
    st.x -= (scale * 0.5) - (0.5 - (1.0 / resolution.x * scale));
    st.y += (scale * 0.5) + (0.5 - (1.0 / resolution.y * scale)) - (scale);

    // nudge by one pixel to avoid drift
    st += 1.0 / resolution;

    // tile
    st = fract(st);

    // chromatic aberration
    float aberrationOffset = map(aberration, 0.0, 100.0, 0.0, 0.1) * centerDist * PI * 0.5;

    // Sample selfTex directly without Y flip

    float redOffset = mix(clamp(st.x + aberrationOffset, 0.0, 1.0), st.x, st.x);
    vec4 red = texture(selfTex, vec2(redOffset, st.y));

    vec4 green = texture(selfTex, st);

    float blueOffset = mix(st.x, clamp(st.x - aberrationOffset, 0.0, 1.0), st.x);
    vec4 blue = texture(selfTex, vec2(blueOffset, st.y));

    vec4 tex = vec4(red.r, green.g, blue.b, 1.0);
    tex.rgb = tex.rgb * tex.a;
    
    return tex;
}

void main() {
    vec2 uv = gl_FragCoord.xy / resolution;
    
    // If resetState is true, bypass feedback and return input directly
    if (resetState) {
        fragColor = texture(inputTex, uv);
        return;
    }

    vec4 color = vec4(0.0);

    if (blendMode == 100) {
        // cloak mode
        color = cloak(uv);
    } else {
        float ra = map(refractAAmt, 0.0, 100.0, 0.0, 0.125);
        float rb = map(refractBAmt, 0.0, 100.0, 0.0, 0.125);

        vec4 leftColor = texture(inputTex, uv);
        vec4 rightColor = texture(selfTex, uv);

        // refract a->b
        vec2 leftUV = vec2(uv);
        float rightLen = length(rightColor.rgb) + refractADir / 360.0;
        leftUV.x += cos(rightLen * TAU) * ra;
        leftUV.y += sin(rightLen * TAU) * ra;

        // refract b->a
        vec2 rightUV = vec2(uv);
        float leftLen = length(leftColor.rgb) + refractBDir / 360.0;
        rightUV.x += cos(leftLen * TAU) * rb;
        rightUV.y += sin(leftLen * TAU) * rb;

        color = blend(texture(inputTex, leftUV), getImage(rightUV), blendMode, mixAmt * 0.01);
    }

    // hue rotation
    vec3 hsv = rgb2hsv(color.rgb);
    // Compute the shift on its own, in the same steps as the WGSL shader, so
    // both backends add the same correctly rounded value to the hue.
    float hueShift = pin(-0.05 + divRound(pin(0.1 * (hueRotation + 180.0)), 360.0));
    hsv[0] = fract(hsv[0] + hueShift);
    color.rgb = hsv2rgb(hsv);

    // brightness/contrast
    color.rgb = brightnessContrast(color.rgb);

    fragColor = color;
}
