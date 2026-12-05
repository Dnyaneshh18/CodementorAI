import { spawn, ChildProcess } from "child_process";
import { writeFileSync, unlinkSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { randomUUID } from "crypto";
import os from "os";
import * as esbuild from "esbuild";

export interface ExecutionResult {
  output: string;
  error: string;
  exitCode: number;
  executionTime: number;
  memoryUsage?: number;
}

export class CodeExecutionService {
  private tempDir = join(os.tmpdir(), "codementor");

  constructor() {
    // Ensure temp directory exists
    try {
      mkdirSync(this.tempDir, { recursive: true });
    } catch (error) {
      // Directory might already exist
    }
  }

  async executeCode(code: string, language: string, stdin?: string): Promise<ExecutionResult> {
    const startTime = Date.now();
    const id = randomUUID();
    const backend = (process.env.EXECUTION_BACKEND || "local").toLowerCase();

    if (backend === "judge0" && process.env.JUDGE0_URL) {
      return await this.executeViaJudge0(code, language, stdin, startTime);
    }
    if (backend === "docker") {
      return await this.executeViaDocker(code, language, id, stdin, startTime);
    }
    
    try {
      switch (language.toLowerCase()) {
        case "javascript":
        case "js":
          return await this.executeJavaScript(code, id, stdin);
        case "python":
        case "py":
          return await this.executePython(code, id, stdin);
        case "java":
          return await this.executeJava(code, id, stdin);
        case "cpp":
        case "c++":
          return await this.executeCpp(code, id, stdin);
        case "c":
          return await this.executeC(code, id, stdin);
        case "typescript":
        case "ts":
          return await this.executeTypeScript(code, id, stdin);
        default:
          throw new Error(`Unsupported language: ${language}`);
      }
    } catch (error) {
      return {
        output: "",
        error: (error as Error).message,
        exitCode: 1,
        executionTime: Date.now() - startTime
      };
    }
  }

  private async executeViaJudge0(
    code: string,
    language: string,
    stdin: string | undefined,
    startTime: number
  ): Promise<ExecutionResult> {
    const langMap: Record<string, number> = {
      c: 50,
      cpp: 54,
      "c++": 54,
      java: 62,
      javascript: 63,
      js: 63,
      python: 71,
      py: 71,
      typescript: 74,
      ts: 74,
    };
    const languageId = langMap[language.toLowerCase()];
    if (!languageId) {
      throw new Error(`Unsupported Judge0 language: ${language}`);
    }

    const baseUrl = process.env.JUDGE0_URL!.replace(/\/$/, "");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (process.env.JUDGE0_API_KEY) {
      headers["X-Auth-Token"] = process.env.JUDGE0_API_KEY;
    }

    const res = await fetch(`${baseUrl}/submissions?base64_encoded=false&wait=true`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        source_code: code,
        language_id: languageId,
        stdin: stdin || "",
        cpu_time_limit: 5,
        wall_time_limit: 15,
        memory_limit: 262144, // 256 MB
      }),
    });

    if (!res.ok) {
      throw new Error(`Judge0 request failed (${res.status}): ${await res.text()}`);
    }

    const data: any = await res.json();
    const statusId = data.status?.id ?? 3;
    const isSuccess = statusId === 3;
    const errOut = [data.compile_output, data.stderr, !isSuccess ? data.status?.description : ""]
      .filter(Boolean)
      .join("\n")
      .trim();

    return {
      output: (data.stdout || "").trim(),
      error: errOut,
      exitCode: isSuccess ? 0 : 1,
      executionTime: data.time ? Math.round(parseFloat(data.time) * 1000) : Date.now() - startTime,
      memoryUsage: data.memory ?? undefined,
    };
  }

  private async executeViaDocker(
    code: string,
    language: string,
    id: string,
    stdin: string | undefined,
    startTime: number
  ): Promise<ExecutionResult> {
    const imageMap: Record<string, { image: string; ext: string; cmd: (f: string) => string }> = {
      javascript: { image: "node:20-alpine", ext: "js", cmd: (f) => `node /work/${f}` },
      js: { image: "node:20-alpine", ext: "js", cmd: (f) => `node /work/${f}` },
      python: { image: "python:3.12-alpine", ext: "py", cmd: (f) => `python3 /work/${f}` },
      py: { image: "python:3.12-alpine", ext: "py", cmd: (f) => `python3 /work/${f}` },
      cpp: { image: "gcc:13", ext: "cpp", cmd: (f) => `g++ -O2 /work/${f} -o /tmp/a.out && /tmp/a.out` },
      "c++": { image: "gcc:13", ext: "cpp", cmd: (f) => `g++ -O2 /work/${f} -o /tmp/a.out && /tmp/a.out` },
      c: { image: "gcc:13", ext: "c", cmd: (f) => `gcc -O2 /work/${f} -o /tmp/a.out && /tmp/a.out` },
      java: { image: "eclipse-temurin:17-jdk-alpine", ext: "java", cmd: (f) => `cp /work/${f} /tmp/Main.java && javac /tmp/Main.java && java -cp /tmp Main` },
      typescript: { image: "node:20-alpine", ext: "js", cmd: (f) => `node /work/${f}` },
      ts: { image: "node:20-alpine", ext: "js", cmd: (f) => `node /work/${f}` },
    };

    const langKey = language.toLowerCase();
    const spec = imageMap[langKey];
    if (!spec) throw new Error(`Unsupported Docker language: ${language}`);

    let payloadCode = code;
    if (langKey === "typescript" || langKey === "ts") {
      const transpiled = await esbuild.transform(code, { loader: "ts", format: "cjs" });
      payloadCode = transpiled.code;
    }

    const filename = `${id}.${spec.ext}`;
    const hostFile = join(this.tempDir, filename);
    writeFileSync(hostFile, payloadCode);

    const dockerArgs = [
      "run",
      "--rm",
      "-i",
      "--network=none",
      "--cpus=0.5",
      "--memory=256m",
      "--pids-limit=64",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,exec,size=64m",
      "-v",
      `${this.tempDir}:/work:ro`,
      spec.image,
      "sh",
      "-c",
      spec.cmd(filename),
    ];

    const result = await this.runCommand("docker", dockerArgs, id, stdin);
    this.cleanup(hostFile);
    return { ...result, executionTime: Date.now() - startTime };
  }

  private async executeJavaScript(code: string, id: string, stdin?: string): Promise<ExecutionResult> {
    const startTime = Date.now();
    const file = join(this.tempDir, `${id}.js`);
    writeFileSync(file, code);
    const result = await this.runCommand("node", [file], id, stdin);
    this.cleanup(file);
    return { ...result, executionTime: Date.now() - startTime };
  }

  private async executePython(code: string, id: string, stdin?: string): Promise<ExecutionResult> {
    const startTime = Date.now();
    const file = join(this.tempDir, `${id}.py`);
    writeFileSync(file, code);
    let result = await this.runCommand("python", [file], id, stdin);
    if (result.exitCode !== 0 && /not found|not recognized/i.test(result.error)) {
      result = await this.runCommand("python3", [file], id, stdin);
    }
    this.cleanup(file);
    return { ...result, executionTime: Date.now() - startTime };
  }

  private async executeJava(code: string, id: string, stdin?: string): Promise<ExecutionResult> {
    const startTime = Date.now();
    
    try {
      // Check if the code contains a public class
      const publicClassMatch = code.match(/public\s+class\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/);
      let className: string;
      let javaCode: string;
      
      if (publicClassMatch) {
        // If there's a public class, use its name for the file
        className = publicClassMatch[1];
        javaCode = code;
      } else {
        // Otherwise, use a generated class name and wrap the code
        className = `Main_${id.replace(/[^a-zA-Z0-9_]/g, '')}`;
        javaCode = `public class ${className} {
    public static void main(String[] args) {
        ${code}
    }
}`;
      }
      
      const srcFile = join(this.tempDir, `${className}.java`);
      
      writeFileSync(srcFile, javaCode);
      
      // Compile the Java code
      const compile = await this.runCommand("javac", [srcFile], id, stdin);
      if (compile.exitCode !== 0) {
        return { 
          ...compile, 
          executionTime: Date.now() - startTime,
          error: `Compilation Error:\n${compile.error || compile.output}`
        };
      }
      
      // Run the compiled Java program
      const run = await this.runCommand(
        "java", 
        ["-cp", this.tempDir, className], 
        id, 
        stdin
      );
      
      // Clean up
      this.cleanup(srcFile);
      this.cleanup(join(this.tempDir, `${className}.class`));
      
      return { 
        ...run, 
        executionTime: Date.now() - startTime 
      };
    } catch (error) {
      return {
        output: "",
        error: `Java execution failed: ${(error as Error).message}`,
        exitCode: 1,
        executionTime: Date.now() - startTime
      };
    }
  }

  private async executeCpp(code: string, id: string, stdin?: string): Promise<ExecutionResult> {
    const startTime = Date.now();
    const srcFile = join(this.tempDir, `${id}.cpp`);
    const outFile = join(this.tempDir, process.platform === 'win32' ? `${id}.exe` : `${id}_a.out`);
    writeFileSync(srcFile, code);
    const compile = await this.runCommand("g++", ["-O2", "-static", srcFile, "-o", outFile], id, stdin);
    if (compile.exitCode !== 0) {
      this.cleanup(srcFile);
      return { ...compile, executionTime: Date.now() - startTime };
    }
    const run = await this.runCommand(outFile, [], id, stdin);
    this.cleanup(srcFile);
    this.cleanup(outFile);
    return { ...run, executionTime: Date.now() - startTime };
  }

  private async executeTypeScript(code: string, id: string, stdin?: string): Promise<ExecutionResult> {
    const startTime = Date.now();
    try {
      const transpiled = await esbuild.transform(code, { loader: "ts", format: "cjs" });
      const file = join(this.tempDir, `${id}.js`);
      writeFileSync(file, transpiled.code);
      const result = await this.runCommand("node", [file], id, stdin);
      this.cleanup(file);
      return { ...result, executionTime: Date.now() - startTime };
    } catch (err: any) {
      return {
        output: "",
        error: String(err?.message || err),
        exitCode: 1,
        executionTime: Date.now() - startTime,
      };
    }
  }

  private async executeC(code: string, id: string, stdin?: string): Promise<ExecutionResult> {
    const startTime = Date.now();
    const srcFile = join(this.tempDir, `${id}.c`);
    const outFile = join(this.tempDir, process.platform === 'win32' ? `${id}.exe` : `${id}_a.out`);
    writeFileSync(srcFile, code);
    const compile = await this.runCommand("gcc", ["-O2", "-static", srcFile, "-o", outFile], id, stdin);
    if (compile.exitCode !== 0) {
      this.cleanup(srcFile);
      return { ...compile, executionTime: Date.now() - startTime };
    }
    const run = await this.runCommand(outFile, [], id, stdin);
    this.cleanup(srcFile);
    this.cleanup(outFile);
    return { ...run, executionTime: Date.now() - startTime };
  }

  private runCommand(command: string, args: string[], id: string, stdin?: string): Promise<ExecutionResult> {
    return new Promise((resolve) => {
      const startTime = Date.now();
      let stdout = "";
      let stderr = "";
      
      const process = spawn(command, args, {
        timeout: 30000, // Increased timeout to 30 seconds for interactive programs
        stdio: ["pipe", "pipe", "pipe"]
      });

      // Handle stdin more robustly for interactive programs
      if (stdin && process.stdin) {
        try {
          // Split stdin into lines and send them when program is ready for input
          const lines = stdin.split('\n').filter(line => line.trim() !== '');
          let lineIndex = 0;
          
          // Send all inputs at once but with proper newlines
          const inputText = lines.join('\n') + '\n';
          
          // Write immediately, the OS pipe buffer will hold it until the program reads
          if (process.stdin && !process.stdin.destroyed) {
            process.stdin.write(inputText);
            process.stdin.end();
          }
        } catch (error) {
          console.error('Error writing to stdin:', error);
          try {
            process.stdin.end();
          } catch {}
        }
      } else {
        // Close stdin immediately if no input provided
        try {
          process.stdin.end();
        } catch {}
      }

      process.stdout?.on("data", (data) => {
        stdout += data.toString();
      });

      process.stderr?.on("data", (data) => {
        stderr += data.toString();
      });

      process.on("close", (code) => {
        const executionTime = Date.now() - startTime;
        resolve({
          output: stdout.trim(),
          error: stderr.trim(),
          exitCode: code || 0,
          executionTime
        });
      });

      process.on("error", (error) => {
        const executionTime = Date.now() - startTime;
        resolve({
          output: "",
          error: error.message,
          exitCode: 1,
          executionTime
        });
      });
    });
  }

  private cleanup(filepath: string): void {
    try {
      if (existsSync(filepath)) {
        unlinkSync(filepath);
      }
    } catch (error) {
      // Ignore cleanup errors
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