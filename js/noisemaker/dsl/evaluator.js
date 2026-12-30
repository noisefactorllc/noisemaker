import { defaultContext } from './builtins.js'

const MAX_ARRAY_REPEAT_LENGTH = 1_000_000
const MAX_EVAL_DEPTH = 512

function hasOwn(obj, key) {
  return obj != null && (typeof obj === 'object' || typeof obj === 'function') && Object.hasOwn(obj, key)
}

function defineOwnDataProperty(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

function formatEvalArg(value) {
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    return '[unformattable value]'
  }
}

function repeatArray(arr, count) {
  if (typeof count !== 'number' || !Number.isFinite(count) || !Number.isInteger(count) || count < 0) {
    throw new RangeError(`Array repeat count must be a non-negative finite integer, received ${formatEvalArg(count)}`)
  }
  if (count === 0 || arr.length === 0) return []
  if (count * arr.length > MAX_ARRAY_REPEAT_LENGTH) {
    throw new RangeError(`Array repeat result length ${count * arr.length} exceeds maximum ${MAX_ARRAY_REPEAT_LENGTH}`)
  }
  const out = []
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < arr.length; j++) {
      out.push(Object.hasOwn(arr, j) ? arr[j] : undefined)
    }
  }
  return out
}

function assertNumericOperand(value, context) {
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return Number(value)
  throw new TypeError(`${context} requires numeric operands, received ${formatEvalArg(value)}`)
}

function assertUnaryPlusOperand(value) {
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return Number(value)
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  throw new TypeError(`Unary + requires numeric operands, received ${formatEvalArg(value)}`)
}

function arraySub(left, right) {
  if (left.length !== right.length) {
    throw new RangeError(`Array subtraction requires matching lengths, received ${left.length} and ${right.length}`)
  }
  const out = new Array(left.length)
  for (let i = 0; i < left.length; i++) {
    const l = Object.hasOwn(left, i) ? left[i] : undefined
    const r = Object.hasOwn(right, i) ? right[i] : undefined
    out[i] = assertNumericOperand(l, 'Array subtraction') - assertNumericOperand(r, 'Array subtraction')
  }
  return out
}

function arrayMul(left, right) {
  if (left.length !== right.length) {
    throw new RangeError(`Array multiplication requires matching lengths, received ${left.length} and ${right.length}`)
  }
  const out = new Array(left.length)
  for (let i = 0; i < left.length; i++) {
    const l = Object.hasOwn(left, i) ? left[i] : undefined
    const r = Object.hasOwn(right, i) ? right[i] : undefined
    out[i] = assertNumericOperand(l, 'Array multiplication') * assertNumericOperand(r, 'Array multiplication')
  }
  return out
}

function appendOwnElements(out, values, transform) {
  const offset = out.length
  const length = values.length
  out.length += length
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(values, i)) continue
    const value = values[i]
    defineOwnDataProperty(out, offset + i, transform ? transform(value) : value)
  }
  return out
}

function applyBinary(L, R, op) {
  switch (op) {
    case '+':
      if (Array.isArray(L) && Array.isArray(R)) {
        const out = appendOwnElements([], L)
        return appendOwnElements(out, R)
      }
      if (Array.isArray(L) && (typeof R === 'number' || typeof R === 'boolean')) {
        const rNum = assertNumericOperand(R, 'Array addition')
        return appendOwnElements([], L, (n) => assertNumericOperand(n, 'Array addition') + rNum)
      }
      if ((typeof L === 'number' || typeof L === 'boolean') && Array.isArray(R)) {
        const lNum = assertNumericOperand(L, 'Array addition')
        return appendOwnElements([], R, (n) => lNum + assertNumericOperand(n, 'Array addition'))
      }
      return L + R
    case '-':
      if (Array.isArray(L) && Array.isArray(R)) return arraySub(L, R)
      if (Array.isArray(L) && (typeof R === 'number' || typeof R === 'boolean')) {
        const rNum = assertNumericOperand(R, 'Array subtraction')
        return appendOwnElements([], L, (n) => assertNumericOperand(n, 'Array subtraction') - rNum)
      }
      if ((typeof L === 'number' || typeof L === 'boolean') && Array.isArray(R)) {
        const lNum = assertNumericOperand(L, 'Array subtraction')
        return appendOwnElements([], R, (n) => lNum - assertNumericOperand(n, 'Array subtraction'))
      }
      return assertNumericOperand(L, 'Subtraction') - assertNumericOperand(R, 'Subtraction')
    case '*':
      if (Array.isArray(L) && Array.isArray(R)) return arrayMul(L, R)
      if (Array.isArray(L)) {
        return repeatArray(L, R)
      }
      if (Array.isArray(R)) {
        return repeatArray(R, L)
      }
      return assertNumericOperand(L, 'Multiplication') * assertNumericOperand(R, 'Multiplication')
    case '/':
      if (Array.isArray(L) && Array.isArray(R)) {
        throw new TypeError('Array division is not supported')
      }
      if (Array.isArray(L) && (typeof R === 'number' || typeof R === 'boolean')) {
        const rNum = assertNumericOperand(R, 'Array division')
        return appendOwnElements([], L, (n) => assertNumericOperand(n, 'Array division') / rNum)
      }
      if ((typeof L === 'number' || typeof L === 'boolean') && Array.isArray(R)) {
        const lNum = assertNumericOperand(L, 'Array division')
        return appendOwnElements([], R, (n) => lNum / assertNumericOperand(n, 'Array division'))
      }
      return assertNumericOperand(L, 'Division') / assertNumericOperand(R, 'Division')
    case '<':
      return L < R
    case '>':
      return L > R
    default:
      throw new Error(`Unknown operator ${formatEvalArg(op)}`)
  }
}

function readSurfaceProperty(surface, prop) {
  if (surface == null) return undefined
  if (Object.hasOwn(surface, prop)) return surface[prop]
  const val = surface[prop]
  if (prop === '__proto__') {
    return val === Object.getPrototypeOf(surface) ? undefined : val
  }
  return Object.hasOwn(Object.prototype, prop) && val === Object.prototype[prop]
    ? undefined
    : val
}

function evalNode(node, ctx, depth = 0, knownType) {
  if (depth > MAX_EVAL_DEPTH) {
    throw new RangeError(`Maximum DSL evaluation depth (${MAX_EVAL_DEPTH}) exceeded`)
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new TypeError('AST node must be an object')
  }
  const nodeType = knownType ?? (Object.hasOwn(node, 'type') ? node.type : undefined)
  switch (nodeType) {
    case 'NumberLiteral':
      return node.value
    case 'StringLiteral':
      return node.value
    case 'BooleanLiteral':
      return node.value
    case 'NullLiteral':
      return null
    case 'Identifier': {
      const name = node.name
      for (const key of ['operations', 'surfaces', 'enums']) {
        const table = ctx[key]
        if (hasOwn(table, name)) return table[name]
      }
      return name
    }
    case 'MemberExpr': {
      if (
        !node.object ||
        typeof node.object !== 'object' ||
        !node.property ||
        typeof node.property !== 'object' ||
        typeof node.property.name !== 'string'
      ) {
        throw new TypeError('Invalid MemberExpr node')
      }
      const prop = node.property.name
      if (node.object.type === 'Identifier') {
        const objName = node.object.name
        if (hasOwn(ctx.enumMethods, objName)) {
          const methods = ctx.enumMethods[objName]
          if (hasOwn(methods, prop) && methods[prop]) {
            return methods[prop]
          }
        }
        if (hasOwn(ctx.surfaces, objName)) {
          return readSurfaceProperty(ctx.surfaces[objName], prop)
        }
      }
      const objVal = evalNode(node.object, ctx, depth + 1)
      if (objVal !== null && (typeof objVal === 'object' || typeof objVal === 'function')) {
        return Object.hasOwn(objVal, prop) ? objVal[prop] : undefined
      }
      return undefined
    }
    case 'ArrayExpr': {
      const elements = hasOwn(node, 'elements') ? node.elements : undefined
      if (!Array.isArray(elements)) {
        throw new TypeError('Invalid ArrayExpr node')
      }
      const length = elements.length
      const arr = new Array(length)
      const enumNames = new Array(length)
      let literalElements = true
      for (let i = 0; i < length; i++) {
        const el = Object.hasOwn(elements, i) ? elements[i] : undefined
        arr[i] = evalNode(el, ctx, depth + 1)
        if (el.type === 'MemberExpr' && el.object.type === 'Identifier') {
          const name = el.object.name
          enumNames[i] = hasOwn(ctx.enums, name) && ctx.enums[name] && typeof ctx.enums[name] === 'object' ? name : null
        } else {
          enumNames[i] = null
        }
        if (!['NumberLiteral', 'StringLiteral', 'BooleanLiteral', 'NullLiteral'].includes(el.type)) {
          literalElements = false
        }
      }
      const enumName = enumNames[0]
      if (
        enumName &&
        enumNames.every((name) => name === enumName) &&
        !Object.prototype.hasOwnProperty.call(arr, '__enum')
      ) {
        Object.defineProperty(arr, '__enum', { value: enumName })
      }
      if (literalElements && !Object.prototype.hasOwnProperty.call(arr, '__literal')) {
        Object.defineProperty(arr, '__literal', { value: true })
      }
      return arr
    }
    case 'ObjectExpr': {
      const properties = hasOwn(node, 'properties') ? node.properties : undefined
      if (!Array.isArray(properties)) {
        throw new TypeError('Invalid ObjectExpr node')
      }
      const out = {}
      const length = properties.length
      for (let i = 0; i < length; i++) {
        const prop = Object.hasOwn(properties, i) ? properties[i] : undefined
        const key = prop && typeof prop === 'object' && !Array.isArray(prop) && hasOwn(prop, 'key') ? prop.key : undefined
        if (typeof key !== 'string' || !hasOwn(prop, 'value')) {
          throw new TypeError('Invalid ObjectExpr property')
        }
        defineOwnDataProperty(out, key, evalNode(prop.value, ctx, depth + 1))
      }
      return out
    }
    case 'UnaryExpr': {
      const v = evalNode(node.argument, ctx, depth + 1)
      const operator = hasOwn(node, 'operator') ? node.operator : undefined
      if (operator !== '+' && operator !== '-') {
        throw new Error(`Unknown operator ${formatEvalArg(operator)}`)
      }
      const applyUnary = (val) => {
        if (operator === '+') {
          return Array.isArray(val) ? val : +assertUnaryPlusOperand(val)
        }
        return Array.isArray(val)
          ? appendOwnElements([], val, (n) => -assertNumericOperand(n, 'Unary -'))
          : -assertNumericOperand(val, 'Unary -')
      }
      if (hasFunction(v)) {
        return (settings) => applyUnary(resolveValue(v, settings))
      }
      return applyUnary(v)
    }
    case 'BinaryExpr': {
      const l = evalNode(node.left, ctx, depth + 1)
      const r = evalNode(node.right, ctx, depth + 1)
      const op = node.operator
      if (hasFunction(l) || hasFunction(r)) {
        return (settings) => applyBinary(resolveValue(l, settings), resolveValue(r, settings), op)
      }
      return applyBinary(l, r, op)
    }
    case 'TernaryExpr': {
      const test = evalNode(node.test, ctx, depth + 1)
      if (!hasFunction(test)) {
        return test ? evalNode(node.consequent, ctx, depth + 1) : evalNode(node.alternate, ctx, depth + 1)
      }
      return (settings) => {
        const taken = resolveValue(test, settings)
          ? evalNode(node.consequent, ctx, depth + 1)
          : evalNode(node.alternate, ctx, depth + 1)
        return resolveValue(taken, settings)
      }
    }
    case 'CallExpr':
      return evalCall(node, ctx, depth + 1)
    default:
      throw new Error(`Unsupported node type: ${formatEvalArg(nodeType)}`)
  }
}

function evalArgs(arglist, ctx, depth = 0) {
  if (!arglist || typeof arglist !== 'object' || Array.isArray(arglist)) {
    throw new TypeError('Invalid CallExpr args')
  }
  const named = hasOwn(arglist, 'named') ? arglist.named : undefined
  if (named) {
    if (typeof named !== 'object' || Array.isArray(named)) {
      throw new TypeError('Invalid CallExpr named args')
    }
    const params = {}
    const names = []
    for (const [k, v] of Object.entries(named)) {
      defineOwnDataProperty(params, k, evalNode(v, ctx, depth + 1))
      names.push(k)
    }
    return { args: [params], params, paramNames: names }
  }
  const positional = hasOwn(arglist, 'positional') ? arglist.positional : undefined
  if (!Array.isArray(positional)) {
    throw new TypeError('Invalid CallExpr positional args')
  }
  const arr = new Array(positional.length)
  for (let i = 0; i < arr.length; i++) {
    const a = Object.hasOwn(positional, i) ? positional[i] : undefined
    arr[i] = evalNode(a, ctx, depth + 1)
  }
  return { args: arr, params: null, paramNames: null }
}

function hasFunction(v, seen = new WeakSet(), depth = 0) {
  if (depth > MAX_EVAL_DEPTH) {
    throw new RangeError(`Maximum DSL evaluation depth (${MAX_EVAL_DEPTH}) exceeded`)
  }
  if (typeof v === 'function') return true
  if (!v || typeof v !== 'object') return false
  if (seen.has(v)) return false
  seen.add(v)
  try {
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        if (Object.hasOwn(v, i) && hasFunction(v[i], seen, depth + 1)) return true
      }
      return false
    }
    for (const val of Object.values(v)) {
      if (hasFunction(val, seen, depth + 1)) return true
    }
    return false
  } finally {
    seen.delete(v)
  }
}

function resolveValue(v, settings, seen = new WeakMap(), depth = 0) {
  if (depth > MAX_EVAL_DEPTH) {
    throw new RangeError(`Maximum DSL evaluation depth (${MAX_EVAL_DEPTH}) exceeded`)
  }
  if (typeof v === 'function') return v(settings)
  if (!v || typeof v !== 'object') return v
  if (seen.has(v)) return seen.get(v)
  if (Array.isArray(v)) {
    const out = []
    seen.set(v, out)
    try {
      for (let i = 0; i < v.length; i++) {
        const item = Object.hasOwn(v, i) ? v[i] : undefined
        out.push(resolveValue(item, settings, seen, depth + 1))
      }
    } finally {
      seen.delete(v)
    }
    if (v.__enum && !Object.prototype.hasOwnProperty.call(out, '__enum')) {
      Object.defineProperty(out, '__enum', { value: v.__enum })
    }
    if (v.__literal && !Object.prototype.hasOwnProperty.call(out, '__literal')) {
      Object.defineProperty(out, '__literal', { value: v.__literal })
    }
    return out
  }
  const out = {}
  seen.set(v, out)
  try {
    for (const [k, val] of Object.entries(v)) {
      defineOwnDataProperty(out, k, resolveValue(val, settings, seen, depth + 1))
    }
  } finally {
    seen.delete(v)
  }
  return out
}

function evalCall(node, ctx, depth = 0) {
  if (depth > MAX_EVAL_DEPTH) {
    throw new RangeError(`Maximum DSL evaluation depth (${MAX_EVAL_DEPTH}) exceeded`)
  }
  const callee = hasOwn(node, 'callee') ? node.callee : undefined
  if (!callee || typeof callee !== 'object' || Array.isArray(callee)) {
    throw new TypeError('Invalid CallExpr callee')
  }
  const inputNode = hasOwn(node, 'input') ? node.input : undefined
  const input = inputNode ? evalNode(inputNode, ctx, depth + 1) : undefined
  const arglist = hasOwn(node, 'args') ? node.args : undefined
  const { args, params, paramNames } = evalArgs(arglist, ctx, depth + 1)
  const calleeType = hasOwn(callee, 'type') ? callee.type : undefined
  if (typeof calleeType !== 'string') throw new TypeError('Invalid CallExpr callee')
  if (calleeType === 'Identifier') {
    const name = callee.name
    const operations = ctx.operations
    const fn = hasOwn(operations, name) ? operations[name] : undefined
    if (typeof fn === 'function') {
      if (fn.__thunk || hasFunction(args) || hasFunction(input)) {
        return (settings) => fn(...resolveValue(args, settings))
      }
      return fn(...args)
    }
    const out = { op: name, args, input }
    out.__effectName = name
    if (paramNames) {
      out.__paramNames = paramNames
      out.__params = params
    }
    return out
  }
  const fn = evalNode(callee, ctx, depth + 1, calleeType)
  if (typeof fn === 'function') {
    if (fn.__thunk || hasFunction(args) || hasFunction(input)) {
      return (settings) => fn(...resolveValue(args, settings))
    }
    return fn(...args)
  }
  throw new Error('Unsupported callee')
}

export function evaluate(ast, ctx = defaultContext) {
  const body = ast && typeof ast === 'object' && !Array.isArray(ast) && hasOwn(ast, 'body') ? ast.body : undefined
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('evaluate(ast[, ctx]) requires an AST object with a body node')
  }
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) {
    throw new TypeError('evaluate(ast[, ctx]) requires a context object')
  }
  return evalNode(body, ctx)
}
