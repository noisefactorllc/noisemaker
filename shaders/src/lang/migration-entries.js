/**
 * The forward migration's entries, and the names that draws are keyed by.
 *
 * An entry is one of:
 *
 * - `{ revision, kind: 'rule', name }`: a rule that rewrites a program, named
 *   for its function in migration.js.
 * - `{ revision, kind: 'renameEffect', from, to }`: an effect renamed. `from`
 *   and `to` are fully qualified op names.
 * - `{ revision, kind: 'mergeEffect', from, to }`: an effect merged into
 *   another. `from` is the old op, `to` the op that replaces it.
 * - `{ revision, kind: 'renameParam', op, from, to }`: an input of `op`
 *   renamed. `op` is the input's op when the entry was added.
 * - `{ revision, kind: 'splitParam', fromOp, fromParam, toOp, toParam }`: an
 *   input of `fromOp` moved onto chained step `toOp` as `toParam`.
 * - `{ revision, kind: 'splitEffect', fromOp, toOp }`: a chained step `toOp`
 *   generated from `fromOp` without a moved parameter (preserves draw-key
 *   origin and occurrence counts across the split).
 *
 * An entry that renames or merges keeps the old name, and an element's draws
 * are keyed by the first name in its chain of names, so a renamed effect or
 * input draws the values it drew before.
 *
 * Revisions start at 1. Each set of new entries takes the next revision.
 */

// Original draw keys for the tile inputs converted from turns at revision
// 12. Freeze the published ops so later additions keep their own units.
export const TILE_TURN_OPS = Object.freeze([
    'tiles.abaloneSteps', 'tiles.bullseyeBrick', 'tiles.cairoFan', 'tiles.caneSeat',
    'tiles.cedarHemp', 'tiles.chairInflation', 'tiles.chevronFolds', 'tiles.columnarTide',
    'tiles.compoundEye', 'tiles.coolingFins', 'tiles.copperCross', 'tiles.corrugatedTiles',
    'tiles.crossStitch', 'tiles.cubicBores', 'tiles.cutworkGrid', 'tiles.dovetailDance',
    'tiles.dragonflyGlass', 'tiles.duneRidges', 'tiles.elongatedCells', 'tiles.fibonacciRain',
    'tiles.foldedIslands', 'tiles.fourfoldCrease', 'tiles.goldenKiln', 'tiles.granadaBraid',
    'tiles.greatCircles', 'tiles.gyroidFolds', 'tiles.hexRelay', 'tiles.hexagonalCrystals',
    'tiles.hexagonalWells', 'tiles.honeyArmour', 'tiles.ikatFlight', 'tiles.interferenceGrille',
    'tiles.irisBank', 'tiles.janusArcade', 'tiles.kelvinCells', 'tiles.kilimHorns',
    'tiles.kiteQuartet', 'tiles.linkedTori', 'tiles.lotusPods', 'tiles.mengerVoids',
    'tiles.mirrorDisk', 'tiles.moonHareTriad', 'tiles.morphoVeil', 'tiles.nestedCages',
    'tiles.oakHerringbone', 'tiles.obliqueBlocks', 'tiles.octahedralShells', 'tiles.octaveLock',
    'tiles.octetTruss', 'tiles.opalFoam', 'tiles.owlParliament', 'tiles.paddyTerraces',
    'tiles.pantiles', 'tiles.peacockMail', 'tiles.piercedDuodecagon', 'tiles.pinwheelSplit',
    'tiles.pistonGrid', 'tiles.pivotCountry', 'tiles.pivotSquares', 'tiles.pleatedDrums',
    'tiles.porcelainFret', 'tiles.powerDiagram', 'tiles.prismNet', 'tiles.pulseGrid',
    'tiles.pythagoras', 'tiles.quarterTurns', 'tiles.radialPress', 'tiles.reciprocalOgee',
    'tiles.reefKnot', 'tiles.rhombicTransit', 'tiles.ribbedBond', 'tiles.rookery',
    'tiles.saddleStack', 'tiles.saltPans', 'tiles.shellExchange', 'tiles.shoalCut',
    'tiles.silicaWheel', 'tiles.silverWindow', 'tiles.smithFold', 'tiles.sphereStrings',
    'tiles.spiralTreads', 'tiles.steppedGables', 'tiles.steppedPyramids', 'tiles.stippleWaves',
    'tiles.stomata', 'tiles.tetrahedralHoneycomb', 'tiles.tidalFans', 'tiles.triadCourt',
    'tiles.triadicRift', 'tiles.triangularPrisms', 'tiles.triskelionInlay', 'tiles.truchetPipes',
    'tiles.tulipVault', 'tiles.turquoiseFault', 'tiles.twelveChimes', 'tiles.twillShift',
    'tiles.vaultGlass', 'tiles.vaultedGrid', 'tiles.velvetPaws', 'tiles.vesperCuts'
])
export const TILE_TURN_INPUTS = Object.freeze({ rotation: 'angle', hueRotation: 'hue' })

/** The entries, in revision order. */
export const MIGRATION_ENTRIES = Object.freeze([
    Object.freeze({ revision: 1, kind: 'rule', name: 'camera' }),
    Object.freeze({ revision: 2, kind: 'rule', name: 'moveEffects' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.cellRefract', to: 'filter.cellRefract' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.coalesce', to: 'mixer.coalesce' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.composite', to: 'mixer.composite' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.kaleido', to: 'filter.kaleido' }),
    Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.refract', to: 'filter.refract' }),
    Object.freeze({ revision: 3, kind: 'rule', name: 'discreteInts' }),
    Object.freeze({ revision: 4, kind: 'rule', name: 'inputTextures' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'filter.lighting', from: 'heightMap', to: 'heightTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'filter.parallax', from: 'heightMap', to: 'heightTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.alphaMask', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.applyMode', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.blendMode', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.cellSplit', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.centerMask', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.coalesce', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.composite', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.distortion', from: 'tex', to: 'displacementTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.focusBlur', from: 'tex', to: 'depthTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'source', to: 'baseTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer0_tex', to: 'layer0Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer1_tex', to: 'layer1Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer2_tex', to: 'layer2Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer3_tex', to: 'layer3Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer4_tex', to: 'layer4Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer5_tex', to: 'layer5Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer6_tex', to: 'layer6Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer7_tex', to: 'layer7Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.patternMix', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.shadow', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.shapeMask', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.split', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.thresholdMix', from: 'tex', to: 'blendTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.uvRemap', from: 'tex', to: 'uvTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'render.pointsBillboardRender', from: 'tex', to: 'spriteTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.cellularAutomata', from: 'tex', to: 'seedTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.mnca', from: 'tex', to: 'seedTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.navierStokes', from: 'tex', to: 'forceTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.reactionDiffusion', from: 'tex', to: 'seedTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone0_tex', to: 'zone0Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone1_tex', to: 'zone1Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone2_tex', to: 'zone2Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone3_tex', to: 'zone3Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone4_tex', to: 'zone4Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone5_tex', to: 'zone5Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone6_tex', to: 'zone6Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone7_tex', to: 'zone7Tex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.subdivide', from: 'tex', to: 'colorTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.cellularAutomata3d', from: 'source', to: 'seedVol' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.cellularAutomata3d', from: 'geoSource', to: 'seedGeo' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.heightmap3d', from: 'tex', to: 'colorTex' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.reactionDiffusion3d', from: 'source', to: 'seedVol' }),
    Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.reactionDiffusion3d', from: 'geoSource', to: 'seedGeo' }),
    Object.freeze({ revision: 5, kind: 'rule', name: 'meshAndLitCamera' }),
    Object.freeze({ revision: 6, kind: 'rule', name: 'mergeClassicNoise' }),
    Object.freeze({ revision: 6, kind: 'mergeEffect', from: 'classicNoisedeck.noise', to: 'synth.noise' }),
    Object.freeze({ revision: 6, kind: 'mergeEffect', from: 'synth.noise', to: 'synth.noise' }),
    Object.freeze({ revision: 6, kind: 'renameParam', op: 'classicNoisedeck.noise', from: 'xScale', to: 'scaleX' }),
    Object.freeze({ revision: 6, kind: 'renameParam', op: 'classicNoisedeck.noise', from: 'yScale', to: 'scaleY' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'refractAmt', toOp: 'filter.refract', toParam: 'amount' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'kaleido', toOp: 'filter.kaleido', toParam: 'sides' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'metric', toOp: 'filter.kaleido', toParam: 'metric' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
    Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
    Object.freeze({ revision: 7, kind: 'rule', name: 'retireClassicEffects', pragmaFirst: true }),
    Object.freeze({ revision: 8, kind: 'rule', name: 'mergeClassicShapes' }),
    Object.freeze({ revision: 8, kind: 'mergeEffect', from: 'classicNoisedeck.shapes', to: 'synth.shape' }),
    Object.freeze({ revision: 8, kind: 'mergeEffect', from: 'synth.shape', to: 'synth.shape' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
    Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
    Object.freeze({ revision: 9, kind: 'rule', name: 'mergeClassicCellNoise' }),
    Object.freeze({ revision: 9, kind: 'mergeEffect', from: 'classicNoisedeck.cellNoise', to: 'synth.cell' }),
    Object.freeze({ revision: 9, kind: 'mergeEffect', from: 'synth.cell', to: 'synth.cell' }),
    Object.freeze({ revision: 9, kind: 'renameParam', op: 'classicNoisedeck.cellNoise', from: 'smooth', to: 'cellSmooth' }),
    Object.freeze({ revision: 9, kind: 'splitEffect', fromOp: 'classicNoisedeck.cellNoise', toOp: 'filter.invert' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
    Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
    Object.freeze({ revision: 10, kind: 'rule', name: 'bareEnumMembers' }),
    Object.freeze({ revision: 11, kind: 'rule', name: 'moveEffects' }),
    Object.freeze({ revision: 11, kind: 'renameEffect', from: 'tiles.hexagonalCrystals', to: 'tiles.facetedHexagons' }),
    Object.freeze({ revision: 11, kind: 'renameEffect', from: 'tiles.sphereStrings', to: 'tiles.staggeredSpheres' }),
    Object.freeze({ revision: 12, kind: 'rule', name: 'collectionInputs' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.afterimageCourt', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.amberFault', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.asterion', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.axonCloud', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.binaryReef', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.blackIce', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.cardioidRelay', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.cathedralLung', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.causticCrown', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.chlorophyll', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.chromaticHarp', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.chrysalisPassage', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.clearInterval', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.coilExchange', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.crownOfEyes', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.crystalEngine', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.cubicOracle', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.deepSignal', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.deltaGate', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.departureBoard', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.doubleHorizon', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.dreamRay', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.dreamViaduct', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.drosteArcade', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.drownedFresco', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.endlessOssuary', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.endlessPrint', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.eventHorizon', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.fernCrown', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.foldingGem', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.frostVault', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.glassHive', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.glassRain', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.gordianCurrent', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.gyroidLantern', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.helixLadder', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.horizonBloom', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.hornedSentinel', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.infiniteAbacus', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.infinityEngine', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.ionNautilus', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.irisRelay', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.jadeThroat', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.jellyCircuit', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.jellyShepherd', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.lacunaChoir', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.lastMeridian', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.lightningAtlas', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.liquidFlake', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.liquidSplice', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.machinePsalm', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.magmaLace', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.magneticBloom', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.mercuryLock', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.mirrorMoth', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.motherOfPearl', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.negativeSun', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.nightFerry', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.opalineDrift', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.oracleBeetle', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.orbitScript', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.orreryFrieze', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.parallaxInk', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.peacockDial', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.petrolCathedral', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.plasmaScript', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.prismSwarm', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.prismaticLift', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.pulsarBraid', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.quasarMuzzle', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.rainGate', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.ribbonAurora', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.riftLens', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.rollerGhost', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.rootMemory', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.saffronStatic', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.sapphireAtrium', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.serpentBanner', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.serratedSun', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.silkVortex', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.solarFloe', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.solarWhisk', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.spectralAccordion', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.sphericalLoom', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.splitReliquary', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.sporeChoir', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.squidChoir', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.synapticWell', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.tessera', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.threeSisters', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.tidalCrucible', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.timeMosaic', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.trinaryRising', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.vanishingCity', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.veiledGiant', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.velvetAtom', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.venusComb', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.vitreousSeed', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.waterClock', from: 'backdrop', to: 'bgAlpha' }),
    Object.freeze({ revision: 12, kind: 'renameParam', op: 'vj.wovenDiamond', from: 'backdrop', to: 'bgAlpha' })
])

/** The current migration revision: the highest revision among the entries. */
export const MIGRATION_REVISION = revisionOf(MIGRATION_ENTRIES)

const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(arr) {
    const length = arr.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function appendOwnArrayItem(arr, value) {
    Object.defineProperty(arr, arr.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function snapshotEntries(entries, { needParam = false, needSplit = false, needSplitParam = false } = {}) {
    if (!Array.isArray(entries)) return []
    const length = safeArrayLength(entries)
    const out = []
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(entries, i)) continue
        const entry = entries[i]
        if (!isRecord(entry)) continue
        const kind = ownProp(entry, 'kind')
        if (kind === 'renameEffect' || kind === 'mergeEffect') {
            const snap = Object.create(null)
            snap.kind = kind
            snap.from = ownProp(entry, 'from')
            snap.to = ownProp(entry, 'to')
            appendOwnArrayItem(out, snap)
        } else if (needParam && kind === 'renameParam') {
            const snap = Object.create(null)
            snap.kind = kind
            snap.op = ownProp(entry, 'op')
            snap.from = ownProp(entry, 'from')
            snap.to = ownProp(entry, 'to')
            appendOwnArrayItem(out, snap)
        } else if (needParam && kind === 'rule') {
            const snap = Object.create(null)
            snap.kind = kind
            snap.revision = ownProp(entry, 'revision')
            snap.name = ownProp(entry, 'name')
            appendOwnArrayItem(out, snap)
        } else if (needSplit && (kind === 'splitParam' || kind === 'splitEffect')) {
            const snap = Object.create(null)
            snap.kind = kind
            snap.fromOp = ownProp(entry, 'fromOp')
            snap.toOp = ownProp(entry, 'toOp')
            if (needSplitParam && kind === 'splitParam') {
                snap.toParam = ownProp(entry, 'toParam')
                snap.fromParam = ownProp(entry, 'fromParam')
            }
            appendOwnArrayItem(out, snap)
        }
    }
    return out
}

export function isValidMigrationRevision(revision) {
    return Number.isInteger(revision) && revision >= 1 && revision <= 4294967295
}

/**
 * The highest revision among a set of entries, or 0 for none.
 * @param {object[]} entries
 * @returns {number}
 */
export function revisionOf(entries) {
    if (!Array.isArray(entries)) return 0
    const length = safeArrayLength(entries)
    let max = 0
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(entries, i)) continue
        const entry = entries[i]
        if (!isRecord(entry)) continue
        const rev = ownProp(entry, 'revision')
        if (isValidMigrationRevision(rev) && rev > max) max = rev
    }
    return max
}

function firstMatch(list, matches) {
    for (let i = 0; i < list.length; i++) {
        if (!Object.hasOwn(list, i)) continue
        const item = list[i]
        if (matches(item)) return item
    }
    return undefined
}

const renamesEffect = e => e.kind === 'renameEffect' || e.kind === 'mergeEffect'

// The one entry that leads to `name`, or null. Where two entries lead to one
// name, as two effects merged into one, the name is its own first name.
function onlyFromList(list, test) {
    let match = null
    for (let i = 0; i < list.length; i++) {
        const entry = list[i]
        if (!test(entry)) continue
        if (match !== null) return null
        match = entry
    }
    return match
}

/**
 * The first name of an op through the rename and merge entries: the name its
 * elements draw under.
 * @param {string} op - A fully qualified op name
 * @param {object[]} [entries]
 * @returns {string}
 */
export function drawKeyEffectName(op, entries = MIGRATION_ENTRIES) {
    const chain = opChainFromList(op, snapshotEntries(entries))
    return chain[chain.length - 1]
}

function drawKeyParamNameFromList(op, param, list) {
    const chain = opChainFromList(op, list)
    const ops = new Set()
    for (let i = 0; i < chain.length; i++) SET_ADD.call(ops, chain[i])
    let name = param
    const seen = new Set()
    SET_ADD.call(seen, name)
    for (;;) {
        const entry = onlyFromList(list, e => e.kind === 'renameParam' && SET_HAS.call(ops, e.op) && e.to === name)
        // A unit conversion cannot be a parameter alias. It still draws
        // under the saved input's name when its rule is present.
        let from = entry ? entry.from : undefined
        if (typeof from !== 'string' || !from) from = undefined
        if (!from && Object.hasOwn(TILE_TURN_INPUTS, name) && firstMatch(TILE_TURN_OPS, tileOp => SET_HAS.call(ops, tileOp)) &&
            onlyFromList(list, e => e.kind === 'rule' && e.revision === 12 && e.name === 'collectionInputs')) {
            from = TILE_TURN_INPUTS[name]
        }
        if (!from || SET_HAS.call(seen, from)) return name
        name = from
        SET_ADD.call(seen, name)
    }
}

/**
 * The first name of an input through the rename entries of its op's chain:
 * the name its draws are keyed by.
 * @param {string} op - The input's fully qualified op name
 * @param {string} param - The input's name
 * @param {object[]} [entries]
 * @returns {string}
 */
export function drawKeyParamName(op, param, entries = MIGRATION_ENTRIES) {
    return drawKeyParamNameFromList(op, param, snapshotEntries(entries, { needParam: true }))
}

// An op and the names before it, newest first.
function opChainFromList(op, list) {
    const chain = [op]
    for (;;) {
        const name = chain[chain.length - 1]
        const entry = onlyFromList(list, e => renamesEffect(e) && e.to === name)
        const from = entry ? entry.from : undefined
        if (!entry || typeof from !== 'string' || !from || firstMatch(chain, item => item === from)) return chain
        appendOwnArrayItem(chain, from)
    }
}

function isMergeOrRenameOriginFromList(originOp, op, list) {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    const visited = new Set()
    SET_ADD.call(visited, originOp)
    const queue = [originOp]
    for (let head = 0; head < queue.length; head++) {
        const current = queue[head]
        for (let i = 0; i < list.length; i++) {
            const entry = list[i]
            if (!renamesEffect(entry) || entry.from !== current) continue
            const to = entry.to
            if (typeof to !== 'string' || !to) continue
            if (to === op) return true
            if (!SET_HAS.call(visited, to)) {
                SET_ADD.call(visited, to)
                appendOwnArrayItem(queue, to)
            }
        }
    }
    return false
}

/**
 * Whether `originOp` reaches `op` via `renameEffect` or `mergeEffect` entries.
 * @param {string} originOp
 * @param {string} op
 * @param {object[]} [entries]
 * @returns {boolean}
 */
export function isMergeOrRenameOrigin(originOp, op, entries = MIGRATION_ENTRIES) {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    return isMergeOrRenameOriginFromList(originOp, op, snapshotEntries(entries))
}

const matchesSplitTarget = (entry, originOp, op, list) => {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    const kind = entry.kind
    if (kind !== 'splitParam' && kind !== 'splitEffect') return false
    const fromOp = entry.fromOp
    const toOp = entry.toOp
    if (typeof fromOp !== 'string' || !fromOp || typeof toOp !== 'string' || !toOp) return false
    return (
        (fromOp === originOp || isMergeOrRenameOriginFromList(originOp, fromOp, list)) &&
        (toOp === op || isMergeOrRenameOriginFromList(toOp, op, list))
    )
}

function isValidSplitOriginFromList(originOp, op, list) {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    return firstMatch(list, entry => matchesSplitTarget(entry, originOp, op, list)) !== undefined
}

/**
 * Whether `op` is a recorded split-step target generated from `originOp`.
 * @param {string} originOp
 * @param {string} op
 * @param {object[]} [entries]
 * @returns {boolean}
 */
export function isValidSplitOrigin(originOp, op, entries = MIGRATION_ENTRIES) {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    return isValidSplitOriginFromList(originOp, op, snapshotEntries(entries, { needSplit: true }))
}

/**
 * Whether `originOp` is a recorded migration predecessor of `op` via
 * `renameEffect`, `mergeEffect`, `splitParam`, or `splitEffect` entries.
 * @param {string} originOp - Candidate original fully qualified op name
 * @param {string} op - Target fully qualified op name
 * @param {object[]} [entries]
 * @returns {boolean}
 */
export function isValidDrawOrigin(originOp, op, entries = MIGRATION_ENTRIES) {
    if (typeof originOp !== 'string' || !originOp || typeof op !== 'string' || !op) return false
    const list = snapshotEntries(entries, { needSplit: true })
    return isMergeOrRenameOriginFromList(originOp, op, list) || isValidSplitOriginFromList(originOp, op, list)
}

/**
 * The original parameter name on `originOp` for a parameter moved onto split
 * target `op`. Falls back to `drawKeyParamName(originOp, param, entries)`.
 * @param {string} originOp
 * @param {string} op
 * @param {string} param
 * @param {object[]} [entries]
 * @returns {string}
 */
export function drawKeySplitParamName(originOp, op, param, entries = MIGRATION_ENTRIES) {
    const list = snapshotEntries(entries, { needParam: true, needSplit: true, needSplitParam: true })
    const entry = firstMatch(list, e => e.kind === 'splitParam' && e.toParam === param && matchesSplitTarget(e, originOp, op, list))
    const fromParam = entry ? entry.fromParam : undefined
    return entry && typeof fromParam === 'string' && fromParam
        ? drawKeyParamNameFromList(originOp, fromParam, list)
        : drawKeyParamNameFromList(originOp, param, list)
}
