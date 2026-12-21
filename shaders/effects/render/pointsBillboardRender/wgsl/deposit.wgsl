// Billboard Deposit Shader - Scatter agents as billboard quads

struct Uniforms {
    particleDepth: f32,
    fullResolution: vec2<f32>,
    resolution: vec2<f32>,
    tileOffset: vec2<f32>,
    shapeMode: i32,
    depositOpacity: f32,
    density: f32,
    pointSize: f32,
    sizeVariation: f32,
    rotationVar: f32,
    seed: i32,
    // 3D view: the content's own transform, read through the program camera
    rotation: vec3<f32>,     // radians (the host converts the parameter's degrees), about the content's centre, X then Y then Z
    translation: vec3<f32>,  // world units
    zoom: f32,               // image scale about its centre
    // Distances, in world units
    sizeDistance: f32,
    brightnessDistance: f32,
    aperture: f32,
    focalDistance: f32,
    // The program camera's view globals
    viewMatrix: mat4x4<f32>,
    projectionMatrix: mat4x4<f32>,
    viewTanHalfFov: f32,
    viewOrthoHeight: f32,
    aspect: f32,
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
    @location(1) spriteUV: vec2<f32>,
    // Projected diameter in pixels, kernel expansion, defocus mix and iris mix.
    @location(2) @interpolate(flat) optics: vec4f,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var orderTex: texture_2d<f32>;

fn hash_uint_bb(seed: u32) -> u32 {
    var state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash(bits: u32) -> f32 {
    return f32(hash_uint_bb(bits)) / 4294967295.0;
}

// Rotate about X, then Y, then Z (R = Rz * Ry * Rx), angles in radians.
fn rotateXYZ(q: vec3<f32>, a: vec3<f32>) -> vec3<f32> {
    var p = vec3<f32>(q.x, q.y * cos(a.x) - q.z * sin(a.x), q.y * sin(a.x) + q.z * cos(a.x));
    p = vec3<f32>(p.x * cos(a.y) + p.z * sin(a.y), p.y, -p.x * sin(a.y) + p.z * cos(a.y));
    return vec3<f32>(p.x * cos(a.z) - p.y * sin(a.z), p.x * sin(a.z) + p.y * cos(a.z), p.z);
}

// A point of the full image, in normalized device coordinates, as this
// target's clip position. The program camera's projection maps the plane at
// view depth 1 onto the full image, so the result carries a tile's
// sub-frustum and the backend's clip conversion. Depth is 0: particles write
// none, and clip by their own distances.
fn imageToClip(ndc: vec2<f32>) -> vec4<f32> {
    let clip = u.projectionMatrix * vec4<f32>(ndc.x * u.aspect * u.viewTanHalfFov, ndc.y * u.viewTanHalfFov, -1.0, 1.0);
    return vec4<f32>(clip.xy, 0.0, clip.w);
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var out: VertexOutput;

    if (BLUR_LAYER == 1 && (VIEW_MODE == 0 || u.aperture <= 0.0 || BLEND_MODE != 0)) {
        out.position = vec4f(2.0, 2.0, 0.0, 1.0);
        return out;
    }
    // Each quad uses 6 vertices (2 triangles)
    var particleID = i32(vertexIndex) / 6;
    let vertexInQuad = i32(vertexIndex) % 6;
    
    // Get state size from xyz texture dimensions
    let texSize = textureDimensions(xyzTex, 0);
    let stateSize = i32(texSize.x);
    let totalAgents = stateSize * stateSize;
    
    // Cull particles beyond texture size
    if (particleID >= totalAgents) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        out.color = vec4<f32>(0.0);
        out.spriteUV = vec2<f32>(0.0);
        return out;
    }
    
    if (BLEND_MODE == 1 && VIEW_MODE != 0) {
        particleID = i32(textureLoad(orderTex, vec2i(particleID % stateSize, particleID / stateSize), 0).g);
    }

    // Density-based culling
    let cullThreshold = u.density / 100.0;
    // Take the high bits before the float conversion. Multiplying large
    // slot IDs in floating point erases the fractional part.
    let particleRandom = f32((u32(particleID) * 2654435769u) >> 8u) / 16777216.0;
    if (particleRandom >= cullThreshold) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        out.color = vec4<f32>(0.0);
        out.spriteUV = vec2<f32>(0.0);
        return out;
    }
    
    // Calculate UV for this particle
    let x = particleID % stateSize;
    let y = particleID / stateSize;
    
    // Read particle position and color
    let pos = textureLoad(xyzTex, vec2<i32>(x, y), 0);
    let col = textureLoad(rgbaTex, vec2<i32>(x, y), 0);
    
    // Check if particle is alive (pos.w >= 0.5 means alive)
    if (pos.w < 0.5) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        out.color = vec4<f32>(0.0);
        out.spriteUV = vec2<f32>(0.0);
        return out;
    }
    
    // The center in the full image's normalized device coordinates
    var ndc: vec2<f32>;
    var cameraDepth = 0.0;
    var cameraDistance = 0.0;
    var projectedScale = 1.0;

    if (VIEW_MODE == 0) {
        // 2D mode: positions are normalized 0..1 across the full image
        ndc = pos.xy * 2.0 - 1.0;
    } else {
        var p = pos.xyz;

        let is2DSystem = u.particleDepth <= 0.0 && VIEW_MODE == 1 && abs(p.z) < 1.0 && p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0;

        // A volume occupies two world units across. Keep legacy planar framing.
        if (u.particleDepth > 0.0) {
            p = (p - vec3f(0.5, 0.5, 0.0)) * 80.0;
        } else if (is2DSystem) {
            p = vec3<f32>(p.x - 0.5, p.y - 0.5, 0.0);
        }

        // Content to world: agent units over 40, rotated about the content's
        // centre, then moved. Then into the program camera's view. The depth
        // terms read the view depth and distance, in world units, in every 3D mode.
        let world = rotateXYZ(p / 40.0, u.rotation) + u.translation;
        let v = (u.viewMatrix * vec4<f32>(world, 1.0)).xyz;
        cameraDepth = -v.z;
        cameraDistance = length(v);

        if (VIEW_MODE == 2) {
            // Perspective: cull at a view depth of 0.0025 world units, before division.
            if (cameraDepth <= 0.0025) {
                out.position = vec4f(2.0, 2.0, 0.0, 1.0);
                out.color = vec4f(0.0);
                out.spriteUV = vec2f(0.0);
                return out;
            }
            // The runtime bound keeps the frustum half-height rounded to f32
            // before applying aspect, as in WebGL2. Reassociating the products
            // can move a quad edge across a subpixel boundary and change coverage.
            let halfHeight = min(cameraDepth * u.viewTanHalfFov, 1e30 * u.resolution.y);
            ndc = v.xy / (halfHeight * vec2<f32>(u.aspect, 1.0));
            // Point size is normalized to the size at 2 world units under a 60 degree view.
            projectedScale = 2.0 * u.zoom / (u.viewTanHalfFov * 1.732050808 * cameraDepth);
        } else {
            // Orthographic: aspect-correct, with the camera's height. A 2D
            // system projects at 140 times its view position.
            let viewXY = select(v.xy, v.xy * 140.0, is2DSystem);
            ndc = 2.0 * viewXY / (u.viewOrthoHeight * vec2<f32>(u.aspect, 1.0));
        }
        ndc = ndc * u.zoom;
    }
    
    // Per-particle size variation (seeded deterministic)
    let sizeNoise = hash(bitcast<u32>(f32(particleID) + f32(u.seed)));
    let sizeMultiplier = 1.0 - (u.sizeVariation / 100.0) * (sizeNoise - 0.5);
    var sizeFade = 1.0;
    var brightnessFade = 1.0;
    var blurPixels = 0.0;
    if (VIEW_MODE != 0) {
        if (u.sizeDistance > 0.0) { sizeFade = 1.0 - smoothstep(0.0, u.sizeDistance, cameraDistance); }
        if (u.brightnessDistance > 0.0) { brightnessFade = 1.0 - smoothstep(0.0, u.brightnessDistance, cameraDistance); }
        blurPixels = min(32.0, u.aperture * abs(cameraDepth - u.focalDistance) / max(abs(cameraDepth), 0.0025));
    }
    let baseSize = u.pointSize * sizeMultiplier * projectedScale;
    let diameter = baseSize * sizeFade;
    let blurRadius = blurPixels / max(diameter, 0.001);
    // An opaque texture needs a wider normalized kernel than the procedural
    // shapes to keep peak coverage bounded. Finish the crossfade at that size.
    let fullBlur = select(0.5, 0.62582015, u.shapeMode == 0);
    let lowWeight = select(0.0, smoothstep(4.0, 8.0, blurPixels) * smoothstep(fullBlur, 1.0, blurRadius), BLEND_MODE == 0);
    let layerWeight = select(1.0 - lowWeight, lowWeight, BLUR_LAYER == 1);
    if (diameter <= 0.0 || brightnessFade <= 0.0 || layerWeight <= 0.0) {
        out.position = vec4f(2.0, 2.0, 0.0, 1.0);
        out.color = vec4f(0.0);
        out.spriteUV = vec2f(0.0);
        return out;
    }
    var expansion = 1.0;
    var padding = 0.0;
    if (blurPixels > 0.0) {
        expansion = 1.0 + 2.0 * max(blurRadius, fullBlur);
        // Full texture node grid or the triangle's displaced centroid.
        padding = select(select(0.0, 0.04, u.shapeMode == 5), 0.5, u.shapeMode == 0);
        if (u.shapeMode == 1 || u.shapeMode == 7) { expansion = max(expansion, 3.0 / max(diameter, 0.001)); }
    }
    var support = 0.5 * expansion + padding;
    if (u.shapeMode == 1) {
        // The pixel filter extends beyond the nominal quad for small discs.
        support = max(support, max(1.0, 0.45 * diameter + 0.6) / max(diameter, 0.001));
    }
    if (u.shapeMode == 7 && diameter < 5.0) {
        support = max(support, sqrt(0.458621 * diameter * diameter + 2.16) / max(diameter, 0.001));
    }
    // Keep unresolved highlights smooth on both sides of the layer handoff.
    let iris = 0.94 * smoothstep(0.42, 1.5, blurRadius) * smoothstep(14.0, 30.0, expansion * diameter);
    out.optics = vec4f(diameter, expansion, smoothstep(0.0, fullBlur, blurRadius), iris);
    
    // Per-particle rotation (seeded deterministic)
    let rotationNoise = hash(bitcast<u32>(f32(particleID) + 1234.5 + f32(u.seed)));
    // The disc is radial. Keep its subpixel filter on the screen axes.
    let spriteAngle = select((u.rotationVar / 100.0) * rotationNoise * 6.283185, 0.0, u.shapeMode == 1 || u.shapeMode == 7);

    // Convert pixel size to the full image's normalized device units
    let pixelToNdc = 2.0 / u.fullResolution;
    let halfSize = diameter * support;
    let sizeNdc = halfSize * pixelToNdc;
    
    // Quad vertex offsets (two triangles: 0-1-2, 2-1-3)
    var offsets: array<vec2<f32>, 6>;
    offsets[0] = vec2<f32>(-1.0, -1.0); // bottom-left
    offsets[1] = vec2<f32>( 1.0, -1.0); // bottom-right
    offsets[2] = vec2<f32>(-1.0,  1.0); // top-left
    offsets[3] = vec2<f32>(-1.0,  1.0); // top-left
    offsets[4] = vec2<f32>( 1.0, -1.0); // bottom-right
    offsets[5] = vec2<f32>( 1.0,  1.0); // top-right
    
    let offset = offsets[vertexInQuad];
    
    // Apply rotation to offset
    let cosR = cos(spriteAngle);
    let sinR = sin(spriteAngle);
    let rotatedOffset = vec2<f32>(
        offset.x * cosR - offset.y * sinR,
        offset.x * sinR + offset.y * cosR
    );

    // Scale offset, add to center position, and place the corner on the target
    if (VIEW_MODE == 0) {
        // Flat mode takes a tiled export's tile as an image offset. Untiled,
        // the scale is exactly 1 and the shift exactly 0, so the corner is
        // written directly, with no projection round trip. WebGPU clip y
        // runs opposite to GL's, so the corner and its shift change sign in y.
        let corner = vec2<f32>(ndc.x, -ndc.y) + vec2<f32>(rotatedOffset.x, -rotatedOffset.y) * sizeNdc;
        let tileScale = u.fullResolution / u.resolution;
        let tileShift = (u.fullResolution - 2.0 * u.tileOffset - u.resolution) / u.resolution;
        out.position = vec4<f32>(corner.x * tileScale.x + tileShift.x, corner.y * tileScale.y - tileShift.y, 0.0, 1.0);
    } else {
        out.position = imageToClip(ndc + rotatedOffset * sizeNdc);
    }
    // Decode pointsEmit's warning once, after all behaviors and diffuse overrides.
    let alive = select(pos.w, pos.w - 1.0, pos.w > 1.5);
    out.color = col * (2.0 * alive - 1.0) * brightnessFade * layerWeight;
    
    out.spriteUV = offset * support + 0.5;

    return out;
}

@group(0) @binding(3) var spriteTex: texture_2d<f32>;
@group(0) @binding(4) var spriteSampler: sampler;
@group(0) @binding(5) var spriteMeanTex: texture_2d<f32>;

fn circleCoverage(p: vec2f, diameter: f32) -> f32 {
    let delta = p * diameter;
    let radius = 0.45 * diameter;
    let area = radius * radius;
    // A smoothstep edge with half-width h adds pi*h*h/5 to disc area.
    let disc = (1.0 - smoothstep(-0.6, 0.6, length(delta) - radius)) * area / (area + 0.072);
    if (diameter >= 1.4) { return disc; }
    // The tent sums to one across adjacent pixel centers at any subpixel phase.
    let tent = max(vec2f(0.0), vec2f(1.0) - abs(delta));
    return mix(3.141592654 * area * tent.x * tent.y, disc, smoothstep(0.7, 1.4, diameter));
}

fn shadeSprite(uv: vec2f, color: vec4f, diameter: f32) -> vec4f {
    let opacity = u.depositOpacity / 100.0;

    if (u.shapeMode == 0) {
        // Texture mode: sample sprite texture
        let spriteColor = textureSampleLevel(spriteTex, spriteSampler, uv, 0.0);
        return vec4<f32>(spriteColor.rgb * color.rgb, spriteColor.a * color.a) * opacity;
    }

    // Procedural SDF shapes
    let p = uv - 0.5;
    var sdf: f32;
    var alpha: f32;

    if (u.shapeMode == 1) {
        return color * (circleCoverage(p, diameter) * opacity);
    } else if (u.shapeMode == 2) {
        // Ring
        sdf = abs(length(p) - 0.35) - 0.08;
    } else if (u.shapeMode == 3) {
        // Square
        sdf = max(abs(p.x), abs(p.y)) - 0.4;
    } else if (u.shapeMode == 4) {
        // Diamond
        sdf = abs(p.x) + abs(p.y) - 0.45;
    } else if (u.shapeMode == 5) {
        // Equilateral triangle (Inigo Quilez SDF)
        let r = 0.25;
        let k = 1.732050808; // sqrt(3)
        var t = vec2<f32>(abs(p.x) - r, p.y - 0.04 + r / k);
        if (t.x + k * t.y > 0.0) { t = vec2<f32>(t.x - k * t.y, -k * t.x - t.y) / 2.0; }
        t.x -= clamp(t.x, -2.0 * r, 0.0);
        sdf = -length(t) * sign(t.y);
    } else if (u.shapeMode == 6) {
        // 5-point star (Inigo Quilez SDF — straight edges)
        let r = 0.35;
        let rf = 0.4;
        let k1 = vec2<f32>(0.809016994375, -0.587785252292);
        let k2 = vec2<f32>(-k1.x, k1.y);
        var s = vec2<f32>(abs(p.x), p.y);
        s -= 2.0 * max(dot(k1, s), 0.0) * k1;
        s -= 2.0 * max(dot(k2, s), 0.0) * k2;
        s.x = abs(s.x);
        s.y -= r;
        let ba = rf * vec2<f32>(-k1.y, k1.x) - vec2<f32>(0.0, 1.0);
        let h = clamp(dot(s, ba) / dot(ba, ba), 0.0, r);
        sdf = length(s - ba * h) * sign(s.y * ba.x - s.x * ba.y);
    } else {
        // A radial taper reaches zero before the quad's square boundary.
        alpha = exp(-dot(p, p) * 8.0) * (1.0 - smoothstep(0.32, 0.5, length(p)));
        if (diameter < 5.0) {
            // This compact pixel footprint integrates to pi*q/5, the
            // area of the tapered Gaussian at this projected diameter.
            let q = 0.458621 * diameter * diameter;
            let radius2 = q + 2.16;
            let delta = p * diameter;
            let a = max(0.0, 1.0 - dot(delta, delta) / radius2);
            let filtered = (q / radius2) * (a * a) * (a * a);
            alpha = mix(filtered, alpha, smoothstep(2.5, 5.0, diameter));
        }
        return vec4<f32>(color.rgb * alpha, alpha * color.a) * opacity;
    }

    alpha = 1.0 - smoothstep(-0.02, 0.02, sdf);
    return vec4<f32>(color.rgb * alpha, alpha * color.a) * opacity;
}

fn blurSample(uv: vec2f, color: vec4f, diameter: f32) -> vec4f {
    if (u.shapeMode != 1 && u.shapeMode != 7 && (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)))) { return vec4f(0.0); }
    return shadeSprite(uv, color, diameter);
}

// Continuous source-grid footprints retain RGBA mass and spatial centers.
fn blurWeight(uv: vec2f, center: vec2f, expansion: f32, iris: f32) -> f32 {
    let p = (uv - center) / expansion;
    let r2 = dot(p, p);
    let r = sqrt(r2);
    // Both kernels integrate to one and have nearly equal second moments.
    // The gently rim-weighted iris keeps distant highlights distinct.
    let gaussian = exp(-r2 / 0.0648) * (1.0 - smoothstep(0.45, 0.5, r)) * 5.06988369;
    let lens = (1.0 + 3.0 * r2) * (1.0 - smoothstep(0.24, 0.4, r)) * 2.63952653;
    return mix(gaussian, lens, iris) / (expansion * expansion);
}

fn shadeParticle(in: VertexOutput) -> vec4f {
    if (VIEW_MODE == 0 || in.optics.z <= 0.0) { return shadeSprite(in.spriteUV, in.color, in.optics.x); }
    var blurred = vec4f(0.0);
    if (u.shapeMode == 0) {
        for (var y = 0; y < 5; y++) {
            for (var x = 0; x < 5; x++) {
                let source = textureLoad(spriteMeanTex, vec2i(x, y), 0);
                blurred += source * blurWeight(in.spriteUV, vec2f(f32(x), f32(y)) / 4.0, in.optics.y, in.optics.w);
            }
        }
        blurred *= in.color * (u.depositOpacity / 100.0);
    } else {
        let meanColor = textureLoad(spriteMeanTex, vec2i(0), 0) * in.color * (u.depositOpacity / 100.0);
        let center = select(vec2f(0.5), vec2f(0.5, 0.54), u.shapeMode == 5);
        blurred = meanColor * blurWeight(in.spriteUV, center, in.optics.y, in.optics.w);
    }
    if (in.optics.z >= 1.0) { return blurred; }
    return mix(blurSample(in.spriteUV, in.color, in.optics.x), blurred, in.optics.z);
}

// Round to a fixed mantissa so both backends feed the blend unit identical
// texels; the GPU's own fragment rounding differs by a few low bits.
fn roundMantissa(color: vec4f) -> vec4f {
    return vec4f(
        bitcast<f32>((bitcast<u32>(color.x) + 0x400u) & 0xFFFFF800u),
        bitcast<f32>((bitcast<u32>(color.y) + 0x400u) & 0xFFFFF800u),
        bitcast<f32>((bitcast<u32>(color.z) + 0x400u) & 0xFFFFF800u),
        bitcast<f32>((bitcast<u32>(color.w) + 0x400u) & 0xFFFFF800u));
}

@fragment
fn fragmentMain(in: VertexOutput) -> @location(0) vec4f {
    let color = shadeParticle(in);
    return roundMantissa(color);
}
