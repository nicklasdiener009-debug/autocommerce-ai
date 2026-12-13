/**
 * B153-01: static guard against unawaited async auth checks. An async helper
 * such as requireUser returns a Promise, which is always truthy: `const actor =
 * requireUser(req, res); if (!actor) return` lets a refused caller through.
 * The repo has no typed ESLint (no type information), so this check works on
 * the syntax tree: it collects every async function (declared `async`, or
 * typed to return a Promise) whose name looks like an auth or scope check, in
 * the given files, and flags each call to one that is not awaited, returned
 * or chained with .then/.catch/.finally.
 */
import * as path from "path"
import * as ts from "typescript"

export const AUTH_NAME =
  /^(require|assert|ensure|guard|authori[sz]e|verify|reject|can|is|has)[A-Z]|guard|scope|auth|access|admin|user|actor|permission|role/i

export type Hit = { file: string; line: number; name: string; text: string }

type Files = Map<string, string>

function isAsyncLike(
  node:
    | ts.FunctionDeclaration
    | ts.ArrowFunction
    | ts.FunctionExpression
    | ts.MethodDeclaration
): boolean {
  if (node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
    return true
  }
  const t = node.type
  return (
    !!t &&
    ts.isTypeReferenceNode(t) &&
    /^(Promise|PromiseLike)$/.test(t.typeName.getText())
  )
}

/** Async auth-like functions declared at the top level of one file. */
function asyncAuthDecls(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>()
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && isAsyncLike(st)) {
      out.add(st.name.text)
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer
        if (
          ts.isIdentifier(d.name) &&
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
          isAsyncLike(init)
        ) {
          out.add(d.name.text)
        }
      }
    }
  }
  return new Set([...out].filter((n) => AUTH_NAME.test(n)))
}

function resolveImport(
  from: string,
  spec: string,
  files: Files
): string | undefined {
  if (!spec.startsWith(".")) return undefined
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(from), spec)
  )
  for (const c of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base]) {
    if (files.has(c)) return c
  }
  return undefined
}

/** True if the call's value is awaited, returned or chained. */
function handled(call: ts.CallExpression): boolean {
  let n: ts.Node = call
  while (
    ts.isParenthesizedExpression(n.parent) ||
    ts.isAsExpression(n.parent) ||
    ts.isNonNullExpression(n.parent)
  ) {
    n = n.parent
  }
  const p = n.parent
  if (ts.isAwaitExpression(p) || ts.isReturnStatement(p)) return true
  if (ts.isArrowFunction(p) && p.body === n) return true
  if (
    ts.isPropertyAccessExpression(p) &&
    p.expression === n &&
    /^(then|catch|finally)$/.test(p.name.text)
  ) {
    return true
  }
  // Promise.all([...]) / Promise.race([...]) that is itself awaited.
  if (ts.isArrayLiteralExpression(p)) {
    const call2 = p.parent
    return (
      !!call2 &&
      ts.isCallExpression(call2) &&
      /^Promise\.(all|allSettled|race|any)$/.test(call2.expression.getText()) &&
      handled(call2)
    )
  }
  return false
}

/**
 * files: posix path -> source. Returns every unhandled call to an async
 * auth-like function defined in `files` (same file or relative import).
 */
export function findUnawaitedAuthCalls(files: Files): Hit[] {
  const parsed = new Map<string, ts.SourceFile>()
  for (const [f, src] of files) {
    parsed.set(
      f,
      ts.createSourceFile(
        f,
        src,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS
      )
    )
  }
  const decls = new Map<string, Set<string>>()
  for (const [f, sf] of parsed) decls.set(f, asyncAuthDecls(sf))

  const hits: Hit[] = []
  for (const [f, sf] of parsed) {
    // Local names bound to an async auth helper in this file.
    const asyncNames = new Map<string, string>()
    for (const n of decls.get(f)!) asyncNames.set(n, n)
    for (const st of sf.statements) {
      if (
        !ts.isImportDeclaration(st) ||
        !ts.isStringLiteral(st.moduleSpecifier)
      ) {
        continue
      }
      const target = resolveImport(f, st.moduleSpecifier.text, files)
      const named = st.importClause?.namedBindings
      if (!target || !named || !ts.isNamedImports(named)) continue
      for (const el of named.elements) {
        const imported = (el.propertyName ?? el.name).text
        if (decls.get(target)?.has(imported)) {
          asyncNames.set(el.name.text, imported)
        }
      }
    }
    if (!asyncNames.size) continue
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        asyncNames.has(node.expression.text) &&
        !handled(node)
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart())
        hits.push({
          file: f,
          line: line + 1,
          name: asyncNames.get(node.expression.text)!,
          text: node.getText().slice(0, 80),
        })
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return hits
}
