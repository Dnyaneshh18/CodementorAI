import json
import re
from pathlib import Path
import pymupdf

PDF_PATH = Path(r"C:\CodeMentorAI-main\LeetCode_Complete_Problems_Collection (1).pdf")
OUT_PATH = Path(r"C:\CodeMentorAI-main\data\complete_problems.json")

HEADER_LINES = {
    "LeetCode Complete Problems Collection — DSA Reference",
    "Canonical Reference Edition",
    "Original summaries & verified public metadata",
}

PARAM_TYPE_MAP = {
    "int": "int",
    "long": "int",
    "long long": "int",
    "double": "double",
    "float": "double",
    "bool": "bool",
    "boolean": "bool",
    "string": "string",
    "String": "string",
    "int[]": "int[]",
    "vector<int>": "int[]",
    "vector<int>&": "int[]",
    "List[int]": "int[]",
    "list[int]": "int[]",
    "String[]": "string[]",
    "vector<string>": "string[]",
    "vector<string>&": "string[]",
    "List[str]": "string[]",
    "list[str]": "string[]",
    "int[][]": "int[][]",
    "vector<vector<int>>": "int[][]",
    "vector<vector<int>>&": "int[][]",
    "List[List[int]]": "int[][]",
    "list[list[int]]": "int[][]",
}


def normalize_prompt(title: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", title.lower())).strip()


def map_type(raw_type: str) -> str:
    t = re.sub(r"\s+", " ", raw_type.replace("const ", "").replace("&", "").strip())
    if t in PARAM_TYPE_MAP:
        return PARAM_TYPE_MAP[t]
    low = t.lower()
    if "vector<vector<int>>" in low or "int[][]" in low or "list[list[int]]" in low:
        return "int[][]"
    if "vector<string>" in low or "string[]" in low or "list[str]" in low:
        return "string[]"
    if "vector<int>" in low or "int[]" in low or "list[int]" in low:
        return "int[]"
    if "bool" in low:
        return "bool"
    if "double" in low or "float" in low:
        return "double"
    if "string" in low or "str" in low:
        return "string"
    return "int"


def split_top_level(text: str, sep: str) -> list[str]:
    parts = []
    buf = []
    depth = 0
    in_str = False
    quote_char = ""
    esc = False
    for ch in text:
        if esc:
            buf.append(ch)
            esc = False
            continue
        if ch == "\\" and in_str:
            buf.append(ch)
            esc = True
            continue
        if ch in ('"', "'"):
            if not in_str:
                in_str = True
                quote_char = ch
            elif ch == quote_char:
                in_str = False
            buf.append(ch)
            continue
        if not in_str:
            if ch in "([{":
                depth += 1
            elif ch in ")]}" and depth > 0:
                depth -= 1
            elif ch == sep and depth == 0:
                parts.append("".join(buf).strip())
                buf = []
                continue
        buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)
    return parts


def parse_json_value(raw_val: str):
    v = raw_val.strip()
    if v in ("True", "true"):
        return True
    if v in ("False", "false"):
        return False
    if v in ("None", "null"):
        return None
    try:
        return json.loads(v)
    except Exception:
        # Handle single-quoted strings or unquoted tokens safely
        if v.startswith("'") and v.endswith("'"):
            return v[1:-1]
        return v


def parse_cases(input_str: str, output_str: str):
    if not input_str or not output_str:
        return []

    in_cases = {}
    for seg in split_top_level(input_str, "|"):
        m = re.match(r"^Case\s+(\d+)\s*:\s*(.+)$", seg, re.I)
        if not m:
            continue
        cid = int(m.group(1))
        assignments = split_top_level(m.group(2), ",")
        kv = {}
        for a in assignments:
            if "=" in a:
                k, val = a.split("=", 1)
                kv[k.strip()] = parse_json_value(val)
        if kv:
            in_cases[cid] = kv

    out_cases = {}
    for seg in split_top_level(output_str, "|"):
        m = re.match(r"^Case\s+(\d+)\s*:\s*(.+)$", seg, re.I)
        if not m:
            continue
        cid = int(m.group(1))
        out_cases[cid] = parse_json_value(m.group(2))

    cases = []
    for idx, cid in enumerate(sorted(in_cases.keys())):
        if cid in out_cases:
            cases.append({
                "id": len(cases) + 1,
                "input": in_cases[cid],
                "expectedOutput": out_cases[cid],
                "isHidden": idx >= 2,  # first 2 sample, 3rd hidden (if 3 cases)
            })
    # Keep at least 2 visible when there are 3 cases, or all visible if <=2
    if len(cases) >= 3:
        for i, c in enumerate(cases):
            c["isHidden"] = i >= 2
    elif cases:
        for c in cases:
            c["isHidden"] = False
    return cases


def extract_signature(java_code: str, cpp_code: str, python_code: str, fallback_param_names: list[str]):
    # Try Java first: public <ret> <name>(<params>)
    if java_code:
        m = re.search(
            r"public\s+([A-Za-z0-9_<>\[\]]+)\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)",
            java_code,
        )
        if m and m.group(2) != "Solution":
            ret = map_type(m.group(1))
            fn = m.group(2)
            raw_params = split_top_level(m.group(3), ",") if m.group(3).strip() else []
            params = []
            for idx, rp in enumerate(raw_params):
                tokens = rp.strip().split()
                if len(tokens) >= 2:
                    pname = tokens[-1]
                    ptype = map_type(" ".join(tokens[:-1]))
                    params.append({"name": pname, "type": ptype})
            if params or not raw_params:
                return fn, params, ret

    # Fallback: Python def <name>(self, ...)
    if python_code:
        m = re.search(r"def\s+([a-zA-Z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*([^:]+))?:", python_code)
        if m and m.group(1) != "__init__":
            fn = m.group(1)
            ret = map_type(m.group(3) or "int")
            raw_params = split_top_level(m.group(2), ",")
            params = []
            for rp in raw_params:
                rp = rp.strip()
                if not rp or rp == "self":
                    continue
                if ":" in rp:
                    pname, ptype = rp.split(":", 1)
                    params.append({"name": pname.strip(), "type": map_type(ptype.split("=")[0])})
                else:
                    params.append({"name": rp.split("=")[0].strip(), "type": "int"})
            return fn, params, ret

    # Fallback from input keys
    params = [{"name": n, "type": "int"} for n in fallback_param_names]
    return "solve", params, "int"


def clean_code_block(lines: list[str]) -> str:
    # Trim trailing/leading blank lines while preserving internal indentation
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines)


def main():
    doc = pymupdf.open(str(PDF_PATH))
    filtered_lines = []

    for page_idx in range(4, len(doc)):  # start from page 5+
        text = doc[page_idx].get_text("text")
        if "Section 6: Topic Index" in text or "Section 5: Historical" in text:
            # Stop once we reach Historical/Topic Index
            for raw in text.splitlines():
                s = raw.strip()
                if s.startswith("Section 5:") or s.startswith("Section 6:"):
                    break
                if s in HEADER_LINES or re.match(r"^Page\s+\d+$", s) or re.match(r"^Section\s+\d+:", s):
                    continue
                filtered_lines.append(raw)
            break
        for raw in text.splitlines():
            s = raw.strip()
            if s in HEADER_LINES or re.match(r"^Page\s+\d+$", s) or re.match(r"^Section\s+\d+:", s):
                continue
            filtered_lines.append(raw)

    # Split into problem chunks
    chunks = []
    cur = None
    prob_header_re = re.compile(r"^Problem\s+#(\d+)\s*[–—-]\s*(.+)$")

    for line in filtered_lines:
        m = prob_header_re.match(line.strip())
        if m:
            if cur:
                chunks.append(cur)
            cur = {"id": int(m.group(1)), "title": m.group(2).strip(), "lines": []}
        elif cur is not None:
            cur["lines"].append(line)
    if cur:
        chunks.append(cur)

    results = []
    seen_titles = set()
    dups = 0

    for ch in chunks:
        title = re.sub(r"\s+", " ", ch["title"]).strip()
        norm = normalize_prompt(title)
        if not norm or norm in seen_titles:
            dups += 1
            continue
        seen_titles.add(norm)

        lines = ch["lines"]
        meta = {}
        cpp_lines, java_lines, py_lines = [], [], []
        mode = None  # meta field or code lang
        active_meta_key = None

        field_prefixes = [
            ("Difficulty:", "meta_line"),
            ("Category:", "category"),
            ("Problem URL:", "url"),
            ("Problem Description:", "description"),
            ("Input (Test Cases):", "inputs"),
            ("Output (Test Cases):", "outputs"),
            ("Constraints:", "constraints"),
            ("Topics:", "topics"),
        ]

        for raw in lines:
            s = raw.strip()
            if s.startswith("Optimal Answer (C++ / Java / Python):"):
                mode = None
                active_meta_key = None
                continue
            elif s.startswith("Optimal Answer (C++):"):
                mode = "cpp"
                active_meta_key = None
                continue
            elif s.startswith("Optimal Answer (Java):"):
                mode = "java"
                active_meta_key = None
                continue
            elif s.startswith("Optimal Answer (Python):"):
                mode = "python"
                active_meta_key = None
                continue

            if mode == "cpp":
                cpp_lines.append(raw)
                continue
            elif mode == "java":
                java_lines.append(raw)
                continue
            elif mode == "python":
                py_lines.append(raw)
                continue

            matched_field = False
            for prefix, key in field_prefixes:
                if s.startswith(prefix) or (prefix == "Difficulty:" and s.startswith("Problem ID:")):
                    active_meta_key = key
                    val = s[len(prefix):].strip() if s.startswith(prefix) else s
                    meta[key] = val
                    matched_field = True
                    break
            if not matched_field and active_meta_key:
                meta[active_meta_key] = (meta.get(active_meta_key, "") + " " + s).strip()

        meta_line = meta.get("meta_line", "")
        diff_match = re.search(r"Difficulty:\s*(Easy|Medium|Hard)", meta_line, re.I)
        difficulty = diff_match.group(1).lower() if diff_match else "medium"
        category = meta.get("category", "general").strip().lower()
        topics = meta.get("topics", category).strip().lower()
        desc = meta.get("description", "").strip()
        if not desc or desc.lower().startswith("unavailable"):
            continue

        inputs_raw = meta.get("inputs", "").strip()
        outputs_raw = meta.get("outputs", "").strip()
        constraints = meta.get("constraints", "").strip()
        if constraints.lower().startswith("unavailable"):
            constraints = ""

        cpp_code = clean_code_block(cpp_lines)
        java_code = clean_code_block(java_lines)
        py_code = clean_code_block(py_lines)
        if cpp_code.lower().startswith("unavailable"):
            cpp_code = ""
        if java_code.lower().startswith("unavailable"):
            java_code = ""
        if py_code.lower().startswith("unavailable"):
            py_code = ""

        cases = parse_cases(inputs_raw, outputs_raw)
        fallback_params = list(cases[0]["input"].keys()) if cases else []
        fn_name, params, ret_type = extract_signature(java_code, cpp_code, py_code, fallback_params)

        # Build clean LeetCode-style markdown
        md_parts = [f"### {ch['id']}. {title}", "", desc]
        if cases:
            md_parts.append("")
            for c in cases[:2]:
                inp_fmt = ", ".join(f"{k} = {json.dumps(v)}" for k, v in c["input"].items())
                md_parts.append(f"**Example {c['id']}:**")
                md_parts.append(f"**Input:** {inp_fmt}")
                md_parts.append(f"**Output:** {json.dumps(c['expectedOutput'])}")
                md_parts.append("")
        if constraints:
            md_parts.append("**Constraints:**")
            for c_line in [x.strip() for x in constraints.split(";") if x.strip()]:
                md_parts.append(f"- `{c_line}`")

        solutions = {}
        if cpp_code:
            solutions["cpp"] = cpp_code
        if java_code:
            solutions["java"] = java_code
        if py_code:
            solutions["python"] = py_code

        results.append({
            "problemId": ch["id"],
            "title": title,
            "normalizedPrompt": norm,
            "topic": topics or category,
            "difficulty": difficulty,
            "problem": "\n".join(md_parts).strip(),
            "functionName": fn_name,
            "params": params,
            "returnType": ret_type,
            "cases": cases,
            "solutions": solutions,
        })

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(results, ensure_ascii=False), encoding="utf-8")

    with_cases = sum(1 for r in results if len(r["cases"]) > 0)
    with_cpp = sum(1 for r in results if "cpp" in r["solutions"])
    with_java = sum(1 for r in results if "java" in r["solutions"])
    with_py = sum(1 for r in results if "python" in r["solutions"])

    print(f"Total parsed problems: {len(results)} (duplicates skipped: {dups})")
    print(f"With parsed test cases: {with_cases}")
    print(f"With C++ solution: {with_cpp} | Java: {with_java} | Python: {with_py}")
    print(f"Saved -> {OUT_PATH}")


if __name__ == "__main__":
    main()
