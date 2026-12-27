import ts from "typescript";

// Inspect executable syntax, not comments, diagnostic labels, or database/regex methods.
export function executionFindings(filename, source) {
  if (filename.endsWith(".ps1")) {
    return /\bInvoke-Expression\b/i.test(source) ? ["PowerShell expression execution"] : [];
  }
  if (!/\.(?:[cm]?js|tsx?)$/.test(filename)) return [];
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const findings = new Set();
  const namespaces = new Set();
  const forbidden = new Set(["exec", "execSync"]);
  const isModuleName = (node) => ts.isStringLiteralLike(node) &&
    /^(?:node:)?child_process$/.test(node.text);
  function isModule(node) {
    if (!node) return false;
    if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)) return isModule(node.expression);
    if (ts.isIdentifier(node)) return namespaces.has(node.text);
    return ts.isCallExpression(node) && node.arguments.length === 1 &&
      isModuleName(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"));
  }
  function checkBinding(binding) {
    if (!binding) return;
    if (ts.isIdentifier(binding)) namespaces.add(binding.text);
    if (ts.isObjectBindingPattern(binding)) {
      for (const element of binding.elements) {
        if (forbidden.has((element.propertyName ?? element.name).text)) {
          findings.add("shell-based child_process execution");
        }
      }
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) && isModuleName(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (clause?.name) namespaces.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const item of bindings.elements) {
          if (forbidden.has((item.propertyName ?? item.name).text)) findings.add("shell-based child_process execution");
        }
      }
    }
    if (ts.isVariableDeclaration(node) && isModule(node.initializer)) checkBinding(node.name);
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isModule(node.expression)) {
      const name = ts.isPropertyAccessExpression(node) ? node.name.text : node.argumentExpression?.text;
      if (forbidden.has(name)) findings.add("shell-based child_process execution");
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      const name = ts.isIdentifier(expression) ? expression.text :
        ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined;
      if (name === "eval") findings.add("JavaScript eval");
      if (name === "Function") findings.add("dynamic Function constructor");
      if (ts.isIdentifier(expression) && forbidden.has(name)) findings.add("shell-based child_process execution");
    }
    if (ts.isPropertyAssignment(node) && node.name.text === "shell" && node.initializer.kind === ts.SyntaxKind.TrueKeyword) {
      findings.add("shell-enabled process execution");
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return [...findings];
}
