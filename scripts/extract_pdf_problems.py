import json
import re
from pathlib import Path
import pymupdf

PDF_PATH = Path(r"C:\CodeMentorAI-main\_LeetCode DSA Master Sheet – 1,000.pdf")
OUT_PATH = Path(r"C:\CodeMentorAI-main\data\pdf_problems_deduped.json")


def clean_title(raw_title: str) -> str:
    title = re.sub(r"\s+", " ", raw_title).strip()
    # Strip embedded LeetCode numbers like "2504. Title"
    title = re.sub(r"^\d+\.\s+", "", title).strip()
    return title


def normalize_title(title: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", title.lower())).strip()


def main():
    doc = pymupdf.open(str(PDF_PATH))
    raw_lines = []
    for page in doc:
        raw_lines.extend(page.get_text("text").splitlines())

    # First pass: group lines into topic headings and raw numbered item blocks
    current_topic = "general"
    blocks = []  # list of (topic, num, full_block_text)
    current_block = None

    heading_re = re.compile(r"^##\s*(?:\d+\.\s*)?(.+)$")
    start_re = re.compile(r"^(\d+)\.\s+(.*)$")

    for raw in raw_lines:
        line = raw.strip()
        if not line or line.startswith("# "):
            continue

        h_match = heading_re.match(line)
        if h_match:
            if current_block:
                blocks.append(current_block)
                current_block = None
            topic_text = h_match.group(1).strip()
            if not re.match(r"^\d+[–-]\d+$", topic_text) and not re.match(r"^batch\b", topic_text, re.I):
                current_topic = topic_text.lower()
            continue

        s_match = start_re.match(line)
        if s_match:
            if current_block:
                blocks.append(current_block)
            current_block = [current_topic, int(s_match.group(1)), s_match.group(2)]
        elif current_block:
            current_block[2] = current_block[2] + " " + line

    if current_block:
        blocks.append(current_block)

    item_body_re = re.compile(r"^\*\*(.+?)\*\*\s*[–—-]?\s*(.*)$")
    entries = []
    unparsed = 0

    for topic, num, body in blocks:
        body_clean = re.sub(r"\s+", " ", body).strip()
        m = item_body_re.match(body_clean)
        if not m:
            unparsed += 1
            continue
        title = clean_title(m.group(1))
        desc = m.group(2).strip()
        entries.append({
            "number": num,
            "title": title,
            "normalizedPrompt": normalize_title(title),
            "topic": topic,
            "shortDescription": desc,
        })

    # Deduplicate by normalized title
    seen = set()
    deduped = []
    duplicates = 0
    for item in entries:
        key = item["normalizedPrompt"]
        if not key or key in seen:
            duplicates += 1
            continue
        seen.add(key)
        deduped.append(item)

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(deduped, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"Total blocks found: {len(blocks)} (unparsed: {unparsed})")
    print(f"Duplicates removed: {duplicates}")
    print(f"Unique problems saved: {len(deduped)} -> {OUT_PATH}")


if __name__ == "__main__":
    main()
