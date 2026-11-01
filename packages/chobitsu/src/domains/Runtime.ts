import connector from '../lib/connector'
import each from 'licia/each'
import map from 'licia/map'
import now from 'licia/now'
import isStr from 'licia/isStr'
import uncaught from 'licia/uncaught'
import stackTrace from 'licia/stackTrace'
import trim from 'licia/trim'
import * as objManager from '../lib/objManager'
import { evalJs, evalJsAsync, setGlobal } from '../lib/evaluate'
import Protocol from 'devtools-protocol'
import { getTimestamp, createErr } from '../lib/util'
import { mainContext } from '../wdmcp/executionContext'
import { createEventBuffer, droppedNotice } from '../wdmcp/eventBuffer'
import Runtime = Protocol.Runtime

export async function callFunctionOn(
  params: Runtime.CallFunctionOnRequest
): Promise<Runtime.CallFunctionOnResponse> {
  const { functionDeclaration, objectId, returnByValue } = params
  let args = params.arguments || []

  args = map(args, (arg: any) => {
    const { objectId, unserializableValue, value } = arg
    if (objectId) {
      const obj = objManager.getObj(objectId)
      if (obj) return obj
    }
    if (unserializableValue !== undefined) {
      return parseUnserializable(unserializableValue)
    }

    return value
  })

  let ctx = null
  if (objectId) {
    ctx = objManager.getObj(objectId)
    if (!ctx) {
      throw createErr(-32000, 'Could not find object with given id')
    }
  }

  try {
    const result = await callFn(functionDeclaration, args, ctx)
    return {
      result: returnByValue ? wrapByValue(result) : objManager.wrap(result),
    }
  } catch (e) {
    const ret: any = {
      result: objManager.wrap(e),
      exceptionDetails: {
        exception: objManager.wrap(e),
        text: 'Uncaught',
      },
    }
    return ret
  }
}

let isEnable = false

export function enable() {
  isEnable = true
  const { items, dropped } = buffered.drain()
  if (dropped) {
    connector.trigger(
      'Runtime.consoleAPICalled',
      droppedNotice(dropped, mainContext.id)
    )
  }
  each(items, ({ method, params }) => connector.trigger(method, params))

  trigger('Runtime.executionContextCreated', {
    context: mainContext,
  })
}

export function getProperties(
  params: Runtime.GetPropertiesRequest
): Runtime.GetPropertiesResponse {
  return objManager.getProperties(params)
}

let isAsyncSupported = true

try {
  (0, eval)('async () => {}')
} catch (e) {
  isAsyncSupported = false
}

export async function evaluate(
  params: Runtime.EvaluateRequest
): Promise<Runtime.EvaluateResponse> {
  const ret: any = {}

  let result: any
  try {
    if (params.throwOnSideEffect && hasSideEffect(params.expression)) {
      throw EvalError('Possible side-effect in debug-evaluate')
    }

    if (isAsyncSupported && (params.replMode || params.awaitPromise)) {
      result = await evalJsAsync(params.expression)
    } else {
      result = evalJs(params.expression)
    }
    setGlobal('$_', result)
    ret.result = objManager.wrap(result, {
      generatePreview: true,
    })
  } catch (e) {
    ret.exceptionDetails = {
      exception: objManager.wrap(e),
      text: 'Uncaught',
    }
    ret.result = objManager.wrap(e, {
      generatePreview: true,
    })
  }

  return ret
}

export function releaseObject(params: Runtime.ReleaseObjectRequest) {
  objManager.releaseObj(params.objectId)
}

export function globalLexicalScopeNames() {
  return {
    names: [],
  }
}

declare const console: any

function monitorConsole() {
  const methods: any = {
    log: 'log',
    warn: 'warning',
    error: 'error',
    info: 'info',
    dir: 'dir',
    table: 'table',
    group: 'startGroup',
    groupCollapsed: 'startGroupCollapsed',
    groupEnd: 'endGroup',
    debug: 'debug',
    clear: 'clear',
  }

  each(methods, (type, name) => {
    if (!console[name]) {
      return
    }
    let lastTimestamp = 0
    const origin = console[name].bind(console)
    console[name] = (...args: any[]) => {
      origin(...args)

      args = map(args, arg =>
        objManager.wrap(arg, {
          generatePreview: true,
        })
      )

      let timestamp = getTimestamp()
      if (timestamp <= lastTimestamp) {
        timestamp = lastTimestamp + 0.001
      }
      lastTimestamp = timestamp

      trigger('Runtime.consoleAPICalled', {
        type,
        args,
        stackTrace: {
          callFrames:
            type === 'error' || type === 'warning' ? getCallFrames() : [],
        },
        executionContextId: mainContext.id,
        timestamp,
      })
    }
  })
}

// Indirect eval, so the function source runs in global scope.
const globalEval = eval

async function callFn(
  functionDeclaration: string,
  args: any[],
  ctx: any = null
) {
  // Evaluate the function source as an expression.
  // This correctly handles arrow functions, destructured and
  // rest params (e.g. `({ a, b }, ...args) => {}`) and the trailing
  // `//# sourceURL=` comment puppeteer appends.
  const fn = globalEval(`(${functionDeclaration}\n)`)
  return await fn.apply(ctx, args)
}

// Reconstruct a CallArgument's unserializableValue (NaN / ±Infinity / -0).
function parseUnserializable(value: string) {
  switch (value) {
    case 'NaN':
      return NaN
    case 'Infinity':
      return Infinity
    case '-Infinity':
      return -Infinity
    case '-0':
      return -0
  }
  if (/^-?\d+n$/.test(value) && typeof BigInt !== 'undefined') {
    return BigInt(value.slice(0, -1))
  }

  return undefined
}

// Build a by-value RemoteObject for `returnByValue: true`. The result must not
// carry an objectId (puppeteer asserts on that), so primitives are inlined and
// objects are handed back as a plain JSON value the connector can serialize.
function wrapByValue(value: any): any {
  const type = typeof value

  if (type === 'bigint') {
    return { type, unserializableValue: `${value}n` }
  }
  if (type === 'number') {
    if (isNaN(value)) return { type, unserializableValue: 'NaN' }
    if (value === Infinity) return { type, unserializableValue: 'Infinity' }
    if (value === -Infinity) return { type, unserializableValue: '-Infinity' }
    if (value === 0 && 1 / value === -Infinity) {
      return { type, unserializableValue: '-0' }
    }
    return { type, value }
  }
  if (value === null) {
    return { type: 'object', subtype: 'null', value: null }
  }
  if (type === 'string' || type === 'boolean') {
    return { type, value }
  }
  if (type === 'undefined' || type === 'function' || type === 'symbol') {
    return { type }
  }

  return { type: 'object', value: JSON.parse(JSON.stringify(value)) }
}

uncaught.addListener(err => {
  trigger('Runtime.exceptionThrown', {
    exceptionDetails: {
      exception: objManager.wrap(err),
      stackTrace: { callFrames: getCallFrames(err) },
      text: 'Uncaught',
    },
    timestamp: now,
  })
})

function hasSideEffect(code: string) {
  return !/^[a-zA-Z0-9]*$/.test(code)
}

function getCallFrames(error?: Error) {
  let callFrames: any[] = []
  const callSites: any = error ? error.stack : stackTrace()
  if (isStr(callSites)) {
    callFrames = callSites.split('\n')
    if (!error) {
      callFrames.shift()
    }
    callFrames.shift()
    callFrames = map(callFrames, val => ({ functionName: trim(val) }))
  } else if (callSites) {
    callSites.shift()
    callFrames = map(callSites, (callSite: any) => {
      return {
        functionName: callSite.getFunctionName(),
        lineNumber: callSite.getLineNumber(),
        columnNumber: callSite.getColumnNumber(),
        url: callSite.getFileName(),
      }
    })
  }
  return callFrames
}

const buffered = createEventBuffer()

// Back to buffering once the agent is gone, and let go of the objects it was
// handed (console arguments, eval results).
export function disable() {
  isEnable = false
  objManager.clear()
}

function trigger(method: string, params: any) {
  if (isEnable) {
    connector.trigger(method, params)
  } else {
    buffered.push(method, params)
  }
}

uncaught.start()
monitorConsole()
