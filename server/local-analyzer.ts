import { spawn } from "child_process";
import { writeFileSync, unlinkSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import os from "os";
import { randomUUID } from "crypto";
import * as esbuild from "esbuild";
import { parser as javascript } from "@lezer/javascript";
import { parser as python } from "@lezer/python";
import { parser as cpp } from "@lezer/cpp";
import { parser as java } from "@lezer/java";
import { normalizeLanguage } from "./code-execution";
import type { ComplexityResponse, ConceptResponse, DebugResponse } from "./gemini";

const tempDir = join(os.tmpdir(), "codementor-syntax");
try {
  mkdirSync(tempDir, { recursive: true });
} catch {}

function runSyntaxCmd(cmd: string, args: string[], timeoutMs = 6000): Promise<{ ok: boolean; error: string }> {
  return new Promise((resolve) => {
    let stderr = "";
    let stdout = "";
    const child = spawn(cmd, args, { timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => {
      resolve({ ok: code === 0, error: (stderr || stdout).trim() });
    });
    child.on("error", (err) => {
      resolve({ ok: true, error: err.message }); // Don't block if compiler binary missing
    });
  });
}

function safeUnlink(p: string) {
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch {}
}

/**
 * Fast local syntax/compile pre-check (0 LLM tokens).
 * Returns null if syntax is valid, or the exact compiler/syntax error string.
 */
export async function checkSyntaxLocally(code: string, language: string): Promise<string | null> {
  const lang = language.toLowerCase();
  const id = randomUUID();

  try {
    if (lang === "javascript" || lang === "js") {
      await esbuild.transform(code, { loader: "js" });
      return null;
    }
    if (lang === "typescript" || lang === "ts") {
      await esbuild.transform(code, { loader: "ts" });
      return null;
    }
    if (lang === "python" || lang === "py") {
      const file = join(tempDir, `${id}.py`);
      writeFileSync(file, code);
      const res = await runSyntaxCmd(process.platform === "win32" ? "python" : "python3", ["-m", "py_compile", file]);
      safeUnlink(file);
      return res.ok ? null : res.error;
    }
    if (lang === "cpp" || lang === "c++") {
      const file = join(tempDir, `${id}.cpp`);
      writeFileSync(file, code);
      const res = await runSyntaxCmd("g++", ["-fsyntax-only", file]);
      safeUnlink(file);
      return res.ok ? null : res.error;
    }
    if (lang === "c") {
      const file = join(tempDir, `${id}.c`);
      writeFileSync(file, code);
      const res = await runSyntaxCmd("gcc", ["-fsyntax-only", file]);
      safeUnlink(file);
      return res.ok ? null : res.error;
    }
    if (lang === "java") {
      const publicClassMatch = code.match(/public\s+class\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/);
      const className = publicClassMatch ? publicClassMatch[1] : `Check_${id.replace(/[^a-zA-Z0-9]/g, "")}`;
      const javaCode = publicClassMatch
        ? code
        : `public class ${className} { public static void main(String[] args) { ${code} } }`;
      const file = join(tempDir, `${className}.java`);
      writeFileSync(file, javaCode);
      const res = await runSyntaxCmd("javac", ["-d", tempDir, file]);
      safeUnlink(file);
      safeUnlink(join(tempDir, `${className}.class`));
      return res.ok ? null : res.error;
    }
  } catch (err: any) {
    return String(err?.message || err);
  }

  return null;
}

const parsers = { javascript, typescript: javascript.configure({ dialect: "ts" }), python, java, cpp, c: cpp };
const loopNodes = new Set(["ForStatement", "ForRangeLoop", "EnhancedForStatement", "WhileStatement", "DoStatement"]);
const functionNodes = new Set(["FunctionDeclaration", "FunctionDefinition", "FunctionExpression", "MethodDeclaration", "ArrowFunction"]);

// Count enclosing statements, not lines or braces. The grammars understand
// indentation, inline/unbraced bodies, comments, strings and do ... while.
function estimateLoopNesting(code: string, language: string) {
  const lang = normalizeLanguage(language);
  let depth = 0;
  let maxDepth = 0;
  let sortDepth = -1;
  let hasRecursion = false;
  let incomplete = !lang;
  const functions: Array<{ name: string; depth: number }> = [];
  const tree = lang && parsers[lang].parse(code);
  tree?.iterate({
    enter(ref) {
      if (ref.type.isError) incomplete = true;
      if (functionNodes.has(ref.name)) {
        const node = ref.node;
        const id = node.getChild("VariableDefinition") ?? node.getChild("VariableName") ?? node.getChild("Definition")
          ?? node.getChild("FunctionDeclarator")?.getChild("Identifier");
        functions.push({ name: id ? code.slice(id.from, id.to) : "", depth });
        depth = 0;
      }
      if (loopNodes.has(ref.name)) depth++;
      if (ref.name.endsWith("ComprehensionExpression")) depth += ref.node.getChildren("for").length;
      maxDepth = Math.max(maxDepth, depth);
      if (ref.name === "CallExpression" || ref.name === "MethodInvocation") {
        const callee = ref.node.getChild("MethodName") ?? ref.node.firstChild;
        if (!callee) return;
        const name = code.slice(callee.from, callee.to);
        if (/(?:^|\.|::)sort(?:ed)?$/.test(name)) sortDepth = Math.max(sortDepth, depth);
        if (name && name === functions.at(-1)?.name) hasRecursion = true;
      }
    },
    leave(ref) {
      if (loopNodes.has(ref.name)) depth--;
      if (ref.name.endsWith("ComprehensionExpression")) depth -= ref.node.getChildren("for").length;
      if (functionNodes.has(ref.name)) depth = functions.pop()!.depth;
    },
  });
  return { maxDepth, sortDepth, hasRecursion, incomplete };
}

export function analyzeLocally(
  code: string,
  language: string,
  syntaxError?: string | null
): {
  canServeDirectly: boolean;
  debug: DebugResponse;
  complexity: ComplexityResponse;
  concepts: ConceptResponse;
} {
  const { maxDepth, sortDepth, hasRecursion, incomplete } = estimateLoopNesting(code, language);
  const hasSort = sortDepth >= 0;

  let timeComplexity = "O(1)";
  if (hasSort && sortDepth + 1 >= maxDepth) {
    timeComplexity = sortDepth === 0 ? "O(n log n)" : `O(n^${sortDepth + 1} log n)`;
  } else if (maxDepth === 1) {
    timeComplexity = "O(n)";
  } else if (maxDepth === 2) {
    timeComplexity = "O(n^2)";
  } else if (maxDepth >= 3) {
    timeComplexity = `O(n^${maxDepth})`;
  } else if (hasRecursion) {
    timeComplexity = "O(n)";
  }

  const usesCollection = /\b(Map|Set|HashMap|HashSet|unordered_map|unordered_set|dict|set|vector|ArrayList|new Array|\[.*for.*in)\b/.test(
    code
  );
  const spaceComplexity = usesCollection ? "O(n)" : hasRecursion ? "O(n)" : "O(1)";

  const concepts: string[] = [];
  if (/\b(console\.log|print|printf|cout|cin|scanf|System\.out|readline)\b/.test(code)) {
    concepts.push("Standard Input/Output");
  }
  if (maxDepth > 0) concepts.push(maxDepth > 1 ? "Nested Loops" : "Iteration / Loops");
  if (hasRecursion) concepts.push("Recursion");
  if (hasSort) concepts.push("Sorting");
  if (/\b(Map|HashMap|unordered_map|dict)\b/.test(code)) concepts.push("Hash Table");
  if (/\b(Set|HashSet|unordered_set)\b/.test(code)) concepts.push("Hash Set");
  if (/\bswitch\b/.test(code)) concepts.push("Switch Statement");
  if (/\b(if|else)\b/.test(code)) concepts.push("Conditional Control Flow");
  if (/\bclass\b/.test(code)) concepts.push("Object-Oriented Programming");
  if (concepts.length === 0) concepts.push("Variables & Expressions");

  const recommendations: string[] = [];
  if (maxDepth >= 2) {
    recommendations.push("Practice optimizing O(n^2) nested loops using a Hash Table or Two Pointers (e.g. Two Sum).");
  } else if (hasRecursion) {
    recommendations.push("Practice memoization / dynamic programming to avoid redundant recursive work.");
  } else {
    recommendations.push("Try solving Two Sum or Valid Parentheses in Battle Mode to practice data structures.");
  }
  recommendations.push("Add edge-case tests for empty inputs, negative numbers, and boundary sizes.");

  const debug: DebugResponse = syntaxError
    ? {
        correctedCode: code,
        explanation: `Local ${language} compiler/syntax check detected an error:\n${syntaxError}`,
        suggestions: [
          "Fix the syntax/compiler error reported above before re-running.",
          "Check missing semicolons, brackets, or mismatched types.",
        ],
      }
    : {
        correctedCode: code,
        explanation: `Local ${language} syntax check passed with no compile/parse errors.`,
        suggestions: [
          "Verify boundary conditions and invalid input handling.",
          "Run the code in the Console to test interactive inputs.",
        ],
      };

  const complexity: ComplexityResponse = {
    timeComplexity,
    spaceComplexity,
    analysis: `Static estimate assuming linear loop bounds: nesting depth ${maxDepth}${hasSort ? " with sorting" : ""}${
      hasRecursion ? " and recursion" : ""
    }, yielding estimated ${timeComplexity} time and ${spaceComplexity} auxiliary space.`,
  };

  return {
    // Only auto-serve simple non-recursive snippets directly; recursive/complex logic still goes to AI when available
    canServeDirectly: !syntaxError && !incomplete && !hasRecursion && maxDepth <= 2,
    debug,
    complexity,
    concepts: { concepts, recommendations },
  };
}
