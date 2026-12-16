#!/usr/bin/env node
// Check that every export under plugins/agentree-statusline/src/ and
// plugins/agentree-statusline/hooks/ is imported by another module (including
// tests and plugin scripts).
//
//   node plugins/agentree-statusline/scripts/check-exports.ts          # check the plugin
//   node plugins/agentree-statusline/scripts/check-exports.ts --help   # usage and exit codes
//
// Exits 0 when every export is imported (or listed as a dynamic entry point),
// 1 when any export is unused or used only in its own file, and 2 on bad usage.
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import type { FileSystem } from "typescript/unstable/fs";
import { SyntaxKind } from "typescript/unstable/ast";
import type { Node, SourceFile } from "typescript/unstable/ast";
import {
  isAwaitExpression, isBinaryExpression, isCallExpression, isClassDeclaration,
  isEnumDeclaration, isExportDeclaration, isFunctionDeclaration, isIdentifier,
  isImportDeclaration, isInterfaceDeclaration, isNamedExports, isNamedImports,
  isNamespaceImport, isNewExpression, isObjectBindingPattern,
  isParenthesizedExpression, isPropertyAccessExpression, isQualifiedName,
  isStringLiteral, isTypeAliasDeclaration, isVariableDeclaration,
  isVariableStatement,
} from "typescript/unstable/ast/is";

export type FindingKind = "unused" | "own-only";

export type Finding = {
  readonly file: string;
  readonly name: string;
  readonly kind: FindingKind;
};

// Exports read dynamically by string name or by Claude Code's plugin loader,
// so no static import names them.
const DYNAMIC_RULES: ReadonlyMap<string, (name: string) => boolean> = new Map([
  // Claude Code's plugin hook runner imports `register` by name.
  ["hooks/register.tsx", (name) => name === "register"],
  // spans.ts, spec.test.ts and scripts/palette-review.py look up F_* and B_*
  // colour constants by name off spec.ts.
  ["src/spec.ts", (name) => /^[FB]_/.test(name)],
  // plugins/agentree-statusline/tests/unit/formatting.test.ts reads SETTINGS.constants keys off
  // formatting.ts and spans.ts.
  ["src/formatting.ts", (name) =>
    name === "S_DATE" || name === "S_TIME" || name === "SI_UNITS"],
  ["src/spans.ts", (name) =>
    name === "R" || name === "DIM" || name === "BOLD" || name === "UNBOLD"],
]);

function isDynamicExport(rel: string, name: string): boolean {
  return DYNAMIC_RULES.get(rel)?.(name) ?? false;
}

/** Resolve a relative module specifier from `fromFile`, normalized. */
function resolveRelative(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  return path.resolve(path.dirname(fromFile), spec);
}

/** Collect exports, imports, star re-exports and identifier counts from `sf`. */
function inspectSourceFile(sf: SourceFile): {
  readonly exports: ReadonlySet<string>;
  readonly starReexports: ReadonlySet<string>;
  readonly directImports: ReadonlyMap<string, ReadonlySet<string>>;
  readonly idCounts: ReadonlyMap<string, number>;
} {
  const file = sf.fileName;
  const exports = new Set<string>();
  const starReexports = new Set<string>();
  const directImports = new Map<string, Set<string>>();
  const nsToTarget = new Map<string, string>();

  const addTo = (map: Map<string, Set<string>>, target: string, name: string) => {
    let set = map.get(target);
    if (!set) {
      set = new Set<string>();
      map.set(target, set);
    }
    set.add(name);
  };

  for (const stmt of sf.statements) {
    if (isImportDeclaration(stmt) && isStringLiteral(stmt.moduleSpecifier)) {
      const target = resolveRelative(file, stmt.moduleSpecifier.text);
      if (!target) continue;
      const clause = stmt.importClause;
      if (clause?.name) addTo(directImports, target, "default");
      const nb = clause?.namedBindings;
      if (nb && isNamespaceImport(nb)) {
        nsToTarget.set(nb.name.text, target);
      } else if (nb && isNamedImports(nb)) {
        for (const el of nb.elements) {
          addTo(directImports, target, (el.propertyName ?? el.name).text);
        }
      }
      continue;
    }

    if (isExportDeclaration(stmt)) {
      const target = stmt.moduleSpecifier && isStringLiteral(stmt.moduleSpecifier)
        ? resolveRelative(file, stmt.moduleSpecifier.text)
        : null;
      if (!stmt.exportClause) {
        if (target) starReexports.add(target);
      } else if (isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          exports.add(el.name.text);
          if (target) {
            const orig = (el.propertyName ?? el.name).text;
            addTo(directImports, target, orig);
          }
        }
      }
      continue;
    }

    const mods = "modifiers" in stmt ? (stmt.modifiers as readonly Node[] | undefined) : undefined;
    const hasExport = mods?.some((m) => m.kind === SyntaxKind.ExportKeyword) ?? false;
    if (!hasExport) continue;
    const hasDefault = mods?.some((m) => m.kind === SyntaxKind.DefaultKeyword) ?? false;
    if (hasDefault) {
      exports.add("default");
      continue;
    }

    if (isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (isIdentifier(d.name)) exports.add(d.name.text);
      }
    } else if (
      (isFunctionDeclaration(stmt) || isClassDeclaration(stmt) ||
        isInterfaceDeclaration(stmt) || isTypeAliasDeclaration(stmt) ||
        isEnumDeclaration(stmt)) && stmt.name
    ) {
      exports.add(stmt.name.text);
    }
  }

  // Track URL constants (`const M = new URL("./...", import.meta.url).href`)
  // and dynamic `import(...)` calls (namespace, destructured, or `.prop`).
  const urlVars = new Map<string, string>();
  const resolveExpr = (expr: Node): string | null => {
    if (isStringLiteral(expr)) return expr.text;
    if (isIdentifier(expr)) return urlVars.get(expr.text) ?? null;
    if (
      isPropertyAccessExpression(expr) &&
      expr.name.text === "href" &&
      isNewExpression(expr.expression) &&
      isIdentifier(expr.expression.expression) &&
      expr.expression.expression.text === "URL" &&
      expr.expression.arguments &&
      expr.expression.arguments.length >= 1 &&
      isStringLiteral(expr.expression.arguments[0])
    ) {
      return expr.expression.arguments[0].text;
    }
    if (
      isBinaryExpression(expr) &&
      expr.operatorToken.kind === SyntaxKind.PlusToken
    ) {
      const left = resolveExpr(expr.left);
      if (left === null) return null;
      const right = resolveExpr(expr.right);
      if (right !== null) return left + right;
      // Handle `HOOKS + "inbox.ts?load=" + ++loads` by keeping the prefix before `?`.
      const q = left.indexOf("?");
      return q >= 0 ? left.slice(0, q) : null;
    }
    return null;
  };
  const targetFromImportCall = (node: Node): string | null => {
    const inner = isAwaitExpression(node) ? node.expression : node;
    if (
      isCallExpression(inner) &&
      inner.expression.kind === SyntaxKind.ImportKeyword &&
      inner.arguments.length >= 1
    ) {
      const raw = resolveExpr(inner.arguments[0]);
      if (!raw) return null;
      const clean = raw.split("?")[0];
      return resolveRelative(file, clean);
    }
    return null;
  };
  const findDynamicImports = (node: Node): void => {
    if (isVariableDeclaration(node) && node.initializer) {
      if (isIdentifier(node.name)) {
        const url = resolveExpr(node.initializer);
        if (url !== null) urlVars.set(node.name.text, url);
        const target = targetFromImportCall(node.initializer);
        if (target) nsToTarget.set(node.name.text, target);
      } else if (isObjectBindingPattern(node.name)) {
        const target = targetFromImportCall(node.initializer);
        if (target) {
          for (const el of node.name.elements) {
            if (el.propertyName && isIdentifier(el.propertyName)) {
              addTo(directImports, target, el.propertyName.text);
            } else if (el.name && isIdentifier(el.name)) {
              addTo(directImports, target, el.name.text);
            }
          }
        }
      }
    }
    if (isPropertyAccessExpression(node)) {
      const expr = isParenthesizedExpression(node.expression)
        ? node.expression.expression
        : node.expression;
      const target = targetFromImportCall(expr);
      if (target) addTo(directImports, target, node.name.text);
    }
    node.forEachChild(findDynamicImports);
  };
  findDynamicImports(sf);

  const idCounts = new Map<string, number>();
  const walk = (node: Node): void => {
    if (isIdentifier(node)) {
      idCounts.set(node.text, (idCounts.get(node.text) ?? 0) + 1);
    }
    if (
      isPropertyAccessExpression(node) &&
      isIdentifier(node.expression) &&
      nsToTarget.has(node.expression.text)
    ) {
      addTo(directImports, nsToTarget.get(node.expression.text)!, node.name.text);
    }
    if (
      isQualifiedName(node) &&
      isIdentifier(node.left) &&
      nsToTarget.has(node.left.text)
    ) {
      addTo(directImports, nsToTarget.get(node.left.text)!, node.right.text);
    }
    node.forEachChild(walk);
  };
  walk(sf);

  return { exports, starReexports, directImports, idCounts };
}

/** Check every export in `pluginDir/src` and `pluginDir/hooks` against all
 * modules in `src`, `hooks`, `tests/unit`, `tests/integration`, and `scripts`. */
export function checkExports(
  pluginDir: string,
  fsOverride?: FileSystem,
): readonly Finding[] {
  const cwd = path.resolve(pluginDir);
  const cfgPath = path.join(cwd, "tsconfig.exports.virtual.json");
  const cfgText = JSON.stringify({
    compilerOptions: {
      target: "es2022",
      module: "nodenext",
      moduleResolution: "nodenext",
      jsx: "react-jsx",
      allowImportingTsExtensions: true,
      noEmit: true,
    },
    include: ["src", "hooks", "tests/unit", "tests/integration", "scripts"],
  });

  const fs: FileSystem = {
    ...fsOverride,
    fileExists: (f) => f === cfgPath ? true : fsOverride?.fileExists?.(f),
    readFile: (f) => f === cfgPath ? cfgText : fsOverride?.readFile?.(f),
  };

  const api = new API({ cwd, fs });
  try {
    const snap = api.updateSnapshot({ openProject: cfgPath });
    const proj = snap.getProjects()[0];
    if (!proj) return [];
    const prog = proj.program;
    const files = prog.getSourceFileNames()
      .filter((f) =>
        f.startsWith(cwd + path.sep) &&
        !f.includes(`${path.sep}node_modules${path.sep}`) &&
        !f.includes(`${path.sep}.claude-plugin${path.sep}`),
      )
      .sort();

    const inspected = new Map<string, ReturnType<typeof inspectSourceFile>>();
    const imported = new Map<string, Set<string>>();

    const markImported = (target: string, name: string): void => {
      let set = imported.get(target);
      if (!set) {
        set = new Set<string>();
        imported.set(target, set);
      }
      set.add(name);
    };

    for (const f of files) {
      const sf = prog.getSourceFile(f);
      if (!sf) continue;
      const info = inspectSourceFile(sf);
      inspected.set(f, info);
      for (const [target, names] of info.directImports) {
        for (const name of names) markImported(target, name);
      }
    }

    // Propagate imports through `export * from "./..."` star re-export chains.
    let changed = true;
    while (changed) {
      changed = false;
      for (const [f, info] of inspected) {
        if (info.starReexports.size === 0) continue;
        const fImported = imported.get(f);
        if (!fImported) continue;
        for (const target of info.starReexports) {
          const targetInfo = inspected.get(target);
          if (!targetInfo) continue;
          for (const name of fImported) {
            if (
              (targetInfo.exports.has(name) || targetInfo.starReexports.size > 0) &&
              !imported.get(target)?.has(name)
            ) {
              markImported(target, name);
              changed = true;
            }
          }
        }
      }
    }

    const findings: Finding[] = [];
    for (const f of files) {
      const rel = path.relative(cwd, f).split(path.sep).join("/");
      if (!rel.startsWith("src/") && !rel.startsWith("hooks/")) continue;
      const info = inspected.get(f);
      if (!info) continue;
      const imps = imported.get(f) ?? new Set<string>();
      for (const name of [...info.exports].sort()) {
        if (isDynamicExport(rel, name) || imps.has(name)) continue;
        const count = info.idCounts.get(name) ?? 0;
        findings.push({
          file: rel,
          name,
          kind: count <= 1 ? "unused" : "own-only",
        });
      }
    }
    return findings;
  } finally {
    api.close();
  }
}

const HELP = `usage: check-exports.ts [--help]

Check that every export under plugin/src/ and plugin/hooks/ is imported by
another module (including tests, harness tests, and plugin tools).

Output: one line per finding, "<file>: <unused|own-only>: <name>".
Exit status: 0 when clean, 1 when findings exist, 2 on bad usage.
`;

function main(argv: readonly string[]): number {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (argv.length > 0) {
    process.stderr.write(`check-exports.ts: unexpected arguments: ${argv.join(" ")}\n`);
    return 2;
  }
  const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const findings = checkExports(pluginDir);
  for (const f of findings) {
    process.stdout.write(`${f.file}: ${f.kind}: ${f.name}\n`);
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
