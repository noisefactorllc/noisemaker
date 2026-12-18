#version 300 es
precision highp float;

// Billboard Deposit Fragment Shader - SDF shapes or sprite texture

uniform sampler2D spriteTex;
uniform sampler2D spriteMeanTex;
uniform int shapeMode;
uniform float depositOpacity;

in vec4 vColor;
in vec2 vSpriteUV;
flat in vec4 vOptics;

out vec4 fragColor;

float circleCoverage(vec2 p, float diameter) {
    vec2 delta = p * diameter;
    float radius = 0.45 * diameter;
    float area = radius * radius;
    // A smoothstep edge with half-width h adds pi*h*h/5 to disc area.
    float disc = (1.0 - smoothstep(-0.6, 0.6, length(delta) - radius)) * area / (area + 0.072);
    if (diameter >= 1.4) return disc;
    // The tent sums to one across adjacent pixel centers at any subpixel phase.
    vec2 tent = max(vec2(0.0), 1.0 - abs(delta));
    return mix(3.141592654 * area * tent.x * tent.y, disc, smoothstep(0.7, 1.4, diameter));
}

vec4 shadeSprite(vec2 uv) {
    float opacity = depositOpacity / 100.0;

    if (shapeMode == 0) {
        // Texture mode: sample sprite texture
        vec4 spriteColor = texture(spriteTex, uv);
        return vec4(spriteColor.rgb * vColor.rgb, spriteColor.a * vColor.a) * opacity;
    } else {
        // Procedural SDF shapes
        vec2 p = uv - 0.5;
        float sdf;
        float alpha;

        if (shapeMode == 1) {
            return vColor * (circleCoverage(p, vOptics.x) * opacity);
        } else if (shapeMode == 2) {
            // Ring
            sdf = abs(length(p) - 0.35) - 0.08;
        } else if (shapeMode == 3) {
            // Square
            sdf = max(abs(p.x), abs(p.y)) - 0.4;
        } else if (shapeMode == 4) {
            // Diamond
            sdf = abs(p.x) + abs(p.y) - 0.45;
        } else if (shapeMode == 5) {
            // Equilateral triangle (Inigo Quilez SDF)
            float r = 0.25;
            float k = 1.732050808; // sqrt(3)
            vec2 t = vec2(abs(p.x) - r, p.y - 0.04 + r / k);
            if (t.x + k * t.y > 0.0) t = vec2(t.x - k * t.y, -k * t.x - t.y) / 2.0;
            t.x -= clamp(t.x, -2.0 * r, 0.0);
            sdf = -length(t) * sign(t.y);
        } else if (shapeMode == 6) {
            // 5-point star (Inigo Quilez SDF — straight edges)
            float r = 0.35;
            float rf = 0.4;
            vec2 k1 = vec2(0.809016994375, -0.587785252292);
            vec2 k2 = vec2(-k1.x, k1.y);
            vec2 s = vec2(abs(p.x), p.y);
            s -= 2.0 * max(dot(k1, s), 0.0) * k1;
            s -= 2.0 * max(dot(k2, s), 0.0) * k2;
            s.x = abs(s.x);
            s.y -= r;
            vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
            float h = clamp(dot(s, ba) / dot(ba, ba), 0.0, r);
            sdf = length(s - ba * h) * sign(s.y * ba.x - s.x * ba.y);
        } else {
            // A radial taper reaches zero before the quad's square boundary.
            alpha = exp(-dot(p, p) * 8.0) * (1.0 - smoothstep(0.32, 0.5, length(p)));
        if (vOptics.x < 5.0) {
            // This compact pixel footprint integrates to pi*q/5, the
            // area of the tapered Gaussian at this projected diameter.
            float q = 0.458621 * vOptics.x * vOptics.x;
            float radius2 = q + 2.16;
            vec2 delta = p * vOptics.x;
            float a = max(0.0, 1.0 - dot(delta, delta) / radius2);
            float filtered = (q / radius2) * (a * a) * (a * a);
            alpha = mix(filtered, alpha, smoothstep(2.5, 5.0, vOptics.x));
        }
            return vec4(vColor.rgb * alpha, alpha * vColor.a) * opacity;
        }

        alpha = 1.0 - smoothstep(-0.02, 0.02, sdf);
        return vec4(vColor.rgb * alpha, alpha * vColor.a) * opacity;
    }
}

vec4 blurSample(vec2 uv) {
    if (shapeMode != 1 && shapeMode != 7 && (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))))) return vec4(0.0);
    return shadeSprite(uv);
}

// Each source-grid contribution has continuous, symmetric support. Keeping
// their locations preserves both color and coverage centers during defocus.
float blurWeight(vec2 uv, vec2 center, float expansion, float iris) {
    vec2 p = (uv - center) / expansion;
    float r2 = dot(p, p);
    float r = sqrt(r2);
    // Both kernels integrate to one and have nearly equal second moments.
    // The gently rim-weighted iris keeps distant highlights distinct.
    float gaussian = exp(-r2 / 0.0648) * (1.0 - smoothstep(0.45, 0.5, r)) * 5.06988369;
    float lens = (1.0 + 3.0 * r2) * (1.0 - smoothstep(0.24, 0.4, r)) * 2.63952653;
    return mix(gaussian, lens, iris) / (expansion * expansion);
}

vec4 shadeParticle() {
#if VIEW_MODE == 0
    return shadeSprite(vSpriteUV);
#else
    if (vOptics.z <= 0.0) return shadeSprite(vSpriteUV);
    vec4 blurred = vec4(0.0);
    if (shapeMode == 0) {
        for (int y = 0; y < 5; y++) {
            for (int x = 0; x < 5; x++) {
                vec4 source = texelFetch(spriteMeanTex, ivec2(x, y), 0);
                blurred += source * blurWeight(vSpriteUV, vec2(x, y) / 4.0, vOptics.y, vOptics.w);
            }
        }
        blurred *= vColor * (depositOpacity / 100.0);
    } else {
        vec4 meanColor = texelFetch(spriteMeanTex, ivec2(0), 0) * vColor * (depositOpacity / 100.0);
        vec2 center = shapeMode == 5 ? vec2(0.5, 0.54) : vec2(0.5);
        blurred = meanColor * blurWeight(vSpriteUV, center, vOptics.y, vOptics.w);
    }
    if (vOptics.z >= 1.0) return blurred;
    return mix(blurSample(vSpriteUV), blurred, vOptics.z);
#endif
}

// Round to a fixed mantissa so both backends feed the blend unit identical
// texels; the GPU's own fragment rounding differs by a few low bits.
vec4 roundMantissa(vec4 color) {
    return vec4(
        uintBitsToFloat((floatBitsToUint(color.x) + 0x400u) & 0xFFFFF800u),
        uintBitsToFloat((floatBitsToUint(color.y) + 0x400u) & 0xFFFFF800u),
        uintBitsToFloat((floatBitsToUint(color.z) + 0x400u) & 0xFFFFF800u),
        uintBitsToFloat((floatBitsToUint(color.w) + 0x400u) & 0xFFFFF800u));
}

void main() {
    vec4 color = shadeParticle();
    fragColor = roundMantissa(color);
}
