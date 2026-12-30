// Storage row zero is the bottom of the image on both backends. The camera
// flips clip Y for WebGPU, so the projection restores the image sign once.
import { GLSL_COMPARE_POINT_ID_LIMBS, WGSL_COMPARE_POINT_ID_LIMBS } from '../runtime/point-resource.js'

const projectionGLSL = `
uniform mat4 objectView;
uniform mat4 projection;
uniform vec4 viewport; // width, height, near, far
uniform int capacity;
uniform int firstRow;
layout(location = 0) out vec4 center;
layout(location = 1) out vec4 conic;

bool finite4(vec4 v) {
    return !any(isnan(v)) && !any(isinf(v));
}

bool outside(float margin, vec3 normal, mat3 axes) {
    float support = length(normal * axes);
    return isinf(support) || isnan(support) || margin < -3.0 * support;
}

void main() {
    center = vec4(0);
    conic = vec4(0);
    ivec2 slot = ivec2(gl_FragCoord.xy) - ivec2(0, firstRow);
    int width = textureSize(positions, 0).x;
    if (slot.x >= width || slot.y * width + slot.x >= capacity) return;
    vec4 pos = texelFetch(positions, slot, 0);
    vec4 q = texelFetch(rotations, slot, 0);
    vec3 s = texelFetch(extents, slot, 0).xyz;
    vec4 color = texelFetch(colors, slot, 0);
    if (pos.w < 0.5 || !finite4(pos) || !finite4(q) || !finite4(vec4(s, 0)) ||
        !finite4(color) || any(lessThanEqual(s, vec3(0))) || color.a < 0.0 || color.a > 1.0) return;

    vec3 eye = (objectView * vec4(pos.xyz, 1)).xyz;
    float d = -eye.z;
    if (d < viewport.z || d > viewport.w) return;
    vec4 clip = projection * vec4(eye, 1);
    if (!finite4(clip) || clip.w <= 0.0) return;

    float norm = length(q);
    if (!(norm > 0.0) || isinf(norm)) return;
    q /= norm;
    vec3 x = vec3(1, 0, 0), y = vec3(0, 1, 0), z = vec3(0, 0, 1);
    mat3 rotation = mat3(
        x + 2.0 * cross(q.xyz, cross(q.xyz, x) + q.w * x),
        y + 2.0 * cross(q.xyz, cross(q.xyz, y) + q.w * y),
        z + 2.0 * cross(q.xyz, cross(q.xyz, z) + q.w * z));
    mat3 axes = mat3(objectView) * mat3(rotation[0] * s.x, rotation[1] * s.y, rotation[2] * s.z);
    float k = projection[2].w;
    vec2 gain = vec2(projection[0].x, projection[1].y);
    vec2 skew = projection[2].xy;
    if (outside(clip.w + clip.x, vec3(gain.x, 0, k + skew.x), axes) ||
        outside(clip.w - clip.x, vec3(-gain.x, 0, k - skew.x), axes) ||
        outside(clip.w + clip.y, vec3(0, gain.y, k + skew.y), axes) ||
        outside(clip.w - clip.y, vec3(0, -gain.y, k - skew.y), axes)) return;

    // Rows of J A R diag(scale), in pixels.
    vec2 pixels = viewport.xy * 0.5 / clip.w;
    vec3 bx = vec3(1, 0, -eye.x * k / clip.w) * axes * (pixels.x * gain.x);
    vec3 by = vec3(0, 1, -eye.y * k / clip.w) * axes * (pixels.y * gain.y);
    vec3 cov = vec3(dot(bx, bx), dot(bx, by), dot(by, by));
    float m = max(cov.x, cov.z);
    if (!finite4(vec4(cov, m)) || m < 1.0 / 1048576.0) return;
    cov /= m;
    float det = cov.x * cov.z - cov.y * cov.y;
    if (det < 1.0 / 65536.0 || m * det / (cov.x + cov.z) < 1.0 / 1048576.0) return;

    center = vec4((clip.xy / clip.w + 1.0) * (viewport.xy * 0.5), 0.5 + 0.5 * clip.z / clip.w, d);
    conic = vec4(vec3(cov.z, -cov.y, cov.x) / det, m);
}
`

const cameraWGSL = `
struct Camera {
    objectView: mat4x4f,
    projection: mat4x4f,
    viewport: vec4f,
    capacity: i32,
    firstRow: i32,
}
`
const projectionWGSL = `
${cameraWGSL}
@group(0) @binding(4) var<uniform> camera: Camera;
struct Projected {
    @location(0) center: vec4f,
    @location(1) conic: vec4f,
}

fn finite4(v: vec4f) -> bool {
    return all((bitcast<vec4u>(v) & vec4u(0x7f800000u)) != vec4u(0x7f800000u));
}

fn outside(margin: f32, normal: vec3f, axes: mat3x3f) -> bool {
    let support = length(normal * axes);
    return !finite4(vec4f(support)) || margin < -3.0 * support;
}

@fragment fn fs(@builtin(position) pixel: vec4f) -> Projected {
    let empty = Projected(vec4f(0), vec4f(0));
    let slot = vec2i(pixel.xy) - vec2i(0, camera.firstRow);
    let width = i32(textureDimensions(positions).x);
    if (slot.x >= width || slot.y * width + slot.x >= camera.capacity) { return empty; }
    let pos = textureLoad(positions, slot, 0);
    let quat = textureLoad(rotations, slot, 0);
    let s = textureLoad(extents, slot, 0).xyz;
    let color = textureLoad(colors, slot, 0);
    if (pos.w < 0.5 || !finite4(pos) || !finite4(quat) || !finite4(vec4f(s, 0)) ||
        !finite4(color) || any(s <= vec3f(0)) || color.a < 0.0 || color.a > 1.0) { return empty; }

    let v = camera.objectView;
    let p = camera.projection;
    let viewport = camera.viewport;
    let eye = (v * vec4f(pos.xyz, 1)).xyz;
    let d = -eye.z;
    if (d < viewport.z || d > viewport.w) { return empty; }
    let clip = p * vec4f(eye, 1);
    if (!finite4(clip) || clip.w <= 0.0) { return empty; }

    let norm = length(quat);
    if (!(norm > 0.0) || !finite4(vec4f(norm))) { return empty; }
    let q = quat / norm;
    let x = vec3f(1, 0, 0);
    let y = vec3f(0, 1, 0);
    let z = vec3f(0, 0, 1);
    let rotation = mat3x3f(
        x + 2.0 * cross(q.xyz, cross(q.xyz, x) + q.w * x),
        y + 2.0 * cross(q.xyz, cross(q.xyz, y) + q.w * y),
        z + 2.0 * cross(q.xyz, cross(q.xyz, z) + q.w * z));
    let axes = mat3x3f(v[0].xyz, v[1].xyz, v[2].xyz) *
        mat3x3f(rotation[0] * s.x, rotation[1] * s.y, rotation[2] * s.z);
    let k = p[2].w;
    let gain = vec2f(p[0].x, p[1].y);
    let skew = p[2].xy;
    if (outside(clip.w + clip.x, vec3f(gain.x, 0, k + skew.x), axes) ||
        outside(clip.w - clip.x, vec3f(-gain.x, 0, k - skew.x), axes) ||
        outside(clip.w + clip.y, vec3f(0, gain.y, k + skew.y), axes) ||
        outside(clip.w - clip.y, vec3f(0, -gain.y, k - skew.y), axes)) { return empty; }

    let pixels = viewport.xy * 0.5 / clip.w;
    let bx = vec3f(1, 0, -eye.x * k / clip.w) * axes * (pixels.x * gain.x);
    let by = vec3f(0, 1, -eye.y * k / clip.w) * axes * (-pixels.y * gain.y);
    let cov = vec3f(dot(bx, bx), dot(bx, by), dot(by, by));
    let m = max(cov.x, cov.z);
    if (!finite4(vec4f(cov, m)) || m < 1.0 / 1048576.0) { return empty; }
    let c = cov / m;
    let det = c.x * c.z - c.y * c.y;
    if (det < 1.0 / 65536.0 || m * det / (c.x + c.z) < 1.0 / 1048576.0) { return empty; }

    let xy = (clip.xy * vec2f(1, -1) / clip.w + 1.0) * (viewport.xy * 0.5);
    return Projected(vec4f(xy, clip.z / clip.w, d), vec4f(vec3f(c.z, -c.y, c.x) / det, m));
}
`

// Each run contains (slot x, slot y, positive distance, run length).
// Rejected slots sort last. Merge by diagonal partition as in billboard
// depthMerge, with the resource's stable identity in place of slot index.
const mergeGLSL = `
${GLSL_COMPARE_POINT_ID_LIMBS}
out vec4 result;
vec4 key(int i, int width) {
    return texelFetch(orderTex, ivec2(i % width, i / width), 0);
}
bool before(vec4 a, vec4 b) {
    if (a.z != b.z) return a.z > b.z;
    return nmComparePointIdLimbs(texelFetch(ids, ivec2(a.xy), 0), texelFetch(ids, ivec2(b.xy), 0)) <= 0.0;
}
void main() {
    ivec2 size = textureSize(orderTex, 0);
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    int i = pixel.y * size.x + pixel.x;
    int run = int(texelFetch(orderTex, pixel, 0).w);
    int start = (i / (2 * run)) * (2 * run);
    int remain = size.x * size.y - start;
    int left = min(run, remain);
    int right = min(run, remain - left);
    int k = i - start;
    int lo = max(0, k - right), hi = min(k, left);
    while (lo < hi) {
        int mid = (lo + hi) / 2;
        if (before(key(start + mid, size.x), key(start + left + k - mid - 1, size.x))) lo = mid + 1;
        else hi = mid;
    }
    int j = k - lo;
    int pick = start + left + j;
    if (lo < left && (j == right || before(key(start + lo, size.x), key(pick, size.x)))) pick = start + lo;
    result = vec4(key(pick, size.x).xyz, float(2 * run));
}
`

const mergeWGSL = `
${WGSL_COMPARE_POINT_ID_LIMBS}
fn key(i: i32, width: i32) -> vec4f {
    return textureLoad(orderTex, vec2i(i % width, i / width), 0);
}
fn before(a: vec4f, b: vec4f) -> bool {
    if (a.z != b.z) { return a.z > b.z; }
    return nmComparePointIdLimbs(textureLoad(ids, vec2i(a.xy), 0), textureLoad(ids, vec2i(b.xy), 0)) <= 0.0;
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let size = vec2i(textureDimensions(orderTex));
    let pixel = vec2i(pos.xy);
    let i = pixel.y * size.x + pixel.x;
    let run = i32(textureLoad(orderTex, pixel, 0).w);
    let start = (i / (2 * run)) * (2 * run);
    let remain = size.x * size.y - start;
    let left = min(run, remain);
    let right = min(run, remain - left);
    let k = i - start;
    var lo = max(0, k - right);
    var hi = min(k, left);
    while (lo < hi) {
        let mid = (lo + hi) / 2;
        if (before(key(start + mid, size.x), key(start + left + k - mid - 1, size.x))) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    let j = k - lo;
    var pick = start + left + j;
    if (lo < left && (j == right || before(key(start + lo, size.x), key(pick, size.x)))) {
        pick = start + lo;
    }
    return vec4f(key(pick, size.x).xyz, f32(2 * run));
}
`

// Accumulate the synthetic set in float32 without requiring optional float
// blending. Stop at the first dead or culled slot of the sorted stream.
const resolveGLSL = scene => `
out vec4 result;
void main() {
    ivec2 size = textureSize(orderTex, 0);
    vec4 dst = vec4(0);
    ${scene ? 'float wall = texelFetch(opaqueDepth, ivec2(gl_FragCoord.xy), 0).r;' : ''}
    for (int i = 0; i < size.x * size.y; ++i) {
        vec4 entry = texelFetch(orderTex, ivec2(i % size.x, i / size.x), 0);
        if (entry.z == 0.0) break;
        ivec2 slot = ivec2(entry.xy);
        vec4 center = texelFetch(centers, slot, 0);
        ${scene ? 'if (wall > 0.0 && max(center.z, 1e-6) >= max(wall, 1e-6)) continue;' : ''}
        vec2 dp = gl_FragCoord.xy - center.xy;
        vec4 inv = texelFetch(conics, slot, 0);
        float r2 = dot(dp, vec2(dot(inv.xy, dp), dot(inv.yz, dp))) / inv.w;
        if (r2 <= 9.0) {
            vec4 rgba = texelFetch(colors, slot, 0);
            float alpha = rgba.a * exp(-0.5 * r2);
            dst = vec4(rgba.rgb, 1) * alpha + dst * (1.0 - alpha);
        }
    }
    result = dst;
}
`

const resolveWGSL = scene => `
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let size = vec2i(textureDimensions(orderTex));
    var dst = vec4f(0);
    ${scene ? 'let wall = textureLoad(opaqueDepth, vec2i(pos.xy), 0).r;' : ''}
    for (var i = 0; i < size.x * size.y; i++) {
        let entry = textureLoad(orderTex, vec2i(i % size.x, i / size.x), 0);
        if (entry.z == 0.0) { break; }
        let slot = vec2i(entry.xy);
        let center = textureLoad(centers, slot, 0);
        ${scene ? 'if (wall > 0.0 && max(center.z, 1e-6) >= max(wall, 1e-6)) { continue; }' : ''}
        let dp = pos.xy - center.xy;
        let inv = textureLoad(conics, slot, 0);
        let r2 = dot(dp, vec2f(dot(inv.xy, dp), dot(inv.yz, dp))) / inv.w;
        if (r2 <= 9.0) {
            let rgba = textureLoad(colors, slot, 0);
            let alpha = rgba.a * exp(-0.5 * r2);
            dst = vec4f(rgba.rgb, 1) * alpha + dst * (1.0 - alpha);
        }
    }
    return dst;
}
`

function pass(inputs, glsl, wgsl) {
    let glslUniforms = ''
    let wgslBindings = ''
    for (let i = 0; i < inputs.length; i++) {
        const name = inputs[i]
        if (i > 0) {
            glslUniforms += '\n'
            wgslBindings += '\n'
        }
        glslUniforms += `uniform sampler2D ${name};`
        wgslBindings += `@group(0) @binding(${i}) var ${name}: texture_2d<f32>;`
    }
    return {
        inputs,
        glsl: `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
${glslUniforms}
${glsl}`,
        wgsl: wgslBindings + wgsl,
    }
}

export const gaussianPasses = {
    project: pass(['positions', 'extents', 'rotations', 'colors'], projectionGLSL, projectionWGSL),
    // Pack the matching IDs and colors separately to stay within the MRT byte limit.
    pack: pass(['ids', 'colors'], `
uniform int firstRow;
layout(location = 0) out vec4 packedId;
layout(location = 1) out vec4 packedColor;
void main() {
    ivec2 slot = ivec2(gl_FragCoord.xy) - ivec2(0, firstRow);
    bool valid = slot.x < textureSize(ids, 0).x;
    packedId = valid ? texelFetch(ids, slot, 0) : vec4(0);
    packedColor = valid ? texelFetch(colors, slot, 0) : vec4(0);
}
`, `
${cameraWGSL}
@group(0) @binding(2) var<uniform> camera: Camera;
struct Payload {
    @location(0) id: vec4f,
    @location(1) color: vec4f,
}
@fragment fn fs(@builtin(position) pos: vec4f) -> Payload {
    let slot = vec2i(pos.xy) - vec2i(0, camera.firstRow);
    if (slot.x >= i32(textureDimensions(ids).x)) { return Payload(vec4f(0), vec4f(0)); }
    return Payload(textureLoad(ids, slot, 0), textureLoad(colors, slot, 0));
}
`),
    keys: pass(['centers'], `
out vec4 result;
void main() {
    ivec2 slot = ivec2(gl_FragCoord.xy);
    result = vec4(vec2(slot), texelFetch(centers, slot, 0).w, 1);
}
`, `
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let slot = vec2i(pos.xy);
    return vec4f(vec2f(slot), textureLoad(centers, slot, 0).w, 1);
}
`),
    merge: pass(['orderTex', 'ids'], mergeGLSL, mergeWGSL),
    resolve: pass(['orderTex', 'centers', 'conics', 'colors'], resolveGLSL(false), resolveWGSL(false)),
    visible: pass(['orderTex', 'centers', 'conics', 'colors', 'opaqueDepth'], resolveGLSL(true), resolveWGSL(true)),
    // The G-buffer and splat image use bottom-first rows. WebGPU stores
    // the fullscreen lighting target top-first, so flip only that write.
    over: pass(['layer'], `
out vec4 result;
void main() {
    result = texelFetch(layer, ivec2(gl_FragCoord.xy), 0);
}
`, `
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let pixel = vec2i(pos.xy);
    return textureLoad(layer, vec2i(pixel.x, i32(textureDimensions(layer).y) - 1 - pixel.y), 0);
}
`),
}
