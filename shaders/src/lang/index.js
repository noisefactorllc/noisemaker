import {lex} from './lexer.js'
import {parse} from './parser.js'
import {validate} from './validator.js'
import {unparse, applyParameterUpdates, formatValue, unparseCall} from './unparser.js'
import {replaceEffect, listSteps, getCompatibleReplacements, predictReplacement} from './transform.js'
import {formatDslError, isDslSyntaxError} from './error-formatter.js'

/**
 * Compiles source string into a validated AST (Planned Chain)
 * @param {string} src
 * @param {object} [options] - The parser's options, and `migrationEntries`, the
 *   migration entries whose first names key the draws (MIGRATION_ENTRIES)
 * @returns {object} {plans, diagnostics, render}
 */
export function compile(src, options = {}) {
    if (typeof src !== 'string') {
        throw new TypeError('compile: source must be a string')
    }
    const tokens = lex(src)
    const ast = parse(tokens, options)
    return validate(ast, options)
}

export { migrate, writeMigrationDirective, MIGRATION_ENTRIES, MIGRATION_REVISION, drawKeyEffectName, drawKeyParamName } from './migration.js'
export { lex, parse, validate, unparse, applyParameterUpdates, formatValue, unparseCall, replaceEffect, listSteps, getCompatibleReplacements, predictReplacement, formatDslError, isDslSyntaxError }
