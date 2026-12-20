// Re-export of the workspace and composition package envelope module.
// Kept at this path so its relocation record and existing importers stay valid.
export {
    parseWorkspace,
    serializeWorkspace,
    packWorkspace,
    unpackWorkspace,
    upgradeWorkspace,
    readPortable,
    workspaceFromEffect,
    effectFileMap,
    compositionDigest,
    checkComposition,
    compareEngineVersion,
    importSingleEffect,
    exportEffect,
    replaceEffect,
} from '../src/portable/workspace.js'
