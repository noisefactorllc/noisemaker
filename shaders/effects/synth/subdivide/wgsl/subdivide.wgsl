/*
 * Recursive grid subdivision with shapes
 */

#include "shared/hash.wgsl"

struct Uniforms {
    // data[0] = (resolution.x, resolution.y, mode, depth)
    // data[1] = (density, seed, fill, outline)
    // data[2] = (inputMix, wrap, time, speed)
    // data[3] = (tileOffset.x, tileOffset.y, fullResolution.x, fullResolution.y)
    // data[4] = (renderScale, _, _, _)
    data: array<vec4<f32>, 5>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var inputTex: texture_2d<f32>;

// Golden ratio for staggering level transitions
const PHI: f32 = 1.618033988749895;

fn cellHash(cell: vec2<i32>, level: i32, channel: i32, animStep: i32, seedI: i32) -> u32 {
    return nm_hash_uvec4(vec4<u32>(
        bitcast<u32>(cell.x + level * 7),
        bitcast<u32>(cell.y + level * 13),
        bitcast<u32>(seedI + channel),
        bitcast<u32>(animStep)
    ));
}

fn cellRand(cell: vec2<i32>, level: i32, channel: i32, animStep: i32, seedI: i32) -> f32 {
    return nm_hash_to_unorm(cellHash(cell, level, channel, animStep, seedI));
}

// Shape functions (1.0 inside, 0.0 outside)
// All work in 1:1 aspect-corrected centered coords
fn circleShape(centered: vec2<f32>) -> f32 {
    return step(length(centered), 0.32);
}

fn diamondShape(centered: vec2<f32>) -> f32 {
    return step(abs(centered.x) + abs(centered.y), 0.32);
}

fn squareShape(centered: vec2<f32>) -> f32 {
    return step(max(abs(centered.x), abs(centered.y)), 0.28);
}

fn arcShape(centered: vec2<f32>, halfW: f32, halfH: f32, h: u32) -> f32 {
    let corner = h % 4u;
    var origin: vec2<f32>;
    if (corner == 0u) { origin = vec2<f32>(-halfW, -halfH); }
    else if (corner == 1u) { origin = vec2<f32>(halfW, -halfH); }
    else if (corner == 2u) { origin = vec2<f32>(-halfW, halfH); }
    else { origin = vec2<f32>(halfW, halfH); }
    let dist = length(centered - origin);
    return step(dist, 0.7) * (1.0 - step(dist, 0.5));
}

fn drawShape(shapeType: i32, centered: vec2<f32>, halfW: f32, halfH: f32, h: u32) -> f32 {
    if (shapeType == 0) { return 1.0; }  // solid
    if (shapeType == 1) { return circleShape(centered); }
    if (shapeType == 2) { return diamondShape(centered); }
    if (shapeType == 3) { return squareShape(centered); }
    if (shapeType == 4) { return arcShape(centered, halfW, halfH, h); }
    return 1.0;
}

fn shadeFromHash(h: u32) -> f32 {
    let idx = h % 5u;
    if (idx == 0u) { return 0.15; }
    if (idx == 1u) { return 0.35; }
    if (idx == 2u) { return 0.55; }
    if (idx == 3u) { return 0.75; }
    return 1.0;
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let resolution = u.data[0].xy;
    let tileOffset = u.data[3].xy;
    let fullResolution = u.data[3].zw;
    let renderScale = u.data[4].x;
    let globalCoord = pos.xy + tileOffset;
    let modeType = i32(round(u.data[0].z));
    let maxDepth = i32(round(u.data[0].w));
    let dens = u.data[1].x / 100.0;
    let seedI = i32(round(u.data[1].y));
    let fillType = i32(round(u.data[1].z));
    let outlineWidthX = u.data[1].w * renderScale / fullResolution.x;
    let outlineWidthY = u.data[1].w * renderScale / fullResolution.y;

    let loopT = fract(u.data[2].z);
    let spdI = max(i32(round(u.data[2].w)), 0);
    let period = spdI * 2;

    let st = globalCoord / fullResolution;

    // Subdivision loop
    var cellMin = vec2<f32>(0.0);
    var cellMax = vec2<f32>(1.0);
    var isOutline = false;

    for (var level = 0; level < 6; level = level + 1) {
        if (level >= maxDepth) { break; }

        // Stagger each level's periodic transitions across the unit time loop,
        // anchored to floor(f32(level) * PHI) at time = 0 for all speeds.
        let baseLevelOffset = f32(level) * PHI;
        let baseLevelInt = i32(floor(baseLevelOffset));
        var levelStep = baseLevelInt;
        if (period > 0) {
            let rawStep = i32(floor(loopT * f32(period) + fract(baseLevelOffset)));
            levelStep = baseLevelInt + (((rawStep % period) + period) % period);
        }
        let levelCell = nm_lattice_ivec2(cellMin * 1000.0);
        let h = cellRand(levelCell, level, 0, levelStep, seedI);

        if (h < dens) {
            // Skip splits that would create too-narrow cells (max 5:1 aspect)
            let cellW = (cellMax.x - cellMin.x) * fullResolution.x;
            let cellH = (cellMax.y - cellMin.y) * fullResolution.y;
            let canSplitH = min(cellW, cellH * 0.5) / max(cellW, cellH * 0.5) >= 0.2;
            let canSplitV = min(cellW * 0.5, cellH) / max(cellW * 0.5, cellH) >= 0.2;

            if (modeType == 0) {
                let dir = cellRand(levelCell, level, 1, levelStep, seedI);
                var splitDir = -1;
                if (dir < 0.5) {
                    if (canSplitH) { splitDir = 0; }
                    else if (canSplitV) { splitDir = 1; }
                } else {
                    if (canSplitV) { splitDir = 1; }
                    else if (canSplitH) { splitDir = 0; }
                }
                if (splitDir == 0) {
                    let mid = (cellMin.y + cellMax.y) * 0.5;
                    if (abs(st.y - mid) < outlineWidthY) { isOutline = true; }
                    if (st.y < mid) { cellMax.y = mid; }
                    else { cellMin.y = mid; }
                } else if (splitDir == 1) {
                    let mid = (cellMin.x + cellMax.x) * 0.5;
                    if (abs(st.x - mid) < outlineWidthX) { isOutline = true; }
                    if (st.x < mid) { cellMax.x = mid; }
                    else { cellMin.x = mid; }
                }
            } else {
                if (canSplitH && canSplitV) {
                    let mid = (cellMin + cellMax) * 0.5;
                    if (abs(st.x - mid.x) < outlineWidthX || abs(st.y - mid.y) < outlineWidthY) {
                        isOutline = true;
                    }
                    if (st.x < mid.x) { cellMax.x = mid.x; }
                    else { cellMin.x = mid.x; }
                    if (st.y < mid.y) { cellMax.y = mid.y; }
                    else { cellMin.y = mid.y; }
                }
            }
        }
    }

    // Cell properties
    let cellSize = cellMax - cellMin;
    let cellUv = (st - cellMin) / cellSize;

    // 1:1 aspect-corrected coords, scaled to fit shorter side
    let cellPixelW = cellSize.x * fullResolution.x;
    let cellPixelH = cellSize.y * fullResolution.y;
    let minDim = min(cellPixelW, cellPixelH);
    var centered = cellUv - 0.5;
    centered.x = centered.x * (cellPixelW / minDim);
    centered.y = centered.y * (cellPixelH / minDim);
    let halfW = cellPixelW / minDim * 0.5;
    let halfH = cellPixelH / minDim * 0.5;

    // Visual properties crossfade periodically between current and next state,
    // anchored to floor(PHI * 7.0) and smoothstep(fract(PHI * 7.0)) at time = 0.
    let baseVisualOffset = PHI * 7.0;
    let baseVisualInt = i32(floor(baseVisualOffset));
    let baseVisualFrac = fract(baseVisualOffset);
    var curVisualStep = baseVisualInt;
    var nextVisualStep = baseVisualInt + 1;
    var visualBlend = smoothstep(0.0, 1.0, baseVisualFrac);
    if (period > 0) {
        let visualPhase = loopT * f32(period) + baseVisualFrac;
        let rawVis = i32(floor(visualPhase));
        let stepOff = ((rawVis % period) + period) % period;
        let nextOff = (stepOff + 1) % period;
        curVisualStep = baseVisualInt + stepOff;
        nextVisualStep = baseVisualInt + nextOff;
        visualBlend = smoothstep(0.0, 1.0, fract(visualPhase));
    }

    let finalCell = nm_lattice_ivec2(cellMin * 1000.0);

    // Crossfade shades
    let shade = mix(
        shadeFromHash(cellHash(finalCell, 0, 2, curVisualStep, seedI)),
        shadeFromHash(cellHash(finalCell, 0, 2, nextVisualStep, seedI)),
        visualBlend);
    let bgShade = mix(
        shadeFromHash(cellHash(finalCell, 0, 8, curVisualStep, seedI)),
        shadeFromHash(cellHash(finalCell, 0, 8, nextVisualStep, seedI)),
        visualBlend);

    // Crossfade shapes (dissolve between current and next)
    var curShapeType = fillType;
    var nextShapeType = fillType;
    if (modeType == 0) {
        curShapeType = 0;
        nextShapeType = 0;
    } else if (fillType == 5) {
        curShapeType = i32(cellHash(finalCell, 0, 3, curVisualStep, seedI) % 5u);
        nextShapeType = i32(cellHash(finalCell, 0, 3, nextVisualStep, seedI) % 5u);
    }
    let curCorner = cellHash(finalCell, 0, 4, curVisualStep, seedI);
    let nextCorner = cellHash(finalCell, 0, 4, nextVisualStep, seedI);
    let curMask = drawShape(curShapeType, centered, halfW, halfH, curCorner);
    let nextMask = drawShape(nextShapeType, centered, halfW, halfH, nextCorner);
    let shapeMask = mix(curMask, nextMask, visualBlend);

    let color = mix(bgShade, shade, shapeMask);
    var result = vec3<f32>(color);

    // Input texture blend (random scale, offset, aspect-preserving)
    let blend = u.data[2].x / 100.0;
    if (blend > 0.0) {
        let curTexScale = 0.3 + cellRand(finalCell, 0, 5, curVisualStep, seedI) * 0.7;
        let nextTexScale = 0.3 + cellRand(finalCell, 0, 5, nextVisualStep, seedI) * 0.7;
        let texScale = mix(curTexScale, nextTexScale, visualBlend);

        var texUv = cellUv;
        // Correct for aspect ratio difference between cell and texture
        let cellAspect = (cellSize.x * fullResolution.x) / (cellSize.y * fullResolution.y);
        let texAspect = fullResolution.x / fullResolution.y;
        let ratio = cellAspect / texAspect;
        if (ratio > 1.0) {
            texUv.x = 0.5 + (texUv.x - 0.5) * ratio;
        } else {
            texUv.y = 0.5 + (texUv.y - 0.5) / ratio;
        }
        texUv = texUv * texScale;
        texUv.x = texUv.x + mix(
            cellRand(finalCell, 0, 6, curVisualStep, seedI),
            cellRand(finalCell, 0, 6, nextVisualStep, seedI),
            visualBlend) * (1.0 - texScale);
        texUv.y = texUv.y + mix(
            cellRand(finalCell, 0, 7, curVisualStep, seedI),
            cellRand(finalCell, 0, 7, nextVisualStep, seedI),
            visualBlend) * (1.0 - texScale);
        // Apply wrap mode
        let wrapMode = i32(round(u.data[2].y));
        if (wrapMode == 0) {
            texUv = abs((texUv + 1.0) - 2.0 * floor((texUv + 1.0) / 2.0) - 1.0);
        } else if (wrapMode == 1) {
            texUv = (texUv - 1.0 * floor(texUv / 1.0));
        } else {
            texUv = clamp(texUv, vec2<f32>(0.0), vec2<f32>(1.0));
        }
        let inputColor = textureSample(inputTex, samp, texUv).rgb;
        result = mix(result, inputColor, blend);
    }

    // Outline (black, drawn after texture so it stays visible)
    if (isOutline && u.data[1].w > 0.0) {
        result = vec3<f32>(0.0);
    }

    return vec4<f32>(result, 1.0);
}
