import "dotenv/config";
import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, closeDb } from "../server/db";
import {
  users,
  problemBank,
  bugHunts,
  ioChallenges,
  ghostReplays,
  type BugHuntVariantsMap,
  type GhostReplayEvent,
  type IoSampleInteraction,
} from "@shared/schema";

function utcDateOffset(daysOffset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

const BUG_HUNT_SEEDS: Array<{
  title: string;
  language: string;
  buggyCode: string;
  expectedOutput: string;
  solutionHint: string;
  offset: number;
  difficulty: string;
  variantsJson: BugHuntVariantsMap;
}> = [
  {
    title: "Off-by-One Loop Sum",
    language: "python",
    expectedOutput: "30",
    offset: 0,
    difficulty: "easy",
    solutionHint: "Check the upper bound of range(). Right now the last element (10) is skipped.",
    buggyCode: `nums = [2, 4, 6, 8, 10]
total = 0
for i in range(len(nums) - 1):
    total += nums[i]
print(total)`,
    variantsJson: {
      python: {
        buggyCode: `nums = [2, 4, 6, 8, 10]
total = 0
for i in range(len(nums) - 1):
    total += nums[i]
print(total)`,
        solutionHint: "Check the upper bound of range(). Right now the last element (10) is skipped.",
      },
      javascript: {
        buggyCode: `const nums = [2, 4, 6, 8, 10];
let total = 0;
for (let i = 0; i < nums.length - 1; i++) {
  total += nums[i];
}
console.log(total);`,
        solutionHint: "The loop stops at nums.length - 1, skipping the last element (10). Use i < nums.length.",
      },
      typescript: {
        buggyCode: `const nums: number[] = [2, 4, 6, 8, 10];
let total: number = 0;
for (let i = 0; i < nums.length - 1; i++) {
  total += nums[i];
}
console.log(total);`,
        solutionHint: "The loop stops at nums.length - 1, skipping the last element (10). Use i < nums.length.",
      },
      java: {
        buggyCode: `public class Main {
    public static void main(String[] args) {
        int[] nums = {2, 4, 6, 8, 10};
        int total = 0;
        for (int i = 0; i < nums.length - 1; i++) {
            total += nums[i];
        }
        System.out.println(total);
    }
}`,
        solutionHint: "The loop stops at nums.length - 1, skipping 10. Use i < nums.length.",
      },
      cpp: {
        buggyCode: `#include <iostream>
#include <vector>
using namespace std;

int main() {
    vector<int> nums = {2, 4, 6, 8, 10};
    int total = 0;
    for (int i = 0; i < (int)nums.size() - 1; i++) {
        total += nums[i];
    }
    cout << total << endl;
    return 0;
}`,
        solutionHint: "The loop stops at nums.size() - 1, skipping 10. Use i < nums.size().",
      },
      c: {
        buggyCode: `#include <stdio.h>

int main() {
    int nums[] = {2, 4, 6, 8, 10};
    int n = 5;
    int total = 0;
    for (int i = 0; i < n - 1; i++) {
        total += nums[i];
    }
    printf("%d\\n", total);
    return 0;
}`,
        solutionHint: "The loop stops at n - 1, skipping 10. Use i < n.",
      },
    },
  },
  {
    title: "Broken Even Counter",
    language: "javascript",
    expectedOutput: "4",
    offset: 1,
    difficulty: "easy",
    solutionHint: "Two bugs: loop condition goes past the end, and the modulo check counts odd numbers instead of even.",
    buggyCode: `const nums = [1, 2, 3, 4, 5, 6, 7, 8];
let count = 0;
for (let i = 0; i <= nums.length; i++) {
  if (nums[i] % 2 === 1) {
    count++;
  }
}
console.log(count);`,
    variantsJson: {
      javascript: {
        buggyCode: `const nums = [1, 2, 3, 4, 5, 6, 7, 8];
let count = 0;
for (let i = 0; i <= nums.length; i++) {
  if (nums[i] % 2 === 1) {
    count++;
  }
}
console.log(count);`,
        solutionHint: "Two bugs: use i < nums.length and check nums[i] % 2 === 0 to count even numbers.",
      },
      typescript: {
        buggyCode: `const nums: number[] = [1, 2, 3, 4, 5, 6, 7, 8];
let count: number = 0;
for (let i = 0; i <= nums.length; i++) {
  if (nums[i] % 2 === 1) {
    count++;
  }
}
console.log(count);`,
        solutionHint: "Two bugs: use i < nums.length and check nums[i] % 2 === 0 to count even numbers.",
      },
      python: {
        buggyCode: `nums = [1, 2, 3, 4, 5, 6, 7, 8]
count = 0
for i in range(len(nums) + 1):
    if nums[i] % 2 == 1:
        count += 1
print(count)`,
        solutionHint: "Two bugs: range(len(nums) + 1) causes IndexError, and % 2 == 1 counts odds instead of evens (% 2 == 0).",
      },
      java: {
        buggyCode: `public class Main {
    public static void main(String[] args) {
        int[] nums = {1, 2, 3, 4, 5, 6, 7, 8};
        int count = 0;
        for (int i = 0; i <= nums.length; i++) {
            if (nums[i] % 2 == 1) {
                count++;
            }
        }
        System.out.println(count);
    }
}`,
        solutionHint: "Two bugs: i <= nums.length throws ArrayIndexOutOfBoundsException, and % 2 == 1 counts odds instead of evens.",
      },
      cpp: {
        buggyCode: `#include <iostream>
#include <vector>
using namespace std;

int main() {
    vector<int> nums = {1, 2, 3, 4, 5, 6, 7, 8};
    int count = 0;
    for (int i = 0; i <= (int)nums.size(); i++) {
        if (nums[i] % 2 == 1) {
            count++;
        }
    }
    cout << count << endl;
    return 0;
}`,
        solutionHint: "Two bugs: use i < (int)nums.size() and check nums[i] % 2 == 0 for even numbers.",
      },
      c: {
        buggyCode: `#include <stdio.h>

int main() {
    int nums[] = {1, 2, 3, 4, 5, 6, 7, 8};
    int n = 8;
    int count = 0;
    for (int i = 0; i <= n; i++) {
        if (nums[i] % 2 == 1) {
            count++;
        }
    }
    printf("%d\\n", count);
    return 0;
}`,
        solutionHint: "Two bugs: use i < n to avoid out-of-bounds read, and check nums[i] % 2 == 0 for even numbers.",
      },
    },
  },
  {
    title: "Integer Division Average",
    language: "cpp",
    expectedOutput: "3.5",
    offset: 2,
    difficulty: "easy",
    solutionHint: "Dividing two ints truncates before assignment. Divide by 2.0 instead.",
    buggyCode: `#include <iostream>
#include <iomanip>
using namespace std;

int main() {
    int a = 5, b = 2;
    double avg = (a + b) / 2;
    cout << fixed << setprecision(1) << avg << endl;
    return 0;
}`,
    variantsJson: {
      cpp: {
        buggyCode: `#include <iostream>
#include <iomanip>
using namespace std;

int main() {
    int a = 5, b = 2;
    double avg = (a + b) / 2;
    cout << fixed << setprecision(1) << avg << endl;
    return 0;
}`,
        solutionHint: "Dividing two ints truncates before assignment. Divide by 2.0 instead.",
      },
      c: {
        buggyCode: `#include <stdio.h>

int main() {
    int a = 5, b = 2;
    double avg = (a + b) / 2;
    printf("%.1f\\n", avg);
    return 0;
}`,
        solutionHint: "Integer division drops the .5 remainder. Use (a + b) / 2.0.",
      },
      java: {
        buggyCode: `public class Main {
    public static void main(String[] args) {
        int a = 5, b = 2;
        double avg = (a + b) / 2;
        System.out.printf("%.1f%n", avg);
    }
}`,
        solutionHint: "Integer division drops .5 before assigning to double. Divide by 2.0.",
      },
      python: {
        buggyCode: `a = 5
b = 2
avg = (a + b) // 2
print(f"{avg:.1f}")`,
        solutionHint: "Floor division (//) truncates decimals in Python. Use single slash / instead.",
      },
      javascript: {
        buggyCode: `const a = 5, b = 2;
const avg = Math.floor((a + b) / 2);
console.log(avg.toFixed(1));`,
        solutionHint: "Math.floor drops the .5 decimal. Remove Math.floor().",
      },
      typescript: {
        buggyCode: `const a: number = 5;
const b: number = 2;
const avg: number = Math.floor((a + b) / 2);
console.log(avg.toFixed(1));`,
        solutionHint: "Math.floor drops the .5 decimal. Remove Math.floor().",
      },
    },
  },
  {
    title: "Reversed String Palindrome Check",
    language: "java",
    expectedOutput: "true",
    offset: 3,
    difficulty: "easy",
    solutionHint: "Look closely at the loop condition: index 0 ('r') is never added to rev.",
    buggyCode: `public class Main {
    public static void main(String[] args) {
        String s = "racecar";
        String rev = "";
        for (int i = s.length() - 1; i > 0; i--) {
            rev += s.charAt(i);
        }
        System.out.println(s.equals(rev));
    }
}`,
    variantsJson: {
      java: {
        buggyCode: `public class Main {
    public static void main(String[] args) {
        String s = "racecar";
        String rev = "";
        for (int i = s.length() - 1; i > 0; i--) {
            rev += s.charAt(i);
        }
        System.out.println(s.equals(rev));
    }
}`,
        solutionHint: "Use i >= 0 so index 0 ('r') is included in rev.",
      },
      python: {
        buggyCode: `s = "racecar"
rev = ""
for i in range(len(s) - 1, 0, -1):
    rev += s[i]
print(str(s == rev).lower())`,
        solutionHint: "range(..., 0, -1) stops before index 0. Use stop = -1.",
      },
      javascript: {
        buggyCode: `const s = "racecar";
let rev = "";
for (let i = s.length - 1; i > 0; i--) {
  rev += s[i];
}
console.log(s === rev);`,
        solutionHint: "Use i >= 0 so the first character at index 0 is included.",
      },
      typescript: {
        buggyCode: `const s: string = "racecar";
let rev: string = "";
for (let i = s.length - 1; i > 0; i--) {
  rev += s[i];
}
console.log(s === rev);`,
        solutionHint: "Use i >= 0 so the first character at index 0 is included.",
      },
      cpp: {
        buggyCode: `#include <iostream>
#include <string>
using namespace std;

int main() {
    string s = "racecar";
    string rev = "";
    for (int i = (int)s.size() - 1; i > 0; i--) {
        rev += s[i];
    }
    cout << (s == rev ? "true" : "false") << endl;
    return 0;
}`,
        solutionHint: "Use i >= 0 so index 0 is added to rev.",
      },
      c: {
        buggyCode: `#include <stdio.h>
#include <string.h>

int main() {
    const char *s = "racecar";
    int n = (int)strlen(s);
    char rev[32];
    int k = 0;
    for (int i = n - 1; i > 0; i--) {
        rev[k++] = s[i];
    }
    rev[k] = '\\0';
    printf("%s\\n", strcmp(s, rev) == 0 ? "true" : "false");
    return 0;
}`,
        solutionHint: "Use i >= 0 so s[0] is copied into rev.",
      },
    },
  },
  {
    title: "Mutated Sort Comparator",
    language: "typescript",
    expectedOutput: "1,2,5,10,30",
    offset: 4,
    difficulty: "medium",
    solutionHint: "Array.prototype.sort() sorts strings lexicographically by default. Pass a numeric comparator (a, b) => a - b.",
    buggyCode: `const scores: number[] = [10, 2, 30, 5, 1];
scores.sort();
console.log(scores.join(","));`,
    variantsJson: {
      typescript: {
        buggyCode: `const scores: number[] = [10, 2, 30, 5, 1];
scores.sort();
console.log(scores.join(","));`,
        solutionHint: "sort() compares strings by default. Use scores.sort((a, b) => a - b).",
      },
      javascript: {
        buggyCode: `const scores = [10, 2, 30, 5, 1];
scores.sort();
console.log(scores.join(","));`,
        solutionHint: "sort() compares strings by default. Use scores.sort((a, b) => a - b).",
      },
      python: {
        buggyCode: `scores = [10, 2, 30, 5, 1]
scores.sort(key=str)
print(",".join(map(str, scores)))`,
        solutionHint: "key=str sorts alphabetically ('10' before '2'). Remove key=str.",
      },
      java: {
        buggyCode: `import java.util.*;

public class Main {
    public static void main(String[] args) {
        Integer[] scores = {10, 2, 30, 5, 1};
        Arrays.sort(scores, Comparator.comparing(String::valueOf));
        for (int i = 0; i < scores.length; i++) {
            System.out.print(scores[i] + (i + 1 < scores.length ? "," : ""));
        }
        System.out.println();
    }
}`,
        solutionHint: "Comparator.comparing(String::valueOf) sorts as strings. Use Arrays.sort(scores).",
      },
      cpp: {
        buggyCode: `#include <iostream>
#include <vector>
#include <algorithm>
#include <string>
using namespace std;

int main() {
    vector<int> scores = {10, 2, 30, 5, 1};
    sort(scores.begin(), scores.end(), [](int a, int b) {
        return to_string(a) < to_string(b);
    });
    for (int i = 0; i < (int)scores.size(); i++) {
        cout << scores[i] << (i + 1 < (int)scores.size() ? "," : "");
    }
    cout << endl;
    return 0;
}`,
        solutionHint: "The comparator sorts numerically as strings. Compare a < b directly (or remove the lambda).",
      },
      c: {
        buggyCode: `#include <stdio.h>
#include <stdlib.h>

int cmp(const void *a, const void *b) {
    return *(const int *)b - *(const int *)a;
}

int main() {
    int scores[] = {10, 2, 30, 5, 1};
    int n = 5;
    qsort(scores, n, sizeof(int), cmp);
    for (int i = 0; i < n; i++) {
        printf("%d%s", scores[i], i + 1 < n ? "," : "");
    }
    printf("\\n");
    return 0;
}`,
        solutionHint: "cmp sorts descending (b - a). Swap to ascending order (a - b).",
      },
    },
  },
];

async function seedFeatures() {
  console.log("Seeding Phase 0 features (with multi-language bug hunt variants)...");

  // 1. Ensure non-login baseline user for seeded ghost replays
  const ghostUsername = "ghost_bot";
  let [ghostUser] = await db.select().from(users).where(eq(users.username, ghostUsername));
  if (!ghostUser) {
    const unusablePassword = `!disabled.${randomBytes(32).toString("hex")}`;
    [ghostUser] = await db
      .insert(users)
      .values({
        username: ghostUsername,
        email: "ghost-bot@codementor.local",
        password: unusablePassword,
        level: 5,
        xp: 0,
        streak: 0,
      })
      .onConflictDoNothing()
      .returning();
    if (!ghostUser) {
      [ghostUser] = await db.select().from(users).where(eq(users.username, ghostUsername));
    }
  }

  // 2. Seed/update 5 daily bug_hunts with all 6 language variants (non-destructive)
  for (const hunt of BUG_HUNT_SEEDS) {
    const [existing] = await db
      .select()
      .from(bugHunts)
      .where(eq(bugHunts.title, hunt.title));

    if (existing) {
      await db
        .update(bugHunts)
        .set({ variantsJson: hunt.variantsJson })
        .where(eq(bugHunts.id, existing.id));
    } else {
      await db
        .insert(bugHunts)
        .values({
          title: hunt.title,
          language: hunt.language,
          buggyCode: hunt.buggyCode,
          expectedOutput: hunt.expectedOutput,
          solutionHint: hunt.solutionHint,
          variantsJson: hunt.variantsJson,
          activeDate: utcDateOffset(hunt.offset),
          difficulty: hunt.difficulty,
        })
        .onConflictDoNothing({ target: bugHunts.activeDate });
    }
  }

  // 3. Seed 3 interactive IO challenges (idempotent on title)
  const ioSeeds: Array<{
    title: string;
    prompt: string;
    language: string;
    starterCode: string;
    sampleInteractionsJson: IoSampleInteraction[];
    timeLimitSec: number;
  }> = [
    {
      title: "ATM Menu Simulator",
      prompt:
        "Build an interactive CLI ATM starting with balance 1000. Loop on a menu: (1) Check Balance, (2) Deposit amount, (3) Withdraw amount (reject if > balance), (4) Exit.",
      language: "python",
      starterCode: `balance = 1000
while True:
    print("\\n1. Balance  2. Deposit  3. Withdraw  4. Exit")
    choice = input("Choose option: ").strip()
    if choice == "1":
        print(f"Balance: {balance}")
    elif choice == "2":
        # TODO: read deposit amount, validate > 0, update balance
        pass
    elif choice == "3":
        # TODO: read withdrawal amount, reject insufficient funds
        pass
    elif choice == "4":
        print("Goodbye!")
        break
    else:
        print("Invalid choice")`,
      sampleInteractionsJson: [
        { role: "system", text: "1. Balance  2. Deposit  3. Withdraw  4. Exit" },
        { role: "user", text: "2" },
        { role: "output", text: "Deposit amount: " },
        { role: "user", text: "500" },
        { role: "output", text: "New Balance: 1500" },
        { role: "user", text: "4" },
        { role: "output", text: "Goodbye!" },
      ],
      timeLimitSec: 300,
    },
    {
      title: "Number Guessing Game",
      prompt:
        "Read a secret integer target (default 42), then interactively ask the player for guesses until they match it. Print 'Too low', 'Too high', or 'Correct in X tries!'.",
      language: "python",
      starterCode: `secret = 42
attempts = 0
while True:
    guess_raw = input("Enter your guess: ").strip()
    # TODO: convert guess_raw to int, increment attempts, print hint or win message
    break`,
      sampleInteractionsJson: [
        { role: "output", text: "Enter your guess: " },
        { role: "user", text: "25" },
        { role: "output", text: "Too low" },
        { role: "output", text: "Enter your guess: " },
        { role: "user", text: "50" },
        { role: "output", text: "Too high" },
        { role: "output", text: "Enter your guess: " },
        { role: "user", text: "42" },
        { role: "output", text: "Correct in 3 tries!" },
      ],
      timeLimitSec: 300,
    },
    {
      title: "Student Grade Calculator CLI",
      prompt:
        "Interactively read subject scores one by one until the user types 'done'. Print the count of scores, average rounded to 2 decimals, and letter grade (A >= 90, B >= 80, C >= 70, D >= 60, F < 60).",
      language: "python",
      starterCode: `scores = []
while True:
    entry = input("Enter score (or 'done'): ").strip()
    if entry.lower() == "done":
        break
    # TODO: parse float score, validate 0..100, append to scores

# TODO: compute average and print letter grade`,
      sampleInteractionsJson: [
        { role: "output", text: "Enter score (or 'done'): " },
        { role: "user", text: "92" },
        { role: "output", text: "Enter score (or 'done'): " },
        { role: "user", text: "84" },
        { role: "output", text: "Enter score (or 'done'): " },
        { role: "user", text: "done" },
        { role: "output", text: "Count: 2 | Average: 88.00 | Grade: B" },
      ],
      timeLimitSec: 300,
    },
  ];

  for (const ch of ioSeeds) {
    await db.insert(ioChallenges).values(ch).onConflictDoNothing({ target: ioChallenges.title });
  }

  // 4. Seed 2 baseline ghost_replays tied to existing problem_bank rows
  const preferredProblems = await db
    .select()
    .from(problemBank)
    .where(inArray(problemBank.title, ["Two Sum", "Valid Parentheses"]));
  const targetProblems =
    preferredProblems.length >= 2
      ? preferredProblems.slice(0, 2)
      : await db.select().from(problemBank).limit(2);

  if (targetProblems.length === 0) {
    console.warn("No problem_bank rows found; skipping baseline ghost_replays.");
  } else {
    const existingGhosts = await db
      .select()
      .from(ghostReplays)
      .where(eq(ghostReplays.userId, ghostUser.id));

    const existingProblemIds = new Set(existingGhosts.map((g) => g.problemId));

    const ghostTemplates: Array<{ events: GhostReplayEvent[]; durationSec: number; language: string }> = [
      {
        language: "javascript",
        durationSec: 45,
        events: [
          { t: 0, code: "function twoSum(nums, target) {\n  \n}" },
          { t: 8000, code: "function twoSum(nums, target) {\n  const seen = new Map();\n}" },
          { t: 18000, code: "function twoSum(nums, target) {\n  const seen = new Map();\n  for (let i = 0; i < nums.length; i++) {\n    const need = target - nums[i];\n  }\n}" },
          { t: 32000, code: "function twoSum(nums, target) {\n  const seen = new Map();\n  for (let i = 0; i < nums.length; i++) {\n    const need = target - nums[i];\n    if (seen.has(need)) return [seen.get(need), i];\n    seen.set(nums[i], i);\n  }\n}" },
          { t: 45000, code: "function twoSum(nums, target) {\n  const seen = new Map();\n  for (let i = 0; i < nums.length; i++) {\n    const need = target - nums[i];\n    if (seen.has(need)) return [seen.get(need), i];\n    seen.set(nums[i], i);\n  }\n  return [];\n}" },
        ],
      },
      {
        language: "javascript",
        durationSec: 52,
        events: [
          { t: 0, code: "function isValid(s) {\n  \n}" },
          { t: 10000, code: "function isValid(s) {\n  const stack = [];\n  const pairs = { ')': '(', ']': '[', '}': '{' };\n}" },
          { t: 24000, code: "function isValid(s) {\n  const stack = [];\n  const pairs = { ')': '(', ']': '[', '}': '{' };\n  for (const ch of s) {\n    if (ch in pairs) {\n      if (stack.pop() !== pairs[ch]) return false;\n    }\n  }\n}" },
          { t: 40000, code: "function isValid(s) {\n  const stack = [];\n  const pairs = { ')': '(', ']': '[', '}': '{' };\n  for (const ch of s) {\n    if (ch in pairs) {\n      if (stack.pop() !== pairs[ch]) return false;\n    } else {\n      stack.push(ch);\n    }\n  }\n}" },
          { t: 52000, code: "function isValid(s) {\n  const stack = [];\n  const pairs = { ')': '(', ']': '[', '}': '{' };\n  for (const ch of s) {\n    if (ch in pairs) {\n      if (stack.pop() !== pairs[ch]) return false;\n    } else {\n      stack.push(ch);\n    }\n  }\n  return stack.length === 0;\n}" },
        ],
      },
    ];

    for (let i = 0; i < targetProblems.length; i++) {
      const prob = targetProblems[i];
      if (existingProblemIds.has(prob.id)) continue;
      const tpl = ghostTemplates[i] ?? ghostTemplates[0];
      const code = prob.solutions?.javascript || prob.startingCode?.javascript || tpl.events[tpl.events.length - 1].code;
      const events: GhostReplayEvent[] =
        prob.title === "Two Sum" || prob.title === "Valid Parentheses"
          ? tpl.events
          : [
              { t: 0, code: prob.startingCode?.javascript || "" },
              { t: 20000, code: code.slice(0, Math.floor(code.length / 2)) },
              { t: tpl.durationSec * 1000, code },
            ];

      await db.insert(ghostReplays).values({
        userId: ghostUser.id,
        problemId: prob.id,
        language: tpl.language,
        eventsJson: events,
        durationSec: tpl.durationSec,
        passed: true,
      });
    }
  }

  console.log("Phase 0 feature seeding complete!");
}

seedFeatures()
  .catch((err) => {
    console.error("Failed to seed features:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
