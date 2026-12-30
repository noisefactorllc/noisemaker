/**
 * Recursive-descent parser for the Polymorphic DSL.
 *
 * Grammar (EBNF). docs/shaders/language.rst states the same grammar.
 * Program        ::= Ignored SearchDirective ( Ignored HeaderDirective )* ( Ignored Statement )* ( Ignored RenderDirective )? Ignored
 * HeaderDirective::= GamutDirective | SeedDirective | MigrationDirective   // Each at most once, in any order
 * SearchDirective::= 'search' Namespace ( ',' Namespace )*    // Required (P004)
 * Namespace      ::= Ident | Keyword                          // A registered namespace (P004)
 * SeedDirective  ::= 'seed' Digit+                           // The program seed, 0 to 4294967295 (P011)
 * GamutDirective ::= 'gamut' 'p3'                            // The program's colors may leave sRGB (P012)
 * MigrationDirective ::= 'migration' Digit+                  // The forward-migration revision the program is at, 1 to 4294967295 (P013)
 * Statement      ::= VarAssign | ChainStmt | IfStmt | MaybeStmt | Break | Continue | Return
 * PartDecl       ::= 'part' Ident '{' ( VarAssign | MaybeStmt | ChainStmt | ChainTail )* '}'   // Top level only
 * ChainTail      ::= ( Comment* '.' ChainElement | MaybeTail )+   // A part's chain fragment
 * MaybeStmt      ::= 'maybe' '(' Expr ')' Block
 * MaybeTail      ::= '.'? 'maybe' '(' Expr ')' '{' ChainTail '}'
 * UseCall        ::= 'use' '(' Expr ( ',' Kwarg )* ')'   // A chain head or element; the Expr names a part or picks one
 * RenderDirective::= 'render' '(' OutputRef ')'
 * Block          ::= '{' ( Statement ';'* )* '}'
 * IfStmt         ::= 'if' '(' Expr ')' Block ('elif' '(' Expr ')' Block)* ('else' Block)?
 * Break          ::= 'break'
 * Continue       ::= 'continue'
 * Return         ::= 'return' Expr?
 * VarAssign      ::= 'let' Ident '=' Expr
 * ChainStmt      ::= Chain
 * Chain          ::= Call ( Comment* '.' Comment* ChainElement )*
 * ChainElement   ::= Call | WriteCall | Write3DCall | SubchainCall
 * SubchainCall   ::= 'subchain' '(' SubchainArgs? ')' '{' ( Comment* '.' Comment* Call )+ Comment* '}'
 * SubchainArgs   ::= String | SubchainPair ( ','? SubchainPair )* ','?
 * SubchainPair   ::= Ident ':' String
 * WriteCall      ::= 'write' '(' WriteTarget ElementId? ')'   // Chainable - writes to surface & passes through
 * WriteTarget    ::= OutputRef | XyzRef | VelRef | RgbaRef | MeshRef | 'none'
 * Write3DCall    ::= 'write3d' '(' ( VolRef | OutputRef | Ident ) ',' ( GeoRef | OutputRef | Ident ) ElementId? ')'
 * ElementId      ::= ',' '_id' ':' Expr                  // The validator requires a String
 * Call           ::= Ident '(' ArgList? ')'
 * ArgList        ::= ( Expr | Kwarg ) ( ',' ( Expr | Kwarg ) )* ','?
 * Kwarg          ::= Ident ':' Expr
 * Expr           ::= Term ( ( '+' | '-' ) Term )*      // Operands must be numbers (P001)
 * Term           ::= Unary ( ( '*' | '/' | '%' ) Unary )*
 * Unary          ::= ( '+' | '-' )* Primary
 * Primary        ::= Number | 'Math.PI' | String | Boolean | Color | Array | Func | Ident | Member
 *                  | RandomCall | Chain | SurfaceRef | '(' Expr ')'   // A Chain here has no write (P005)
 * RandomCall     ::= ( 'rand' | 'randInt' | 'pick' | 'chance' | 'randColor' | 'choices' ) '(' ArgList? ')'
 *                  // Contextual names, not keywords. Arithmetic may combine a RandomCall
 *                  // with numbers; the validator resolves it.
 * Array          ::= '[' ( Expr ( ',' Expr )* )? ']'
 * Member         ::= Ident ( '.' Segment )+
 * Func           ::= '(' ')' '=>' Expr
 * SurfaceRef     ::= OutputRef | SourceRef | VolRef | GeoRef | XyzRef | VelRef | RgbaRef | MeshRef
 * OutputRef      ::= 'o' OutputDigit      // Global surface (o0-o7)
 * VolRef         ::= 'vol' Digit+
 * GeoRef         ::= 'geo' Digit+
 * XyzRef         ::= 'xyz' Digit+
 * VelRef         ::= 'vel' Digit+
 * RgbaRef        ::= 'rgba' Digit+
 * MeshRef        ::= 'mesh' Digit+
 * SourceRef      ::= 's' Digit+
 * Ident          ::= ( Letter | '_' ) ( Letter | Digit | '_' )*   // Never a Keyword
 * Keyword        ::= 'let' | 'render' | 'write' | 'write3d' | 'true' | 'false' | 'if' | 'elif' | 'else'
 *                  | 'break' | 'continue' | 'return' | 'search' | 'subchain'
 * Segment        ::= Ident | SurfaceRef | ( Keyword - 'search' )
 * Number         ::= Digit+ ( '.' Digit+ )? | '.' Digit+
 * String         ::= '"' ( '\' AnyChar | [^"\\\n] )* '"' | "'" ( '\' AnyChar | [^'\\\n] )* "'" | '"""' .* '"""'
 * Digit          ::= '0'…'9'
 * OutputDigit    ::= '0'…'7'
 * Letter         ::= 'A'…'Z' | 'a'…'z'
 * Boolean        ::= 'true' | 'false'
 * Color          ::= '#' HexDigit{3} | '#' HexDigit{6} | '#' HexDigit{8}
 * HexDigit       ::= Digit | 'A'…'F' | 'a'…'f'
 * Comment        ::= '//' [^\n]* | BlockComment    // A block comment runs to the first closing star-slash
 * Ignored        ::= ( Comment | ';' )*
 *
 * Special Call Transformations:
 * - read(surface) → Read node for surface textures
 * - read3d(tex3d, geo) → Read3D node
 * - osc(oscKind, ...) → Oscillator node
 *
 * @param {Array} tokens Token stream from the lexer
 * @returns {object} AST
 */
import { stdEnums } from './std_enums.js'
import { isSignalCall } from '../scene/signal-specs.js'
import { isValidNamespace, VALID_NAMESPACES } from '../runtime/tags.js'
import diagnostics, { diagnosticLocation, rememberSourceLocation } from './diagnostics.js'

function defineOwnProp(obj, key, value) {
    Object.defineProperty(obj, key, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
    return value
}

function ownProp(obj, key) {
    return (typeof key === 'string' || typeof key === 'number') &&
        isRecord(obj) && Object.hasOwn(obj, key)
        ? obj[key]
        : undefined
}

const SYNTHETIC_EOF = Object.freeze({ type: 'EOF', lexeme: '', line: 1, col: 1 })

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const length = value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function appendOwnArrayItem(list, item) {
    defineOwnProp(list, list.length, item)
}

function* ownArrayItems(array) {
    const count = safeArrayLength(array)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i)) yield array[i]
    }
}

function copyItems(first, second) {
    const out = []
    for (const item of ownArrayItems(first)) appendOwnArrayItem(out, item)
    if (second) {
        for (const item of ownArrayItems(second)) appendOwnArrayItem(out, item)
    }
    return out
}

function mapItems(array, project) {
    const out = []
    for (const item of ownArrayItems(array)) appendOwnArrayItem(out, project(item))
    return out
}

function joinNames(array, separator) {
    let result = ''
    let prefix = ''
    for (const name of ownArrayItems(array)) {
        result += prefix + name
        prefix = separator
    }
    return result
}

const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has

function nameSet(names) {
    const out = new Set()
    const count = safeArrayLength(names)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(names, i)) SET_ADD.call(out, names[i])
    }
    return out
}

function callKeywords(call) {
    const kwargs = ownProp(call, 'kwargs')
    return isRecord(kwargs) ? kwargs : undefined
}

export function parse(tokens, options = {}) {
    const opts = isRecord(options) ? options : {}
    let current = 0
    // A newline before a dot ends a part's let only at its outermost depth.
    let letContext = null
    // Opt-in strict subchain-argument validation. Default parsing
    // acceptance is unchanged; strict mode rejects unknown keys, duplicate
    // keys, and missing separators with stable diagnostic codes.
    const strictSubchainArguments = ownProp(opts, 'subchainArguments') === 'strict'

    // Track the search order for the program (set by search directive - REQUIRED)
    let programSearchOrder = null

    // Program namespace starts empty - must be set by search directive
    const programNamespace = {
        imports: [],
        default: null
    }

    function validPosition(position) {
        return isRecord(position)
            && Object.hasOwn(position, 'line') && Number.isInteger(position.line) && position.line > 0
            && Object.hasOwn(position, 'column') && Number.isInteger(position.column) && position.column > 0
            && Object.hasOwn(position, 'start') && Number.isInteger(position.start) && position.start >= 0
            && Object.hasOwn(position, 'end') && Number.isInteger(position.end) && position.end >= position.start
    }

    const parserError = (code, message, token, severityOverride) => {
        const error = new SyntaxError(message)
        // Prefer the lexer's non-enumerable source-derived position when the
        // token came from lex(source). Caller-supplied tokens fall back to
        // their own positive-integer line/col with an explicitly null span.
        const position = ownProp(token, 'position')
        const hasPosition = validPosition(position)
        const tokLine = ownProp(token, 'line')
        const tokCol = ownProp(token, 'col')
        const hasLocation = Number.isInteger(tokLine) && tokLine > 0
            && Number.isInteger(tokCol) && tokCol > 0
        Object.defineProperty(error, 'diagnostic', {
            __proto__: null,
            value: {
                code,
                stage: diagnostics[code].stage,
                severity: severityOverride ?? diagnostics[code].severity,
                message: error.message,
                location: hasPosition
                    ? { line: position.line, column: position.column }
                    : (hasLocation ? { line: tokLine, column: tokCol } : null),
                span: hasPosition
                    ? { start: position.start, end: position.end }
                    : null
            }
        })
        return error
    }

    // Parse the same fields we validate, even for caller-supplied token getters.
    const tokenCount = safeArrayLength(tokens)
    if (tokenCount < 0) {
        throw parserError('P001', 'Expected token array', null)
    }
    const validated = []
    for (let i = 0; i < tokenCount; i++) {
        if (!Object.hasOwn(tokens, i)) {
            throw parserError('P001', `Invalid token at index ${i}`, null)
        }
        const tok = tokens[i]
        const isTokObj = isRecord(tok)
        const tokType = isTokObj && Object.hasOwn(tok, 'type') ? tok.type : undefined
        const hasLexeme = isTokObj && Object.hasOwn(tok, 'lexeme')
        const tokLexeme = hasLexeme ? tok.lexeme : undefined
        const hasLine = isTokObj && Object.hasOwn(tok, 'line')
        const tokLine = hasLine ? tok.line : undefined
        const hasCol = isTokObj && Object.hasOwn(tok, 'col')
        const tokCol = hasCol ? tok.col : undefined
        const validLexeme = isTokObj && (
            tokType === 'EOF'
                ? (!hasLexeme || tokLexeme === undefined || typeof tokLexeme === 'string')
                : typeof tokLexeme === 'string'
        )
        const validLoc = isTokObj &&
            (!hasLine || tokLine === undefined || typeof tokLine === 'number') &&
            (!hasCol || tokCol === undefined || typeof tokCol === 'number')
        if (!isTokObj || typeof tokType !== 'string' || !validLexeme || !validLoc) {
            throw parserError('P001', `Invalid token at index ${i}`, null)
        }
        const pos = ownProp(tok, 'position')
        const position = isRecord(pos) ? {
            line: ownProp(pos, 'line'),
            column: ownProp(pos, 'column'),
            start: ownProp(pos, 'start'),
            end: ownProp(pos, 'end')
        } : undefined
        appendOwnArrayItem(validated, { type: tokType, lexeme: tokLexeme, line: tokLine, col: tokCol, position })
    }
    tokens = validated
    if (tokens.length === 0) {
        appendOwnArrayItem(tokens, SYNTHETIC_EOF)
    } else if (tokens[tokens.length - 1].type !== 'EOF') {
        const last = tokens[tokens.length - 1]
        appendOwnArrayItem(tokens, { type: 'EOF', lexeme: '', line: last.line ?? 1, col: last.col ?? 1 })
    }
    const eofToken = tokens[tokens.length - 1]
    const peek = () => tokens[current] ?? eofToken
    // Calls, arrays and grouped expressions share one nesting budget with
    // unary operators. Count open delimiters, not the intervening grammar
    // productions, so a flat chain does not consume the budget.
    const maxNesting = 512
    let nesting = 0
    function checkNesting(depth, token) {
        if (depth > maxNesting) {
            throw parserError('P001',
                `Maximum nesting of ${maxNesting} exceeded at line ${token.line} col ${token.col}`, token)
        }
    }
    function enter(token) {
        checkNesting(++nesting, token)
    }
    const advance = () => {
        if (current >= tokens.length) return eofToken
        const token = tokens[current++]
        const type = token.type
        if (type === 'LPAREN' || type === 'LBRACKET' || type === 'LBRACE') {
            enter(token)
            if (letContext) letContext.depth++
        } else if (type === 'RPAREN' || type === 'RBRACKET' || type === 'RBRACE') {
            nesting--
            if (letContext) letContext.depth--
        }
        return token
    }
    const expect = (type, msg) => {
        const token = peek()
        if (token.type === type) return advance()
        throw parserError(type === 'RPAREN' ? 'P002' : 'P001',
            `${msg} at line ${token.line} col ${token.col}`, token)
    }

    /**
     * Collect and consume any pending COMMENT tokens.
     * Returns array of comment text strings.
     */
    function collectComments(comments = []) {
        while (peek()?.type === 'COMMENT') {
            appendOwnArrayItem(comments, advance().lexeme)
        }
        return comments
    }

    function nextNonComment(index) {
        while (tokens[index]?.type === 'COMMENT') index++
        return index
    }

    function afterComments(index) {
        return tokens[nextNonComment(index)]
    }

    /**
     * Keep comments written inside a call's parentheses, or inside an array or
     * object literal, on the AST without changing its shape.
     *
     * Comments were once consumed only between statements and between chain
     * links, so one written inside a call's parentheses was `Unexpected token
     * COMMENT`. scene() is the one construct that routinely runs to forty
     * lines, and annotating its children is the first thing anyone tries.
     *
     * An argument's comments are the ones written before it, after the comma
     * that precedes it: `commentsBefore` on the argument's node. The comments
     * after the last argument are `commentsAtEnd` on the call, the array or the
     * object. Both are non-enumerable, so the IR, its JSON and every comparison
     * of it are unchanged. Only the scene emitter (formatSceneAst in
     * unparser.js) writes them back, with one argument per line. Every other
     * call is emitted on one line, where a line comment would swallow the rest
     * of the text, so it still does not write them.
     */
    function keepComments(node, key, comments) {
        if (!comments.length || !node || typeof node !== 'object') return
        const kept = Object.prototype.hasOwnProperty.call(node, key) ? node[key] : []
        const value = key === 'commentsBefore' ? copyItems(comments, kept) : copyItems(kept, comments)
        Object.defineProperty(node, key, { __proto__: null, value, enumerable: false, configurable: true, writable: true })
    }

    // Random constructs. Their names are contextual: only a call of one of
    // these names in a value is a random construct.
    const RANDOM_FUNCTIONS = nameSet(['rand', 'randInt', 'pick', 'chance', 'randColor', 'choices'])
    let sceneExprDepth = 0
    let iterateExprDepth = 0
    let controlExprDepth = 0

    function parseControlExpr(comments) {
        controlExprDepth++
        try {
            return parseAdditive(comments)
        } finally {
            controlExprDepth--
        }
    }
    const isDeferred = (node) => node && (node.type === 'Random' || node.type === 'Binary' || node.type === 'Unary' ||
        (sceneExprDepth > 0 && (node.type === 'Call' || node.type === 'Ident' || node.type === 'Member' ||
            (node.type === 'Number' && !Number.isFinite(node.value)))))
    const exprLoc = (node) => node?.loc ?? (node?.position ? { line: node.position.line, col: node.position.column } : undefined)

    const exprStartTokens = nameSet([
        'PLUS', 'MINUS', 'NUMBER', 'HEX', 'FUNC', 'STRING',
        'IDENT', 'OUTPUT_REF', 'SOURCE_REF', 'VOL_REF', 'GEO_REF', 'MESH_REF',
        'XYZ_REF', 'VEL_REF', 'RGBA_REF', 'LPAREN', 'LBRACKET', 'LBRACE',
        'TRUE', 'FALSE'
    ])

    const memberTokenTypes = nameSet([
        'IDENT', 'SOURCE_REF', 'OUTPUT_REF', 'VOL_REF', 'GEO_REF', 'MESH_REF',
        'XYZ_REF', 'VEL_REF', 'RGBA_REF',
        'LET', 'RENDER', 'TRUE', 'FALSE', 'IF', 'ELIF', 'ELSE',
        'BREAK', 'CONTINUE', 'RETURN', 'WRITE', 'WRITE3D', 'SUBCHAIN'
    ])

    // Token types that can be used as namespace identifiers
    // (keywords like 'render' are valid namespace names in search / from context)
    const namespaceTokenTypes = nameSet([
        'IDENT', 'RENDER', 'WRITE', 'WRITE3D', 'TRUE', 'FALSE',
        'IF', 'ELIF', 'ELSE', 'BREAK', 'CONTINUE', 'RETURN'
    ])

    const cloneNamespaceMeta = (meta) => {
        if (!meta || typeof meta !== 'object') { return null }
        try {
            if (typeof structuredClone === 'function') {
                return structuredClone(meta)
            }
        } catch {
            // fall back to JSON clone
        }
        try {
            return JSON.parse(JSON.stringify(meta))
        } catch {
            return null
        }
    }

    /**
     * Transform an osc() call into an Oscillator AST node.
     *
     * Oscillator signature:
     * osc(type, min?, max?, speed?, offset?, seed?)
     *
     * All params except 'type' are optional and support kwargs.
     *
     * type: oscKind enum (sine, tri, saw, sawInv, square, noise)
     * min: low end of the normalized [0, 1] output sub-range (default 0)
     * max: high end of the normalized [0, 1] output sub-range (default 1)
     * speed: integer multiplier for animation duration (default 1)
     * offset: phase offset 0..1 (default 0)
     * seed: noise seed (default 1, only used for noise type)
     */
    /**
     * A value node made from a call keeps the comments written after the
     * call's last argument (keepComments). Its arguments' nodes keep their own.
     */
    function keepCallComments(call, node) {
        keepComments(node, 'commentsAtEnd', call.commentsAtEnd ?? [])
        return node
    }

    function keepReadSkip(node, rawSkip) {
        if (rawSkip === undefined) return
        if (rawSkip?.type !== 'Boolean') {
            node._skip = rawSkip
            return
        }
        // Normalization removes the value node. Keep its annotations before the call's closing comments.
        keepComments(node, 'commentsAtEnd', ownProp(rawSkip, 'commentsBefore') ?? [])
        if (rawSkip.value === true) node._skip = true
    }

    function transformOscInvocation(call, nameToken) {
        const args = Array.isArray(call.args) ? call.args : []
        const kwargs = callKeywords(call) ?? {}

        // Parameter order: type, min, max, speed, offset, seed
        const paramOrder = ['type', 'min', 'max', 'speed', 'offset', 'seed']
        const validParams = nameSet(paramOrder)
        const defaults = {
            type: { type: 'Ident', name: 'sine' },
            min: { type: 'Number', value: 0 },
            max: { type: 'Number', value: 1 },
            speed: { type: 'Number', value: 1 },
            offset: { type: 'Number', value: 0 },
            seed: { type: 'Number', value: 1 }
        }

        // Validate kwargs - reject unknown parameters
        for (const key of ownArrayItems(Object.keys(kwargs))) {
            if (!SET_HAS.call(validParams, key)) {
                throw parserError('P003', `osc() unknown parameter '${key}' at line ${nameToken.line} col ${nameToken.col}. Valid: ${joinNames(paramOrder, ', ')}`, nameToken)
            }
        }

        const resolved = {}

        // Resolve each parameter from positional args or kwargs
        // Positionals are dense — a keyword does not occupy a slot in `args` —
        // so they are consumed with their own cursor against the parameters a
        // keyword has not filled. Indexing by slot drops every positional
        // written after a keyword.
        let posCursor = 0
        for (let i = 0; i < paramOrder.length; i++) {
            const paramName = paramOrder[i]
            const kwVal = ownProp(kwargs, paramName)
            if (kwVal !== undefined) {
                resolved[paramName] = kwVal
            } else if (posCursor < args.length) {
                resolved[paramName] = args[posCursor]
                posCursor++
            } else if (ownProp(defaults, paramName) !== undefined) {
                resolved[paramName] = defaults[paramName]
            }
        }

        if (posCursor < args.length) {
            throw parserError('P003', `osc() has an excess positional argument at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }

        const typeNode = resolved.type

        return {
            type: 'Oscillator',
            oscType: typeNode,
            min: resolved.min,
            max: resolved.max,
            speed: resolved.speed,
            offset: resolved.offset,
            seed: resolved.seed,
            loc: locOf(nameToken)
        }
    }

    /**
     * Transform a midi() call into a Midi AST node.
     *
     * Midi signature:
     * midi(channel, mode?, min?, max?, sensitivity?, name:?, id:?)
     *
     * channel: MIDI channel 1-16 (required)
     * mode: midiMode enum (default midiMode.velocity)
     * min: low end of the normalized [0, 1] output sub-range (default 0)
     * max: high end of the normalized [0, 1] output sub-range (default 1)
     * sensitivity: trigger falloff rate (default 1)
     * name: readable MIDIPort.name selector (keyword-only)
     * id: exact MIDIPort.id selector (keyword-only, requires name)
     */
    function transformMidiInvocation(call, nameToken) {
        const args = Array.isArray(call.args) ? call.args : []
        const kwargs = callKeywords(call) ?? {}

        // Parameter order: channel, mode, min, max, sensitivity
        const paramOrder = ['channel', 'mode', 'min', 'max', 'sensitivity']
        const keywordOnlyParams = ['name', 'id', 'cc', 'nrpn', 'zone', 'members']
        const validParams = copyItems(paramOrder, keywordOnlyParams)
        const allowedParams = nameSet(validParams)
        if (args.length > paramOrder.length) {
            throw parserError('P003', `midi() name, id, cc, nrpn, zone and members are keyword-only at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        for (const key of ownArrayItems(Object.keys(kwargs))) {
            if (!SET_HAS.call(allowedParams, key)) {
                throw parserError('P003', `midi() unknown parameter '${key}' at line ${nameToken.line} col ${nameToken.col}. Valid: ${joinNames(validParams, ', ')}`, nameToken)
            }
        }
        const defaults = {
            mode: { type: 'Ident', name: 'velocity' },
            min: { type: 'Number', value: 0 },
            max: { type: 'Number', value: 1 },
            sensitivity: { type: 'Number', value: 1 }
        }

        const resolved = {}

        // Resolve each parameter from positional args or kwargs. Positionals
        // are dense, so keyword arguments do not consume their slots.
        let posCursor = 0
        for (let i = 0; i < paramOrder.length; i++) {
            const paramName = paramOrder[i]
            const kwVal = ownProp(kwargs, paramName)
            if (kwVal !== undefined) {
                resolved[paramName] = kwVal
            } else if (posCursor < args.length) {
                resolved[paramName] = args[posCursor]
                posCursor++
            } else if (ownProp(defaults, paramName) !== undefined) {
                resolved[paramName] = defaults[paramName]
            }
        }

        if (posCursor < args.length) {
            throw parserError('P003', `midi() has an excess positional argument at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }

        const zoneVal = ownProp(kwargs, 'zone')
        const membersVal = ownProp(kwargs, 'members')
        const nameVal = ownProp(kwargs, 'name')
        const idVal = ownProp(kwargs, 'id')
        const ccVal = ownProp(kwargs, 'cc')
        const nrpnVal = ownProp(kwargs, 'nrpn')

        if (!resolved.channel && zoneVal === undefined) {
            throw parserError('P003', `midi() requires 'channel' or 'zone' argument at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        if (resolved.channel && zoneVal !== undefined) {
            throw parserError('P003', `midi() 'channel' and 'zone' are mutually exclusive at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        if (membersVal !== undefined && zoneVal === undefined) {
            throw parserError('P003', `midi() 'members' requires 'zone' at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        if (idVal !== undefined && nameVal === undefined) {
            throw parserError('P003', `midi() 'id' requires readable 'name' at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        for (const paramName of ownArrayItems(['name', 'id'])) {
            const value = ownProp(kwargs, paramName)
            if (value === undefined) continue
            if (value.type !== 'String') {
                throw parserError('P003', `midi() '${paramName}' requires a quoted string at line ${nameToken.line} col ${nameToken.col}`, nameToken)
            }
            if (value.value.length === 0) {
                throw parserError('P003', `midi() '${paramName}' must not be empty at line ${nameToken.line} col ${nameToken.col}`, nameToken)
            }
        }

        return {
            type: 'Midi',
            channel: resolved.channel,
            mode: resolved.mode,
            min: resolved.min,
            max: resolved.max,
            sensitivity: resolved.sensitivity,
            cc: ccVal,
            nrpn: nrpnVal,
            zone: zoneVal,
            members: membersVal,
            name: nameVal,
            id: idVal,
            loc: locOf(nameToken)
        }
    }

    /**
     * Transform an audio() call into an Audio AST node.
     *
     * Audio signature:
     * audio(band, min?, max?, channel:?, name:?, id:?)
     *
     * band: audioBand enum (required) - low, mid, high, vol, raw
     * min: minimum output value (default 0)
     * max: maximum output value (default 1)
     * channel: one-based channel on the selected device (keyword-only)
     * name: readable MediaDeviceInfo.label selector (keyword-only)
     * id: exact MediaDeviceInfo.deviceId selector (keyword-only, requires name)
     */
    function transformAudioInvocation(call, nameToken) {
        const args = Array.isArray(call.args) ? call.args : []
        const kwargs = callKeywords(call) ?? {}

        // Parameter order: band, min, max
        const paramOrder = ['band', 'min', 'max']
        const keywordOnlyParams = ['channel', 'name', 'id']
        const validParams = copyItems(paramOrder, keywordOnlyParams)
        const allowedParams = nameSet(validParams)
        if (args.length > paramOrder.length) {
            throw parserError('P003', `audio() channel, name and id are keyword-only at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        for (const key of ownArrayItems(Object.keys(kwargs))) {
            if (!SET_HAS.call(allowedParams, key)) {
                throw parserError('P003', `audio() unknown parameter '${key}' at line ${nameToken.line} col ${nameToken.col}. Valid: ${joinNames(validParams, ', ')}`, nameToken)
            }
        }
        const defaults = {
            min: { type: 'Number', value: 0 },
            max: { type: 'Number', value: 1 }
        }

        const resolved = {}

        // Resolve each parameter from positional args or kwargs. Positionals
        // are dense, so keyword arguments do not consume their slots.
        let posCursor = 0
        for (let i = 0; i < paramOrder.length; i++) {
            const paramName = paramOrder[i]
            const kwVal = ownProp(kwargs, paramName)
            if (kwVal !== undefined) {
                resolved[paramName] = kwVal
            } else if (posCursor < args.length) {
                resolved[paramName] = args[posCursor]
                posCursor++
            } else if (ownProp(defaults, paramName) !== undefined) {
                resolved[paramName] = defaults[paramName]
            }
        }

        if (posCursor < args.length) {
            throw parserError('P003', `audio() has an excess positional argument at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }

        const channelVal = ownProp(kwargs, 'channel')
        const nameVal = ownProp(kwargs, 'name')
        const idVal = ownProp(kwargs, 'id')

        if (!resolved.band) {
            throw parserError('P003', `audio() requires 'band' argument at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        if (idVal !== undefined && nameVal === undefined) {
            throw parserError('P003', `audio() 'id' requires readable 'name' at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        if (nameVal !== undefined && channelVal === undefined) {
            throw parserError('P003', `audio() selected device requires both 'name' and 'channel' at line ${nameToken.line} col ${nameToken.col}`, nameToken)
        }
        for (const paramName of ownArrayItems(['name', 'id'])) {
            const value = ownProp(kwargs, paramName)
            if (value === undefined) continue
            if (value.type !== 'String') {
                throw parserError('P003', `audio() '${paramName}' requires a quoted string at line ${nameToken.line} col ${nameToken.col}`, nameToken)
            }
            if (value.value.length === 0) {
                throw parserError('P003', `audio() '${paramName}' must not be empty at line ${nameToken.line} col ${nameToken.col}`, nameToken)
            }
        }

        return {
            type: 'Audio',
            band: resolved.band,
            min: resolved.min,
            max: resolved.max,
            channel: channelVal,
            name: nameVal,
            id: idVal,
            loc: locOf(nameToken)
        }
    }

    function transformFromInvocation(call, nameToken) {
        const fail = (message) => {
            if (nameToken && typeof nameToken.line === 'number' && typeof nameToken.col === 'number') {
                throw parserError('P007', `${message} at line ${nameToken.line} col ${nameToken.col}`, nameToken)
            }
            throw parserError('P007', message, nameToken)
        }
        const kwargs = callKeywords(call)
        if (kwargs && Object.keys(kwargs).length) {
            fail("'from' does not support named arguments")
        }
        const args = ownProp(call, 'args')
        if (safeArrayLength(args) !== 2 || !Object.hasOwn(args, 0) || !Object.hasOwn(args, 1)) {
            fail("'from' requires exactly two arguments (namespace, call)")
        }
        const namespaceArg = args[0]
        const targetArg = args[1]
        if (!namespaceArg || (namespaceArg.type !== 'Ident' && namespaceArg.type !== 'Member')) {
            fail("'from' namespace argument must be an identifier")
        }
        const namespaceName = namespaceArg.type === 'Member' ? joinNames(namespaceArg.path, '.') : namespaceArg.name
        if (!namespaceName) {
            fail("'from' namespace argument must be non-empty")
        }
        let targetCall = null
        if (targetArg && targetArg.type === 'Call') {
            targetCall = targetArg
        } else if (targetArg && targetArg.type === 'Chain') {
            const chain = ownProp(targetArg, 'chain')
            const head = safeArrayLength(chain) === 1 && Object.hasOwn(chain, 0) ? chain[0] : null
            if (ownProp(head, 'type') === 'Call') {
                targetCall = head
            }
        }
        if (!targetCall) {
            fail("'from' second argument must be a call expression")
        }
        const replacement = { ...targetCall }
        const targetArgs = replacement.args
        const length = safeArrayLength(targetArgs)
        replacement.args = []
        for (let i = 0; i < length; i++) {
            if (Object.hasOwn(targetArgs, i)) defineOwnProp(replacement.args, i, targetArgs[i])
        }
        const targetKeywords = callKeywords(replacement)
        if (targetKeywords) replacement.kwargs = { ...targetKeywords }
        // from() creates a namespace override that puts the specified namespace first
        const overrideNamespace = {
            name: namespaceName,
            path: [namespaceName],
            explicit: true,
            source: 'from',
            resolved: namespaceName,
            searchOrder: [namespaceName],
            fromOverride: true
        }
        replacement.namespace = overrideNamespace
        const before = copyItems(
            ownProp(namespaceArg, 'commentsBefore') ?? [],
            ownProp(targetArg, 'commentsBefore') ?? []
        )
        if (targetCall !== targetArg) {
            const innerBefore = ownProp(targetCall, 'commentsBefore') ?? []
            for (let i = 0; i < innerBefore.length; i++) appendOwnArrayItem(before, innerBefore[i])
        }
        keepComments(replacement, 'commentsBefore', before)
        keepComments(replacement, 'commentsAtEnd', copyItems(
            ownProp(targetCall, 'commentsAtEnd') ?? [],
            ownProp(call, 'commentsAtEnd') ?? []
        ))
        return replacement
    }

    // The render namespace can qualify a choice in an expression. Keep
    // render(o0) a statement and reject inline namespace calls as before.
    function expressionTokenType() {
        const type = peek().type
        if (type === 'RENDER' && tokens[current + 1]?.type === 'DOT' &&
            !isPartLetTailDot(current + 1) && !hasCallAfterDot(current)) return 'IDENT'
        return type
    }

    function hasCallAfterDot(index) {
        let i = index + 1
        if (tokens[i]?.type !== 'DOT') { return false }
        while (tokens[i]?.type === 'DOT') {
            if (isPartLetTailDot(i)) { return false }
            const segToken = tokens[i + 1]
            if (!segToken || !SET_HAS.call(memberTokenTypes, segToken.type)) { return false }
            i += 2
        }
        return afterComments(i)?.type === 'LPAREN'
    }

    function isPartLetTailDot(index) {
        // Member lookahead crosses only dots and names, so the depth is
        // also valid for a dot ahead of the cursor.
        if (!letContext?.inPartBody || letContext.depth !== 0 || tokens[index]?.type !== 'DOT') return false
        let previous = index - 1
        while (tokens[previous]?.type === 'COMMENT') previous--
        const line = tokens[index].position?.line ?? tokens[index].line
        const previousLine = tokens[previous]?.position?.line ?? tokens[previous]?.line ?? line
        return line > previousLine
    }

    // A program statement that is a single camera(…) call with no write():
    // the program camera of a program with no scene (the validator checks
    // the rest). A camera(…) chain with a write() stays an ordinary chain.
    function isProgramCameraStatement(stmt) {
        return stmt.chain?.length === 1 && stmt.chain[0]?.type === 'Call' &&
            stmt.chain[0].name === 'camera' && !stmt.write && !stmt.write3d
    }

    function parseRenderDirective(comments) {
        advance()
        collectComments(comments)
        expect('LPAREN', "Expect '('")
        collectComments(comments)
        if (peek().type !== 'OUTPUT_REF') {
            throw parserError('P005', 'Expected output reference in render()', peek())
        }
        const out = { type: 'OutputRef', name: advance().lexeme }
        collectComments(comments)
        expect('RPAREN', "Expect ')'")
        return out
    }

    function parseProgram() {
        const plans = []
        const vars = []
        let render = null
        let programSeed = null
        let programGamut = null
        let programMigration = null
        let programShaders = null
        const parts = []
        const cameraStatements = []
        const trailingComments = []
        // The comments written before each directive, by its keyword. A
        // program's header comments are usually before its `search`.
        const directiveComments = {}
        const keepDirectiveComments = (directive, comments) => {
            if (comments.length) defineOwnProp(directiveComments, directive, copyItems(ownProp(directiveComments, directive), comments))
        }

        const appendStatement = (stmt) => {
            if (!stmt || typeof stmt !== 'object') { return }
            if (stmt.type === 'VarAssign') {
                // Statement order: the number of plans written before this
                // let. Non-enumerable, so the AST shape is unchanged.
                Object.defineProperty(stmt, 'planIndex', { __proto__: null, value: plans.length, enumerable: false })
                appendOwnArrayItem(vars, stmt)
            } else if (isProgramCameraStatement(stmt)) {
                // A camera(…) call with no write() declares the program
                // camera and draws nothing. It is kept beside the plans, as a
                // let is, so a plan position counts only statements that draw.
                // Its statement order is the plans, lets and parts written
                // before it. Non-enumerable, so the AST shape is unchanged.
                Object.defineProperty(stmt, 'planIndex', { __proto__: null, value: plans.length, enumerable: false })
                Object.defineProperty(stmt, 'varsBefore', { __proto__: null, value: vars.length, enumerable: false })
                Object.defineProperty(stmt, 'partsBefore', { __proto__: null, value: parts.length, enumerable: false })
                appendOwnArrayItem(cameraStatements, stmt)
            } else {
                appendOwnArrayItem(plans, stmt)
            }
        }

        const consumeRender = comments => {
            if (render) {
                const t = peek()
                throw parserError('P005', `Duplicate render() directive at line ${t.line} col ${t.col}`, t)
            }
            render = parseRenderDirective(comments)
            while (peek().type === 'SEMICOLON') advance()
        }

        // `part <name> {` declares a part. `part` is not a keyword.
        function isPartDeclStart() {
            const t = peek()
            if (t.type !== 'IDENT' || t.lexeme !== 'part') return false
            const nameIdx = nextNonComment(current + 1)
            return tokens[nameIdx]?.type === 'IDENT' && afterComments(nameIdx + 1)?.type === 'LBRACE'
        }

        function parsePartDecl() {
            const t = advance() // consume 'part'
            const header = collectComments()
            const name = advance().lexeme
            collectComments(header)
            const body = parsePartBody(header)
            return {type: 'PartDecl', name, body, loc: locOf(t)}
        }

        // `seed` begins the seed directive only where a statement could not
        // begin: a call (`seed(`) or a chain (`seed.`) is not a directive.
        function isSeedDirectiveStart() {
            const t = peek()
            if (t.type !== 'IDENT' || t.lexeme !== 'seed') return false
            const next = afterComments(current + 1)?.type
            return next !== 'LPAREN' && next !== 'DOT'
        }

        const hasBodyStatements = () =>
            plans.length || vars.length || parts.length || cameraStatements.length || render

        // Parse the seed directive: seed <uint32>
        function parseSeedDirective(comments) {
            const t = advance() // consume 'seed'
            if (programSeed !== null) {
                throw parserError('P011', `Only one seed directive is allowed per program at line ${t.line} col ${t.col}`, t)
            }
            if (hasBodyStatements()) {
                throw parserError('P011', `'seed' directive must appear before other statements at line ${t.line} col ${t.col}`, t)
            }
            if (programSearchOrder === null) {
                throw parserError('P011', `'seed' directive must follow the search directive at line ${t.line} col ${t.col}`, t)
            }
            collectComments(comments)
            const valueToken = peek()
            if (valueToken.type !== 'NUMBER' || !/^[0-9]+$/.test(valueToken.lexeme) ||
                Number(valueToken.lexeme) > 4294967295) {
                throw parserError('P011', `The seed must be a whole number from 0 to 4294967295 at line ${valueToken.line} col ${valueToken.col}`, valueToken)
            }
            advance()
            programSeed = {value: Number(valueToken.lexeme), loc: locOf(t)}
            while (peek().type === 'SEMICOLON') advance()
        }

        // `gamut` begins the gamut directive only where a statement could not
        // begin, as `seed` does.
        function isGamutDirectiveStart() {
            const t = peek()
            if (t.type !== 'IDENT' || t.lexeme !== 'gamut') return false
            const next = afterComments(current + 1)?.type
            return next !== 'LPAREN' && next !== 'DOT'
        }

        // Parse the gamut directive: gamut p3
        function parseGamutDirective(comments) {
            const t = advance() // consume 'gamut'
            if (programGamut !== null) {
                throw parserError('P012', `Only one gamut directive is allowed per program at line ${t.line} col ${t.col}`, t)
            }
            if (hasBodyStatements()) {
                throw parserError('P012', `'gamut' directive must appear before other statements at line ${t.line} col ${t.col}`, t)
            }
            if (programSearchOrder === null) {
                throw parserError('P012', `'gamut' directive must follow the search directive at line ${t.line} col ${t.col}`, t)
            }
            collectComments(comments)
            const valueToken = peek()
            if (valueToken.type !== 'IDENT' || valueToken.lexeme !== 'p3') {
                throw parserError('P012', `The gamut must be p3 at line ${valueToken.line} col ${valueToken.col}`, valueToken)
            }
            advance()
            programGamut = {value: 'p3', loc: locOf(t)}
            while (peek().type === 'SEMICOLON') advance()
        }

        // `migration` begins the migration directive only where a statement
        // could not begin, as `seed` does.
        function isMigrationDirectiveStart() {
            const t = peek()
            if (t.type !== 'IDENT' || t.lexeme !== 'migration') return false
            const next = afterComments(current + 1)?.type
            return next !== 'LPAREN' && next !== 'DOT'
        }

        // Parse the migration directive: migration <revision>. The revision is
        // the forward migration the program is at (shaders/src/lang/migration.js).
        function parseMigrationDirective(comments) {
            const t = advance() // consume 'migration'
            if (programMigration !== null) {
                throw parserError('P013', `Only one migration directive is allowed per program at line ${t.line} col ${t.col}`, t)
            }
            if (hasBodyStatements()) {
                throw parserError('P013', `'migration' directive must appear before other statements at line ${t.line} col ${t.col}`, t)
            }
            if (programSearchOrder === null) {
                throw parserError('P013', `'migration' directive must follow the search directive at line ${t.line} col ${t.col}`, t)
            }
            collectComments(comments)
            const valueToken = peek()
            if (valueToken.type !== 'NUMBER' || !/^[0-9]+$/.test(valueToken.lexeme) ||
                Number(valueToken.lexeme) < 1 || Number(valueToken.lexeme) > 4294967295) {
                throw parserError('P013', `The migration revision must be a whole number from 1 to 4294967295 at line ${valueToken.line} col ${valueToken.col}`, valueToken)
            }
            advance()
            programMigration = {value: Number(valueToken.lexeme), loc: locOf(t)}
            while (peek().type === 'SEMICOLON') advance()
        }

        // `shaders` begins the shaders pragma only where a statement could not
        // begin, as `seed`, `gamut`, and `migration` do.
        function isShadersDirectiveStart() {
            const t = peek()
            if (t.type !== 'IDENT' || t.lexeme !== 'shaders') return false
            const next = afterComments(current + 1)?.type
            return next !== 'LPAREN' && next !== 'DOT'
        }

        // Parse the shaders pragma: `shaders 1`, `shaders 1.0`, or `shaders 1.0.353`.
        // Preserves the exact authored precision string and enforces zero-gap
        // same-line adjacency because `.353` lexes as a separate NUMBER token.
        const SHADERS_VERSION_RE = /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/
        function parseShadersDirective(comments) {
            const t = advance() // consume 'shaders'
            if (programShaders !== null) {
                throw parserError('P014', `Only one shaders directive is allowed per program at line ${t.line} col ${t.col}`, t)
            }
            if (hasBodyStatements()) {
                throw parserError('P014', `'shaders' directive must appear before other statements at line ${t.line} col ${t.col}`, t)
            }
            if (programSearchOrder === null) {
                throw parserError('P014', `'shaders' directive must follow the search directive at line ${t.line} col ${t.col}`, t)
            }
            collectComments(comments)
            const first = peek()
            if (first.type !== 'NUMBER' || first.line !== t.line) {
                throw parserError('P014', `The shaders version must be a 1.x version (1, 1.0, or 1.0.353) at line ${first.line} col ${first.col}`, first)
            }
            let prev = advance()
            let version = prev.lexeme
            while (
                peek().type === 'NUMBER' &&
                peek().lexeme.startsWith('.') &&
                peek().line === prev.line &&
                peek().col === prev.col + prev.lexeme.length
            ) {
                prev = advance()
                version += prev.lexeme
            }
            const trailing = peek()
            if (
                trailing.line === t.line &&
                trailing.type !== 'EOF' &&
                trailing.type !== 'SEMICOLON' &&
                trailing.type !== 'COMMENT'
            ) {
                throw parserError('P014', `Unexpected token '${trailing.lexeme}' in shaders directive at line ${trailing.line} col ${trailing.col}`, trailing)
            }
            if (!SHADERS_VERSION_RE.test(version)) {
                throw parserError('P014', `The shaders version '${version}' must be a 1.x version (1, 1.0, or 1.0.353) at line ${first.line} col ${first.col}`, first)
            }
            programShaders = { value: version, loc: locOf(t) }
            while (peek().type === 'SEMICOLON') advance()
        }

        // Parse the search directive: search ns1, ns2, ns3
        function parseSearchDirective(comments) {
            if (programSearchOrder !== null) {
                const t = peek()
                throw parserError('P004', `Only one search directive is allowed per program at line ${t.line} col ${t.col}`, t)
            }
            advance() // consume 'search'
            const namespaces = []

            // Helper to validate a namespace identifier
            function validateNamespace(token) {
                const ns = token.lexeme
                if (!isValidNamespace(ns)) {
                    throw parserError('P004', `Invalid namespace '${ns}' at line ${token.line} col ${token.col}. Valid namespaces: ${joinNames(VALID_NAMESPACES, ', ')}`, token)
                }
            }

            // Expect at least one namespace identifier (allow keywords as namespace names)
            collectComments(comments)
            const firstToken = peek()
            if (!SET_HAS.call(namespaceTokenTypes, firstToken.type)) {
                throw parserError('P004', `Expected namespace identifier after search at line ${firstToken.line} col ${firstToken.col}`, firstToken)
            }
            advance()
            validateNamespace(firstToken)
            appendOwnArrayItem(namespaces, firstToken.lexeme)
            // Parse additional comma-separated namespaces
            while (afterComments(current)?.type === 'COMMA') {
                collectComments(comments)
                advance() // consume ','
                collectComments(comments)
                const nsToken = peek()
                if (!SET_HAS.call(namespaceTokenTypes, nsToken.type)) {
                    throw parserError('P004', `Expected namespace identifier after comma at line ${nsToken.line} col ${nsToken.col}`, nsToken)
                }
                advance()
                validateNamespace(nsToken)
                appendOwnArrayItem(namespaces, nsToken.lexeme)
            }
            programSearchOrder = namespaces
            // Update the programNamespace to reflect the explicit search order
            programNamespace.imports = mapItems(namespaces, (name) => ({
                name,
                source: 'search',
                explicit: true
            }))
            programNamespace.default = { name: namespaces[0], source: 'search', explicit: true }
            while (peek().type === 'SEMICOLON') advance()
        }

        while (peek().type !== 'EOF') {
            if (peek().type === 'SEMICOLON') { advance(); continue }
            // Collect any leading comments before this statement
            const leadingComments = collectComments()
            if (peek().type === 'EOF') {
                // Trailing comments at end of program
                if (leadingComments.length > 0) {
                    for (const comment of ownArrayItems(leadingComments)) appendOwnArrayItem(trailingComments, comment)
                }
                break
            }
            if (peek().type === 'SEMICOLON') { continue }
            if (peek().type === 'SEARCH') {
                if (hasBodyStatements()) {
                    const t = peek()
                    throw parserError('P004', `'search' directive must appear before other statements at line ${t.line} col ${t.col}`, t)
                }
                parseSearchDirective(leadingComments)
                keepDirectiveComments('search', leadingComments)
                continue
            }
            if (isSeedDirectiveStart()) {
                parseSeedDirective(leadingComments)
                keepDirectiveComments('seed', leadingComments)
                continue
            }
            if (isGamutDirectiveStart()) {
                parseGamutDirective(leadingComments)
                keepDirectiveComments('gamut', leadingComments)
                continue
            }
            if (isMigrationDirectiveStart()) {
                parseMigrationDirective(leadingComments)
                keepDirectiveComments('migration', leadingComments)
                continue
            }
            if (isShadersDirectiveStart()) {
                parseShadersDirective(leadingComments)
                keepDirectiveComments('shaders', leadingComments)
                continue
            }
            if (isPartDeclStart()) {
                const decl = parsePartDecl()
                if (leadingComments.length > 0) decl.leadingComments = leadingComments
                // Statement order, as for a let.
                Object.defineProperty(decl, 'planIndex', { __proto__: null, value: plans.length, enumerable: false })
                appendOwnArrayItem(parts, decl)
                while (peek().type === 'SEMICOLON') advance()
                continue
            }
            if (peek().type === 'RENDER') {
                consumeRender(leadingComments)
                // Attach leading comments to render if present
                if (leadingComments.length > 0 && render) {
                    render.leadingComments = leadingComments
                }
                // Collect any trailing comments after render
                collectComments(trailingComments)
                break
            }
            const stmt = parseStatement(leadingComments)
            // Attach leading comments to the statement
            if (leadingComments.length > 0 && stmt) {
                stmt.leadingComments = leadingComments
            }
            appendStatement(stmt)
            while (peek().type === 'SEMICOLON') advance()
        }
        if (isShadersDirectiveStart()) {
            parseShadersDirective([])
        }
        const eof = expect('EOF', 'Expected end of input')
        if (!programSearchOrder || programSearchOrder.length === 0) {
            throw parserError('P004', "Missing required 'search' directive. Every program must start with 'search <namespace>, ...' to specify namespace search order.", eof)
        }

        const program = { type: 'Program', plans, render }
        if (programSeed !== null) { program.seed = programSeed }
        if (programGamut !== null) { program.gamut = programGamut }
        if (programMigration !== null) { program.migration = programMigration }
        if (programShaders !== null) { program.shaders = programShaders }
        if (parts.length) { program.parts = parts }
        if (vars.length) { program.vars = vars }
        if (cameraStatements.length) { program.cameraStatements = cameraStatements }
        if (trailingComments.length) { program.trailingComments = trailingComments }
        // Non-enumerable, so a program's IR is the same with header comments
        // as without them; the unparser writes them back above each directive.
        if (Object.keys(directiveComments).length) {
            Object.defineProperty(program, 'directiveComments', { __proto__: null, value: directiveComments, enumerable: false })
        }

        const searchOrder = copyItems(programSearchOrder)
        let namespaceMeta = cloneNamespaceMeta({
            imports: programNamespace.imports,
            default: programNamespace.default,
            searchOrder
        })
        if (!namespaceMeta) {
            const importsClone = mapItems(programNamespace.imports, (entry) => ({ ...entry }))
            const defaultClone = programNamespace.default ? { ...programNamespace.default } : null
            namespaceMeta = { imports: importsClone, default: defaultClone, searchOrder: copyItems(searchOrder) }
        }
        program.namespace = namespaceMeta
        return program
    }

    function parseBlock(header = []) {
        collectComments(header)
        expect('LBRACE', "Expect '{'")
        const body = []
        while (true) {
            // Comments attach to the next statement, as at top level
            const leadingComments = collectComments(body.length ? [] : header)
            if (peek().type === 'RBRACE') {
                // Comments before '}' have no statement. Keep them on the
                // block (non-enumerable, so the AST shape is unchanged).
                if (leadingComments.length > 0) {
                    Object.defineProperty(body, 'trailingComments', { __proto__: null, value: leadingComments, enumerable: false })
                }
                break
            }
            const stmt = parseStatement(leadingComments)
            if (leadingComments.length > 0) {
                stmt.leadingComments = leadingComments
            }
            appendOwnArrayItem(body, stmt)
            while (peek().type === 'SEMICOLON') advance()
        }
        expect('RBRACE', "Expect '}'")
        return body
    }

    function parseStatement(leadingComments, inPartBody = false) {
        if (peek().type === 'SEARCH') {
            const t = peek()
            throw parserError('P004', `'search' directive is only allowed at the start of the program at line ${t.line} col ${t.col}`, t)
        }
        if (peek().type === 'LET') {
            advance()
            // A folded scalar has no argument list to carry its annotations.
            // Keep them in source order with the declaration.
            collectComments(leadingComments)
            const name = expect('IDENT', 'Expected identifier').lexeme
            collectComments(leadingComments)
            expect('EQUAL', "Expect '='")
            collectComments(leadingComments)
            if (!SET_HAS.call(exprStartTokens, expressionTokenType())) {
                const t = peek()
                throw parserError('P001', `Expected expression after '=' at line ${t.line} col ${t.col}`, t)
            }
            const previousLet = letContext
            letContext = { inPartBody, depth: 0 }
            let expr
            try {
                expr = parseAdditive(leadingComments)
            } finally {
                letContext = previousLet
            }
            const exprHead = expr?.type === 'Chain' ? expr.chain?.[0] : expr
            const exprComments = ownProp(exprHead, 'commentsBefore')
            if (exprComments?.length) {
                for (let i = 0; i < exprComments.length; i++) appendOwnArrayItem(leadingComments, exprComments[i])
                delete exprHead.commentsBefore
            }
            return {type: 'VarAssign', name, expr}
        }

        if (isMaybeStart(current) && !maybeBodyIsTail(current)) {
            const t = advance() // consume 'maybe'
            const comments = collectComments()
            expect('LPAREN', "Expect '('")
            collectComments(comments)
            const probability = parseControlExpr(comments)
            collectComments(comments)
            expect('RPAREN', "Expect ')'")
            collectComments(comments)
            const body = parseBlock(comments)
            return {type: 'MaybeStmt', probability, body, loc: locOf(t)}
        }

        switch (peek().type) {
            case 'IF': {
                function parseArm() {
                    const comments = collectComments()
                    advance()
                    collectComments(comments)
                    expect('LPAREN', "Expect '('")
                    collectComments(comments)
                    const condition = parseControlExpr(comments)
                    collectComments(comments)
                    expect('RPAREN', "Expect ')'")
                    return {condition, then: parseBlock(comments)}
                }
                const {condition, then} = parseArm()
                const elif = []
                while (afterComments(current)?.type === 'ELIF') appendOwnArrayItem(elif, parseArm())
                let elseBranch = null
                if (afterComments(current)?.type === 'ELSE') {
                    const comments = collectComments()
                    advance()
                    elseBranch = parseBlock(comments)
                }
                return {type: 'IfStmt', condition, then, elif, else: elseBranch}
            }
            case 'BREAK': {
                advance()
                return {type: 'Break'}
            }
            case 'CONTINUE': {
                advance()
                return {type: 'Continue'}
            }
            case 'RETURN': {
                advance()
                const savedPos = current
                const before = collectComments()
                if (SET_HAS.call(exprStartTokens, expressionTokenType())) {
                    for (const comment of ownArrayItems(before)) appendOwnArrayItem(leadingComments, comment)
                    const value = parseControlExpr(leadingComments)
                    return {type: 'Return', value}
                }
                current = savedPos
                return {type: 'Return'}
            }
        }

        const chain = parseChain()
        // Extract write/write3d only if the chain TERMINATES with a Write/Write3D node
        // Chains must end with write() - mid-chain writes don't count as terminal
        let write = null
        let write3d = null
        if (chain.length > 0) {
            const lastNode = chain[chain.length - 1]
            if (lastNode.type === 'Write') {
                write = lastNode.surface
            } else if (lastNode.type === 'Write3D') {
                write3d = { tex3d: lastNode.tex3d, geo: lastNode.geo }
            }
        }
        // If chain doesn't end with write(), write remains null.
        // The validator will produce S006 for starter chains missing terminal write().

        return {chain, write, write3d}
    }

    // `maybe(` at a token index.
    function isMaybeStart(index) {
        const t = tokens[index]
        return t?.type === 'IDENT' && t.lexeme === 'maybe' && afterComments(index + 1)?.type === 'LPAREN'
    }

    function afterCall(index) {
        let i = nextNonComment(index + 1)
        let depth = 0
        for (; i < tokens.length; i++) {
            const type = tokens[i].type
            if (type === 'LPAREN') depth++
            else if (type === 'RPAREN' && --depth === 0) break
        }
        return nextNonComment(i + 1)
    }

    // Whether the block after `maybe(...)` at `index` is a chain tail, that
    // is, whether its first token after comments is '.' or a nested maybe tail.
    function maybeBodyIsTail(index) {
        let i = index
        let level = nesting
        while (isMaybeStart(i)) {
            checkNesting(++level, tokens[i])
            i = afterCall(i)
            if (tokens[i]?.type !== 'LBRACE') return false
            i = nextNonComment(i + 1)
        }
        return tokens[i]?.type === 'DOT'
    }

    function toUse(call) {
        if (call.args.length !== 1) {
            throw parserError('P007', `use() takes one part, and its other arguments by name, at line ${call.loc.line} col ${call.loc.col}`, diagnosticLocation(call.loc))
        }
        const node = {type: 'Use', target: call.args[0], loc: call.loc}
        const kwargs = callKeywords(call)
        if (kwargs) defineOwnProp(node, 'kwargs', kwargs)
        return keepCallComments(call, node)
    }

    function parseMaybeTail(context = 'statement') {
        const t = advance() // consume 'maybe'
        const comments = collectComments()
        expect('LPAREN', "Expect '('")
        collectComments(comments)
        const probability = parseControlExpr(comments)
        collectComments(comments)
        expect('RPAREN', "Expect ')'")
        collectComments(comments)
        expect('LBRACE', "Expect '{'")
        const body = parseChainTail(context, comments)
        const trailingComments = collectComments(body.length ? [] : copyItems(comments))
        if (trailingComments.length > 0) {
            Object.defineProperty(body, 'trailingComments', { __proto__: null, value: trailingComments, enumerable: false })
        }
        expect('RBRACE', "Expect '}'")
        return {type: 'MaybeTail', probability, body, loc: locOf(t)}
    }

    // A chain fragment that continues another chain: '.' elements and
    // `maybe` tails, up to a token that cannot continue it.
    function parseChainTail(context = 'statement', header = []) {
        const calls = []
        while (true) {
            const savedPos = current
            const leadingComments = collectComments(calls.length ? [] : copyItems(header))
            if (isMaybeStart(current) && maybeBodyIsTail(current)) {
                const tail = parseMaybeTail(context)
                if (leadingComments.length > 0) tail.leadingComments = leadingComments
                appendOwnArrayItem(calls, tail)
                continue
            }
            if (peek().type !== 'DOT') {
                current = savedPos
                break
            }
            advance()
            const allComments = copyItems(leadingComments, collectComments())
            const element = parseChainElement(context)
            if (allComments.length > 0) element.leadingComments = copyItems(allComments, element.leadingComments)
            appendOwnArrayItem(calls, element)
        }
        return calls
    }

    function parseChainElement(context) {
        const nextType = peek().type
        if (nextType === 'WRITE' || nextType === 'WRITE3D') {
            if (context === 'expression') {
                const t = peek()
                throw parserError('P005', `'.write()' is only allowed in statement context at line ${t.line} col ${t.col}`, t)
            }
            return parseWriteCall()
        }
        if (nextType === 'SUBCHAIN') return parseSubchainCall()
        if (isMaybeStart(current)) return parseMaybeTail(context)
        const call = parseCall()
        return call.type === 'Call' && call.name === 'use' ? toUse(call) : call
    }

    function parsePartBody(header = []) {
        expect('LBRACE', "Expect '{'")
        const body = []
        while (true) {
            const leadingComments = collectComments(body.length ? [] : header)
            if (peek().type === 'RBRACE') {
                if (leadingComments.length > 0) {
                    Object.defineProperty(body, 'trailingComments', { __proto__: null, value: leadingComments, enumerable: false })
                }
                break
            }
            let stmt
            if (peek().type === 'DOT' || (isMaybeStart(current) && maybeBodyIsTail(current))) {
                stmt = {type: 'ChainTail', chain: parseChainTail()}
            } else {
                stmt = parseStatement(leadingComments, true)
            }
            if (leadingComments.length > 0) stmt.leadingComments = leadingComments
            appendOwnArrayItem(body, stmt)
            while (peek().type === 'SEMICOLON') advance()
        }
        expect('RBRACE', "Expect '}'")
        return body
    }

    function parseChain(context = 'statement') {
        // A standalone camera uses scene signals. A camera starting an effect
        // chain still parses its arguments like any other ordinary call.
        let programCamera = false
        if (context === 'statement' && nesting === 0 && peek().lexeme === 'camera' &&
            afterComments(current + 1)?.type === 'LPAREN') {
            const next = afterCall(current)
            programCamera = tokens[next]?.type !== 'DOT' && !(isMaybeStart(next) && maybeBodyIsTail(next))
        }
        const head = parseCall(programCamera)
        const firstCall = head.type === 'Call' && head.name === 'use' ? toUse(head) : head
        const calls = [firstCall]
        // Comments can appear before the DOT in a chain
        // e.g., noise() \n // comment \n .bloom()
        while (true) {
            // Save position before collecting comments
            const savedPos = current
            // Collect any comments that might precede the DOT
            const leadingComments = collectComments()
            if (context === 'statement' && isMaybeStart(current) && maybeBodyIsTail(current)) {
                const tail = parseMaybeTail(context)
                if (leadingComments.length > 0) tail.leadingComments = leadingComments
                appendOwnArrayItem(calls, tail)
                continue
            }
            if (peek().type !== 'DOT') {
                // No more chaining - restore position so comments belong to next statement
                current = savedPos
                break
            }
            if (context === 'expression' && isPartLetTailDot(current)) {
                current = savedPos
                break
            }
            advance() // consume '.'
            // Now collect any additional comments after the DOT
            const postDotComments = collectComments()
            const allComments = copyItems(leadingComments, postDotComments)

            const nextType = peek().type
            if (nextType === 'WRITE' || nextType === 'WRITE3D') {
                if (context === 'expression') {
                    const t = peek()
                    throw parserError('P005', `'.write()' is only allowed in statement context at line ${t.line} col ${t.col}`, t)
                }
                // Parse write/write3d as a node in the chain (chainable)
                const writeNode = parseWriteCall()
                if (allComments.length > 0) {
                    writeNode.leadingComments = allComments
                }
                appendOwnArrayItem(calls, writeNode)
                // Continue parsing - write is now chainable
                continue
            }
            if (nextType === 'SUBCHAIN') {
                // Parse subchain as a node in the chain (chainable)
                const subchainNode = parseSubchainCall()
                if (allComments.length > 0) {
                    subchainNode.leadingComments = copyItems(allComments, subchainNode.leadingComments)
                }
                appendOwnArrayItem(calls, subchainNode)
                // Continue parsing - subchain is chainable
                continue
            }
            if (isMaybeStart(current)) {
                const tail = parseMaybeTail(context)
                if (allComments.length > 0) tail.leadingComments = allComments
                appendOwnArrayItem(calls, tail)
                continue
            }
            const parsed = parseCall()
            const call = parsed.type === 'Call' && parsed.name === 'use' ? toUse(parsed) : parsed
            if (allComments.length > 0) {
                call.leadingComments = allComments
            }
            appendOwnArrayItem(calls, call)
        }
        return calls
    }

    function parseWriteCall() {
        const token = peek()
        const tokenType = token.type
        const tokenLine = token.line
        const tokenCol = token.col

        if (tokenType === 'WRITE') {
            advance() // consume 'write'
            const before = collectComments()
            expect('LPAREN', "Expect '('")
            collectComments(before)
            let surface = null
            if (peek().type === 'OUTPUT_REF') {
                surface = { type: 'OutputRef', name: advance().lexeme }
            } else if (peek().type === 'XYZ_REF') {
                surface = { type: 'XyzRef', name: advance().lexeme }
            } else if (peek().type === 'VEL_REF') {
                surface = { type: 'VelRef', name: advance().lexeme }
            } else if (peek().type === 'RGBA_REF') {
                surface = { type: 'RgbaRef', name: advance().lexeme }
            } else if (peek().type === 'MESH_REF') {
                surface = { type: 'MeshRef', name: advance().lexeme }
            } else if (peek().type === 'IDENT' && peek().lexeme === 'none') {
                // "none" is a valid target meaning "don't write to any surface"
                surface = { type: 'OutputRef', name: advance().lexeme }
            } else {
                throw parserError('P005', `write() requires an explicit surface reference (e.g., o0, o1, xyz0, vel0, rgba0, mesh0, none) at line ${peek().line} col ${peek().col}`, peek())
            }
            keepComments(surface, 'commentsBefore', before)
            return finishWrite({
                type: 'Write',
                surface: surface,
                loc: locOf(token)
            })
        } else if (tokenType === 'WRITE3D') {
            advance() // consume 'write3d'
            const before = collectComments()
            expect('LPAREN', "Expect '('")
            collectComments(before)
            // Parse tex3d reference
            let tex3d = null
            if (peek().type === 'IDENT' || peek().type === 'OUTPUT_REF' || peek().type === 'VOL_REF') {
                const tokType = peek().type
                tex3d = tokType === 'OUTPUT_REF'
                    ? { type: 'OutputRef', name: advance().lexeme }
                    : tokType === 'VOL_REF'
                        ? { type: 'VolRef', name: advance().lexeme }
                        : { type: 'Ident', name: advance().lexeme }
            } else {
                throw parserError('P005', `Expected tex3d reference in write3d() at line ${peek().line} col ${peek().col}`, peek())
            }
            keepComments(tex3d, 'commentsBefore', before)
            const beforeGeo = collectComments()
            expect('COMMA', "Expect ',' between tex3d and geo in write3d()")
            collectComments(beforeGeo)
            // Parse geo reference
            let geo = null
            if (peek().type === 'IDENT' || peek().type === 'OUTPUT_REF' || peek().type === 'GEO_REF') {
                const tokType = peek().type
                geo = tokType === 'OUTPUT_REF'
                    ? { type: 'OutputRef', name: advance().lexeme }
                    : tokType === 'GEO_REF'
                        ? { type: 'GeoRef', name: advance().lexeme }
                        : { type: 'Ident', name: advance().lexeme }
            } else {
                throw parserError('P005', `Expected geo reference in write3d() at line ${peek().line} col ${peek().col}`, peek())
            }
            keepComments(geo, 'commentsBefore', beforeGeo)
            return finishWrite({
                type: 'Write3D',
                tex3d: tex3d,
                geo: geo,
                loc: locOf(token)
            })
        }
        throw parserError('P005', `Expected write or write3d at line ${tokenLine} col ${tokenCol}`, { line: tokenLine, col: tokenCol })
    }

    function finishWrite(node) {
        const pending = collectComments()
        const id = parseWriteId(pending)
        const trailing = id === undefined ? pending : collectComments()
        expect('RPAREN', "Expect ')'")
        keepComments(node, 'commentsAtEnd', trailing)
        if (id !== undefined) node._id = id
        return node
    }

    /**
     * The optional element id after a write target: `write(o0, _id: "out")`
     * or `write3d(vol0, geo0, _id: "out")`. Returns its value node, which the
     * validator checks, or undefined when the call has none.
     */
    function parseWriteId(before) {
        // Anything else after the targets is left for the closing paren's
        // error, as before element ids.
        if (peek().type !== 'COMMA') return undefined
        const keyIdx = nextNonComment(current + 1)
        const key = tokens[keyIdx]
        if (key?.type !== 'IDENT' || key.lexeme !== '_id' || afterComments(keyIdx + 1)?.type !== 'COLON') {
            return undefined
        }
        advance() // consume ','
        const kwargs = {}
        parseKwarg(kwargs, collectComments(before))
        return kwargs._id
    }

    /**
     * Parse a subchain block: subchain(name: "...", id: "...") { .effect1() .effect2() }
     *
     * Subchains are atomic encapsulations of contiguous effects within a chain.
     * They preserve chain semantics - the output of each effect feeds the next.
     *
     * Syntax:
     *   .subchain(name: "feedback loop", id: "sc1") {
     *     .loopBegin()
     *     .loopEnd()
     *   }
     *
     * The inner chain elements start with dots and are chained together.
     * The subchain as a whole is chainable - it takes input and produces output.
     */
    // Subchain arguments accept exactly these keyword keys. A single
    // leading positional string literal is shorthand for `name`. Anything
    // else is historically accepted but discarded, and is now reported.
    const SUBCHAIN_KEYS = nameSet(['name', 'id'])

    function parseSubchainCall() {
        const nameToken = peek()
        const tokenLine = nameToken.line
        const tokenCol = nameToken.col

        advance() // consume 'subchain'
        const header = collectComments()
        expect('LPAREN', "Expect '(' after subchain")
        collectComments(header)

        // Machine-readable subchain-argument reports. Order follows the
        // offending token in the source. Default mode collects them onto the
        // Subchain node as non-enumerable metadata (surfaced by validate());
        // strict mode throws with the same codes.
        const argDiagnostics = []
        const reportArgIssue = (code, message, token) => {
            if (strictSubchainArguments) {
                throw parserError(code, message, token, 'error')
            }
            const position = ownProp(token, 'position')
            const hasPosition = validPosition(position)
            const tokLine = ownProp(token, 'line')
            const tokCol = ownProp(token, 'col')
            const hasLocation = Number.isInteger(tokLine) && tokLine > 0
                && Number.isInteger(tokCol) && tokCol > 0
            appendOwnArrayItem(argDiagnostics, {
                code,
                message,
                severity: diagnostics[code].severity,
                ...(hasPosition
                    ? {
                        location: { line: position.line, column: position.column },
                        span: { start: position.start, end: position.end }
                    }
                    : (hasLocation ? { location: { line: tokLine, column: tokCol } } : {}))
            })
        }

        // Parse subchain arguments (name and optional id)
        const kwargs = {}
        if (peek().type !== 'RPAREN') {
            // Check for keyword or positional first argument
            if (peek().type === 'STRING') {
                // Positional name: subchain("name")
                kwargs.name = { type: 'String', value: advance().lexeme }
                collectComments(header)
            } else if (peek().type === 'IDENT' && afterComments(current + 1)?.type === 'COLON') {
                // Keyword arguments: subchain(name: "...", id: "...")
                while (peek().type === 'IDENT' && afterComments(current + 1)?.type === 'COLON') {
                    const keyToken = advance()
                    const key = keyToken.lexeme
                    collectComments(header)
                    advance() // consume ':'
                    collectComments(header)
                    if (peek().type !== 'STRING') {
                        throw parserError('P006', `Expected string value for subchain ${key} at line ${peek().line} col ${peek().col}`, peek())
                    }
                    const value = advance().lexeme
                    // If a line comment swallowed the close, report the
                    // missing ')' at that comment, as before.
                    if (afterComments(current)?.type !== 'EOF') collectComments(header)
                    if (!SET_HAS.call(SUBCHAIN_KEYS, key)) {
                        reportArgIssue('P008', `Unknown subchain argument '${key}' at line ${keyToken.line} col ${keyToken.col}. Valid keys: name, id. The value is discarded.`, keyToken)
                    } else if (Object.hasOwn(kwargs, key)) {
                        reportArgIssue('P009', `Duplicate subchain argument '${key}' at line ${keyToken.line} col ${keyToken.col}. The last value wins.`, keyToken)
                    }
                    defineOwnProp(kwargs, key, { type: 'String', value: value })
                    if (peek().type === 'COMMA') {
                        advance() // consume ','
                        collectComments(header)
                    } else if (peek().type === 'IDENT' && afterComments(current + 1)?.type === 'COLON') {
                        reportArgIssue('P010', `Missing ',' between subchain arguments at line ${peek().line} col ${peek().col}`, peek())
                    }
                }
            }
        }
        expect('RPAREN', "Expect ')' after subchain arguments")
        collectComments(header)

        // Parse the subchain body block
        expect('LBRACE', "Expect '{' to start subchain body")

        // Parse chain elements inside the block
        // Each element starts with a dot: { .effect1() .effect2() }
        const body = []
        while (peek().type !== 'RBRACE') {
            // Collect any leading comments
            const leadingComments = collectComments()
            if (peek().type === 'RBRACE') {
                if (leadingComments.length > 0) {
                    Object.defineProperty(body, 'trailingComments', { __proto__: null, value: leadingComments, enumerable: false })
                }
                break
            }

            // Each chain element must start with a dot
            if (peek().type !== 'DOT') {
                throw parserError('P006', `Expected '.' before chain element in subchain body at line ${peek().line} col ${peek().col}`, peek())
            }
            advance() // consume '.'

            // Collect post-dot comments
            const postDotComments = collectComments()
            const allComments = copyItems(leadingComments, postDotComments)

            // Parse the call
            const parsed = parseCall()
            const call = parsed.type === 'Call' && parsed.name === 'use' ? toUse(parsed) : parsed
            if (allComments.length > 0) {
                call.leadingComments = allComments
            }
            appendOwnArrayItem(body, call)
        }

        expect('RBRACE', "Expect '}' to end subchain body")

        if (body.length === 0) {
            throw parserError('P006', `Subchain body cannot be empty at line ${tokenLine} col ${tokenCol}`, nameToken)
        }

        const node = {
            type: 'Subchain',
            name: ownProp(kwargs, 'name')?.value ?? null,
            id: ownProp(kwargs, 'id')?.value ?? null,
            body: body,
            loc: locOf(nameToken)
        }
        if (header.length) node.leadingComments = header
        if (argDiagnostics.length > 0) {
            // Non-enumerable: keeps the public AST/serialized shape unchanged
            // while validate() can surface the machine-readable reports.
            Object.defineProperty(node, 'subchainArgumentDiagnostics', {
                __proto__: null,
                value: argDiagnostics,
                enumerable: false
            })
        }
        return node
    }

    function parseCall(programCamera = false) {
        const nameToken = expect('IDENT', 'Expected identifier')
        // Inline namespace syntax (e.g., nd.noise()) is forbidden
        // If we see a DOT followed by an IDENT followed by LPAREN, that's an error
        if (peek().type === 'DOT') {
            const next = tokens[current + 1]
            if (next && next.type === 'IDENT') {
                if (afterComments(current + 2)?.type === 'LPAREN') {
                    throw parserError(
                        'P007',
                        `Inline namespace syntax '${nameToken.lexeme}.${next.lexeme}()' is not allowed. ` +
                        `Use 'search ${nameToken.lexeme}' at the start of the program instead, ` +
                        `at line ${nameToken.line} col ${nameToken.col}`,
                        nameToken
                    )
                }
            }
        }
        // Accept registered keyword namespaces (such as 'render') as the bare
        // first argument of from(ns, call()) while keeping all other keyword
        // and expression validation unchanged.
        function parseFromNamespaceKeyword() {
            const token = peek()
            if (!token || token.type === 'IDENT' || !SET_HAS.call(namespaceTokenTypes, token.type) || !isValidNamespace(token.lexeme)) {
                return null
            }
            let nextIndex = current + 1
            while (tokens[nextIndex]?.type === 'COMMENT') nextIndex++
            const nextType = tokens[nextIndex]?.type
            if (nextType !== 'COMMA' && nextType !== 'RPAREN') {
                return null
            }
            advance()
            const ident = {type: 'Ident', name: token.lexeme}
            if (token.position) {
                Object.defineProperty(ident, 'position', {
                    __proto__: null,
                    value: {
                        line: token.position.line,
                        column: token.position.column,
                        start: token.position.start,
                        end: token.position.end
                    },
                    enumerable: false
                })
            }
            return ident
        }

        let pending = collectComments()
        expect('LPAREN', "Expect '('")
        const args = []
        const kwargs = {}
        let keyword = false
        let positional = false
        let positionalBeforeBinder = null
        let duplicateBinderKey = null
        const allowMixed = true
        const isSceneExprCall = programCamera || nameToken.lexeme === 'scene' || nameToken.lexeme === 'iterate'
        const isIterateExprCall = nameToken.lexeme === 'iterate'
        // The comments not yet given to an argument (keepComments).
        collectComments(pending)
        if (isSceneExprCall) sceneExprDepth++
        if (isIterateExprCall) iterateExprDepth++
        try {
            if (peek().type !== 'RPAREN') {
                while (true) {
                    collectComments(pending)
                    if (sceneExprDepth > 0 && peek().type === 'LET') {
                        const t = peek()
                        throw parserError('P001', `Cannot assign or declare a binder with 'let' inside scene() at line ${t.line} col ${t.col}`, t)
                    }
                    if (peek().type === 'IDENT' && afterComments(current + 1)?.type === 'COLON') {
                        if (positional && !allowMixed) {
                            const t = peek()
                            throw parserError('P007', `Cannot mix positional and keyword arguments at line ${t.line} col ${t.col}`, t)
                        }
                        if (nameToken.lexeme === 'iterate') {
                            if (positional && !keyword && !positionalBeforeBinder) {
                                positionalBeforeBinder = args[0]
                            }
                            const keyTok = peek()
                            if (Object.hasOwn(kwargs, keyTok.lexeme) && !duplicateBinderKey) {
                                duplicateBinderKey = { key: keyTok.lexeme, loc: locOf(keyTok) }
                            }
                        }
                        if (sceneExprDepth && isSignalCall(nameToken.lexeme) && Object.hasOwn(kwargs, peek().lexeme)) {
                            const t = peek()
                            throw parserError('P003', `Duplicate ${nameToken.lexeme}() argument '${t.lexeme}' at line ${t.line} col ${t.col}`, t)
                        }
                        keyword = true
                        parseKwarg(kwargs, pending)
                    } else {
                        if (keyword && !allowMixed) {
                            const t = peek()
                            throw parserError('P007', `Cannot mix positional and keyword arguments at line ${t.line} col ${t.col}`, t)
                        }
                        positional = true
                        const fromNamespace = (nameToken.lexeme === 'from' && args.length === 0 && !keyword)
                            ? parseFromNamespaceKeyword()
                            : null
                        appendOwnArrayItem(args, fromNamespace || parseArg(pending))
                        keepComments(args[args.length - 1], 'commentsBefore', pending)
                    }
                    pending = collectComments()
                    if (peek().type !== 'COMMA') break
                    advance()
                    collectComments(pending)
                    if (peek().type === 'RPAREN') break
                }
            }
        } finally {
            if (isSceneExprCall) sceneExprDepth--
            if (isIterateExprCall) iterateExprDepth--
        }
        expect('RPAREN', "Expect ')'")
        // Record where the call was written. Scene nodes are handed to the
        // scene compiler as raw AST and it reports errors from `loc`; without
        // this every scene diagnostic reads "line 0 col 0".
        const call = {type: 'Call', name: nameToken.lexeme, args, loc: locOf(nameToken)}
        keepComments(call, 'commentsAtEnd', pending)
        if (positionalBeforeBinder) {
            Object.defineProperty(call, '_positionalBeforeBinder', { __proto__: null, value: positionalBeforeBinder, enumerable: false, configurable: true, writable: true })
        }
        if (duplicateBinderKey) {
            Object.defineProperty(call, '_duplicateBinderKey', { __proto__: null, value: duplicateBinderKey, enumerable: false, configurable: true, writable: true })
        }
        if (keyword) defineOwnProp(call, 'kwargs', kwargs)
        if (nameToken.lexeme === 'from') {
            return transformFromInvocation(call, nameToken)
        }
        // osc() as a value oscillator (not the synth.osc generator effect)
        // Oscillator kwargs: type, min, max, speed, offset, seed
        if (nameToken.lexeme === 'osc') {
            const oscKwargs = nameSet(['type', 'min', 'max', 'speed', 'offset', 'seed'])
            const hasTypeKwarg = kwargs && Object.hasOwn(kwargs, 'type')
            const first = args.length > 0 ? args[0] : undefined
            const firstArgIsOscKind = first?.type === 'Member' && (first.path[0] === 'oscKind' || first.path[0] === 'oscType') ||
                first?.type === 'Ident' && Object.hasOwn(stdEnums.oscKind, first.name)
            const keys = Object.keys(kwargs || {})
            const isBareOsc = args.length === 0 && keys.length === 0
            // Check if all kwargs are valid oscillator parameters
            let hasOnlyOscKwargs = keys.length > 0
            for (const key of ownArrayItems(keys)) {
                if (!SET_HAS.call(oscKwargs, key)) {
                    hasOnlyOscKwargs = false
                    break
                }
            }
            if (hasTypeKwarg || firstArgIsOscKind || isBareOsc || hasOnlyOscKwargs) {
                return keepCallComments(call, transformOscInvocation(call, nameToken))
            }
            // Fall through to return as regular Call node for synth effect
        }
        if (nameToken.lexeme === 'midi') {
            return keepCallComments(call, transformMidiInvocation(call, nameToken))
        }
        if (nameToken.lexeme === 'audio') {
            return keepCallComments(call, transformAudioInvocation(call, nameToken))
        }
        // read() is a pipeline built-in for reading 2D surfaces (semantic inverse of write)
        if (nameToken.lexeme === 'read') {
            for (const key of ownArrayItems(Object.keys(kwargs))) {
                if (key !== 'surface' && key !== 'tex' && key !== '_skip' && key !== '_id') {
                    throw parserError('P003', `read() unknown parameter '${key}' at line ${nameToken.line} col ${nameToken.col}`, nameToken)
                }
            }
            const kwTex = ownProp(kwargs, 'tex')
            const kwSurface = ownProp(kwargs, 'surface')
            if (kwTex !== undefined && kwSurface !== undefined) {
                throw parserError('P003', `read() cannot specify both 'tex' and 'surface' at line ${nameToken.line} col ${nameToken.col}`, nameToken)
            }
            let surface = kwTex !== undefined ? kwTex : kwSurface
            for (const arg of ownArrayItems(args)) {
                if (surface === undefined) {
                    surface = arg
                } else {
                    throw parserError('P003', `read() takes at most 1 surface argument at line ${nameToken.line} col ${nameToken.col}`, nameToken)
                }
            }
            const node = {
                type: 'Read',
                surface: surface,
                loc: locOf(nameToken)
            }
            keepReadSkip(node, ownProp(kwargs, '_skip'))
            // The element id, checked by the validator
            const rawId = ownProp(kwargs, '_id')
            if (rawId !== undefined) node._id = rawId
            return keepCallComments(call, node)
        }
        // read3d() reads from tex3d (and optionally geo) surfaces
        // 1 arg: read3d(vol0) - returns volume reference for use in params
        // 2 args: read3d(vol0, geo0) - starter node that samples 3D texture
        if (nameToken.lexeme === 'read3d') {
            for (const key of ownArrayItems(Object.keys(kwargs))) {
                if (key !== 'tex3d' && key !== 'geo' && key !== '_skip' && key !== '_id') {
                    throw parserError('P003', `read3d() unknown parameter '${key}' at line ${nameToken.line} col ${nameToken.col}`, nameToken)
                }
            }
            let tex3d = ownProp(kwargs, 'tex3d')
            let geo = ownProp(kwargs, 'geo')
            for (const arg of ownArrayItems(args)) {
                if (tex3d === undefined) {
                    tex3d = arg
                } else if (geo === undefined) {
                    geo = arg
                } else {
                    throw parserError('P003', `read3d() takes at most 2 arguments at line ${nameToken.line} col ${nameToken.col}`, nameToken)
                }
            }
            const node = {
                type: 'Read3D',
                tex3d: tex3d,
                geo: geo || null,  // null for single-arg form
                loc: locOf(nameToken)
            }
            keepReadSkip(node, ownProp(kwargs, '_skip'))
            // The element id, checked by the validator
            const rawId = ownProp(kwargs, '_id')
            if (rawId !== undefined) node._id = rawId
            return keepCallComments(call, node)
        }
        return call
    }

    /**
     * Source position of the token a literal starts at.
     *
     * Value nodes carried no `loc`, so every scene diagnostic anchored to one
     * — an unknown keyword's argument, a mesh type string, a rejected mesh
     * parameter — reported "line 0 col 0".
     */
    function locOf(token) {
        const loc = { line: ownProp(token, 'line'), col: ownProp(token, 'col') }
        const pos = ownProp(token, 'position')
        if (pos && (pos.line !== loc.line || pos.column !== loc.col) && validPosition(pos)) {
            rememberSourceLocation(loc, pos)
        }
        return loc
    }

    function parseArg(comments) {
        // Let and control-expression arguments retain annotations without enabling scene-only signal arithmetic.
        const expr = parseAdditive(sceneExprDepth > 0 || letContext || controlExprDepth > 0 ? comments : undefined)
        const nextTok = sceneExprDepth > 0 ? afterComments(current) : null
        if (nextTok?.type === 'EQUAL') {
            const target = expr?.type === 'Member'
                ? joinNames(expr.path, '.')
                : (expr?.type === 'Ident' ? expr.name : 'expression')
            const detail = iterateExprDepth > 0
                ? `Cannot assign to '${target}'; iterate() binders are immutable at line ${nextTok.line} col ${nextTok.col}`
                : `Cannot assign to '${target}' inside scene() at line ${nextTok.line} col ${nextTok.col}`
            throw parserError('P001', detail, nextTok)
        }
        return expr
    }

    // Keep scene operator comments with the argument even when its arithmetic
    // folds to a literal. Leave trailing comments for the enclosing list.
    function parseAdditive(comments) {
        let node = parseMultiplicative(comments)
        while (true) {
            const next = comments ? afterComments(current) : peek()
            if (next.type !== 'PLUS' && next.type !== 'MINUS') break
            if (comments) collectComments(comments)
            const op = advance().type
            collectComments(comments)
            const right = parseMultiplicative(comments)
            if (isDeferred(node) || isDeferred(right)) {
                node = {type: 'Binary', op: op === 'PLUS' ? '+' : '-', left: node, right, loc: exprLoc(node)}
                continue
            }
            const l = toNumber(node)
            const r = toNumber(right)
            node = {type: 'Number', value: op === 'PLUS' ? l + r : l - r, loc: node.loc}
        }
        return node
    }

    function parseMultiplicative(comments) {
        let node = parseUnary(comments)
        while (true) {
            const next = comments ? afterComments(current) : peek()
            if (next.type !== 'STAR' && next.type !== 'SLASH' && next.type !== 'PERCENT') break
            if (comments) collectComments(comments)
            const op = advance().lexeme
            collectComments(comments)
            const right = parseUnary(comments)
            const zeroDivisor = op !== '*' && node.type === 'Number' && right.type === 'Number' && right.value === 0
            if (isDeferred(node) || isDeferred(right) || zeroDivisor) {
                node = {type: 'Binary', op, left: node, right, loc: exprLoc(node)}
                continue
            }
            const l = toNumber(node)
            const r = toNumber(right)
            node = {type: 'Number', value: op === '*' ? l * r : op === '%' ? l % r : l / r, loc: node.loc}
        }
        return node
    }

    function parseUnary(comments) {
        const token = peek()
        if (token.type === 'PLUS' || token.type === 'MINUS') {
            enter(advance())
            collectComments(comments)
            const val = parseUnary(comments)
            nesting--
            if (isDeferred(val)) {
                return {type: 'Unary', op: token.type === 'PLUS' ? '+' : '-', arg: val, loc: exprLoc(val)}
            }
            const number = toNumber(val)
            return {type: 'Number', value: token.type === 'PLUS' ? number : -number, loc: val.loc}
        }
        return parsePrimary(comments)
    }

    function memberIndex(index, comments) {
        return comments ? nextNonComment(index) : index
    }

    function consumeMember(comments) {
        if (comments) collectComments(comments)
        advance() // dot
        if (comments) collectComments(comments)
        advance() // segment
    }

    function parsePrimary(comments) {
        const token = peek()
        switch (expressionTokenType()) {
            case 'NUMBER':
                advance()
                return {type: 'Number', value: parseFloat(token.lexeme), loc: locOf(token)}
            case 'STRING':
                advance()
                return {type: 'String', value: token.lexeme, loc: locOf(token)}
            case 'HEX': {
                advance()
                const hex = token.lexeme.slice(1)
                let r, g, b, a = 1.0
                if (hex.length === 3) {
                    r = parseInt(hex[0] + hex[0], 16)
                    g = parseInt(hex[1] + hex[1], 16)
                    b = parseInt(hex[2] + hex[2], 16)
                } else if (hex.length === 6) {
                    r = parseInt(hex.slice(0, 2), 16)
                    g = parseInt(hex.slice(2, 4), 16)
                    b = parseInt(hex.slice(4, 6), 16)
                } else if (hex.length === 8) {
                    r = parseInt(hex.slice(0, 2), 16)
                    g = parseInt(hex.slice(2, 4), 16)
                    b = parseInt(hex.slice(4, 6), 16)
                    a = parseInt(hex.slice(6, 8), 16) / 255
                }
                const color = {type: 'Color', value: [r / 255, g / 255, b / 255, a], loc: locOf(token)}
                // A let can feed colorMix later. An explicit opaque alpha is
                // still an alpha channel, even though its value defaults to one.
                if (hex.length === 8 && (sceneExprDepth || letContext)) {
                    Object.defineProperty(color, 'hasAlpha', {
                        __proto__: null, value: true, enumerable: sceneExprDepth > 0, configurable: true, writable: true
                    })
                }
                return color
            }
            case 'LBRACKET': {
                // Array literal — comma-separated arg expressions, used as
                // an alternate input form for vec2/vec3/vec4 parameters.
                // Existing programs (vecN(...) calls, hex colors) are
                // unaffected: this branch only fires when the source
                // contains a literal `[`.
                const bracketPosition = token.position
                advance()
                const elements = []
                // Comments stay with the element that follows them (keepComments).
                let pending = collectComments()
                if (peek().type !== 'RBRACKET') {
                    appendOwnArrayItem(elements, parseArg(pending))
                    keepComments(elements[elements.length - 1], 'commentsBefore', pending)
                    pending = collectComments()
                    while (peek().type === 'COMMA') {
                        advance()
                        collectComments(pending)
                        if (peek().type === 'RBRACKET') break
                        appendOwnArrayItem(elements, parseArg(pending))
                        keepComments(elements[elements.length - 1], 'commentsBefore', pending)
                        pending = collectComments()
                    }
                }
                if (peek().type !== 'RBRACKET') {
                    const t = peek()
                    throw parserError('P001', `Expected ']' at line ${t.line} col ${t.col}`, t)
                }
                advance()
                const arrayNode = {type: 'ArrayLiteral', elements, loc: locOf(token)}
                keepComments(arrayNode, 'commentsAtEnd', pending)
                // Private source provenance for structured diagnostics; the public
                // AST shape (loc line/col and enumeration) is unchanged.
                if (bracketPosition) {
                    Object.defineProperty(arrayNode, 'position', {
                        __proto__: null,
                        value: {
                            line: bracketPosition.line, column: bracketPosition.column,
                            start: bracketPosition.start, end: bracketPosition.end
                        },
                        enumerable: false
                    })
                }
                return arrayNode
            }
            case 'FUNC':
                advance()
                return {type: 'Func', src: token.lexeme}
            case 'TRUE':
                advance()
                return {type: 'Boolean', value: true, loc: locOf(token)}
            case 'FALSE':
                advance()
                return {type: 'Boolean', value: false, loc: locOf(token)}
            case 'IDENT': {
                if (token.lexeme === 'Math') {
                    const dot = memberIndex(current + 1, comments)
                    const segment = memberIndex(dot + 1, comments)
                    if (tokens[dot]?.type === 'DOT' && tokens[segment]?.type === 'IDENT' && tokens[segment].lexeme === 'PI') {
                        advance()
                        consumeMember(comments)
                        return {type: 'Number', value: Math.PI, loc: locOf(token)}
                    }
                }
                if (SET_HAS.call(RANDOM_FUNCTIONS, token.lexeme) && afterComments(current + 1)?.type === 'LPAREN') {
                    const call = parseCall()
                    const node = {type: 'Random', fn: call.name, args: call.args, loc: call.loc}
                    const kwargs = callKeywords(call)
                    if (kwargs) defineOwnProp(node, 'kwargs', kwargs)
                    keepComments(node, 'commentsAtEnd', call.commentsAtEnd ?? [])
                    return node
                }
                if (afterComments(current + 1)?.type === 'LPAREN' || hasCallAfterDot(current)) {
                    const chain = parseChain('expression')
                    return chain.length === 1 ? chain[0] : {type: 'Chain', chain}
                }
                // handle dotted enum paths like foo.bar.baz. Enum segments may
                // include tokens that would otherwise be treated as keywords or
                // source/output references (e.g. `sparky.loop.tri`,
                // `disp.source.o1`). Allow a broader set of token types in
                // member chains and only terminate when the segment is followed
                // by a call expression.
                advance()
                const path = [token.lexeme]
                while (true) {
                    const dot = memberIndex(current, comments)
                    if (tokens[dot]?.type !== 'DOT' || isPartLetTailDot(dot)) break
                    const segment = memberIndex(dot + 1, comments)
                    const next = tokens[segment]
                    if (!next) break
                    if (afterComments(segment + 1)?.type === 'LPAREN') break
                    if (!SET_HAS.call(memberTokenTypes, next.type)) {
                        throw parserError('P001', `Expected identifier after '.' at line ${next.line} col ${next.col}`, next)
                    }
                    consumeMember(comments)
                    appendOwnArrayItem(path, next.lexeme)
                }
                const ident = path.length > 1 ? {type: 'Member', path} : {type: 'Ident', name: path[0]}
                if (sceneExprDepth && ident.name === 'time') ident.loc = locOf(token)
                // Private source position for structured diagnostics; the
                // public AST shape is unchanged.
                const first = token.position
                const last = tokens[current - 1].position
                if (validPosition(first) && validPosition(last) && (path.length === 1 || last.start >= first.end)) {
                    Object.defineProperty(ident, 'position', {
                        __proto__: null,
                        value: { line: first.line, column: first.column, start: first.start, end: last.end },
                        enumerable: false
                    })
                }
                return ident
            }
            case 'OUTPUT_REF':
                advance()
                return {type: 'OutputRef', name: token.lexeme}
            case 'SOURCE_REF':
                advance()
                return {type: 'SourceRef', name: token.lexeme}
            case 'VOL_REF':
                advance()
                return {type: 'VolRef', name: token.lexeme}
            case 'GEO_REF':
                advance()
                return {type: 'GeoRef', name: token.lexeme}
            case 'XYZ_REF':
                advance()
                return {type: 'XyzRef', name: token.lexeme}
            case 'VEL_REF':
                advance()
                return {type: 'VelRef', name: token.lexeme}
            case 'RGBA_REF':
                advance()
                return {type: 'RgbaRef', name: token.lexeme}
            case 'MESH_REF':
                advance()
                return {type: 'MeshRef', name: token.lexeme}
            case 'LPAREN': {
                advance()
                collectComments(comments)
                const expr = sceneExprDepth > 0 ? parseArg(comments) : parseAdditive(comments)
                collectComments(comments)
                expect('RPAREN', "Expect ')'")
                return expr
            }
            case 'LBRACE': {
                advance()
                const properties = {}
                // Comments stay with the property that follows them (keepComments).
                let pending = collectComments()
                if (peek().type !== 'RBRACE') {
                    const key = expect('IDENT', 'Expected property name').lexeme
                    collectComments(pending)
                    expect('COLON', "Expect ':'")
                    collectComments(pending)
                    const firstVal = defineOwnProp(properties, key, parseArg(pending))
                    keepComments(firstVal, 'commentsBefore', pending)
                    pending = collectComments()
                    while (peek().type === 'COMMA') {
                        advance()
                        collectComments(pending)
                        if (peek().type === 'RBRACE') break
                        const nextKey = expect('IDENT', 'Expected property name').lexeme
                        collectComments(pending)
                        expect('COLON', "Expect ':'")
                        collectComments(pending)
                        const nextVal = defineOwnProp(properties, nextKey, parseArg(pending))
                        keepComments(nextVal, 'commentsBefore', pending)
                        pending = collectComments()
                    }
                }
                expect('RBRACE', "Expect '}'")
                const objectNode = {type: 'Object', properties, loc: locOf(token)}
                keepComments(objectNode, 'commentsAtEnd', pending)
                return objectNode
            }
            default:
                throw parserError('P001', `Unexpected token ${token.type} at line ${token.line} col ${token.col}`, token)
        }
    }

    function toNumber(node) {
        if (node.type !== 'Number') {
            // Number coercion failures locate the offending AST node's private
            // source position when present, its parser-authored loc otherwise,
            // and are explicitly null when neither carries valid coordinates.
            const loc = diagnosticLocation(node.loc)
            throw parserError('P001', 'Expected number', {
                position: node.position,
                line: loc?.line,
                col: loc?.col
            })
        }
        return node.value
    }

    function parseKwarg(obj, before = []) {
        const key = expect('IDENT', 'Expected identifier').lexeme
        const comments = collectComments(copyItems(before))
        expect('COLON', "Expect ':'")
        collectComments(comments)
        if (!SET_HAS.call(exprStartTokens, expressionTokenType())) {
            const t = peek()
            throw parserError('P001', `Expected expression after '=' at line ${t.line} col ${t.col}`, t)
        }
        const at = peek()
        const val = defineOwnProp(obj, key, parseArg(comments))
        keepComments(val, 'commentsBefore', comments)
        // An element id's diagnostics point at its value, whatever its form.
        if (key === '_id' && val && typeof val === 'object' && !val.loc) {
            val.loc = locOf(at)
        }
    }

    return parseProgram()
}
