// Pages: "which pages document this file?", the inverted index `sources:` already is, asked from
// the code's side.
//
// Read-only and deterministic like the checks: it lists the pages whose `sources:` claim a file,
// or whose body cites it, with each page's `responsibility` and whether the code has moved past
// it. A person asks it before touching a file; an agent asks it through the `context` hook, which
// puts the answer in front of the agent the moment it opens or edits that file.
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

import { judge, judging } from "./drift.ts";
import type { CheckContext, LoadedPage } from "./lib.ts";
import { IGNORE_FILE, color, ignoredFiles, listPages, matchesAny, pageCitations, readPage, sourcePatterns } from "./lib.ts";

/** One page that documents a file, and how it does. */
export interface PageHit {
  id: string;
  title: string;
  type: string;
  responsibility: string;
  /** `sources`: its `sources:` claim the file; `cites`: its body points at lines of it. Both can hold. */
  via: ("sources" | "cites")[];
  /** The lines of the file the page cites, in order, each once. */
  lines: number[];
  /** `stale`: the file or another of its sources moved past the page; `unknown`: no way to tell. */
  state: "current" | "stale" | "unknown";
  /** `status:` as the page carries it; a `deprecated` decision was reversed and constrains nothing. */
  status?: string;
  /** A decision the code does not carry out yet: it constrains the code still to come. */
  planned?: boolean;
  /** For a deprecated page, the page that replaced it, as its `superseded_by:` names it. */
  superseded_by?: string;
}

export interface FileHits {
  /** The file as asked, from the repository root. */
  file: string;
  pages: PageHit[];
  /** No page documents it because `.wikipokeignore` keeps it out of the wiki on purpose. */
  ignored?: boolean;
}

/**
 * A path as someone typed it, from the repository root. Null for one outside the repository, and
 * for one inside the wiki: a page is not code any page documents.
 */
export function fromRoot(root: string, wikiDir: string, path: string, cwd = process.cwd()): string | null {
  const abs = real(isAbsolute(path) ? path : resolve(cwd, path));
  const rel = relative(real(root), abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  const inWiki = relative(real(wikiDir), abs);
  if (!inWiki.startsWith("..") && !isAbsolute(inWiki)) return null;
  return rel.split(sep).join(posix.sep);
}

/**
 * A path with the links in its folders resolved, as git reports the root: an agent may name a file
 * through a link (macOS's /var is /private/var). The name itself is kept, and a folder not made yet
 * resolves through its parent, for a file a tool is about to create.
 */
function real(path: string): string {
  const dir = dirname(path);
  if (dir === path) return path;
  let folder: string;
  try {
    folder = realpathSync(dir);
  } catch {
    folder = real(dir);
  }
  return join(folder, basename(path));
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The pages that document each file, decisions first: they are the ones that say what not to undo. */
export function run({ root, wikiDir }: CheckContext, files: string[], pages: LoadedPage[] = listPages(wikiDir).map(readPage)): FileHits[] {
  // Staleness is judged once per page however many files it documents, and only for a page asked about.
  const verdicts = new Map<string, PageHit["state"]>();
  const ask = judging(root);
  const stateOf = (page: LoadedPage): PageHit["state"] => {
    let state = verdicts.get(page.id);
    if (!state) {
      const verdict = judge(page, ask);
      verdicts.set(page.id, (state = verdict.status === "skipped" ? "unknown" : verdict.status === "stale" ? "stale" : "current"));
    }
    return state;
  };
  let skip: Set<string> | undefined;
  const ignored = (): Set<string> => (skip ??= new Set(ignoredFiles(root, wikiDir)));
  const indexed = pages.map((page) => ({
    page,
    patterns: sourcePatterns(page.meta, root),
    citations: pageCitations(page.body, page.rel, wikiDir, root),
  }));

  return files.map((file) => {
    const hits: PageHit[] = [];
    for (const { page, patterns, citations } of indexed) {
      const lines = [...new Set(citations.filter((c) => c.path === file).map((c) => c.line))].sort((a, b) => a - b);
      const via: PageHit["via"] = [];
      if (matchesAny(file, patterns)) via.push("sources");
      if (lines.length) via.push("cites");
      if (!via.length) continue;
      const meta = page.meta ?? {};
      const status = text(meta.status);
      hits.push({
        id: page.id,
        title: text(meta.title) || page.id,
        type: text(meta.type),
        responsibility: text(meta.responsibility),
        via,
        lines,
        state: stateOf(page),
        ...(status ? { status } : {}),
        ...(text(meta.planned) === "true" ? { planned: true } : {}),
        ...(status === "deprecated" && text(meta.superseded_by) ? { superseded_by: text(meta.superseded_by) } : {}),
      });
    }
    const rank = (hit: PageHit): number => (hit.type === "decision" && hit.status !== "deprecated" ? 0 : hit.status === "deprecated" ? 2 : 1);
    hits.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
    // Only asked of a file nothing documents, and git is asked once for all of them.
    return hits.length || !ignored().has(file) ? { file, pages: hits } : { file, pages: hits, ignored: true };
  });
}

/** Human report: each file, then one line per page. A file no page documents says so, and where to go. */
export function report(results: FileHits[], wiki: string): void {
  for (const { file, pages, ignored } of results) {
    console.log(color.bold(file));
    if (!pages.length) {
      console.log(`  ${color.dim(ignored ? `no page documents it: ${wiki}/${IGNORE_FILE} keeps it out of the wiki` : `no page documents it -> wikipoke-ingest ${file}`)}`);
      continue;
    }
    const width = Math.max(...pages.map((p) => p.id.length));
    for (const hit of pages) {
      const cites = hit.lines.length ? color.dim(` (cites :${hit.lines.join(", :")})`) : "";
      const state = hit.state === "stale" ? ` ${color.yellow("stale")}` : hit.state === "unknown" ? ` ${color.dim("unchecked")}` : "";
      const status =
        (hit.status && hit.status !== "stable" ? ` ${color.dim(hit.status)}` : "") +
        (hit.superseded_by ? color.dim(` -> ${hit.superseded_by}`) : "") +
        (hit.planned ? ` ${color.dim("planned")}` : "");
      console.log(`  ${hit.id.padEnd(width)}  ${color.dim((hit.type || "?").padEnd(8))}  ${hit.responsibility}${cites}${state}${status}`);
    }
  }
}
