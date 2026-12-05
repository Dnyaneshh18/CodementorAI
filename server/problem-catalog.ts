import fs from "fs";
import path from "path";

export interface CatalogProblem {
  number: number;
  title: string;
  normalizedPrompt: string;
  topic: string;
  shortDescription: string;
}

let catalogCache: CatalogProblem[] | null = null;
let catalogByPrompt: Map<string, CatalogProblem> | null = null;

function ensureCatalogLoaded(): { list: CatalogProblem[]; byPrompt: Map<string, CatalogProblem> } {
  if (catalogCache && catalogByPrompt) {
    return { list: catalogCache, byPrompt: catalogByPrompt };
  }

  const catalogPath = path.resolve(process.cwd(), "data", "pdf_problems_deduped.json");
  let parsed: CatalogProblem[] = [];

  try {
    if (fs.existsSync(catalogPath)) {
      const raw = fs.readFileSync(catalogPath, "utf-8");
      const data = JSON.parse(raw);
      if (Array.isArray(data)) {
        parsed = data;
      }
    }
  } catch (err: any) {
    console.warn("[ProblemCatalog] Failed to load catalog:", err?.message || err);
  }

  catalogCache = parsed;
  catalogByPrompt = new Map(parsed.map((item) => [item.normalizedPrompt, item]));
  if (parsed.length > 0) {
    console.log(`📚 Loaded ${parsed.length} deduplicated problems into Battle Search catalog.`);
  }

  return { list: catalogCache, byPrompt: catalogByPrompt };
}

export function getCatalogSize(): number {
  return ensureCatalogLoaded().list.length;
}

export function findCatalogProblem(normalizedPrompt: string): CatalogProblem | undefined {
  if (!normalizedPrompt) return undefined;
  const { list, byPrompt } = ensureCatalogLoaded();

  // 1. Exact title match first (e.g. "two sum" -> "Two Sum")
  const exact = byPrompt.get(normalizedPrompt);
  if (exact) return exact;

  // 2. All-token match on title (shortest title first)
  const tokens = normalizedPrompt.split(" ").filter((t) => t.length >= 2);
  if (tokens.length > 0) {
    const matches = list
      .filter((item) => tokens.every((t) => item.normalizedPrompt.includes(t)))
      .sort((a, b) => a.normalizedPrompt.length - b.normalizedPrompt.length);
    if (matches.length > 0) return matches[0];
  }

  return undefined;
}

export function searchCatalog(query: string, limit = 10): CatalogProblem[] {
  const { list } = ensureCatalogLoaded();
  const clean = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) {
    return list.slice(0, limit);
  }

  const tokens = clean.split(" ").filter((t) => t.length >= 1);
  const scored: Array<{ item: CatalogProblem; score: number }> = [];

  for (const item of list) {
    const titleMatches = tokens.every((t) => item.normalizedPrompt.includes(t));
    const topicMatches = !titleMatches && tokens.every((t) => item.topic.includes(t));
    if (!titleMatches && !topicMatches) continue;

    let score = 1000 + item.normalizedPrompt.length;
    if (item.normalizedPrompt === clean) {
      score = 0; // Exact match always first
    } else if (item.normalizedPrompt.startsWith(clean)) {
      score = 100 + item.normalizedPrompt.length;
    } else if (titleMatches) {
      score = 300 + item.normalizedPrompt.length;
    }
    scored.push({ item, score });
  }

  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, limit).map((s) => s.item);
}
