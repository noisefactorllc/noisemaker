const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> relief: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> detector: f32;
@group(0) @binding(7) var<uniform> azimuth: f32;
@group(0) @binding(8) var<uniform> stain: f32;
@group(0) @binding(9) var surfaceTex: texture_2d<f32>;

fn loadSurface(p: vec2f) -> vec4f {
    return textureLoad(surfaceTex, vec2i(clamp(p, vec2f(0.0), fullResolution - vec2f(1.0))), 0);
}

const TAU: f32 = 6.28318530718;

fn rot(p: vec2f, angleRad: f32) -> vec2f {
    return cos(angleRad) * p + sin(angleRad) * vec2f(-p.y, p.x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

fn heightAt(p: vec2f) -> f32 {
    return loadSurface(p).x;
}

fn renderAt(coord: vec2f) -> vec4f {
    var mat: vec4f = loadSurface(coord);
    var h: f32 = mat.x;
    var leftZ: f32 = heightAt(coord - vec2f(1.0, 0.0));
    var rightZ: f32 = heightAt(coord + vec2f(1.0, 0.0));
    var downZ: f32 = heightAt(coord - vec2f(0.0, 1.0));
    var upZ: f32 = heightAt(coord + vec2f(0.0, 1.0));
    var scaleZ: f32 = (0.025 + 0.19 * relief) * fullResolution.y * zoom;
    var slope: vec2f = vec2f(leftZ - rightZ, downZ - upZ) * scaleZ;
    var normal: vec3f = normalize(vec3f(slope, 1.0));
    var t: f32 = cycle();
    var a: f32 = TAU * azimuth + 0.38 * cos(t + 4.7085);
    var dir: vec2f = vec2f(cos(a), sin(a));
    var beam: vec3f = normalize(vec3f(dir, 0.68));
    var shadow: f32 = 0.0;
    var cavity: f32 = 0.0;
    var ridge: f32 = 0.0;
    var spread: f32 = max(1.0, 0.006 * fullResolution.y * zoom);
    for (var i: i32 = 0; i < 5; i++) {
        var level: f32 = f32(i);
        var radius: f32 = spread * (1.0 + 1.6 * level * level);
        var ray: vec2f = rot(dir, level * 2.39996) * radius;
        var delta: f32 = heightAt(coord + ray) - h;
        var gain: f32 = scaleZ / radius;
        cavity += clamp(delta * gain, 0.0, 1.0);
        ridge += clamp(-delta * gain, 0.0, 1.0);
        shadow = max(shadow, clamp((heightAt(coord + dir * radius) - h) * gain - 0.4, 0.0, 1.0));
    }
    // Sample the penumbra over the relief, including the contact zone.
    var occult: f32 = 0.0;
    for (var j: i32 = 0; j < 8; j++) {
        var tap: f32 = f32(j) + 1.0;
        var r: f32 = max(1.0, spread * 0.45 * tap * tap);
        var side: vec2f = vec2f(-dir.y, dir.x);
        var nearZ: f32 = heightAt(coord + dir * r + side * (r * 0.21 * sin(3.8 * tap)));
        occult += smoothstep(0.21, 1.08, (nearZ - h) * scaleZ / r);
    }
    var dark: f32 = exp(-cavity * 0.29 - 0.21 * shadow - 0.208 * occult);
    var curvature: f32 = clamp((4.0 * h - leftZ - rightZ - downZ - upZ) * 0.5 * scaleZ, 0.0, 1.0);
    var edge: f32 = (1.0 - normal.z) * 0.42 + 0.11 * ridge + 0.46 * curvature;
    var diffuse: f32 = 0.32 + 0.77 * max(0.0, dot(normal, beam));
    var specular: f32 = pow(max(dot(normal, normalize(beam + vec3f(0.0, 0.0, 1.0))), 0.0), 24.0);
    var glint: f32 = pow(max(dot(normal, normalize(vec3f(dir * 0.38, 1.0))), 0.0), 96.0);
    var luma: f32 = (0.105 + 1.19 * h) * (diffuse * mat.y + 0.29 * specular + (1.0 - mat.w) * 0.64 * glint);
    var y: f32 = max(0.0, (luma + edge * detector) * dark);
    var pigment: vec3f = mix(vec3f(0.49788, 1.16050, 1.07900), vec3f(1.39727, 0.67631, 0.31245), smoothstep(0.02, 0.98, mat.z));
    pigment = mix(vec3f(0.02770, 0.15556, 0.23892), pigment, smoothstep(0.0, 0.54, y));
    var tint: vec3f = mix(vec3f(1.0), pigment, stain);
    var white: f32 = smoothstep(0.71, 1.35, y);
    var c: vec3f = vec3f(1.0) - exp(-y * 1.78 * mix(tint, vec3f(1.1), 0.48 * white));
    c += vec3f(0.11 * detector * edge * dark);
    if (nmExtendedColor) { return vec4f(c + nmHighlight(y * 1.78 * mix(tint, vec3f(1.1), 0.48 * white)), h); }
    return vec4f(clamp(c, vec3f(0.0), vec3f(1.6)), h);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
