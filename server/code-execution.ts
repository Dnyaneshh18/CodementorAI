import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addAbortSignal, type Readable } from "node:stream";
import * as esbuild from "esbuild";
import { enqueueExecution } from "./execution-queue";

export interface ExecutionResult {
  output: string;
  error: string;
  exitCode: number;
  executionTime: number;
  memoryUsage?: number;
}

export interface InteractiveSession {
  stdin: Readable;
  signal: AbortSignal;
  onData: (type: "output" | "stderr" | "status", data: string) => void;
}

// A string is a complete, non-interactive submission. A stream stays open until
// EOF, cancellation or process exit, including while the program is compiling.
export type ExecutionInput = string | InteractiveSession;

const TIME_LIMIT_MS = 30_000;
const OUTPUT_LIMIT = 1024 * 1024;
const judge0Languages = { javascript: 63, python: 71, typescript: 74, c: 50, cpp: 54, java: 62 };
type Language = keyof typeof judge0Languages;

export function normalizeLanguage(name: string): Language | undefined {
  const lang = name.toLowerCase();
  switch (lang) {
    case "js": return "javascript";
    case "ts": return "typescript";
    case "py": return "python";
    case "c++": return "cpp";
    default: return Object.hasOwn(judge0Languages, lang) ? lang as Language : undefined;
  }
}

interface Program {
  source: string;
  filename: string;
  image: string;
  compile?: string[];
  run: string[];
}

// Node's piped stdin can keep a process alive even after readline.close().
// Release a paused pipe, but keep an active reader alive for the next question.
// A preload keeps the user's source, line numbers and module entry point intact.
const nodeConsole = `
  process.stdin.on("pause", () => process.stdin.unref?.());
  process.stdin.on("resume", () => process.stdin.ref?.());
`;

// MinGW's dynamically linked runtime DLLs can be shadowed by unrelated copies
// earlier on Windows PATH (for example, PostgreSQL's libwinpthread). Static
// runtime linking makes the submitted binary independent of that PATH ordering.
export function nativeCompileFlags(language: "c" | "cpp", platform = process.platform): string[] {
  if (platform !== "win32") return [];
  return language === "cpp"
    ? ["-static", "-static-libgcc", "-static-libstdc++"]
    : ["-static", "-static-libgcc"];
}

// Local and container runs use exactly the same source preparation and commands.
async function prepareProgram(code: string, language: Language, docker: boolean, interactive: boolean): Promise<Program> {
  switch (language) {
    case "javascript":
    case "typescript": {
      const source = language === "typescript"
        ? (await esbuild.transform(code, { loader: "ts", format: "cjs", sourcefile: "main.ts" })).code
        : code;
      const args = interactive ? ["--import", `data:text/javascript,${encodeURIComponent(nodeConsole)}`] : [];
      return { source, filename: "main.cjs", image: "node:20-alpine", run: ["node", ...args, "main.cjs"] };
    }
    case "python": {
      const python = !docker && process.platform === "win32" ? "python" : "python3";
      return { source: code, filename: "main.py", image: "python:3.12-alpine", run: [python, "-u", "main.py"] };
    }
    case "java": {
      const declared = code.match(/\bpublic\s+(?:(?:final|abstract)\s+)*class\s+([\w$]+)/)
        ?? code.match(/\bclass\s+([\w$]+)/);
      const name = declared?.[1] ?? "Main";
      const source = declared ? code : `public class Main { public static void main(String[] args) {\n${code}\n} }`;
      return {
        source, filename: `${name}.java`, image: "eclipse-temurin:17-jdk-alpine",
        compile: ["javac", "-encoding", "UTF-8", `${name}.java`], run: ["java", "-cp", ".", name],
      };
    }
    case "c":
    case "cpp": {
      const filename = `main.${language}`;
      const binary = !docker && process.platform === "win32" ? "program.exe" : "program";
      const run = [`./${binary}`];
      // With piped stdin, libc otherwise buffers prompts until after scanf returns.
      if (language === "c" && interactive && (docker || existsSync("/usr/bin/stdbuf"))) run.unshift("stdbuf", "-o0");
      return {
        source: code, filename, image: "gcc:13",
        compile: [language === "cpp" ? "g++" : "gcc", ...nativeCompileFlags(language), "-O2", filename, "-o", binary, "-lm"], run,
      };
    }
  }
}

function emit(input: ExecutionInput, type: Parameters<InteractiveSession["onData"]>[0], data: string) {
  if (typeof input !== "string" && data) input.onData(type, data);
}

function runCommand(
  command: string[], cwd: string | undefined, input: ExecutionInput, signal: AbortSignal, prefix = ""
): Promise<ExecutionResult> {
  return new Promise((resolve) => {
    signal.throwIfAborted();
    const started = Date.now();
    const [executable, ...args] = command;
    const child = spawn(executable, args, {
      cwd, signal, killSignal: "SIGKILL", stdio: "pipe",
      // Submitted code must not inherit the API's database and provider settings.
      env: cwd ? {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JAVA_HOME: process.env.JAVA_HOME,
        LANG: "C.UTF-8", HOME: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd,
      } : process.env,
    });
    let output = "";
    let error = "";
    let failure = "";
    const receive = (type: "output" | "stderr", data: string) => {
      if (failure) return;
      if (output.length + error.length + data.length > OUTPUT_LIMIT) {
        failure = "Output limit exceeded.";
        child.kill("SIGKILL");
        return;
      }
      if (type === "output") output += data;
      else error += data;
      emit(input, type, data);
    };
    child.stdout.setEncoding("utf8").on("data", (data) => receive("output", data));
    child.stderr.setEncoding("utf8").on("data", (data) => receive("stderr", data));
    child.on("error", (err) => { failure = err.message; });
    // Programs may exit without reading all of their input (EPIPE).
    child.stdin.on("error", () => {});
    if (prefix) child.stdin.write(prefix);
    if (typeof input === "string") child.stdin.end(input);
    else input.stdin.pipe(child.stdin);

    child.once("close", (code, killedBy) => {
      if (typeof input !== "string") input.stdin.unpipe(child.stdin);
      if (signal.aborted) failure = signal.reason.message;
      if (!failure && killedBy) failure = `Process terminated (${killedBy}).`;
      if (failure) {
        error += `\n${failure}`;
        emit(input, "stderr", `\n${failure}\n`);
      }
      resolve({
        output: output.trim(), error: error.trim(), exitCode: failure ? 1 : (code ?? 1),
        executionTime: Date.now() - started,
      });
    });
  });
}

async function executeLocal(program: Program, input: ExecutionInput, signal: AbortSignal) {
  // Identically named Java classes and binaries in concurrent runs cannot collide.
  const cwd = await mkdtemp(join(tmpdir(), "codementor-"));
  try {
    await writeFile(join(cwd, program.filename), program.source);
    if (program.compile) {
      emit(input, "status", "Compiling...\n");
      const compiled = await runCommand(program.compile, cwd, "", signal);
      if (compiled.exitCode !== 0) {
        const error = `Compilation Error:\n${compiled.error || compiled.output}`;
        emit(input, "stderr", error);
        return { ...compiled, error };
      }
    }
    return await runCommand(program.run, cwd, input, signal);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function executeDocker(program: Program, input: ExecutionInput, signal: AbortSignal) {
  // A sibling Docker daemon cannot bind-mount files in the worker's filesystem.
  // Send one encoded source line, followed by the program's own (possibly live) stdin.
  const name = `codementor-${randomUUID()}`;
  const args = [
    "docker", "run", "--rm", "-i", "--name", name, "--network=none", "--cpus=0.5",
    "--memory=256m", "--pids-limit=64", "--read-only", "--tmpfs", "/tmp:rw,exec,size=64m",
    "--workdir", "/tmp", program.image, "sh", "-c",
  ];
  const script = [
    'IFS= read -r src', 'printf %s "$src" | base64 -d > "$1"', 'shift',
    ...(program.compile ? [
      program.compile.map((_, i) => `"$${i + 1}"`).join(" ") + " </dev/null", `shift ${program.compile.length}`,
    ] : []),
    'exec "$@"',
  ].join(" && ");
  args.push(script, "sh", program.filename, ...(program.compile ?? []), ...program.run);
  try {
    return await runCommand(args, undefined, input, signal, Buffer.from(program.source).toString("base64") + "\n");
  } finally {
    if (signal.aborted) spawn("docker", ["rm", "-f", name], { stdio: "ignore" }).on("error", () => {});
  }
}

async function executeJudge0(code: string, language: Language, input: ExecutionInput, signal: AbortSignal) {
  const baseUrl = process.env.JUDGE0_URL?.replace(/\/$/, "");
  if (!baseUrl) throw new Error("JUDGE0_URL is required for the Judge0 backend.");
  let stdin = "";
  if (typeof input === "string") stdin = input;
  else {
    // Judge0 accepts a complete input, not a stream. Never silently run locally.
    input.onData("status", "Judge0: enter any input, then send EOF to run.\n");
    for await (const chunk of addAbortSignal(signal, input.stdin)) stdin += chunk;
  }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (process.env.JUDGE0_API_KEY) headers["X-Auth-Token"] = process.env.JUDGE0_API_KEY;
  const res = await fetch(`${baseUrl}/submissions?base64_encoded=false&wait=true`, {
    method: "POST", headers, signal,
    body: JSON.stringify({
      source_code: code, language_id: judge0Languages[language], stdin,
      cpu_time_limit: 5, wall_time_limit: 15, memory_limit: 262144,
    }),
  });
  if (!res.ok) throw new Error(`Judge0 request failed (${res.status}).`);
  const data = await res.json();
  const success = data.status?.id === 3;
  const output = (data.stdout || "").trim();
  const error = [data.compile_output, data.stderr, !success && data.status?.description].filter(Boolean).join("\n").trim();
  emit(input, "output", output);
  emit(input, "stderr", error);
  return {
    output, error, exitCode: success ? 0 : 1, memoryUsage: data.memory ?? undefined,
    executionTime: Math.round(Number(data.time) * 1000),
  };
}

export class CodeExecutionService {
  async executeCode(code: string, language: string, input: ExecutionInput = ""): Promise<ExecutionResult> {
    const backend = (process.env.EXECUTION_BACKEND || "local").toLowerCase();
    if (backend === "redis") return enqueueExecution(code, language, input);
    return this.executeDirect(code, language, input, backend);
  }

  async executeDirect(
    code: string, language: string, input: ExecutionInput, backend: string, deadline?: AbortSignal
  ): Promise<ExecutionResult> {
    const started = Date.now();
    const signals = [AbortSignal.timeout(TIME_LIMIT_MS)];
    if (deadline) signals.push(deadline);
    if (typeof input !== "string") signals.push(input.signal);
    const signal = AbortSignal.any(signals);
    try {
      const lang = normalizeLanguage(language);
      if (!lang) throw new Error(`Unsupported language: ${language}`);
      if (backend === "judge0") {
        const result = await executeJudge0(code, lang, input, signal);
        return { ...result, executionTime: result.executionTime || Date.now() - started };
      }
      if (backend !== "local" && backend !== "docker") throw new Error(`Unknown execution backend: ${backend}`);
      const program = await prepareProgram(code, lang, backend === "docker", typeof input !== "string");
      const result = await (backend === "docker" ? executeDocker : executeLocal)(program, input, signal);
      return { ...result, executionTime: Math.max(1, Date.now() - started) };
    } catch (err) {
      const error = signal.aborted ? signal.reason.message : err instanceof Error ? err.message : String(err);
      emit(input, "stderr", error);
      return { output: "", error, exitCode: 1, executionTime: Math.max(1, Date.now() - started) };
    }
  }

  // Get language-specific template code
  getTemplate(language: string): string {
    switch (language.toLowerCase()) {
      case "javascript":
        return `// JavaScript Code
console.log("Hello, CodeMentor AI!");

// Example: Calculate factorial
function factorial(n) {
    if (n <= 1) return 1;
    return n * factorial(n - 1);
}

console.log("Factorial of 5:", factorial(5));`;

      case "python":
        return `# Python Code
print("Hello, CodeMentor AI!")

# Example: Calculate factorial
def factorial(n):
    if n <= 1:
        return 1
    return n * factorial(n - 1)

print("Factorial of 5:", factorial(5))`;

      case "java":
        return `public class Main {
    public static void main(String[] args) {
        System.out.println("Hello, CodeMentor AI!");
        
        // Example: Calculate factorial
        System.out.println("Factorial of 5: " + factorial(5));
    }
    
    public static int factorial(int n) {
        if (n <= 1) return 1;
        return n * factorial(n - 1);
    }
}`;

      case "cpp":
        return `#include <iostream>
using namespace std;

int main() {
    cout << "Hello, CodeMentor AI!" << endl;
    
    // Example: Simple calculator
    int a, b;
    char op;
    
    cout << "Enter first number: ";
    cin >> a;
    cout << "Enter operator (+, -, *, /): ";
    cin >> op;
    cout << "Enter second number: ";
    cin >> b;
    
    switch(op) {
        case '+': cout << "Result: " << a + b << endl; break;
        case '-': cout << "Result: " << a - b << endl; break;
        case '*': cout << "Result: " << a * b << endl; break;
        case '/': cout << "Result: " << a / b << endl; break;
        default: cout << "Invalid operator!" << endl;
    }
    
    return 0;
}`;

      case "c":
        return `#include <stdio.h>

int main() {
    printf("Hello, CodeMentor AI!\\n");
    
    // Example: Simple calculator
    int a, b;
    char op;
    
    printf("Enter first number: ");
    scanf("%d", &a);
    printf("Enter operator (+, -, *, /): ");
    scanf(" %c", &op);
    printf("Enter second number: ");
    scanf("%d", &b);
    
    switch(op) {
        case '+': printf("Result: %d\\n", a + b); break;
        case '-': printf("Result: %d\\n", a - b); break;
        case '*': printf("Result: %d\\n", a * b); break;
        case '/': printf("Result: %d\\n", a / b); break;
        default: printf("Invalid operator!\\n");
    }
    
    return 0;
}`;

      case "typescript":
        return `// TypeScript Code
console.log("Hello, CodeMentor AI!");

// Example: Calculate factorial with types
function factorial(n: number): number {
    if (n <= 1) return 1;
    return n * factorial(n - 1);
}

console.log("Factorial of 5:", factorial(5));

// Example: Interactive input (Node.js)
import * as readline from 'readline';

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

rl.question('Enter your name: ', (name) => {
    console.log(\`Hello, \${name}!\`);
    rl.close();
});`;

      default:
        return `// Write your code here
console.log("Hello, CodeMentor AI!");`;
    }
  }
}

export const codeExecutionService = new CodeExecutionService();