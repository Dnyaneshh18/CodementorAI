import "dotenv/config";
import { codeExecutionService } from "../server/code-execution";
import { setCachedAnalysis } from "../server/ai-cache";
import { closeDb } from "../server/db";

const TEMPLATE_ANALYSES: Record<string, any> = {
  javascript: {
    debug: {
      correctedCode: codeExecutionService.getTemplate("javascript"),
      explanation:
        "The JavaScript factorial template is valid and handles base cases (n <= 1). Consider adding input validation for negative numbers.",
      suggestions: [
        "Guard against negative inputs (e.g., if (n < 0) throw new RangeError(...)).",
        "Use an iterative loop for large n to avoid call stack overflow.",
      ],
    },
    complexity: {
      timeComplexity: "O(n)",
      spaceComplexity: "O(n)",
      analysis: "Recursive factorial makes n calls down to the base case, taking O(n) time and O(n) call-stack space.",
    },
    concepts: {
      concepts: ["Recursion", "Base Case", "Functions", "Console Output"],
      recommendations: [
        "Implement iterative factorial to reduce space complexity from O(n) to O(1).",
        "Practice Climbing Stairs or Fibonacci Number using memoization.",
      ],
    },
  },
  typescript: {
    debug: {
      correctedCode: codeExecutionService.getTemplate("typescript"),
      explanation:
        "The TypeScript template is strongly typed and syntactically valid, combining recursive factorial with Node.js readline input.",
      suggestions: [
        "Move the `import * as readline` statement to the top of the file to follow ES module style.",
        "Add a guard for negative inputs in `factorial(n)`.",
      ],
    },
    complexity: {
      timeComplexity: "O(n)",
      spaceComplexity: "O(n)",
      analysis: "The recursive `factorial` function executes n multiplications with O(n) recursion stack depth.",
    },
    concepts: {
      concepts: ["Type Annotations", "Recursion", "Node.js Readline", "Callbacks"],
      recommendations: [
        "Wrap `rl.question` in a Promise with async/await for cleaner async input handling.",
        "Practice Two Sum in TypeScript using strict `Map<number, number>` types.",
      ],
    },
  },
  python: {
    debug: {
      correctedCode: codeExecutionService.getTemplate("python"),
      explanation:
        "The Python template is valid and properly handles `n <= 1`. Watch out for Python's default recursion limit (~1000 frames) for large n.",
      suggestions: [
        "Add type hints (`def factorial(n: int) -> int:`) for clarity.",
        "Use `math.factorial(n)` or an iterative loop for large values.",
      ],
    },
    complexity: {
      timeComplexity: "O(n)",
      spaceComplexity: "O(n)",
      analysis: "Recursive factorial performs n steps in O(n) time and uses O(n) stack frames.",
    },
    concepts: {
      concepts: ["Recursion", "Conditional Statements", "Functions", "Standard Output"],
      recommendations: [
        "Convert recursive factorial into an O(1)-space loop.",
        "Try Valid Parentheses or Palindrome Number in Battle Mode.",
      ],
    },
  },
  java: {
    debug: {
      correctedCode: codeExecutionService.getTemplate("java"),
      explanation:
        "The Java template compiles cleanly with `Main` and recursive `factorial(int n)`. Note that `int` overflows beyond 12! (use `long` or `BigInteger` for larger values).",
      suggestions: [
        "Use `long` instead of `int` to support factorials up to 20!.",
        "Validate `n < 0` with an `IllegalArgumentException`.",
      ],
    },
    complexity: {
      timeComplexity: "O(n)",
      spaceComplexity: "O(n)",
      analysis: "The recursive `factorial` method runs in O(n) time and O(n) stack space.",
    },
    concepts: {
      concepts: ["Classes & Static Methods", "Recursion", "Primitive Types", "Standard Output"],
      recommendations: [
        "Rewrite `factorial` using `BigInteger` for arbitrary-precision arithmetic.",
        "Practice Reverse Linked List or Binary Search in Java.",
      ],
    },
  },
  cpp: {
    debug: {
      correctedCode: codeExecutionService.getTemplate("cpp"),
      explanation:
        "The C++ calculator template is valid, though dividing by zero (`b == 0` when `op == '/'`) causes undefined behavior and should be guarded.",
      suggestions: [
        "Add a check `if (b == 0)` inside `case '/'` before dividing.",
        "Check `if (!(cin >> a >> op >> b))` to handle invalid non-numeric input.",
      ],
    },
    complexity: {
      timeComplexity: "O(1)",
      spaceComplexity: "O(1)",
      analysis: "Performs a constant number of arithmetic and switch-branch operations in O(1) time and O(1) memory.",
    },
    concepts: {
      concepts: ["Standard I/O Streams (cin/cout)", "Switch Statement", "Primitive Data Types", "Arithmetic Operations"],
      recommendations: [
        "Support floating-point division (`double`) and guard against division by zero.",
        "Wrap the calculator in a loop until the user chooses to quit.",
      ],
    },
  },
  c: {
    debug: {
      correctedCode: codeExecutionService.getTemplate("c"),
      explanation:
        "The C calculator template is valid and properly uses `\" %c\"` to skip leading whitespace before reading `op`, though `case '/'` should guard against `b == 0`.",
      suggestions: [
        "Check `if (b == 0)` before evaluating `a / b`.",
        "Verify `scanf` return values to ensure valid numeric input.",
      ],
    },
    complexity: {
      timeComplexity: "O(1)",
      spaceComplexity: "O(1)",
      analysis: "Executes fixed-step I/O and a switch branch in O(1) time and O(1) space.",
    },
    concepts: {
      concepts: ["Standard I/O (printf/scanf)", "Switch Statement", "Pointers (&address)", "Arithmetic Operations"],
      recommendations: [
        "Add floating-point support and division-by-zero error handling.",
        "Practice array manipulation problems like Move Zeroes or Remove Duplicates in C.",
      ],
    },
  },
};

async function main() {
  let count = 0;
  for (const [lang, payload] of Object.entries(TEMPLATE_ANALYSES)) {
    const code = codeExecutionService.getTemplate(lang);
    await setCachedAnalysis(code, lang, "all", payload);
    count++;
  }
  console.log(`Pre-seeded ${count} starter templates into ai_analysis_cache (0 LLM tokens).`);
  await closeDb();
}

main().catch(async (err) => {
  console.error("Template cache seed error:", err);
  await closeDb().catch(() => {});
  process.exit(1);
});
