/**
 * B153-01: static guard against unawaited async auth checks. An async helper
 * such as requireUser returns a Promise, which is always truthy: `const actor =
 * requireUser(req, res); if (!actor) return` lets a refused caller through.
 * The repo has no typed ESLint (no type information), so this check works on
 * the syntax tree. It finds every async auth-like function (declared `async`,
 * typed to return a Promise, or a wrapper that returns such a call), follows
 * it through relative imports, re-exports (`export { a as b } from`,
 * `export * from`, `import { a }; export { a }`) and namespace imports to a
 * fixpoint (IR-W2-169 M1), and flags each call that is not awaited, returned
 * or chained with .then/.catch/.finally.
 *
 * Limits (documented, IR-W2-169 L2-L4): only files passed in (src/api and
 * src/lib), only relative imports, and only names matching AUTH_NAME.
 */
import * as path from "path"
import * as ts from "typescript"

export const AUTH_NAME =
  /^(require|assert|ensure|guard|authori[sz]e|verify|reject|check|can|is|has)[A-Z]|guard|scope|auth|access|admin|user|actor|permission|role|owner|tenant|store/i

export type Hit = { file: string; line: number; name: string; text: string }

type Files = Map<string, string>
type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression

function declaredAsync(node: Fn): boolean {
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

/** Identifier names of calls the function returns (wrapper detection). */
function returnedCalls(node: Fn): string[] {
  const out: string[] = []
  const take = (e: ts.Expression | undefined) => {
    while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e))) {
      e = e.expression
    }
    if (e && ts.isCallExpression(e) && ts.isIdentifier(e.expression)) {
      out.push(e.expression.text)
    }
  }
  if (node.body && !ts.isBlock(node.body)) {
    take(node.body)
  } else if (node.body) {
    const visit = (n: ts.Node) => {
      if (ts.isReturnStatement(n)) take(n.expression)
      // nested functions return their own values
      if (!ts.isFunctionLike(n)) ts.forEachChild(n, visit)
    }
    ts.forEachChild(node.body, visit)
  }
  return out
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

type FileInfo = {
  sf: ts.SourceFile
  /** Top-level functions by local name. */
  fns: Map<string, Fn>
  /** Local name -> [target file, exported name] for named imports. */
  imports: Map<string, [string, string]>
  /** Namespace import local name -> target file. */
  namespaces: Map<string, string>
  /** Exported name -> local name (declarations, `export { a as b }`). */
  localExports: Map<string, string>
  /** Exported name -> [target file, name] (`export { a as b } from`). */
  reExports: Map<string, [string, string]>
  /** Targets of `export * from`. */
  starExports: string[]
}

function analyse(f: string, sf: ts.SourceFile, files: Files): FileInfo {
  const info: FileInfo = {
    sf,
    fns: new Map(),
    imports: new Map(),
    namespaces: new Map(),
    localExports: new Map(),
    reExports: new Map(),
    starExports: [],
  }
  const exported = (st: ts.Statement) =>
    !!ts.canHaveModifiers(st) &&
    !!ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) {
      info.fns.set(st.name.text, st)
      if (exported(st)) info.localExports.set(st.name.text, st.name.text)
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer
        if (
          ts.isIdentifier(d.name) &&
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        ) {
          info.fns.set(d.name.text, init)
          if (exported(st)) info.localExports.set(d.name.text, d.name.text)
        }
      }
    } else if (
      ts.isImportDeclaration(st) &&
      ts.isStringLiteral(st.moduleSpecifier)
    ) {
      const target = resolveImport(f, st.moduleSpecifier.text, files)
      const nb = st.importClause?.namedBindings
      if (!target || !nb) continue
      if (ts.isNamespaceImport(nb)) {
        info.namespaces.set(nb.name.text, target)
      } else {
        for (const el of nb.elements) {
          info.imports.set(el.name.text, [
            target,
            (el.propertyName ?? el.name).text,
          ])
        }
      }
    } else if (ts.isExportDeclaration(st)) {
      const spec =
        st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
          ? st.moduleSpecifier.text
          : undefined
      const target = spec ? resolveImport(f, spec, files) : undefined
      if (spec && !target) continue
      const ec = st.exportClause
      if (!ec) {
        if (target) info.starExports.push(target)
      } else if (ts.isNamedExports(ec)) {
        for (const el of ec.elements) {
          const from = (el.propertyName ?? el.name).text
          if (target) info.reExports.set(el.name.text, [target, from])
          else info.localExports.set(el.name.text, from)
        }
      }
    }
  }
  return info
}

/**
 * files: posix path -> source. Returns every unhandled call to an async
 * auth-like function defined in `files` (same file, import, re-export).
 */
export function findUnawaitedAuthCalls(files: Files): Hit[] {
  const infos = new Map<string, FileInfo>()
  for (const [f, src] of files) {
    const sf = ts.createSourceFile(
      f,
      src,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    )
    infos.set(f, analyse(f, sf, files))
  }

  // Fixpoint: per file, the local names and the exported names that are
  // async auth functions.
  const asyncLocal = new Map<string, Set<string>>()
  const asyncExport = new Map<string, Set<string>>()
  for (const f of infos.keys()) {
    asyncLocal.set(f, new Set())
    asyncExport.set(f, new Set())
  }
  const isAsyncName = (f: string, local: string): boolean => {
    if (asyncLocal.get(f)!.has(local)) return true
    const imp = infos.get(f)!.imports.get(local)
    return !!imp && !!asyncExport.get(imp[0])?.has(imp[1])
  }
  let changed = true
  while (changed) {
    changed = false
    const add = (set: Set<string>, n: string) => {
      if (!set.has(n)) {
        set.add(n)
        changed = true
      }
    }
    for (const [f, info] of infos) {
      const local = asyncLocal.get(f)!
      for (const [name, fn] of info.fns) {
        if (!AUTH_NAME.test(name) || local.has(name)) continue
        if (
          declaredAsync(fn) ||
          returnedCalls(fn).some((c) => c !== name && isAsyncName(f, c))
        ) {
          add(local, name)
        }
      }
      const exp = asyncExport.get(f)!
      for (const [out, inner] of info.localExports) {
        if (isAsyncName(f, inner)) add(exp, out)
      }
      for (const [out, [t, n]] of info.reExports) {
        if (asyncExport.get(t)?.has(n)) add(exp, out)
      }
      for (const t of info.starExports) {
        for (const n of asyncExport.get(t) ?? []) add(exp, n)
      }
    }
  }

  const hits: Hit[] = []
  for (const [f, info] of infos) {
    const sf = info.sf
    const calledName = (e: ts.Expression): string | undefined => {
      if (ts.isIdentifier(e)) {
        if (!isAsyncName(f, e.text)) return undefined
        return info.imports.get(e.text)?.[1] ?? e.text
      }
      if (
        ts.isPropertyAccessExpression(e) &&
        ts.isIdentifier(e.expression) &&
        info.namespaces.has(e.expression.text)
      ) {
        const t = info.namespaces.get(e.expression.text)!
        return asyncExport.get(t)?.has(e.name.text) ? e.name.text : undefined
      }
      return undefined
    }
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && !handled(node)) {
        const name = calledName(node.expression)
        if (name) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart())
          hits.push({
            file: f,
            line: line + 1,
            name,
            text: node.getText().slice(0, 80),
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return hits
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
  // Promise.all([...]) / Promise.race([...]) that is itself awaited, directly
  // or through `const xs = [...]; await Promise.all(xs)` in the same scope.
  if (ts.isArrayLiteralExpression(p)) {
    const holder = p.parent
    if (holder && isHandledCombinator(holder)) return true
    if (
      holder &&
      ts.isVariableDeclaration(holder) &&
      ts.isIdentifier(holder.name)
    ) {
      const name = holder.name.text
      let scope: ts.Node = holder
      while (scope.parent && !ts.isBlock(scope) && !ts.isSourceFile(scope)) {
        scope = scope.parent
      }
      let found = false
      const visit = (n: ts.Node) => {
        if (
          ts.isIdentifier(n) &&
          n.text === name &&
          n.parent &&
          isHandledCombinator(n.parent)
        ) {
          found = true
        }
        if (!found) ts.forEachChild(n, visit)
      }
      visit(scope)
      return found
    }
  }
  return false
}

function isHandledCombinator(n: ts.Node): boolean {
  return (
    ts.isCallExpression(n) &&
    /^Promise\.(all|allSettled|race|any)$/.test(n.expression.getText()) &&
    handled(n)
  )
}
