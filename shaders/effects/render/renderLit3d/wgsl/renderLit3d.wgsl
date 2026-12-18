/*
 * Universal 3D volume renderer with advanced lighting (WGSL)
 * 
 * Raymarches through a 3D volume texture to find isosurfaces,
 * with configurable bounding shapes and Blinn-Phong lighting.
 * 
 * Bounding shapes: cube, sphere
 * Lighting: diffuse, specular, ambient, rim
 */

const nmExtendedColor: bool = false;

// Uniforms struct matching definition.json uniform names and VIEW_GLOBALS
struct Uniforms {
    resolution: vec2f,
    tileOffset: vec2f,
    fullResolution: vec2f,
    time: f32,
    threshold: f32,
    volumeSize: i32,
    invert: i32,
    shape: i32,
    orbitSpeed: i32,
    rotation: vec3f,
    zoom: f32,
    translation: vec3f,
    bgAlpha: f32,
    bgColor: vec3f,
    diffuseIntensity: f32,
    lightDirection: vec3f,
    specularIntensity: f32,
    diffuseColor: vec3f,
    shininess: f32,
    specularColor: vec3f,
    rimIntensity: f32,
    ambientColor: vec3f,
    rimPower: f32,
    viewPosition: vec3f,
    viewTanHalfFov: f32,
    viewMatrix: mat4x4f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var volumeCache: texture_2d<f32>;

struct VertexOutput {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    // Fullscreen triangle - 3 vertices that cover the entire screen when clipped
    let positions = array<vec2f, 3>(
        vec2f(-1.0, -1.0),
        vec2f(3.0, -1.0),
        vec2f(-1.0, 3.0)
    );
    let pos = positions[vertexIndex];
    var output: VertexOutput;
    output.position = vec4f(pos, 0.0, 1.0);
    output.uv = pos * 0.5 + 0.5;
    return output;
}

struct FragmentOutput {
    @location(0) color: vec4f,
    @location(1) geo: vec4f,
}

const TAU: f32 = 6.283185307179586;
const PI: f32 = 3.141592653589793;
const MAX_STEPS: i32 = 256;
const MAX_DIST: f32 = 10.0;
const NEAR_CLIP: f32 = 0.01;

// Helper to convert 3D texel coords to 2D atlas texel coords
fn atlasTexel(p: vec3i, volSize: i32) -> vec2i {
    return vec2i(p.x, p.y + p.z * volSize);
}

// Sample the cached 3D volume with trilinear interpolation
fn sampleVolume(worldPos: vec3f) -> vec4f {
    let volSize = u.volumeSize;
    let volSizeF = f32(volSize);
    
    // Convert world position [-1, 1] to normalized volume coords [0, 1]
    var uvw = worldPos * 0.5 + 0.5;
    uvw = clamp(uvw, vec3f(0.0), vec3f(1.0));
    
    // Convert to texel coordinates
    let texelPos = uvw * (volSizeF - 1.0);
    let texelFloor = floor(texelPos);
    let frac = texelPos - texelFloor;
    
    let i0 = vec3i(texelFloor);
    let i1 = min(i0 + 1, vec3i(volSize - 1));
    
    // Trilinear filtering - sample all 8 corners
    let c000 = textureLoad(volumeCache, atlasTexel(vec3i(i0.x, i0.y, i0.z), volSize), 0);
    let c100 = textureLoad(volumeCache, atlasTexel(vec3i(i1.x, i0.y, i0.z), volSize), 0);
    let c010 = textureLoad(volumeCache, atlasTexel(vec3i(i0.x, i1.y, i0.z), volSize), 0);
    let c110 = textureLoad(volumeCache, atlasTexel(vec3i(i1.x, i1.y, i0.z), volSize), 0);
    let c001 = textureLoad(volumeCache, atlasTexel(vec3i(i0.x, i0.y, i1.z), volSize), 0);
    let c101 = textureLoad(volumeCache, atlasTexel(vec3i(i1.x, i0.y, i1.z), volSize), 0);
    let c011 = textureLoad(volumeCache, atlasTexel(vec3i(i0.x, i1.y, i1.z), volSize), 0);
    let c111 = textureLoad(volumeCache, atlasTexel(vec3i(i1.x, i1.y, i1.z), volSize), 0);
    
    // Trilinear interpolation
    let c00 = mix(c000, c100, frac.x);
    let c10 = mix(c010, c110, frac.x);
    let c01 = mix(c001, c101, frac.x);
    let c11 = mix(c011, c111, frac.x);
    
    let c0 = mix(c00, c10, frac.y);
    let c1 = mix(c01, c11, frac.y);
    
    return mix(c0, c1, frac.z);
}

// Get the scalar field value at a point
fn getField(p: vec3f) -> f32 {
    var val = sampleVolume(p).r;
    if (u.invert == 1) {
        val = 1.0 - val;
    }
    return u.threshold - val;
}

// Compute smooth normal using central differences
fn calcNormal(p: vec3f) -> vec3f {
    let eps = 2.0 / f32(u.volumeSize);
    
    let dx = getField(p + vec3f(eps, 0.0, 0.0)) - getField(p - vec3f(eps, 0.0, 0.0));
    let dy = getField(p + vec3f(0.0, eps, 0.0)) - getField(p - vec3f(0.0, eps, 0.0));
    let dz = getField(p + vec3f(0.0, 0.0, eps)) - getField(p - vec3f(0.0, 0.0, eps));
    
    let n = vec3f(dx, dy, dz);
    let len = length(n);
    if (len < 0.0001) {
        return vec3f(0.0, 1.0, 0.0);
    }
    
    return n / len;
}

// Compute outward normal for bounding shape at position p
fn calcBoundaryNormal(p: vec3f) -> vec3f {
    if (u.shape == 0) {
        // Cube: normal points outward from nearest face
        let absP = abs(p);
        if (absP.x > absP.y && absP.x > absP.z) {
            return vec3f(sign(p.x), 0.0, 0.0);
        } else if (absP.y > absP.z) {
            return vec3f(0.0, sign(p.y), 0.0);
        } else {
            return vec3f(0.0, 0.0, sign(p.z));
        }
    } else {
        // Sphere: normal is just the normalized position
        return normalize(p);
    }
}

// Ray-box intersection (cube shape)
fn intersectBox(ro: vec3f, rd: vec3f) -> vec2f {
    let invRd = 1.0 / rd;
    let t0 = (-1.0 - ro) * invRd;
    let t1 = (1.0 - ro) * invRd;
    let tmin = min(t0, t1);
    let tmax = max(t0, t1);
    let tEnter = max(max(tmin.x, tmin.y), tmin.z);
    let tExit = min(min(tmax.x, tmax.y), tmax.z);
    
    if (tEnter > tExit || tExit < 0.0) {
        return vec2f(-1.0);
    }
    return vec2f(tEnter, tExit);
}

// Ray-sphere intersection (radius 1 centered at origin)
fn intersectSphere(ro: vec3f, rd: vec3f) -> vec2f {
    let b = dot(ro, rd);
    let c = dot(ro, ro) - 1.0;
    let disc = b * b - c;
    
    if (disc < 0.0) {
        return vec2f(-1.0);
    }
    
    let sqrtDisc = sqrt(disc);
    let tEnter = -b - sqrtDisc;
    let tExit = -b + sqrtDisc;
    
    if (tExit < 0.0) {
        return vec2f(-1.0);
    }
    return vec2f(tEnter, tExit);
}

// Get ray bounds based on selected shape
fn getRayBounds(ro: vec3f, rd: vec3f) -> vec2f {
    var t: vec2f;
    
    if (u.shape == 0) {
        t = intersectBox(ro, rd);
    } else {
        t = intersectSphere(ro, rd);
    }
    
    if (t.x < 0.0 && t.y < 0.0) {
        return vec2f(-1.0);
    }
    
    // Apply near clip (handles camera inside volume)
    t.x = max(t.x, NEAR_CLIP);
    
    return t;
}

// Isosurface hit result
struct IsoHit {
    dist: f32,
    pos: vec3f,
    hit: bool,
    atBoundary: bool,  // true if hit at bounding shape edge, not isosurface
}

// Raymarching with bisection refinement
fn raymarch(ro: vec3f, rd: vec3f) -> IsoHit {
    var result: IsoHit;
    result.hit = false;
    result.dist = -1.0;
    result.pos = vec3f(0.0);
    result.atBoundary = false;
    
    let bounds = getRayBounds(ro, rd);
    if (bounds.x < 0.0) {
        return result;
    }
    
    let tStart = bounds.x;
    let tEnd = bounds.y;
    
    // Step size based on volume resolution
    let stepSize = 1.5 / f32(u.volumeSize);
    
    // March through volume
    var t = tStart;
    var prevField = getField(ro + rd * t);
    
    // If we start inside solid, hit immediately at boundary
    if (prevField < 0.0) {
        result.hit = true;
        result.dist = tStart;
        result.pos = ro + rd * tStart;
        result.atBoundary = true;
        return result;
    }
    
    for (var i = 0; i < MAX_STEPS; i++) {
        t += stepSize;
        if (t > tEnd) {
            break;
        }
        
        let p = ro + rd * t;
        
        // For bounded shapes, check if still in bounds
        if (u.shape == 0) {
            // Cube bounds check
            if (any(p < vec3f(-1.0)) || any(p > vec3f(1.0))) {
                break;
            }
        } else if (u.shape == 1) {
            // Sphere bounds check
            if (dot(p, p) > 1.0) {
                break;
            }
        }
        
        let field = getField(p);
        
        // Check for sign change (threshold crossing)
        if (prevField * field < 0.0) {
            // Found crossing - refine with bisection
            var tLo = t - stepSize;
            var tHi = t;
            var bisectPrevField = prevField;
            
            for (var j = 0; j < 8; j++) {
                let tMid = (tLo + tHi) * 0.5;
                let fMid = getField(ro + rd * tMid);
                
                if (bisectPrevField * fMid < 0.0) {
                    tHi = tMid;
                } else {
                    tLo = tMid;
                    bisectPrevField = fMid;
                }
            }
            
            result.hit = true;
            result.dist = (tLo + tHi) * 0.5;
            result.pos = ro + rd * result.dist;
            return result;
        }
        
        prevField = field;
    }
    
    return result;
}

// Advanced lighting calculation
fn applyLighting(baseColor: vec3f, n_in: vec3f, rd: vec3f, worldLightDir: vec3f) -> vec3f {
    let lightDir = normalize(worldLightDir);
    let viewDir = -rd;
    
    // Ensure normal faces the camera
    var n = n_in;
    if (dot(n, viewDir) < 0.0) {
        n = -n;
    }
    
    // Ambient lighting
    let ambient = u.ambientColor * baseColor;
    
    // Diffuse lighting (Lambertian)
    let diffuseFactor = max(dot(n, lightDir), 0.0);
    let diffuse = u.diffuseColor * diffuseFactor * baseColor * u.diffuseIntensity;
    
    // Specular lighting (Blinn-Phong)
    let halfDir = normalize(lightDir + viewDir);
    let specAngle = max(dot(halfDir, n), 0.0);
    let specularFactor = pow(specAngle, u.shininess);
    let specular = u.specularColor * specularFactor * u.specularIntensity;
    
    // Fresnel rim lighting
    let rim = pow(1.0 - max(dot(n, viewDir), 0.0), u.rimPower);
    let rimLight = vec3f(rim) * u.rimIntensity;
    
    return ambient + diffuse + specular + rimLight;
}

// Shading - uses RGB from volume for coloring
fn shade(p: vec3f, n: vec3f, rd: vec3f, worldLightDir: vec3f) -> vec3f {
    let volColor = sampleVolume(p);
    var baseColor = volColor.rgb;
    
    // If volume appears grayscale, use neutral gray
    let colorVariance = length(volColor.rgb - vec3f(volColor.r));
    if (colorVariance < 0.01) {
        baseColor = vec3f(0.75);
    }
    
    return applyLighting(baseColor, n, rd, worldLightDir);
}

// Prevent FMA contraction and algebraic reassociation across backends.
fn pin(x: f32) -> f32 {
    let bound = 1e30 * u.resolution.x;
    return min(max(x, -bound), bound);
}

fn pin3(v: vec3f) -> vec3f {
    let bound = vec3f(1e30 * u.resolution.x);
    return min(max(v, -bound), bound);
}

// Sine and cosine of an angle in degrees, matching across GLSL and WGSL.
fn sinCosDegrees(degrees: f32) -> vec2f {
    let q = floor(pin(degrees * 0.011111111111111112) + 0.5);
    let x = pin(pin(degrees - pin(q * 90.0)) * 0.017453292519943295);
    let z = pin(x * x);
    var p = pin(pin(-1.9515295891e-4 * z) + 8.3321608736e-3);
    p = pin(pin(p * z) - 1.6666654611e-1);
    let s = pin(pin(p * pin(z * x)) + x);
    p = pin(pin(2.443315711809948e-5 * z) - 1.388731625493765e-3);
    p = pin(pin(p * z) + 4.166664568298827e-2);
    let c = pin(pin(pin(p * pin(z * z)) - pin(0.5 * z)) + 1.0);
    let quarter = i32(q) - 4 * i32(floor(q * 0.25));
    if (quarter == 1) { return vec2f(c, -s); }
    if (quarter == 2) { return vec2f(-s, -c); }
    if (quarter == 3) { return vec2f(-c, s); }
    return vec2f(s, c);
}

// Rigid model rotation about X, then Y, then Z (R = Rz * Ry * Rx), in degrees.
fn forwardRotation(input: vec3f) -> vec3f {
    let ax = sinCosDegrees(u.rotation.x);
    let ay = sinCosDegrees(u.rotation.y);
    let az = sinCosDegrees(u.rotation.z);
    let s = vec3f(ax.x, ay.x, az.x);
    let c = vec3f(ax.y, ay.y, az.y);
    var p = pin3(vec3f(input.x, pin(input.y * c.x) - pin(input.z * s.x), pin(input.y * s.x) + pin(input.z * c.x)));
    p = pin3(vec3f(pin(p.x * c.y) + pin(p.z * s.y), p.y, pin(p.z * c.y) - pin(p.x * s.y)));
    return pin3(vec3f(pin(p.x * c.z) - pin(p.y * s.z), pin(p.x * s.z) + pin(p.y * c.z), p.z));
}

fn inverseRotation(input: vec3f) -> vec3f {
    let ax = sinCosDegrees(u.rotation.x);
    let ay = sinCosDegrees(u.rotation.y);
    let az = sinCosDegrees(u.rotation.z);
    let s = vec3f(ax.x, ay.x, az.x);
    let c = vec3f(ax.y, ay.y, az.y);
    var p = pin3(vec3f(pin(input.x * c.z) + pin(input.y * s.z), pin(input.y * c.z) - pin(input.x * s.z), input.z));
    p = pin3(vec3f(pin(p.x * c.y) - pin(p.z * s.y), p.y, pin(p.x * s.y) + pin(p.z * c.y)));
    return pin3(vec3f(p.x, pin(p.y * c.x) + pin(p.z * s.x), pin(p.z * c.x) - pin(p.y * s.x)));
}

// A view-space direction in world space: the transpose of the view matrix's rotation.
fn viewToWorld(v: vec3f) -> vec3f {
    let m = u.viewMatrix;
    return pin3(vec3f(
        pin(pin(m[0][0] * v.x) + pin(m[0][1] * v.y)) + pin(m[0][2] * v.z),
        pin(pin(m[1][0] * v.x) + pin(m[1][1] * v.y)) + pin(m[1][2] * v.z),
        pin(pin(m[2][0] * v.x) + pin(m[2][1] * v.y)) + pin(m[2][2] * v.z)));
}

@fragment
fn fragmentMain(input: VertexOutput) -> FragmentOutput {
    var fullRes = select(u.resolution, u.fullResolution, u.fullResolution.x > 0.0);
    if (fullRes.x < 1.0) {
        fullRes = vec2f(1024.0, 1024.0);
    }

    let fragCoord = input.position.xy;
    let uv = ((fragCoord + u.tileOffset) - 0.5 * fullRes) / fullRes.y;

    // Perspective ray from the program camera, scaled by image zoom
    let scale = max(u.zoom, 0.0001);
    let framed = uv / scale;
    let viewRay = vec3f(framed * (2.0 * u.viewTanHalfFov), -1.0);
    let worldRay = normalize(viewToWorld(viewRay));
    let worldOrigin = u.viewPosition;

    // Transform world ray into the model's frame (before orbit)
    let ro = inverseRotation(worldOrigin - u.translation);
    let rd = inverseRotation(worldRay);

    // Light direction is in world space
    var worldLightDir = vec3f(0.0, 1.0, 0.0);
    if (dot(u.lightDirection, u.lightDirection) > 0.000001) {
        worldLightDir = normalize(u.lightDirection);
    }

    // Rotate ray into volume space. The angle is negated so the volume spins
    // on screen in the same direction as in earlier releases.
    let angle = -u.time * TAU * f32(u.orbitSpeed);
    let c = cos(angle);
    let s = sin(angle);
    // Rotation around Y axis
    let roVol = vec3f(ro.x * c + ro.z * s, ro.y, -ro.x * s + ro.z * c);
    let rdVol = vec3f(rd.x * c + rd.z * s, rd.y, -rd.x * s + rd.z * c);

    var color: vec3f;
    var normal = vec3f(0.0, 0.0, 1.0);
    var depth = 1.0;
    var alpha = 1.0;

    let hit = raymarch(roVol, rdVol);
    if (hit.hit) {
        if (hit.atBoundary) {
            normal = calcBoundaryNormal(hit.pos);
        } else {
            normal = calcNormal(hit.pos);
        }
        // Rotate normal from volume space to model space, then to world space
        let modelNormal = vec3f(normal.x * c - normal.z * s, normal.y, normal.x * s + normal.z * c);
        normal = forwardRotation(modelNormal);
        // Shade in world space against the program camera's ray and world light
        color = shade(hit.pos, normal, worldRay, worldLightDir);
        depth = hit.dist / MAX_DIST;
    } else {
        color = u.bgColor;
        alpha = u.bgAlpha;
    }

    // Gamma correction
    if (nmExtendedColor) {
        color = sign(color) * pow(abs(color), vec3f(1.0 / 2.2)) * alpha;
    } else {
        color = pow(color, vec3f(1.0 / 2.2));
    }

    var output: FragmentOutput;
    output.color = vec4f(color, alpha);
    output.geo = vec4f(normal * 0.5 + 0.5, depth);
    return output;
}
