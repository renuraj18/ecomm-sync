import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

// The admin page is one untyped script: a name used but no longer defined only fails when that part is opened.
it("the admin page uses no undefined names", () => {
  const html = readFileSync(new URL("../src/admin.html", import.meta.url), "utf8");
  const code = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
  expect(code.length).toBeGreaterThan(1000);
  const options: ts.CompilerOptions = { allowJs: true, checkJs: true, noEmit: true, strict: false, types: [], target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"] };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (f) => f === "admin.js" || fileExists(f);
  host.getSourceFile = (f, ...rest) => (f === "admin.js" ? ts.createSourceFile(f, code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS) : getSourceFile(f, ...rest));
  const program = ts.createProgram(["admin.js"], options, host);
  const undefinedNames = program.getSemanticDiagnostics(program.getSourceFile("admin.js")).filter((d) => [2304, 2552].includes(d.code));
  expect(undefinedNames.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))).toEqual([]);
}, 60_000);
