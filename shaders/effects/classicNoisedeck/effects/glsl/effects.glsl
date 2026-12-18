#version 300 es

/*
 * General effects shader.
 * Provides color inversion, emboss, edge, and blur effects as a serial pipeline tuned for realtime toggling.
 * Maps intensity sliders into safe ranges to prevent clipping while stacking multiple filters.
 */

precision highp float;
precision highp int;

const bool nmExtendedColor = false;

// EFFECT and FLIP are compile-time defines injected by the runtime (see
// definition.js `globals.effect.define` / `globals.flip.define`). Same Knob 2
// rationale as classicNoisedeck/noise: a runtime ~20-way `effect` dispatch
// pulls every leaf effect function (bloom, sobel, derivatives, convolution
// kernels, etc.) into HLSL inlining at the same call site, even though only
// one is reachable at a time. Wrapping the cascade in #if blocks lets ANGLE
// DCE the unreachable branches.
#ifndef EFFECT
#define EFFECT 0
#endif
#ifndef FLIP
#define FLIP 0
#endif

uniform sampler2D inputTex;
uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
// CPU-computed reciprocals of fullResolution. The uv chain multiplies by this
// instead of dividing: Dawn's relaxed math lowers a vec2 division to an
// approximate reciprocal multiply while ANGLE divides correctly, and the
// 1-2 ulp uv difference flips sampler taps. A multiply of identical values
// is bit-deterministic.
uniform vec2 invFullResolution;
uniform float aspect;
uniform float aspectInv;
uniform float renderScale;
uniform float time;
uniform float effectAmt;
uniform float scaleAmt;
uniform float rotation;
uniform float offsetX;
uniform float offsetY;
uniform float intensity;
uniform float saturation;
out vec4 fragColor;

// convolution kernels
float emboss[9];
float sharpen[9];
float blur[9];
float edge[9];
float edge2[9];
float edge3[9];
float sharpenBlur[9];

#define PI 3.14159265359
#define TAU 6.28318530718


void loadKernels() {
    // kernels can be declared outside of function but values must be set inside function
    // emboss kernel
    emboss[0] = -2.0; emboss[1] = -1.0; emboss[2] = 0.0;
    emboss[3] = -1.0; emboss[4] = 1.0; emboss[5] = 1.0;
    emboss[6] = 0.0; emboss[7] = 1.0; emboss[8] = 2.0;

    // sharpen kernel
    sharpen[0] = -1.0; sharpen[1] = 0.0; sharpen[2] = -1.0;
    sharpen[3] = 0.0; sharpen[4] = 5.0; sharpen[5] = 0.0;
    sharpen[6] = -1.0; sharpen[7] = 0.0; sharpen[8] = -1.0;

    // gaussian blur kernel
    blur[0] = 1.0; blur[1] = 2.0; blur[2] = 1.0;
    blur[3] = 2.0; blur[4] = 4.0; blur[5] = 2.0;
    blur[6] = 1.0; blur[7] = 2.0; blur[8] = 1.0;

    // edge detect kernel
    edge[0] = -1.0; edge[1] = -1.0; edge[2] = -1.0;
    edge[3] = -1.0; edge[4] = 8.0; edge[5] = -1.0;
    edge[6] = -1.0; edge[7] = -1.0; edge[8] = -1.0;

    // edge detect kernel 2
    edge2[0] = -1.0; edge2[1] = 0.0; edge2[2] = -1.0;
    edge2[3] = 0.0; edge2[4] = 4.0; edge2[5] = 0.0;
    edge2[6] = -1.0; edge2[7] = 0.0; edge2[8] = -1.0;

    // edge detect kernel 3 - with gaussian smoothing
    edge3[0] = -0.875; edge3[1] = -0.75; edge3[2] = -0.875;
    edge3[3] = -0.75; edge3[4] = 5.0; edge3[5] = -0.75;
    edge3[6] = -0.875; edge3[7] = -0.75; edge3[8] = -0.875;

    // sharpen-blur kernel
    sharpenBlur[0] = -2.0; sharpenBlur[1] = 2.0; sharpenBlur[2] = -2.0;
    sharpenBlur[3] = 2.0; sharpenBlur[4] = 1.0; sharpenBlur[5] = 2.0;
    sharpenBlur[6] = -2.0; sharpenBlur[7] = 2.0; sharpenBlur[8] = -2.0;
}

// PCG PRNG - MIT License
// https://github.com/riccardoscalco/glsl-pcg-prng
uvec3 pcg(uvec3 v) {
	v = v * uint(1664525) + uint(1013904223);

	v.x += v.y * v.z;
	v.y += v.z * v.x;
	v.z += v.x * v.y;

	v ^= v >> uint(16);

	v.x += v.y * v.z;
	v.y += v.z * v.x;
	v.z += v.x * v.y;

	return v;
}

vec3 prng (vec3 p) {
	return vec3(pcg(uvec3(p))) / float(uint(0xffffffff));
}
// end PCG PRNG

float random(vec2 p) {
    vec3 p2 = vec3(p, 0.0);
    return float(pcg(uvec3(p2)).x) / float(uint(0xffffffff));
}


float map(float value, float inMin, float inMax, float outMin, float outMax) {
    // The final division lowers differently: Dawn computes x * rcp(span)
    // (approximate reciprocal), ANGLE a correctly-rounded divide, so mapped
    // values differ by ~1 ulp and knife-edge taps flip. One Newton-Raphson
    // step pins the reciprocal to the same value on both backends (multiply
    // and subtract are correctly rounded in both Metal math modes). The clamp
    // keeps the span*rmul product from fusing into the (2.0 - ...) subtract.
    float span = inMax - inMin;
    float rmul = 1.0 / span;
    float mc = min(max(span * rmul, -1e38), 1e38);
    return outMin + (outMax - outMin) * ((value - inMin) * (rmul * (2.0 - mc)));
}

vec2 rotate2D(vec2 st, float rot) {
    // min/max clamps pin the evaluation order at every multiply that feeds an
    // add or the caller's arithmetic: relaxed math contracts those pairs into
    // fma while standard math double-rounds, and the 1 ulp difference flips
    // sampler taps. The clamps are value-exact for finite values. The final
    // rescale multiplies by the CPU-computed reciprocal (aspectInv) instead
    // of dividing, so both backends evaluate the same correctly-rounded
    // multiply.
    st.x *= aspect;
    st.x = min(max(st.x, -1e38), 1e38);
    rot = map(rot, 0.0, 360.0, 0.0, 2.0);
    float angle = rot * PI;
    float ox = min(max(0.5 * aspect, -1e38), 1e38);
    st -= vec2(ox, 0.5);
    float ca = cos(angle);
    float sa = sin(angle);
    float px = min(max(ca * st.x, -1e38), 1e38);
    float py = min(max(sa * st.y, -1e38), 1e38);
    float qx = min(max(-sa * st.x, -1e38), 1e38);
    float qy = min(max(ca * st.y, -1e38), 1e38);
    st = vec2(px + py, qx + qy);
    st += vec2(ox, 0.5);
    st.x *= aspectInv;
    st = min(max(st, vec2(-1e38)), vec2(1e38));
    return st;
}

vec3 brightnessContrast(vec3 color) {
    float bright = map(intensity, -100.0, 100.0, -0.4, 0.4);
    float cont = 1.0;
    if ( intensity < 0.0) {
        cont = map(intensity, -100.0, 0.0, 0.5, 1.0);
    } else {
        cont = map(intensity, 0.0, 100.0, 1.0, 1.5);
    }

    color = (color - 0.5) * cont + 0.5 + bright;
    return color;
}

vec3 saturate(vec3 color) {
    float sat = map(saturation, -100.0, 100.0, -1.0, 1.0);
    float avg = (color.r + color.g + color.b) / 3.0;
    color -= (avg - color) * sat;
    return color;
}

vec3 hsv2rgb(vec3 hsv) {
    float h = fract(hsv.x);
    float s = hsv.y;
    float v = hsv.z;
    
    float c = v * s; // Chroma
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
        rgb = vec3(c, 0.0, x);
    }

    return rgb + vec3(m, m, m);
}

vec3 rgb2hsv(vec3 rgb) {
    float r = rgb.r;
    float g = rgb.g;
    float b = rgb.b;
    
    float max = max(r, max(g, b));
    float min = min(r, min(g, b));
    float delta = max - min;

    float h = 0.0;
    if (delta != 0.0) {
        if (max == r) {
            h = mod((g - b) / delta, 6.0) / 6.0;
        } else if (max == g) {
            h = ((b - r) / delta + 2.0) / 6.0;
        } else if (max == b) {
            h = ((r - g) / delta + 4.0) / 6.0;
        }
    }
    
    float s = (max == 0.0) ? 0.0 : delta / max;
    float v = max;

    return vec3(h, s, v);
}

vec3 posterize(vec3 color, float lev) {
    if (lev == 0.0) {
        return color;
    } else if (lev == 1.0) {
        return step(0.5, color);
    }

    float gamma = 0.65;
    if (nmExtendedColor) {
        vec3 encoded = pow(abs(color), vec3(gamma));
        return sign(color) * pow(floor(encoded * lev) / lev, vec3(1.0 / gamma));
    }
    color = pow(color, vec3(gamma));
    color = floor(color * lev) / lev;
    color = pow(color, vec3(1.0 / gamma));

    return color;
}

vec3 pixellate(vec2 uv, float size) {
    if (size < 1.0) {
        return texture(inputTex, (uv * fullResolution - tileOffset) / vec2(textureSize(inputTex, 0))).rgb;
    }

    size *= 4.0;

    // The block grid is anchored to the full image, so its cell size is a
    // fraction of fullResolution (the tile size under tiling). Untiled the
    // two resolutions are equal, so this is byte-identical to the previous
    // resolution-based grid.
    float dx = size * (1.0 / fullResolution.x);
    float dy = size * (1.0 / fullResolution.y);
    uv -= 0.5;
    vec2 coord = vec2(dx * floor(uv.x / dx), dy * floor(uv.y / dy));
    coord += 0.5;
    return texture(inputTex, (coord * fullResolution - tileOffset) / vec2(textureSize(inputTex, 0))).rgb;
}

vec3 desaturate(vec3 color) {
    float avg = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
    return vec3(avg);
}

vec3 convolve(vec2 uv, float kernel[9], bool divide) {
    // Apply offsets in full-image pixels and sample each nearest texel at
    // its center. Normalizing earlier can round a tap across a pixel edge.
    vec2 pixel = uv * fullResolution;
    vec2 size = vec2(textureSize(inputTex, 0));
    const vec2 offsets[9] = vec2[9](
        vec2(-1.0, -1.0), vec2(0.0, -1.0), vec2(1.0, -1.0),
        vec2(-1.0,  0.0), vec2(0.0,  0.0), vec2(1.0,  0.0),
        vec2(-1.0,  1.0), vec2(0.0,  1.0), vec2(1.0,  1.0)
    );

    float kernelWeight = 0.0;
    vec3 conv = vec3(0.0);

    for(int i = 0; i < 9; i++){
        vec2 tap = floor(pixel + offsets[i] * effectAmt - tileOffset) + 0.5;
        vec3 color = texture(inputTex, tap / size).rgb;

        // multiply the color by the kernel value and add it to our conv total
        conv += color * kernel[i];

        // keep a running tally of the kernel weights
        kernelWeight += kernel[i];
    }

    // normalize the convolution by dividing by the kernel weight
    if (divide) {
        // Edge and derivative kernels encode a positive-response mask.
        // Produce it directly in wide mode, where no final clamp follows.
        if (nmExtendedColor && kernelWeight == 0.0) {
            return mix(vec3(0.0), vec3(1.0), greaterThan(conv, vec3(0.0)));
        }
        conv.rgb /= kernelWeight;
    }

    if (nmExtendedColor) { return conv.rgb; }
    return clamp(conv.rgb, 0.0, 1.0);
}

vec3 derivatives(vec3 color, vec2 uv, bool divide) {
    // use: desaturate, get deriv_x and deriv_y and calculate dist between, then multiply by color
    vec3 dcolor = desaturate(color);

    float deriv_x[9];
    deriv_x[0] = 0.0; deriv_x[1] = 0.0; deriv_x[2] = 0.0;
    deriv_x[3] = 0.0; deriv_x[4] = 1.0; deriv_x[5] = -1.0;
    deriv_x[6] = 0.0; deriv_x[7] = 0.0; deriv_x[8] = 0.0;

    float deriv_y[9];
    deriv_y[0] = 0.0; deriv_y[1] = 0.0; deriv_y[2] = 0.0;
    deriv_y[3] = 0.0; deriv_y[4] = 1.0; deriv_y[5] = 0.0;
    deriv_y[6] = 0.0; deriv_y[7] = -1.0; deriv_y[8] = 0.0;

    vec3 s1 = convolve(uv, deriv_x, divide);
    vec3 s2 = convolve(uv, deriv_y, divide);
    float dist = distance(s1, s2);
    return color *= dist;
}

vec3 sobel(vec3 color, vec2 uv) {
    // use: desaturate, get sobel_x and sobel_y and calculate dist between, then multiply by color
    vec3 dcolor = desaturate(color);

    float sobel_x[9];
    sobel_x[0] = 1.0; sobel_x[1] = 0.0; sobel_x[2] = -1.0;
    sobel_x[3] = 2.0; sobel_x[4] = 0.0; sobel_x[5] = -2.0;
    sobel_x[6] = 1.0; sobel_x[7] = 0.0; sobel_x[8] = -1.0;

    float sobel_y[9];
    sobel_y[0] = 1.0; sobel_y[1] = 2.0; sobel_y[2] = 1.0;
    sobel_y[3] = 0.0; sobel_y[4] = 0.0; sobel_y[5] = 0.0;
    sobel_y[6] = -1.0; sobel_y[7] = -2.0; sobel_y[8] = -1.0;

    vec3 s1 = convolve(uv, sobel_x, false);
    vec3 s2 = convolve(uv, sobel_y, false);
    float dist = distance(s1, s2);
    return color *= dist;
}

vec3 outline(vec3 color, vec2 uv) {
    // use: desaturate, get sobel_x and sobel_y and calculate dist between, then multiply by color
    vec3 dcolor = desaturate(color);

    float sobel_x[9];
    sobel_x[0] = 1.0; sobel_x[1] = 0.0; sobel_x[2] = -1.0;
    sobel_x[3] = 2.0; sobel_x[4] = 0.0; sobel_x[5] = -2.0;
    sobel_x[6] = 1.0; sobel_x[7] = 0.0; sobel_x[8] = -1.0;

    float sobel_y[9];
    sobel_y[0] = 1.0; sobel_y[1] = 2.0; sobel_y[2] = 1.0;
    sobel_y[3] = 0.0; sobel_y[4] = 0.0; sobel_y[5] = 0.0;
    sobel_y[6] = -1.0; sobel_y[7] = -2.0; sobel_y[8] = -1.0;

    vec3 s1 = convolve(uv, sobel_x, false);
    vec3 s2 = convolve(uv, sobel_y, false);
    float dist = distance(s1, s2);

    vec3 outcolor = color - dist;
    return max(outcolor, 0.0);
}

vec3 shadow(vec3 color, vec2 uv) {
    float sobel_x[9];
    sobel_x[0] = 1.0; sobel_x[1] = 0.0; sobel_x[2] = -1.0;
    sobel_x[3] = 2.0; sobel_x[4] = 0.0; sobel_x[5] = -2.0;
    sobel_x[6] = 1.0; sobel_x[7] = 0.0; sobel_x[8] = -1.0;

    float sobel_y[9];
    sobel_y[0] = 1.0; sobel_y[1] = 2.0; sobel_y[2] = 1.0;
    sobel_y[3] = 0.0; sobel_y[4] = 0.0; sobel_y[5] = 0.0;
    sobel_y[6] = -1.0; sobel_y[7] = -2.0; sobel_y[8] = -1.0;

    color = rgb2hsv(color);

    vec3 x = convolve(uv, sobel_x, false);
    vec3 y = convolve(uv, sobel_y, false);

    float shade = distance(x, y);
    float highlight = shade * shade;
    shade = (1.0 - ((1.0 - color.z) * (1.0 - highlight))) * shade;

    // should be effectAmt
    float alpha = 0.75;
    color = vec3(color.x, color.y, mix(color.z, shade, alpha));
    return hsv2rgb(color);
}

// Convolution kernel branch — only the active kernel for the current EFFECT
// gets compiled in. Called from main() inside the EFFECT == kernel #elif
// branch, so this function only needs to emit one kernel body.
vec3 convolutionEffect(vec3 color, vec2 uv) {
#if EFFECT == 1
    return convolve(uv, blur, true);
#elif EFFECT == 2
    // deriv divide
    return derivatives(color, uv, true);
#elif EFFECT == 120
    // deriv
    return clamp(derivatives(color, uv, false) * 2.5, 0.0, 1.0);
#elif EFFECT == 3
    return color * convolve(uv, edge2, true);
#elif EFFECT == 4
    return convolve(uv, emboss, false);
#elif EFFECT == 5
    return outline(color, uv);
#elif EFFECT == 6
    return shadow(color, uv);
#elif EFFECT == 7
    return convolve(uv, sharpen, false);
#elif EFFECT == 8
    return sobel(color, uv);
#elif EFFECT == 9
    // lit edge
    return max(color, convolve(uv, edge2, true));
#elif EFFECT == 300
    // blur-sharpen
    return convolve(uv, sharpenBlur, true);
#elif EFFECT == 301
    // smooth edge
    return convolve(uv, edge3, true);
#else
    return color;
#endif
}

float periodicFunction(float p) {
    return map(sin(p * TAU), -1.0, 1.0, 0.0, 1.0);
}

float f(vec2 st) {
    return random(floor(st));
}

float bicubic(vec2 p) {
    float x = p.x;
    float y = p.y;
    float x1 = floor(x);
    float y1 = floor(y);
    float x2 = x1 + 1.;
    float y2 = y1 + 1.;
    float f11 = f(vec2(x1, y1));
    float f12 = f(vec2(x1, y2));
    float f21 = f(vec2(x2, y1));
    float f22 = f(vec2(x2, y2));
    float f11x = (f(vec2(x1 + 1., y1)) - f(vec2(x1 - 1., y1))) / 2.;
    float f12x = (f(vec2(x1 + 1., y2)) - f(vec2(x1 - 1., y2))) / 2.;
    float f21x = (f(vec2(x2 + 1., y1)) - f(vec2(x2 - 1., y1))) / 2.;
    float f22x = (f(vec2(x2 + 1., y2)) - f(vec2(x2 - 1., y2))) / 2.;
    float f11y = (f(vec2(x1, y1 + 1.)) - f(vec2(x1, y1 - 1.))) / 2.;
    float f12y = (f(vec2(x1, y2 + 1.)) - f(vec2(x1, y2 - 1.))) / 2.;
    float f21y = (f(vec2(x2, y1 + 1.)) - f(vec2(x2, y1 - 1.))) / 2.;
    float f22y = (f(vec2(x2, y2 + 1.)) - f(vec2(x2, y2 - 1.))) / 2.;
    float f11xy = (f(vec2(x1 + 1., y1 + 1.)) - f(vec2(x1 + 1., y1 - 1.)) - f(vec2(x1 - 1., y1 + 1.)) + f(vec2(x1 - 1., y1 - 1.))) / 4.;
    float f12xy = (f(vec2(x1 + 1., y2 + 1.)) - f(vec2(x1 + 1., y2 - 1.)) - f(vec2(x1 - 1., y2 + 1.)) + f(vec2(x1 - 1., y2 - 1.))) / 4.;
    float f21xy = (f(vec2(x2 + 1., y1 + 1.)) - f(vec2(x2 + 1., y1 - 1.)) - f(vec2(x2 - 1., y1 + 1.)) + f(vec2(x2 - 1., y1 - 1.))) / 4.;
    float f22xy = (f(vec2(x2 + 1., y2 + 1.)) - f(vec2(x2 + 1., y2 - 1.)) - f(vec2(x2 - 1., y2 + 1.)) + f(vec2(x2 - 1., y2 - 1.))) / 4.;
    mat4 Q = mat4(f11, f21, f11x, f21x, f12, f22, f12x, f22x, f11y, f21y, f11xy, f21xy, f12y, f22y, f12xy, f22xy);
    mat4 S = mat4(1., 0., 0., 0., 0., 0., 1., 0., -3., 3., -2., -1., 2., -2., 1., 1.);
    mat4 T = mat4(1., 0., -3., 2., 0., 0., 3., -2., 0., 1., -2., 1., 0., 0., -1., 1.);
    mat4 A = T * Q * S;
    float t = fract(p.x);
    float u = fract(p.y);
    vec4 tv = vec4(1., t, t * t, t * t * t);
    vec4 uv = vec4(1., u, u * u, u * u * u);
    return dot(tv * A, uv);
}

// CGA - MIT License
// https://github.com/spite/Wagner/blob/master/fragment-shaders/cga-fs.glsl
vec3 cga(vec4 color, vec2 st) {
	float amt = map(effectAmt, 0.0, 20.0, 0.0, 5.0);
    if (amt < 0.01) {
        return color.rgb;
    }
    float pixelDensity = amt * renderScale;
	float size = 2. * pixelDensity;
	float dSize = 2. * size;

	// The block grid is anchored to the full image, so the block count uses
	// the full resolution (the tile resolution under tiling).
	float amount = fullResolution.x / size;
	float d = 1.0 / amount;
	float ar = fullResolution.x / fullResolution.y;
	float sx = floor( st.x / d ) * d;
	d = ar / amount;
	float sy = floor( st.y / d ) * d;

	// The block grid is globally anchored, so the snapped block center is a
	// full-image coordinate; map it into this tile's input texture.
	vec4 base = texture( inputTex, (vec2( sx, sy ) * fullResolution - tileOffset) / vec2(textureSize(inputTex, 0)) );

	float lum = .2126 * base.r + .7152 * base.g + .0722 * base.b;
	float o = floor( 6. * lum );

	vec3 c1;
	vec3 c2;
	
	vec3 black = vec3( 0. );
	vec3 light = vec3( 85., 255., 255. ) / 255.;
	vec3 dark = vec3( 254., 84., 255. ) / 255.;
	vec3 white = vec3( 1. );

	/*dark = vec3( 89., 255., 17. ) / 255.;
	light = vec3( 255., 87., 80. ) / 255.;
	white = vec3( 255., 255., 0. ) / 255.;*/

	/*light = vec3( 85., 255., 255. ) / 255.;
	dark = vec3( 255., 86., 80. ) / 255.;*/

	if( o == 0. ) { c1 = black; c2 = c1; }
	if( o == 1. ) { c1 = black; c2 = dark; }
	if( o == 2. ) { c1 = dark;  c2 = c1; }
	if( o == 3. ) { c1 = dark;  c2 = light; }
	if( o == 4. ) { c1 = light; c2 = c1; }
	if( o == 5. ) { c1 = light; c2 = white; }
	if( o == 6. ) { c1 = white; c2 = c1; }

	// The checker phase is anchored to the full image (tileOffset is 0
	// untiled), so the pattern does not restart at every tile boundary.
	if( mod( gl_FragCoord.x + tileOffset.x, dSize ) > size ) {
		if( mod( gl_FragCoord.y + tileOffset.y, dSize ) > size ) {
			base.rgb = c1;
		} else {
			base.rgb = c2;	
		}
	} else {
		if( mod( gl_FragCoord.y + tileOffset.y, dSize ) > size ) {
			base.rgb = c2;
		} else {
			base.rgb = c1;		
		}
	}

	return base.rgb;

}
// end cga

vec3 subpixel(vec2 st, float scale) {
	scale = map(scale, 0.0, 100.0, 0.0, 10.0) * renderScale;

	vec3 orig = pixellate(st, 4.0 * scale);
    vec3 color = orig;

    // The stripe mask is anchored to the full image in full-image pixels
    // (equal to tile pixels untiled), so the stripes do not shift or
    // rescale at tile boundaries.
    st *= fullResolution;
    st = floor(st);

    float m = mod(st.x, 4.0 * scale);

    if (mod(st.y, 4.0 * scale) <= 1.0 * scale) {
        color *= vec3(0.0);
    } else if (m <= 1.0 * scale) {
        color *= vec3(1.0, 0.0, 0.0);
    } else if (m <= 2.0 * scale) {
        color *= vec3(0.0, 1.0, 0.0);
    } else if (m <= 3.0 * scale) {
        color *= vec3(0.0, 0.0, 1.0);
    } else {
        color *= vec3(0.0);
    }

    float factor = clamp(scale * 0.25, 0.0, 1.0); 
    return mix(orig, color, factor);
}

// Bloom - MIT License
// Modified from https://github.com/spite/Wagner/blob/master/fragment-shaders/bloom-fs.glsl
// Bloom samples a small neighborhood of the full-image coordinate st, so
// every tap maps through the tile mapping (identity untiled).
vec3 bloom(vec2 st) {
    vec3 sum = vec3(0.0);
    vec3 color = vec3(0.0);
    vec3 orig = texture(inputTex, (st * fullResolution - tileOffset) / vec2(textureSize(inputTex, 0))).rgb;
    float strength = map(effectAmt, 0.0, 20.0, 0.0, 0.25);

    for (int i = -4; i < 4; i++) {
        for (int j = -3; j < 3; j++) {
            sum += texture(inputTex, ((st + vec2(j, i) * 0.004) * fullResolution - tileOffset) / vec2(textureSize(inputTex, 0))).rgb * strength;
        }
    }

    if (orig.r < 0.3) {
        color = sum * sum * 0.012 + orig;
    } else if (orig.r < 0.5) {
        color = sum * sum * 0.009 + orig;
    } else {
        color = sum * sum * 0.0075 + orig;
    }

    if (!nmExtendedColor) { color = clamp(color, 0.0, 1.0); }
    return color;
}

// Zoom blur - MIT License
// Modified from https://github.com/evanw/glfx.js/blob/master/src/filters/blur/zoomblur.js
vec3 zoomBlur(vec2 st) {
    vec3 color = vec3(0.0);
    float total = 0.0;
    vec2 toCenter = vec2(st - 0.5);

    /* randomize the lookup values to hide the fixed number of samples */
    float offset = prng(vec3(12.9898, 78.233, 151.7182)).x;

    // Pin the evaluation order of the tap chain: relaxed math reassociates
    // toCenter * percent * strength as toCenter * (percent * strength), which
    // shifts tap coordinates by 1 ulp and flips nearest-sampler taps. The
    // min/max clamps are value-exact for finite values and force both
    // backends to evaluate fl(fl(toCenter * percent) * strength). The
    // accumulation clamp keeps the add's operand from being a raw multiply
    // result, which relaxed math fuses into an fma and standard math
    // double-rounds.
    vec3 products[41];
    for (float t = 0.0; t <= 40.0; t++) {
        float percent = (t + offset) / 40.0;
        float percentSq = min(max(percent * percent, -1e38), 1e38);
        float weight = 4.0 * (percent - percentSq);
        float strength = map(effectAmt, 0.0, 20.0, 0.0, 1.0);
        vec2 tapA = toCenter * percent;
        vec2 tap = min(max(tapA, vec2(-1e38)), vec2(1e38)) * strength;
        vec2 tapB = min(max(tap, vec2(-1e38)), vec2(1e38));
        // Under tiling, clamp each tap component to an absolute 256 px
        // budget (as filter/lens and filter/parallax do): the raw
        // displacement is a fraction of fullResolution, so an unclamped tap
        // would reach past the fixed 1024 px tile overlap on large prints.
        // Untiled the clamp is off and the output is byte-identical.
        if (tileOffset.x != 0.0 || tileOffset.y != 0.0) {
            vec2 tapBudget = vec2(256.0) * invFullResolution;
            tapB = min(max(tapB, -tapBudget), tapBudget);
        }
        vec4 tex = texture(inputTex, ((st + tapB) * fullResolution - tileOffset) / vec2(textureSize(inputTex, 0)));
        products[int(t)] = min(max(tex.rgb * weight, vec3(-1e38)), vec3(1e38));
        total += min(max(weight, -1e38), 1e38);
    }
    for (int i = 0; i < 41; i++) {
        color += products[i];
    }

    // Refine the reciprocal with one Newton-Raphson step: the raw division
    // lowers differently (Dawn: x * rcp(x), ANGLE: correctly-rounded divide),
    // and the ~1 ulp difference flips the final 8-bit rounding when the value
    // sits on an x.5 boundary. Multiply/subtract are correctly rounded in both
    // Metal math modes, so both backends converge to the same reciprocal. The
    // min/max clamp pins the inner multiply's order (relaxed math would fuse
    // it into the subtract as an fma; standard math double-rounds).
    float r = 1.0 / total;
    float tr = min(max(total * r, -1e38), 1e38);
    r = r * (2.0 - tr);
    color *= r;
    return color;
}



float offsets(vec2 st) {
    return distance(st, vec2(0.5));
}


void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    // Multiply by the CPU-computed reciprocal instead of dividing (see the
    // invFullResolution declaration): both backends then evaluate the same
    // correctly-rounded multiply, so the uv chain is bit-identical.
    vec2 uv = globalCoord * invFullResolution;

    vec4 color = vec4(0.0);

    // The division by a runtime uniform lowers differently (Dawn: x * rcp(y),
    // ANGLE: correctly-rounded divide) — a ~1 ulp difference rescales every uv
    // and flips knife-edge taps. One Newton-Raphson step pins the reciprocal
    // on both backends; the clamp keeps the scaleAmt*sR product from fusing
    // into the (2.0 - ...) subtract.
    float sR = 1.0 / scaleAmt;
    float sC = min(max(scaleAmt * sR, -1e38), 1e38);
    float scale = 100.0 * (sR * (2.0 - sC)); // 25 - 400 maps to 100 / 25 (4) to 100 / 400 (0.25)

    if (scale == 0.0) {
        scale = 1.0;
    }

    // zoom
    uv = rotate2D(uv, rotation);
    uv -= 0.5;
    uv *= scale;
    // Clamp before the add: relaxed math contracts the multiply into the
    // add as an fma while standard math double-rounds, and the 1 ulp
    // difference flips sampler taps at x.5 rounding boundaries.
    uv = min(max(uv, vec2(-1e38)), vec2(1e38));
    uv += 0.5;

    // no
    // The zoom center is anchored to the full image; the tile resolution
    // would shift it under tiling. Untiled the two are equal.
    vec2 imageSize = fullResolution;

    // need to subtract 50% of image width and height
    // mid center
    // imageSize is a copy of fullResolution, so a resolution/imageSize style
    // self-division would be a value divided by itself: ANGLE computes exactly
    // 1.0 while Dawn lowers the division to x * rcp(x) (~1 ulp off), which
    // shifted the offset map's arguments and flipped knife-edge sampler taps.
    // Use the exact 1.0.
    uv.x -= ceil((scale * 0.5) - (0.5 - (1.0 / imageSize.x * scale)));
    uv.y += ceil((scale * 0.5) + (0.5 - (1.0 / imageSize.y * scale)) - (scale));

    // Pin the offset-shift evaluation order with scalar clamps: the map
    // result feeds a multiply then a subtract, and relaxed math contracts
    // that pair into an fma while standard math double-rounds. The clamps
    // are value-exact for finite values.
    float shiftXv = min(max(map(offsetX, -100.0, 100.0, -scale, scale) * 1.5, -1e38), 1e38);
    float shiftYv = min(max(map(offsetY, -100.0, 100.0, -scale, scale) * 1.5, -1e38), 1e38);
    uv -= vec2(shiftXv, shiftYv);

    uv = fract(uv);

#if FLIP == 1
    // flip both
    uv.x = 1.0 - uv.x;
    uv.y = 1.0 - uv.y;
#elif FLIP == 2
    // flip h
    uv.x = 1.0 - uv.x;
#elif FLIP == 3
    // flip v
    uv.y = 1.0 - uv.y;
#elif FLIP == 11
    // mirror lr
    if (uv.x > 0.5) {
        uv.x = 1.0 - uv.x;
    }
#elif FLIP == 12
    // mirror rl
    if (uv.x < 0.5) {
        uv.x = 1.0 - uv.x;
    }
#elif FLIP == 13
    // mirror ud. uv.y runs up the frame, so the top half is uv.y > 0.5 and
    // the bottom half samples its reflection.
    if (uv.y < 0.5) {
        uv.y = 1.0 - uv.y;
    }
#elif FLIP == 14
    // mirror du
    if (uv.y > 0.5) {
        uv.y = 1.0 - uv.y;
    }
#elif FLIP == 15
    // mirror lr ud
    if (uv.x > 0.5) {
        uv.x = 1.0 - uv.x;
    }
    if (uv.y < 0.5) {
        uv.y = 1.0 - uv.y;
    }
#elif FLIP == 16
    // mirror lr du
    if (uv.x > 0.5) {
        uv.x = 1.0 - uv.x;
    }
    if (uv.y > 0.5) {
        uv.y = 1.0 - uv.y;
    }
#elif FLIP == 17
    // mirror rl ud
    if (uv.x < 0.5) {
        uv.x = 1.0 - uv.x;
    }
    if (uv.y < 0.5) {
        uv.y = 1.0 - uv.y;
    }
#elif FLIP == 18
    // mirror rl du
    if (uv.x < 0.5) {
        uv.x = 1.0 - uv.x;
    }
    if (uv.y > 0.5) {
        uv.y = 1.0 - uv.y;
    }
#endif

    loadKernels();

    float blendy = periodicFunction(time - offsets(uv));

    vec2 origUV = uv;
    // Sample at the transformed uv (scale, rotation, offset, flip), mapped
    // into this tile's input texture, as the WGSL samples textureSample(uv).
    vec4 origcolor = texture(inputTex, (uv * fullResolution - tileOffset) / vec2(textureSize(inputTex, 0)));
    color = origcolor;

#if EFFECT != 0
    if (effectAmt != 0.0) {
#if EFFECT == 100
        color.rgb = pixellate(uv, effectAmt);
#elif EFFECT == 110
        color.rgb = posterize(color.rgb, effectAmt);
#elif EFFECT == 200
        color.rgb = cga(color, uv);
#elif EFFECT == 210
        color.rgb = subpixel(uv, effectAmt);
#elif EFFECT == 220
        color.rgb = bloom(uv);
#elif EFFECT == 230
        color.rgb = zoomBlur(uv);
#else
        // convolution kernel branches handled inside convolutionEffect()
        color.rgb = convolutionEffect(color.rgb, uv);
#endif
    }
#endif

    // brightness/contrast/saturation
    color.rgb = brightnessContrast(color.rgb);
    color.rgb = saturate(color.rgb);

    fragColor = color;
}
