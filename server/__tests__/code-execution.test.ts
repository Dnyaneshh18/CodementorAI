import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { codeExecutionService as runner, nativeCompileFlags } from "../code-execution";

test("Windows native binaries avoid conflicting MinGW runtime DLLs", () => {
  assert.deepEqual(nativeCompileFlags("cpp", "win32"), ["-static", "-static-libgcc", "-static-libstdc++"]);
  assert.deepEqual(nativeCompileFlags("c", "win32"), ["-static", "-static-libgcc"]);
  assert.deepEqual(nativeCompileFlags("cpp", "linux"), []);
});

process.env.EXECUTION_BACKEND = "local";
const programs = [
  { language: "javascript", code: 'console.log("ready");process.stdin.once("data", buf => {console.log(+buf * 2);process.stdin.destroy()});' },
  { language: "typescript", code: 'const factor: number = 2; console.log("ready");process.stdin.once("data", buf => {console.log(+buf * factor);process.stdin.destroy()});' },
  { language: "python", tool: process.platform === "win32" ? "python" : "python3", code: 'print(int(input("ready")) * 2)' },
  { language: "c", tool: "gcc", code: '#include <stdio.h>\nint main(){ int n; puts("ready"); fflush(stdout); if(scanf("%d",&n)==1) printf("%d", n*2); }' },
  { language: "cpp", tool: "g++", code: '#include <iostream>\nint main(){int n; std::cout<<"ready"; std::cin>>n; std::cout<<n*2;}' },
  { language: "java", tool: "javac", code: 'public class DoubleIt { public static void main(String[] args) { System.out.println("ready"); System.out.println(2 * new java.util.Scanner(System.in).nextInt()); } }' },
];

for (const { language, code, tool } of programs) {
  const missing = tool && spawnSync(tool, ["--version"]).error;
  test(`interactive ${language} accepts input after a prompt`, { skip: missing ? `${tool} unavailable` : false }, async () => {
    const stdin = new PassThrough();
    let output = "";
    const result = await runner.executeCode(code, language, {
      stdin, signal: AbortSignal.timeout(10_000),
      onData(type, data) {
        if (type !== "output") return;
        output += data;
        if (data.includes("ready")) stdin.write("21\n");
      },
    });
    assert.equal(result.exitCode, 0, result.error);
    assert.equal(result.output, output.trim());
    assert.match(result.output, /ready\s*42/);
    assert.ok(result.executionTime > 0);
  });
}

test("TypeScript starter finishes after its answer without requiring EOF", async () => {
  const stdin = new PassThrough();
  stdin.write("Ada\n");
  const result = await runner.executeCode(runner.getTemplate("typescript"), "ts", {
    stdin, signal: AbortSignal.timeout(3000), onData() {},
  });
  assert.equal(result.exitCode, 0, result.error);
  assert.match(result.output, /Hello, Ada!/);
});

test("syntax, runtime and cancellation failures are never reported as success", async () => {
  const syntax = await runner.executeCode("let value: =", "typescript");
  assert.notEqual(syntax.exitCode, 0);
  assert.match(syntax.error, /error/i);
  const failure = await runner.executeCode('console.error("failed"); process.exitCode = 3', "js");
  assert.equal(failure.exitCode, 3);
  assert.equal(failure.error, "failed");
  const controller = new AbortController();
  const cancelled = await runner.executeCode('console.log("ready"); setInterval(()=>{}, 1000)', "javascript", {
    stdin: new PassThrough(), signal: controller.signal,
    onData(type) { if (type === "output") controller.abort(new Error("stopped")); },
  });
  assert.notEqual(cancelled.exitCode, 0);
  assert.match(cancelled.error, /stopped/);
});

test("batch input preserves blank lines and EOF", async () => {
  const result = await runner.executeCode('console.log(JSON.stringify(require("fs").readFileSync(0,"utf8")))', "js", "a\n\nb");
  assert.equal(result.output, '"a\\n\\nb"');
});
