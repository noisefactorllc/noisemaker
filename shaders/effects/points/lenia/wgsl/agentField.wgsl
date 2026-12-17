// Agent update pass - samples pre-convolved U field
// Much faster than O(n²) as field is already computed
// Binding order: loaded textures (0-2), sampled texture pair (3-4), uniforms (5)

struct Uniforms {
    diffuseActive: f32,
    resolution: vec2f,
    muG: f32,
    sigmaG: f32,
    repulsion: f32,
    dt: f32,
    particleDepth: f32,
}

@group(0) @binding(0) var xyzTex: texture_2d<f32>;
@group(0) @binding(1) var velTex: texture_2d<f32>;
@group(0) @binding(2) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var diffuseTex: texture_2d<f32>;
@group(0) @binding(7) var baseColorTex: texture_2d<f32>;

fn selectedDiffuse(uv: vec2f) -> vec4f {
    let size = textureDimensions(diffuseTex, 0);
    let pixel = clamp(vec2i(clamp(uv, vec2f(0.0), vec2f(0.999999)) * vec2f(size)), vec2i(0), vec2i(size) - vec2i(1));
    return textureLoad(diffuseTex, pixel, 0);
}

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise. pointsEmit marks a
// freshly spawned agent with xyz.w > 1.5 so respawns take the new birth color
// without comparing rgba against inputTex.
fn baseColor(coord: vec2i, rgba: vec4f, alive: f32) -> vec4f {
    if (alive > 1.5) { return rgba; }
    let kept = textureLoad(baseColorTex, coord, 0);
    return select(kept, rgba, kept.a == 0.0);
}

fn keptBaseColor(base: vec4f) -> vec4f {
    return select(vec4f(0.0), vec4f(base.rgb, max(base.a, 1.0 / 255.0)), uniforms.diffuseActive > 0.5);
}

@group(0) @binding(3) var fieldSampler: sampler;
@group(0) @binding(4) var fieldTex: texture_2d<f32>;
@group(0) @binding(5) var<uniform> uniforms: Uniforms;

const TAU: f32 = 6.28318530718;

// Growth function G(u) = exp(-((u - μ) / σ)²)
fn growth(u: f32, mu: f32, sigma: f32) -> f32 {
    let x = (u - mu) / sigma;
    return exp(-x * x);
}

// Derivative of growth: dG/du = G(u) * (-2(u-μ)/σ²)
fn growthDerivative(u: f32, mu: f32, sigma: f32) -> f32 {
    let G = growth(u, mu, sigma);
    return G * (-2.0 * (u - mu)) / (sigma * sigma);
}

struct FragmentOutput {
    @location(0) outXYZ: vec4f,
    @location(1) outVel: vec4f,
    @location(2) outRGBA: vec4f,
    @location(3) baseColor: vec4f,
}

// Reconstruct density at this depth from the shell's circular moments.
fn densityAt(uv: vec2f, moment: vec2f) -> f32 {
    let field = textureSampleLevel(fieldTex, fieldSampler, fract(uv), 0.0).rgb;
    return field.r + dot(field.gb, moment);
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> FragmentOutput {
    let coord = vec2i(fragCoord.xy);
    let xyz = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let rgba = textureLoad(rgbaTex, coord, 0);
    let base = baseColor(coord, rgba, xyz.w);
    let depth = uniforms.particleDepth;
    let spatial = depth > 0.0;
    if (xyz.w < 0.5) {
        return FragmentOutput(
            vec4f(xyz.xy, select(0.0, xyz.z, spatial), xyz.w),
            vec4f(vel.xy, select(0.0, vel.z, spatial), vel.w),
            rgba, keptBaseColor(base)
        );
    }

    var height = 0.0;
    var moment = vec2f(0.0);
    if (spatial) {
        height = xyz.z / depth;
        let phase = height * TAU;
        moment = 0.9 * vec2f(cos(phase), sin(phase));
    }
    let uv = xyz.xy;
    let field = textureSampleLevel(fieldTex, fieldSampler, uv, 0.0).rgb;
    let U = field.r + dot(field.gb, moment);

    // Finite differences in the image plane. The depth derivative is
    // analytic and already measured in units of a whole depth period.
    let texelSize = 1.0 / vec2f(textureDimensions(fieldTex, 0));
    let dx = vec2f(texelSize.x, 0.0);
    let dy = vec2f(0.0, texelSize.y);
    let gradXY = vec2f(
        (densityAt(uv + dx, moment) - densityAt(uv - dx, moment)) / (2.0 * texelSize.x),
        (densityAt(uv + dy, moment) - densityAt(uv - dy, moment)) / (2.0 * texelSize.y)
    );
    let gradZ = TAU * dot(field.gb, vec2f(-moment.y, moment.x));
    let worldScale = min(uniforms.resolution.x, uniforms.resolution.y) * 0.05;
    let gradU = vec3f(gradXY / worldScale, gradZ);

    // Gradient flow towards the target density with local repulsion.
    let dGdU = growthDerivative(U, uniforms.muG, uniforms.sigmaG);
    var force = dGdU * gradU - uniforms.repulsion * gradU;
    let forceMag = length(force);
    if (forceMag > 10.0) {
        force = force / forceMag * 10.0;
    }

    let delta = force * uniforms.dt * 0.01;
    let newXY = fract(uv + delta.xy + vec2f(1.0));
    let newZ = (fract(height + delta.z + 0.5) - 0.5) * depth;
    let velocity = vec3f(delta.xy, delta.z * depth) * 60.0;
    return FragmentOutput(
        vec4f(newXY, newZ, xyz.w),
        vec4f(velocity, vel.w),
        select(base, selectedDiffuse(newXY), uniforms.diffuseActive > 0.5),
        keptBaseColor(base)
    );
}
