import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeLocally } from "../local-analyzer";

for (const [language, code, expected] of [
  ["python", "for i in range(n):\n    print(i)\nfor j in range(n):\n    print(j)", "O(n)"],
  ["python", "d = {}\nfor i in seq:\n    if i:\n        for j in seq:\n            d[j] = i\nfor k in seq: pass", "O(n^2)"],
  ["py", "pairs = [(i,j) for i in a for j in b]", "O(n^2)"],
  ["js", "for(let i=0;i<n;i++){for(let j=0;j<n;j++){sum++;}}", "O(n^2)"],
  ["javascript", "for(const x of xs) run(x); for(const x of xs) run(x);", "O(n)"],
  ["typescript", "for (const i of xs) if (i) while (ready()) work(i)", "O(n^2)"],
  ["javascript", "const s = 'for (let x of a) { sort() }'; /* while (true) */", "O(1)"],
  ["python", "def f(n):\n    # while True\n    print('for x in range(n)')\nf(10)", "O(1)"],
  ["cpp", "int main(){ for (auto x : xs) for(auto y : ys) sum++; }", "O(n^2)"],
  ["c", "do { n--; } while(n > 0); while(m > 0) m--;", "O(n)"],
  ["java", "for (int i : nums) { for (int j : nums) f(i,j); }", "O(n^2)"],
  ["javascript", "for(const x of xs) x.sort();", "O(n^2 log n)"],
  ["python", "ordered = sorted(items)", "O(n log n)"],
]) {
  test(`local ${language} ${expected}: ${code.slice(0, 26)}`, () => {
    const result = analyzeLocally(code, language);
    assert.equal(result.complexity.timeComplexity, expected);
    assert.equal(result.canServeDirectly, true);
    assert.match(result.complexity.analysis, /estimate/i);
  });
}

test("incomplete syntax and recursion are not authoritative local analyses", () => {
  assert.equal(analyzeLocally("for (let i=", "js").canServeDirectly, false);
  assert.equal(analyzeLocally("def f(n): return f(n-1)", "python").canServeDirectly, false);
});
