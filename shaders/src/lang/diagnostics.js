/**
 * Diagnostic codes and default messages for the Live Coding DSL.
 * This list is a clean-room description of user-facing behavior.
 */
const diagnostics = {
  L001: { stage: 'lexer', severity: 'error', message: 'Unexpected character' },
  L002: { stage: 'lexer', severity: 'error', message: 'Unterminated string literal' },
  L003: { stage: 'lexer', severity: 'error', message: 'Unterminated comment' },
  L004: { stage: 'lexer', severity: 'error', message: 'Output surface reference out of range' },
  P001: { stage: 'parser', severity: 'error', message: 'Unexpected token' },
  P002: { stage: 'parser', severity: 'error', message: 'Expected closing parenthesis' },
  P003: { stage: 'parser', severity: 'error', message: 'Invalid automation arguments' },
  P004: { stage: 'parser', severity: 'error', message: 'Invalid search directive' },
  P005: { stage: 'parser', severity: 'error', message: 'Invalid output operation' },
  P006: { stage: 'parser', severity: 'error', message: 'Invalid subchain' },
  P007: { stage: 'parser', severity: 'error', message: 'Invalid call expression' },
  P008: { stage: 'parser', severity: 'warning', message: 'Unknown subchain argument key' },
  P009: { stage: 'parser', severity: 'warning', message: 'Duplicate subchain argument key' },
  P010: { stage: 'parser', severity: 'warning', message: "Missing ',' between subchain arguments" },
  P011: { stage: 'parser', severity: 'error', message: 'Invalid seed directive' },
  P012: { stage: 'parser', severity: 'error', message: 'Invalid gamut directive' },
  P013: { stage: 'parser', severity: 'error', message: 'Invalid migration directive' },
  P014: { stage: 'parser', severity: 'error', message: 'Invalid shaders directive' },
  S001: { stage: 'semantic', severity: 'error', message: 'Unknown identifier' },
  S002: { stage: 'semantic', severity: 'warning', message: 'Argument out of range' },
  S003: { stage: 'semantic', severity: 'error', message: 'Variable used before assignment' },
  S004: { stage: 'semantic', severity: 'error', message: 'Cannot assign null or undefined' },
  S005: { stage: 'semantic', severity: 'error', message: 'Illegal chain structure' },
  S006: { stage: 'semantic', severity: 'error', message: 'Starter chain missing write() call' },
  S007: { stage: 'semantic', severity: 'warning', message: 'Deprecated parameter alias' },
  S008: { stage: 'semantic', severity: 'warning', message: 'Deprecated effect' },
  S009: { stage: 'semantic', severity: 'error', message: 'Too many positional arguments' },
  S010: { stage: 'semantic', severity: 'warning', message: 'Duplicate element id' },
  S011: { stage: 'semantic', severity: 'error', message: 'Element id in a let value used more than once' },
  S012: { stage: 'semantic', severity: 'error', message: 'Invalid random call' },
  S013: { stage: 'semantic', severity: 'error', message: 'Random call not allowed here' },
  S014: { stage: 'semantic', severity: 'warning', message: 'Key name taken by an _id' },
  S015: { stage: 'semantic', severity: 'info', message: 'Scene reads the previous frame of a surface' },
  S016: { stage: 'semantic', severity: 'error', message: 'Invalid integer parameter value' },
  S017: { stage: 'semantic', severity: 'warning', message: 'More glowing meshes than area lights' },
  S018: { stage: 'semantic', severity: 'warning', message: 'Mesh or volume without a part in world light' },
  R001: { stage: 'runtime', severity: 'error', message: 'Runtime error' }
}

for (const entry of Object.values(diagnostics)) {
  Object.freeze(entry)
}
Object.freeze(diagnostics)

// Migration and let expansion key off the parser's legacy line/col pair.
// Preserve a distinct source position for diagnostics only when it differs,
// without adding fields to the public AST or its serialized form.
const sourceLocations = new WeakMap()
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

function validSourceCoord(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function rememberSourceLocation(loc, position) {
  if (!loc || typeof loc !== 'object' || Array.isArray(loc) || !position || typeof position !== 'object' || Array.isArray(position)) return
  WEAK_MAP_SET.call(sourceLocations, loc, {
    line: Object.hasOwn(loc, 'line') ? loc.line : undefined,
    col: Object.hasOwn(loc, 'col') ? loc.col : undefined,
    source: Object.freeze({
      line: validSourceCoord(Object.hasOwn(position, 'line') ? position.line : undefined),
      col: validSourceCoord(Object.hasOwn(position, 'column') ? position.column : undefined),
    })
  })
}

export function copySourceLocation(from, to) {
  if (!from || typeof from !== 'object' || Array.isArray(from) || !to || typeof to !== 'object' || Array.isArray(to)) return
  const saved = WEAK_MAP_GET.call(sourceLocations, from)
  if (saved) WEAK_MAP_SET.call(sourceLocations, to, saved)
}

export function diagnosticLocation(loc) {
  if (!loc || typeof loc !== 'object' || Array.isArray(loc)) return loc
  const saved = WEAK_MAP_GET.call(sourceLocations, loc)
  if (!saved) return loc
  // An editor can change the existing location object in place.
  if (Object.hasOwn(loc, 'column') && loc.column != null) return loc
  const ownLine = Object.hasOwn(loc, 'line') ? loc.line : undefined
  if (saved.line !== ownLine) return loc
  const ownCol = Object.hasOwn(loc, 'col') ? loc.col : undefined
  return saved.col === ownCol ? saved.source : loc
}

export default diagnostics
