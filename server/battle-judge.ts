import { codeExecutionService } from "./code-execution";
import type {
  BattleParamSpec,
  BattleSubmissionTestSummary,
  BattleTestCase,
  BattleTestCaseResult,
  BattleTestSuite,
} from "@shared/schema";

const SUPPORTED_TYPES = new Set<BattleParamSpec["type"]>([
  "int",
  "double",
  "bool",
  "string",
  "int[]",
  "string[]",
  "int[][]",
]);

export function normalizeParamType(raw?: string): BattleParamSpec["type"] {
  if (!raw) return "int";
  const t = raw.trim().toLowerCase();
  if (SUPPORTED_TYPES.has(t as BattleParamSpec["type"])) {
    return t as BattleParamSpec["type"];
  }
  if (t.includes("int[][]") || t.includes("vector<vector<int>>") || t.includes("number[][]")) return "int[][]";
  if (t.includes("string[]") || t.includes("vector<string>") || t.includes("string>")) return "string[]";
  if (t.includes("int[]") || t.includes("vector<int>") || t.includes("number[]") || t.includes("list[int]")) return "int[]";
  if (t.includes("bool")) return "bool";
  if (t.includes("double") || t.includes("float")) return "double";
  if (t.includes("str")) return "string";
  return "int";
}

function formatInputDisplay(input: Record<string, any>, params: BattleParamSpec[]): string {
  if (params.length > 0) {
    return params.map((p) => `${p.name} = ${JSON.stringify(input[p.name])}`).join(", ");
  }
  return Object.entries(input)
    .map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
    .join(", ");
}

function deepEqual(actual: any, expected: any, returnType: BattleParamSpec["type"]): boolean {
  if (returnType === "double") {
    return typeof actual === "number" && typeof expected === "number" && Math.abs(actual - expected) <= 1e-5;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((val, idx) => deepEqual(actual[idx], val, returnType));
  }
  if (expected !== null && typeof expected === "object") {
    if (actual === null || typeof actual !== "object") return false;
    const keysA = Object.keys(actual);
    const keysB = Object.keys(expected);
    if (keysA.length !== keysB.length) return false;
    return keysB.every((k) => deepEqual(actual[k], expected[k], returnType));
  }
  return actual === expected;
}

function buildJsTsHarness(
  code: string,
  suite: BattleTestSuite,
  cases: BattleTestCase[],
  isTs: boolean
): string {
  const paramNames = suite.params.map((p) => p.name);
  const serializedCases = JSON.stringify(
    cases.map((c) => ({
      id: c.id,
      args: paramNames.length > 0 ? paramNames.map((n) => c.input[n]) : Object.values(c.input),
    }))
  );

  return `${code}

const __cases${isTs ? ": Array<{ id: number; args: any[] }>" : ""} = ${serializedCases};
const __origLog = console.log;
for (const __tc of __cases) {
  let __logs${isTs ? ": string[]" : ""} = [];
  console.log = (...args${isTs ? ": any[]" : ""}) => {
    __logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  try {
    let __fn${isTs ? ": any" : ""};
    if (typeof Solution !== "undefined") {
      const __inst = new Solution();
      __fn = typeof __inst["${suite.functionName}"] === "function" ? __inst["${suite.functionName}"].bind(__inst) : null;
    } else if (typeof ${suite.functionName} === "function") {
      __fn = ${suite.functionName};
    }
    if (!__fn) {
      throw new Error("Function '${suite.functionName}' not found on Solution");
    }
    const __res = __fn(...__tc.args);
    console.log = __origLog;
    __origLog("__CASE_START__:" + __tc.id);
    if (__logs.length > 0) {
      __origLog("__CASE_OUT__:" + JSON.stringify(__logs.join("\\n")));
    }
    __origLog("__CASE_RES__:" + JSON.stringify(__res === undefined ? null : __res));
  } catch (__err${isTs ? ": any" : ""}) {
    console.log = __origLog;
    __origLog("__CASE_START__:" + __tc.id);
    if (__logs.length > 0) {
      __origLog("__CASE_OUT__:" + JSON.stringify(__logs.join("\\n")));
    }
    __origLog("__CASE_ERR__:" + JSON.stringify(String(__err?.message || __err)));
  }
}
`;
}

function buildPythonHarness(code: string, suite: BattleTestSuite, cases: BattleTestCase[]): string {
  const paramNames = suite.params.map((p) => p.name);
  const serializedCases = JSON.stringify(
    cases.map((c) => ({
      id: c.id,
      args: paramNames.length > 0 ? paramNames.map((n) => c.input[n]) : Object.values(c.input),
    }))
  );

  return `import json, io, contextlib, math
from typing import List, Dict, Set, Tuple, Optional, Any

${code}

__cases = json.loads(${JSON.stringify(serializedCases)})
for __tc in __cases:
    __buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(__buf):
            if "Solution" in globals():
                __inst = Solution()
                __fn = getattr(__inst, "${suite.functionName}")
            else:
                __fn = globals()["${suite.functionName}"]
            __res = __fn(*__tc["args"])
        print(f"__CASE_START__:{__tc['id']}")
        __out = __buf.getvalue().rstrip("\\n")
        if __out:
            print("__CASE_OUT__:" + json.dumps(__out))
        print("__CASE_RES__:" + json.dumps(__res))
    except Exception as __e:
        print(f"__CASE_START__:{__tc['id']}")
        __out = __buf.getvalue().rstrip("\\n")
        if __out:
            print("__CASE_OUT__:" + json.dumps(__out))
        print("__CASE_ERR__:" + json.dumps(str(__e)))
`;
}

function cppLiteral(val: any, type: BattleParamSpec["type"]): string {
  switch (type) {
    case "int":
      return `${Number(val) | 0}`;
    case "double":
      return `${Number(val)}`;
    case "bool":
      return val ? "true" : "false";
    case "string":
      return JSON.stringify(String(val ?? ""));
    case "int[]":
      return `vector<int>{${(Array.isArray(val) ? val : []).map((v) => Number(v) | 0).join(", ")}}`;
    case "string[]":
      return `vector<string>{${(Array.isArray(val) ? val : []).map((v) => JSON.stringify(String(v))).join(", ")}}`;
    case "int[][]":
      return `vector<vector<int>>{${(Array.isArray(val) ? val : [])
        .map((row) => `vector<int>{${(Array.isArray(row) ? row : []).map((v) => Number(v) | 0).join(", ")}}`)
        .join(", ")}}`;
  }
}

function buildCppHarness(code: string, suite: BattleTestSuite, cases: BattleTestCase[]): string {
  const paramSpecs = suite.params;
  const caseBlocks = cases
    .map((tc, idx) => {
      const argDecls = paramSpecs
        .map((p, pIdx) => {
          const cppType =
            p.type === "int"
              ? "int"
              : p.type === "double"
              ? "double"
              : p.type === "bool"
              ? "bool"
              : p.type === "string"
              ? "string"
              : p.type === "int[]"
              ? "vector<int>"
              : p.type === "string[]"
              ? "vector<string>"
              : "vector<vector<int>>";
          return `        ${cppType} _arg_${idx}_${pIdx} = ${cppLiteral(tc.input[p.name], p.type)};`;
        })
        .join("\n");
      const argCall = paramSpecs.map((_, pIdx) => `_arg_${idx}_${pIdx}`).join(", ");
      return `    {
${argDecls}
        std::ostringstream _cap;
        auto* _oldBuf = std::cout.rdbuf(_cap.rdbuf());
        auto _res = _sol.${suite.functionName}(${argCall});
        std::cout.rdbuf(_oldBuf);
        std::cout << "__CASE_START__:${tc.id}\\n";
        if (!_cap.str().empty()) {
            std::cout << "__CASE_OUT__:" << _toJson(_cap.str()) << "\\n";
        }
        std::cout << "__CASE_RES__:" << _toJson(_res) << "\\n";
    }`;
    })
    .join("\n");

  return `#include <iostream>
#include <vector>
#include <string>
#include <sstream>
#include <algorithm>
#include <unordered_map>
#include <map>
#include <set>
#include <unordered_set>
#include <queue>
#include <stack>
#include <cmath>
#include <climits>
using namespace std;

${code}

static string _escapeJson(const string& s) {
    string out = "\\"";
    for (char c : s) {
        if (c == '\\"' || c == '\\\\') { out += '\\\\'; out += c; }
        else if (c == '\\n') out += "\\\\n";
        else if (c == '\\r') out += "\\\\r";
        else if (c == '\\t') out += "\\\\t";
        else out += c;
    }
    out += "\\"";
    return out;
}
static string _toJson(int v) { return to_string(v); }
static string _toJson(long long v) { return to_string(v); }
static string _toJson(double v) { std::ostringstream o; o << v; return o.str(); }
static string _toJson(bool v) { return v ? "true" : "false"; }
static string _toJson(const string& v) { return _escapeJson(v); }
template <typename T>
static string _toJson(const vector<T>& vec) {
    string out = "[";
    for (size_t i = 0; i < vec.size(); ++i) {
        if (i > 0) out += ",";
        out += _toJson(vec[i]);
    }
    out += "]";
    return out;
}

int main() {
    Solution _sol;
${caseBlocks}
    return 0;
}
`;
}

function javaLiteral(val: any, type: BattleParamSpec["type"]): string {
  switch (type) {
    case "int":
      return `${Number(val) | 0}`;
    case "double":
      return `${Number(val)}`;
    case "bool":
      return val ? "true" : "false";
    case "string":
      return JSON.stringify(String(val ?? ""));
    case "int[]":
      return `new int[]{${(Array.isArray(val) ? val : []).map((v) => Number(v) | 0).join(", ")}}`;
    case "string[]":
      return `new String[]{${(Array.isArray(val) ? val : []).map((v) => JSON.stringify(String(v))).join(", ")}}`;
    case "int[][]":
      return `new int[][]{${(Array.isArray(val) ? val : [])
        .map((row) => `new int[]{${(Array.isArray(row) ? row : []).map((v) => Number(v) | 0).join(", ")}}`)
        .join(", ")}}`;
  }
}

function buildJavaHarness(code: string, suite: BattleTestSuite, cases: BattleTestCase[]): string {
  const importLines: string[] = [];
  const bodyLines: string[] = [];
  for (const line of code.split("\n")) {
    if (/^\s*import\s+/.test(line)) {
      importLines.push(line);
    } else {
      bodyLines.push(line);
    }
  }
  const normalizedCode = bodyLines.join("\n").replace(/\bpublic\s+class\s+Solution\b/, "class Solution");
  const paramSpecs = suite.params;

  const caseBlocks = cases
    .map((tc, idx) => {
      const argDecls = paramSpecs
        .map((p, pIdx) => {
          const jType =
            p.type === "int"
              ? "int"
              : p.type === "double"
              ? "double"
              : p.type === "bool"
              ? "boolean"
              : p.type === "string"
              ? "String"
              : p.type === "int[]"
              ? "int[]"
              : p.type === "string[]"
              ? "String[]"
              : "int[][]";
          return `                ${jType} _arg_${idx}_${pIdx} = ${javaLiteral(tc.input[p.name], p.type)};`;
        })
        .join("\n");
      const argCall = paramSpecs.map((_, pIdx) => `_arg_${idx}_${pIdx}`).join(", ");
      return `            {
                ByteArrayOutputStream _baos = new ByteArrayOutputStream();
                PrintStream _oldOut = System.out;
                System.setOut(new PrintStream(_baos));
                try {
${argDecls}
                    Object _res = _sol.${suite.functionName}(${argCall});
                    System.out.flush();
                    System.setOut(_oldOut);
                    System.out.println("__CASE_START__:${tc.id}");
                    String _cap = _baos.toString().trim();
                    if (!_cap.isEmpty()) System.out.println("__CASE_OUT__:" + _toJson(_cap));
                    System.out.println("__CASE_RES__:" + _toJson(_res));
                } catch (Throwable _e) {
                    System.out.flush();
                    System.setOut(_oldOut);
                    System.out.println("__CASE_START__:${tc.id}");
                    System.out.println("__CASE_ERR__:" + _toJson(String.valueOf(_e.getMessage() != null ? _e.getMessage() : _e)));
                }
            }`;
    })
    .join("\n");

  return `import java.util.*;
import java.io.*;
${importLines.join("\n")}

public class Main {
    private static String _esc(String s) {
        return "\\"" + s.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"").replace("\\n", "\\\\n").replace("\\r", "\\\\r") + "\\"";
    }
    private static String _toJson(Object o) {
        if (o == null) return "null";
        if (o instanceof Integer || o instanceof Long || o instanceof Double || o instanceof Float || o instanceof Boolean) return o.toString();
        if (o instanceof String) return _esc((String) o);
        if (o instanceof int[]) return Arrays.toString((int[]) o).replace(" ", "");
        if (o instanceof boolean[]) return Arrays.toString((boolean[]) o).replace(" ", "");
        if (o instanceof String[]) {
            String[] arr = (String[]) o;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < arr.length; i++) {
                if (i > 0) sb.append(",");
                sb.append(_esc(arr[i]));
            }
            return sb.append("]").toString();
        }
        if (o instanceof int[][]) return Arrays.deepToString((int[][]) o).replace(" ", "");
        if (o instanceof List<?>) {
            List<?> list = (List<?>) o;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < list.size(); i++) {
                if (i > 0) sb.append(",");
                sb.append(_toJson(list.get(i)));
            }
            return sb.append("]").toString();
        }
        return _esc(o.toString());
    }

    public static void main(String[] args) {
        Solution _sol = new Solution();
${caseBlocks}
    }
}

${normalizedCode}
`;
}

function buildCHarness(code: string, suite: BattleTestSuite, cases: BattleTestCase[]): string {
  const paramSpecs = suite.params;
  const caseBlocks = cases
    .map((tc, idx) => {
      const decls: string[] = [];
      const callArgs: string[] = [];
      paramSpecs.forEach((p, pIdx) => {
        const val = tc.input[p.name];
        if (p.type === "int") {
          decls.push(`        int _a_${idx}_${pIdx} = ${Number(val) | 0};`);
          callArgs.push(`_a_${idx}_${pIdx}`);
        } else if (p.type === "double") {
          decls.push(`        double _a_${idx}_${pIdx} = ${Number(val)};`);
          callArgs.push(`_a_${idx}_${pIdx}`);
        } else if (p.type === "bool") {
          decls.push(`        bool _a_${idx}_${pIdx} = ${val ? "true" : "false"};`);
          callArgs.push(`_a_${idx}_${pIdx}`);
        } else if (p.type === "string") {
          decls.push(`        char _a_${idx}_${pIdx}[] = ${JSON.stringify(String(val ?? ""))};`);
          callArgs.push(`_a_${idx}_${pIdx}`);
        } else if (p.type === "int[]") {
          const arr = Array.isArray(val) ? val : [];
          decls.push(`        int _a_${idx}_${pIdx}[] = {${arr.length > 0 ? arr.map((v) => Number(v) | 0).join(", ") : "0"}};`);
          decls.push(`        int _a_${idx}_${pIdx}_sz = ${arr.length};`);
          callArgs.push(`_a_${idx}_${pIdx}`, `_a_${idx}_${pIdx}_sz`);
        }
      });

      let callAndPrint = "";
      if (suite.returnType === "int[]") {
        decls.push(`        int _retSz_${idx} = 0;`);
        callArgs.push(`&_retSz_${idx}`);
        callAndPrint = `        int* _r = ${suite.functionName}(${callArgs.join(", ")});
        printf("__CASE_START__:${tc.id}\\n__CASE_RES__:[");
        for (int _k = 0; _k < _retSz_${idx}; _k++) {
            if (_k > 0) printf(",");
            printf("%d", _r[_k]);
        }
        printf("]\\n");`;
      } else if (suite.returnType === "bool") {
        callAndPrint = `        bool _r = ${suite.functionName}(${callArgs.join(", ")});
        printf("__CASE_START__:${tc.id}\\n__CASE_RES__:%s\\n", _r ? "true" : "false");`;
      } else if (suite.returnType === "double") {
        callAndPrint = `        double _r = ${suite.functionName}(${callArgs.join(", ")});
        printf("__CASE_START__:${tc.id}\\n__CASE_RES__:%g\\n", _r);`;
      } else if (suite.returnType === "string") {
        callAndPrint = `        char* _r = ${suite.functionName}(${callArgs.join(", ")});
        printf("__CASE_START__:${tc.id}\\n__CASE_RES__:\\"%s\\"\\n", _r ? _r : "");`;
      } else {
        callAndPrint = `        int _r = ${suite.functionName}(${callArgs.join(", ")});
        printf("__CASE_START__:${tc.id}\\n__CASE_RES__:%d\\n", _r);`;
      }

      return `    {\n${decls.join("\n")}\n${callAndPrint}\n    }`;
    })
    .join("\n");

  return `#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <string.h>
#include <math.h>

${code}

int main() {
${caseBlocks}
    return 0;
}
`;
}

function parseHarnessOutput(
  stdout: string,
  stderr: string,
  cases: BattleTestCase[],
  suite: BattleTestSuite
): BattleTestCaseResult[] {
  const byId = new Map<number, { out?: string; res?: string; err?: string }>();
  let currentId: number | null = null;

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("__CASE_START__:")) {
      currentId = parseInt(line.slice("__CASE_START__:".length), 10);
      if (!byId.has(currentId)) byId.set(currentId, {});
    } else if (currentId !== null && line.startsWith("__CASE_OUT__:")) {
      const entry = byId.get(currentId)!;
      try {
        entry.out = JSON.parse(line.slice("__CASE_OUT__:".length));
      } catch {
        entry.out = line.slice("__CASE_OUT__:".length);
      }
    } else if (currentId !== null && line.startsWith("__CASE_RES__:")) {
      byId.get(currentId)!.res = line.slice("__CASE_RES__:".length);
    } else if (currentId !== null && line.startsWith("__CASE_ERR__:")) {
      const entry = byId.get(currentId)!;
      try {
        entry.err = JSON.parse(line.slice("__CASE_ERR__:".length));
      } catch {
        entry.err = line.slice("__CASE_ERR__:".length);
      }
    }
  }

  return cases.map((tc) => {
    const parsed = byId.get(tc.id);
    const inputDisplay = formatInputDisplay(tc.input, suite.params);
    const expectedDisplay = JSON.stringify(tc.expectedOutput);

    if (!parsed) {
      return {
        id: tc.id,
        passed: false,
        isHidden: tc.isHidden,
        inputDisplay,
        expectedDisplay,
        actualDisplay: stderr || "No output produced",
        error: stderr || "Execution did not reach this test case",
      };
    }

    if (parsed.err) {
      return {
        id: tc.id,
        passed: false,
        isHidden: tc.isHidden,
        inputDisplay,
        expectedDisplay,
        actualDisplay: `Runtime Error: ${parsed.err}`,
        stdout: parsed.out,
        error: parsed.err,
      };
    }

    let actualParsed: any;
    let parseOk = true;
    try {
      actualParsed = JSON.parse(parsed.res ?? "null");
    } catch {
      parseOk = false;
      actualParsed = parsed.res;
    }

    const passed = parseOk && deepEqual(actualParsed, tc.expectedOutput, suite.returnType);
    return {
      id: tc.id,
      passed,
      isHidden: tc.isHidden,
      inputDisplay,
      expectedDisplay,
      actualDisplay: parseOk ? JSON.stringify(actualParsed) : String(parsed.res ?? "null"),
      stdout: parsed.out,
    };
  });
}

export async function runBattleTestSuite(
  code: string,
  language: string,
  suite: BattleTestSuite,
  includeHidden: boolean
): Promise<BattleSubmissionTestSummary> {
  const casesToRun = includeHidden
    ? suite.cases
    : suite.cases.filter((c) => !c.isHidden);

  if (!casesToRun.length) {
    return { passed: 0, total: 0, executionTimeMs: 0, results: [] };
  }

  const lang = language.toLowerCase();
  let wrappedCode = "";
  if (lang === "javascript" || lang === "js") {
    wrappedCode = buildJsTsHarness(code, suite, casesToRun, false);
  } else if (lang === "typescript" || lang === "ts") {
    wrappedCode = buildJsTsHarness(code, suite, casesToRun, true);
  } else if (lang === "python" || lang === "py") {
    wrappedCode = buildPythonHarness(code, suite, casesToRun);
  } else if (lang === "cpp" || lang === "c++") {
    wrappedCode = buildCppHarness(code, suite, casesToRun);
  } else if (lang === "java") {
    wrappedCode = buildJavaHarness(code, suite, casesToRun);
  } else if (lang === "c") {
    wrappedCode = buildCHarness(code, suite, casesToRun);
  } else {
    throw new Error(`Unsupported language: ${language}`);
  }

  const execRes = await codeExecutionService.executeCode(wrappedCode, lang);

  if (execRes.exitCode !== 0 && !execRes.output.includes("__CASE_START__:")) {
    const errMsg = execRes.error || execRes.output || "Compilation or runtime failure";
    return {
      passed: 0,
      total: casesToRun.length,
      executionTimeMs: execRes.executionTime,
      compileError: errMsg,
      results: casesToRun.map((tc) => ({
        id: tc.id,
        passed: false,
        isHidden: tc.isHidden,
        inputDisplay: formatInputDisplay(tc.input, suite.params),
        expectedDisplay: JSON.stringify(tc.expectedOutput),
        actualDisplay: errMsg,
        error: errMsg,
      })),
    };
  }

  const results = parseHarnessOutput(execRes.output, execRes.error, casesToRun, suite);
  const passed = results.filter((r) => r.passed).length;

  return {
    passed,
    total: casesToRun.length,
    executionTimeMs: execRes.executionTime,
    results,
  };
}

export function calculateHybridBattleScore(
  testSummary: BattleSubmissionTestSummary,
  aiBonusScore?: number
): { score: number; breakdown: string } {
  const { passed, total, executionTimeMs, compileError } = testSummary;
  if (total === 0) {
    const fallbackScore = Math.max(0, Math.min(100, aiBonusScore ?? 0));
    return { score: fallbackScore, breakdown: `AI evaluation: ${fallbackScore}/100` };
  }

  if (compileError || passed === 0) {
    return {
      score: 0,
      breakdown: compileError
        ? `0/${total} test cases passed (Compilation/Runtime Error)`
        : `0/${total} test cases passed (0/80 test pts)`,
    };
  }

  const passRatio = passed / total;
  const testPoints = Math.round(passRatio * 80); // 0..80

  // Speed bonus: up to 10 points, scaled by pass ratio
  const rawSpeedPoints =
    executionTimeMs < 300 ? 10 : executionTimeMs < 800 ? 8 : executionTimeMs < 2000 ? 6 : 4;
  const speedPoints = Math.round(rawSpeedPoints * passRatio);

  // Quality/complexity bonus: up to 10 points (from AI review or deterministic pass bonus)
  const rawQualityPoints = aiBonusScore !== undefined ? Math.max(0, Math.min(10, aiBonusScore)) : 10;
  const qualityPoints = Math.round(rawQualityPoints * passRatio);

  const totalScore = Math.max(0, Math.min(100, testPoints + speedPoints + qualityPoints));
  const breakdown = `Passed ${passed}/${total} test cases (${testPoints}/80 pts) • Runtime ${executionTimeMs}ms (+${speedPoints}/10 speed) • Code Quality (+${qualityPoints}/10)`;
  return { score: totalScore, breakdown };
}
