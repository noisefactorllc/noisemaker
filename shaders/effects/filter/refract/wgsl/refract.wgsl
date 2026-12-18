const nmExtendedColor: bool = false;

/*
 * Refract shader (WGSL fragment version).
 * Applies noise-based UV perturbations to refract the input feed.
 * Scale and strength controls are normalized relative to resolution to prevent tearing.
 */

const PI : f32 = 3.14159265359;
const TAU : f32 = 6.28318530718;

@group(0) @binding(0) var samp : sampler;
@group(0) @binding(1) var inputTex : texture_2d<f32>;
@group(0) @binding(2) var<uniform> mode : i32;
@group(0) @binding(3) var<uniform> amount : f32;
@group(0) @binding(4) var<uniform> direction : f32;
@group(0) @binding(5) var<uniform> blendMode : i32;
@group(0) @binding(6) var<uniform> mixAmt : f32;
@group(0) @binding(7) var<uniform> wrap : i32;
@group(0) @binding(8) var<uniform> resolution : vec2<f32>;
@group(0) @binding(9) var<uniform> tileOffset : vec2<f32>;
@group(0) @binding(10) var<uniform> fullResolution : vec2<f32>;

fn map_range(value : f32, inMin : f32, inMax : f32, outMin : f32, outMax : f32) -> f32 {
    return outMin + (outMax - outMin) * (value - inMin) / (inMax - inMin);
}

fn desaturate(color : vec3<f32>) -> f32 {
    return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

fn convolve_kernel(uv : vec2<f32>, kernel : array<f32, 9>, divide : bool) -> vec3<f32> {
    // Convert global UV to local UV for sampling inputTex
    let localUV = (uv * fullResolution - tileOffset) / vec2<f32>(textureDimensions(inputTex, 0));

    let dims = vec2<f32>(textureDimensions(inputTex, 0));
    let steps = 1.0 / dims;
    var offsets : array<vec2<f32>, 9>;
    offsets[0] = vec2<f32>(-steps.x, -steps.y);
    offsets[1] = vec2<f32>(0.0, -steps.y);
    offsets[2] = vec2<f32>(steps.x, -steps.y);
    offsets[3] = vec2<f32>(-steps.x, 0.0);
    offsets[4] = vec2<f32>(0.0, 0.0);
    offsets[5] = vec2<f32>(steps.x, 0.0);
    offsets[6] = vec2<f32>(-steps.x, steps.y);
    offsets[7] = vec2<f32>(0.0, steps.y);
    offsets[8] = vec2<f32>(steps.x, steps.y);

    var kernelWeight : f32 = 0.0;
    var conv : vec3<f32> = vec3<f32>(0.0);
    let scale = floor(map_range(amount, 0.0, 100.0, 0.0, 20.0));

    for (var i : i32 = 0; i < 9; i = i + 1) {
        let color = textureSample(inputTex, samp, localUV + offsets[i] * scale).rgb;
        conv = conv + color * kernel[i];
        kernelWeight = kernelWeight + kernel[i];
    }

    if (divide && kernelWeight != 0.0) {
        conv = conv / kernelWeight;
    }

    return clamp(conv, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn derivX(uv : vec2<f32>, divide : bool) -> vec3<f32> {
    var kernel : array<f32, 9>;
    kernel[0] = 0.0; kernel[1] = 0.0; kernel[2] = 0.0;
    kernel[3] = 0.0; kernel[4] = 1.0; kernel[5] = -1.0;
    kernel[6] = 0.0; kernel[7] = 0.0; kernel[8] = 0.0;
    return convolve_kernel(uv, kernel, divide);
}

fn derivY(uv : vec2<f32>, divide : bool) -> vec3<f32> {
    var kernel : array<f32, 9>;
    kernel[0] = 0.0; kernel[1] = 0.0; kernel[2] = 0.0;
    kernel[3] = 0.0; kernel[4] = 1.0; kernel[5] = 0.0;
    kernel[6] = 0.0; kernel[7] = -1.0; kernel[8] = 0.0;
    return convolve_kernel(uv, kernel, divide);
}

fn blendOverlay(a : f32, b : f32) -> f32 {
    if (a < 0.5) {
        return 2.0 * a * b;
    }
    return 1.0 - 2.0 * (1.0 - a) * (1.0 - b);
}

// Evaluate the ratio in each channel's available range. Even at the pole,
// feedback cannot amplify a channel beyond the stronger input or white.
fn nmDodge(base: vec4<f32>, light: vec4<f32>, squareBase: bool) -> vec4<f32> {
    if (all(light == vec4<f32>(1.0))) { return max(base, light); }
    let peak = max(vec4<f32>(1.0), max(abs(base), abs(light)));
    var numerator = base / peak;
    if (squareBase) { numerator *= abs(numerator); }
    let divisor = max(1.0 - light / peak, vec4<f32>(0.001));
    return peak * clamp(numerator / divisor, vec4<f32>(-1.0), vec4<f32>(1.0));
}

fn blendSoftLight(base : f32, blend : f32) -> f32 {
    // A wide-gamut primary may have negative components in working RGB.
    if (nmExtendedColor && base < 0.0) {
        if (blend < 0.5) {
            return 2.0 * base * blend - base * base * (1.0 - 2.0 * blend);
        }
        return -sqrt(-base) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend);
    }
    if (blend < 0.5) {
        return 2.0 * base * blend + base * base * (1.0 - 2.0 * blend);
    }
    return sqrt(base) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend);
}

fn vec4_eq(a : vec4<f32>, b : vec4<f32>) -> bool {
    return all(a == b);
}

fn blend_colors(color1 : vec4<f32>, color2 : vec4<f32>) -> vec3<f32> {
    var color : vec4<f32>;
    var middle = vec4<f32>(0.0);
    var amt = map_range(mixAmt, 0.0, 100.0, 0.0, 1.0);

    if (blendMode == 0) {
        // add
        middle = select(min(color1 + color2, vec4<f32>(1.0)), vec4<f32>(color1.rgb + color2.rgb, min(color1.a + color2.a, 1.0)), nmExtendedColor);
    } else if (blendMode == 2) {
        // color burn
        let zeroMask = (color2 == vec4<f32>(0.0));
        let safeDenom = select(color2, vec4<f32>(1.0), zeroMask);
        middle = select(max((1.0 - ((1.0 - color1) / safeDenom)), vec4<f32>(0.0)), vec4<f32>(0.0), zeroMask);
    } else if (blendMode == 3) {
        // color dodge
        if (nmExtendedColor) {
            middle = nmDodge(color1, color2, false);
        } else if (vec4_eq(color2, vec4<f32>(1.0))) {
            middle = color2;
        } else {
            middle = min(color1 / (1.0 - color2), vec4<f32>(1.0));
        }
    } else if (blendMode == 4) {
        // darken
        middle = min(color1, color2);
    } else if (blendMode == 5) {
        // difference
        middle = abs(color1 - color2);
    } else if (blendMode == 6) {
        // exclusion
        middle = color1 + color2 - 2.0 * color1 * color2;
    } else if (blendMode == 7) {
        // glow
        if (nmExtendedColor) {
            middle = nmDodge(color1, color2, true);
        } else if (vec4_eq(color2, vec4<f32>(1.0))) {
            middle = color2;
        } else {
            middle = min(color1 * color1 / (1.0 - color2), vec4<f32>(1.0));
        }
    } else if (blendMode == 8) {
        // hard light
        middle = vec4<f32>(
            blendOverlay(color2.r, color1.r),
            blendOverlay(color2.g, color1.g),
            blendOverlay(color2.b, color1.b),
            mix(color1.a, color2.a, 0.5)
        );
    } else if (blendMode == 9) {
        // lighten
        middle = max(color1, color2);
    } else if (blendMode == 10) {
        // mix
        middle = mix(color1, color2, 0.5);
    } else if (blendMode == 11) {
        // multiply
        middle = color1 * color2;
    } else if (blendMode == 12) {
        // negation
        middle = vec4<f32>(1.0) - abs(vec4<f32>(1.0) - color1 - color2);
    } else if (blendMode == 13) {
        // overlay
        middle = vec4<f32>(
            blendOverlay(color1.r, color2.r),
            blendOverlay(color1.g, color2.g),
            blendOverlay(color1.b, color2.b),
            mix(color1.a, color2.a, 0.5)
        );
    } else if (blendMode == 14) {
        // phoenix
        middle = min(color1, color2) - max(color1, color2) + vec4<f32>(1.0);
    } else if (blendMode == 15) {
        // reflect
        if (nmExtendedColor) {
            middle = nmDodge(color2, color1, true);
        } else if (vec4_eq(color1, vec4<f32>(1.0))) {
            middle = color1;
        } else {
            middle = min(color2 * color2 / (1.0 - color1), vec4<f32>(1.0));
        }
    } else if (blendMode == 16) {
        // screen
        middle = 1.0 - ((1.0 - color1) * (1.0 - color2));
    } else if (blendMode == 17) {
        // soft light
        middle = vec4<f32>(
            blendSoftLight(color1.r, color2.r),
            blendSoftLight(color1.g, color2.g),
            blendSoftLight(color1.b, color2.b),
            mix(color1.a, color2.a, 0.5)
        );
    } else if (blendMode == 18) {
        // subtract
        middle = select(max(color1 + color2 - 1.0, vec4<f32>(0.0)), vec4<f32>(color1.rgb + color2.rgb - 1.0, max(color1.a + color2.a - 1.0, 0.0)), nmExtendedColor);
    }

    if (amt == 0.5) {
        color = middle;
    } else if (amt < 0.5) {
        amt = map_range(amt, 0.0, 0.5, 0.0, 1.0);
        color = mix(color1, middle, amt);
    } else {
        amt = map_range(amt, 0.5, 1.0, 0.0, 1.0);
        color = mix(middle, color2, amt);
    }

    return color.rgb;
}

@fragment
fn main(@builtin(position) position : vec4<f32>) -> @location(0) vec4<f32> {
    let globalCoord = position.xy + tileOffset;
    var uv = globalCoord / fullResolution;

    var color = vec4<f32>(0.0);

    // Convert global UV to local UV for sampling inputTex
    let localUV = (uv * fullResolution - tileOffset) / vec2<f32>(textureDimensions(inputTex, 0));
    let inputColor = textureSample(inputTex, samp, localUV);
    let brightness = desaturate(inputColor.rgb) + direction / 360.0;

    // In tiling mode, clamp displacement to overlap budget
    var displacement = amount * 0.01;
    if (fullResolution.x > resolution.x || fullResolution.y > resolution.y) {
        let maxDisplacement = 256.0 / max(fullResolution.x, fullResolution.y);
        displacement = min(displacement, maxDisplacement);
    }

    if (mode == 0) {
        uv.x = uv.x + cos(brightness * TAU) * displacement;
        uv.y = uv.y + sin(brightness * TAU) * displacement;
    } else if (mode == 1) {
        uv.y = uv.y + desaturate(derivX(uv, false)) * displacement;
        uv.x = uv.x + desaturate(derivY(uv, false)) * displacement;
    }

    if (wrap == 0) {
        // mirror (default)
        uv = abs((uv + 1.0) - 2.0 * floor((uv + 1.0) / 2.0) - 1.0);
    } else if (wrap == 1) {
        // repeat
        uv = uv - 1.0 * floor(uv / 1.0);
    } else if (wrap == 2) {
        // clamp
        uv = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
    }

    // Convert warped global UV to local UV for sampling
    let warpedLocalUV = (uv * fullResolution - tileOffset) / vec2<f32>(textureDimensions(inputTex, 0));
    color = textureSample(inputTex, samp, warpedLocalUV);
    color = vec4<f32>(blend_colors(inputColor, color), color.a);

    return color;
}
