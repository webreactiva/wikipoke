// Staleness: "has the code moved past the wiki?", on both axes at once.
//
//   repo axis : commits since the checkpoint's last_indexed_commit (minus .wikipokeignore)
//   page axis : per page, has any of its `sources:` changed since its own `synced:`
//
// The two answer different questions and neither replaces the other: the repo axis catches code
// nobody has looked at yet, the page axis catches pages that lie. It counts; it does not judge.
//
// It also counts the decision notes waiting in the wiki's inbox: work owed to the wiki like a
// stale page, and like one, something the notifier should mention and never a reason to fail.
//
// Citations get a third look, finer than either: each one is carried through the diff from the
// commit that wrote it, so a page that was re-stamped without its pointers being moved still says
// where they went.
//
// All three compare with the working tree, uncommitted work included: the question of the person
// making a change. `--against <ref>` compares with a commit instead, the question a team asks of
// the branch it shares, and gets the same answer from any checkout: the wiki is read from the ref
// too, pages, checkpoint and `.wikipokeignore`, so a branch's re-stamped pages do not answer for it.
import { join, posix, relative, sep } from "node:path";

import type { CheckContext, IgnoreRules, LoadedPage, ReportOptions, State } from "./lib.ts";
import {
  asList,
  blobTexts,
  changedSince,
  color,
  commitExists,
  KEY_SHAPE,
  commitsSince,
  gitOrNull,
  ignoreLines,
  ignoreRules,
  IGNORE_FILE,
  inboxNotes,
  INBOX_DIR,
  indexableChanges,
  listPages,
  matchesAny,
  NON_PAGES,
  pageCitations,
  parseFrontmatter,
  parseState,
  readPage,
  readState,
  shortSha,
  sourcePatterns,
  sourcesKey,
  sourcesKeyAt,
  STATE_FILE,
  treeBlobs,
  workingFiles,
} from "./lib.ts";

/** What drift reads of the wiki: from the working tree, or all of it from the `--against` ref. */
interface WikiRead {
  pages: LoadedPage[];
  state: State | null;
  ignore: IgnoreRules;
}

/**
 * The repository axis. The four states are exclusive, and only the last two know a commit count:
 * without a usable checkpoint there is nothing to count from. `fallback`, when present, is the
 * commit counted from instead of `last`, which is not a commit here: the newest commit that wrote
 * this same checkpoint, after a squash or rebase merge the merge itself. `shallow`: a shallow clone,
 * where no commit can stand in for it.
 */
export type RepoAxis =
  | { status: "no-checkpoint" }
  | { status: "unknown-checkpoint"; last: string; shallow?: true }
  | { status: "current" | "behind"; last: string; commits: number; files: number; fallback?: string };

/**
 * A citation whose line the code moved since it was written. `now` is where that line sits in the
 * working tree, or on the `--against` ref, or null when the line itself was edited or deleted and
 * only re-reading can say.
 */
export interface MovedCitation {
  raw: string;
  now: number | null;
}

/**
 * How a page was judged. `synced` is the commit comparison; `sources_key` is the content
 * comparison that takes over when that commit is gone, and it knows *that* the sources moved, never
 * which of them did.
 */
export type JudgedBy = "synced" | "sources_key";

/** A page whose own `sources:` moved past its own `synced:`. */
export interface StalePage {
  id: string;
  synced: string;
  by: JudgedBy;
  files: string[];
  citations: MovedCitation[];
}

/**
 * A page whose sources did not move but whose citations did: re-stamped without being re-pointed,
 * or citing a file outside its own `sources:`.
 */
export interface MovedPage {
  id: string;
  citations: MovedCitation[];
}

/** A page drift cannot judge, because its contract with the code is broken. */
export interface SkippedPage {
  id: string;
  reason: string;
}

export interface DriftResult {
  /** The ref given to `--against`; absent when drift compares with the working tree. */
  against?: string;
  repo: RepoAxis;
  /** Decision notes in the inbox, as paths from the repository root. */
  pending: string[];
  stale: StalePage[];
  moved: MovedPage[];
  skipped: SkippedPage[];
  fresh: string[];
  pages: number;
}

/** `against`: a ref the caller has already checked is a commit. */
export interface DriftOptions {
  against?: string | undefined;
}

export function run({ root, wikiDir }: CheckContext, { against }: DriftOptions = {}): DriftResult {
  // Never the checkout's wiki for a question about a ref, not even when the ref has none.
  const wiki = against ? wikiAt(root, wikiDir, against) : wikiHere(wikiDir);
  const { pages } = wiki;
  const repo = repoAxis(root, wikiDir, wiki, against);
  // The inbox lives in this working copy only: a question about a commit has no notes in it.
  const inbox = relative(root, join(wikiDir, INBOX_DIR)).split(sep).join(posix.sep);
  const pending = against ? [] : inboxNotes(wikiDir).map((note) => `${inbox}/${note}`);

  // One `git diff` per distinct sha, not one per page; one per sha and cited file for the lines.
  const cache = new Map<string, string[]>();
  const changesFor = (sha: string): string[] => {
    let changes = cache.get(sha);
    if (!changes) cache.set(sha, (changes = changedSince(root, sha, against)));
    return changes;
  };
  const hunkCache = new Map<string, Hunk[]>();
  const hunksFor = (sha: string, path: string): Hunk[] => {
    let hunks = hunkCache.get(`${sha}:${path}`);
    if (!hunks) hunkCache.set(`${sha}:${path}`, (hunks = diffHunks(root, sha, path, against)));
    return hunks;
  };
  // Two `git ls-files` for the whole run, and only in a wiki that has a page to judge by content.
  let files: string[] | undefined;
  const working = (): string[] => (files ??= workingFiles(root));
  // The whole ref's tree, once, and only for a page's sources: the wiki is read on its own.
  let tree: Map<string, string> | undefined;
  const treeAt = (ref: string): Map<string, string> => (tree ??= treeBlobs(root, ref));

  const stale: StalePage[] = [];
  const moved: MovedPage[] = [];
  const skipped: SkippedPage[] = [];
  const fresh: string[] = [];

  const judging: Judging = { root, against, changesFor, working, treeAt };
  for (const page of pages) {
    const verdict = judge(page, judging);
    if (verdict.status === "skipped") {
      skipped.push({ id: page.id, reason: verdict.reason });
      continue;
    }
    // Judged by content there is no diff, so no citation can be carried: lint re-reads them instead.
    const citations = verdict.by === "synced" ? movedCitations(root, wikiDir, page, changesFor, hunksFor, against) : [];
    if (verdict.status === "stale") stale.push({ id: page.id, synced: verdict.synced, by: verdict.by, files: verdict.files, citations });
    else {
      fresh.push(page.id);
      if (citations.length) moved.push({ id: page.id, citations });
    }
  }

  return { ...(against ? { against } : {}), repo, pending, stale, moved, skipped, fresh, pages: pages.length };
}

/** What judging a page needs, each piece read once per run however many pages ask for it. */
export interface Judging {
  root: string;
  against?: string | undefined;
  changesFor: (sha: string) => string[];
  working: () => string[];
  treeAt: (ref: string) => Map<string, string>;
}

/** One page's answer on the page axis, before its citations are looked at. */
export type Verdict =
  | { status: "skipped"; reason: string }
  | { status: "stale"; by: JudgedBy; synced: string; files: string[] }
  | { status: "fresh"; by: JudgedBy };

/** The `Judging` for the working tree, each git call made once and only when a page needs it. */
export function judging(root: string): Judging {
  const cache = new Map<string, string[]>();
  let files: string[] | undefined;
  return {
    root,
    changesFor: (sha) => {
      let changes = cache.get(sha);
      if (!changes) cache.set(sha, (changes = changedSince(root, sha)));
      return changes;
    },
    working: () => (files ??= workingFiles(root)),
    treeAt: (ref) => treeBlobs(root, ref),
  };
}

/**
 * Has the code under one page moved past it? By its `synced:` commit when that commit is here, by
 * its content key when a squash or rebase merge took the commit away. Shared by `check drift` and
 * `wikipoke pages`, so both give the same answer about the same page.
 */
export function judge(page: LoadedPage, { root, against, changesFor, working, treeAt }: Judging): Verdict {
  const meta = page.meta ?? {};
  const sources = asList(meta.sources);
  const synced = meta.synced;
  if (!sources.length || typeof synced !== "string" || !synced) return { status: "skipped", reason: "no contract (missing sources or synced)" };
  // A squash or rebase merge rewrites the commits a wiki pass stamped, so `synced` can name a
  // commit nobody has any more. The page is not broken and drift is not blind: its content key
  // answers the same question without git history. Citations cannot be carried without a diff,
  // so they are left to lint, which re-reads every one of them against the file as it is.
  if (!commitExists(root, synced)) {
    const stored = meta.sources_key;
    // Only a key of the right shape answers. A typo would never match anything, so trusting it
    // would pin the page to "stale" for good, however often someone re-read it — the one failure
    // this whole mechanism exists to avoid. Lint names the typo; here it is simply no answer.
    if (typeof stored !== "string" || !KEY_SHAPE.test(stored))
      return { status: "skipped", reason: `unknown sha: ${synced}${stored ? `, and \`sources_key: ${stored}\` is not a content key` : ""}` };
    const now = against ? sourcesKeyAt(root, meta, treeAt(against)) : sourcesKey(root, meta, working());
    // git could not hash the page's files (an unreadable one, a submodule): that is not evidence
    // the code moved, so it must not be reported as if it were.
    if (now === null) return { status: "skipped", reason: `unknown sha: ${synced}, and its sources could not be hashed` };
    return now === stored ? { status: "fresh", by: "sources_key" } : { status: "stale", by: "sources_key", synced, files: [] };
  }
  const patterns = sourcePatterns(meta, root, against ? treeAt(against) : undefined);
  const files = changesFor(synced).filter((f) => matchesAny(f, patterns));
  return files.length ? { status: "stale", by: "synced", synced, files } : { status: "fresh", by: "synced" };
}

function wikiHere(wikiDir: string): WikiRead {
  return { pages: listPages(wikiDir).map(readPage), state: readState(wikiDir), ignore: ignoreRules(wikiDir) };
}

/**
 * The wiki as commit `ref` holds it, out of one `git ls-tree` of the wiki and one
 * `git cat-file --batch`. The pages are the ones `listPages` would find there: `.md`, no
 * dot-named folder or file, none of the non-pages.
 */
function wikiAt(root: string, wikiDir: string, ref: string): WikiRead {
  const prefix = `${relative(root, wikiDir).split(sep).join(posix.sep)}/`;
  const ids = new Map<string, string>();
  // shortcut: treeBlobs drops symlinks (mode 120000), so a symlinked page is skipped under --against
  // only; read its target if anyone keeps symlinked pages.
  for (const [path, id] of treeBlobs(root, ref, prefix)) ids.set(path.slice(prefix.length), id);
  const rels = [...ids.keys()].filter(
    (rel) => rel.endsWith(".md") && !NON_PAGES.has(rel) && !rel.split("/").some((part) => part.startsWith(".")),
  );
  const wanted = [...rels, STATE_FILE, IGNORE_FILE].map((rel) => ids.get(rel)).filter((id) => id !== undefined);
  const texts = blobTexts(root, [...new Set(wanted)]);
  const text = (rel: string): string | undefined => texts.get(ids.get(rel) ?? "");

  const pages = rels
    .map((rel) => {
      const raw = text(rel) ?? "";
      const { data, body } = parseFrontmatter(raw);
      return { id: rel.replace(/\.md$/, ""), rel, path: join(wikiDir, rel), meta: data, body, raw };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const stateText = text(STATE_FILE);
  const state = stateText === undefined ? null : parseState(stateText);
  const ignore = ignoreRules(wikiDir, ignoreLines(text(IGNORE_FILE) ?? ""));
  return { pages, state, ignore };
}

/**
 * The page's citations the code moved since each was written, carried through the diff to the
 * working tree, or to the `--against` ref. Not from `synced:`: a citation written after it — into
 * a file added since, or re-pointed and not yet re-stamped — would be moved a second time, and one
 * left behind by a re-stamp would never be moved at all. So the start is the commit that last wrote the page line
 * the citation sits on, and a line not committed yet is taken as current.
 */
function movedCitations(
  root: string,
  wikiDir: string,
  page: LoadedPage,
  changesFor: (sha: string) => string[],
  hunksFor: (sha: string, path: string) => Hunk[],
  ref?: string,
): MovedCitation[] {
  const citations = pageCitations(page.body, page.rel, wikiDir, root);
  if (!citations.length) return [];
  // The body is the end of the file, so a citation's index into it places it on a line of the
  // file. Not a search for its text: `a.ts:2` is the start of `a.ts:20` on an older line (#50).
  const start = page.raw.length - page.body.length;
  const lineOf = (at: number): number => page.raw.slice(0, start + at).split("\n").length - 1;
  const origins = blame(root, relative(root, page.path), ref);
  const moved: MovedCitation[] = [];
  for (const cite of citations) {
    // ponytail: dates the line, not the number — an edit elsewhere on the line re-dates the
    // citation too. Per-citation history (`git log -L`) if that ever hides a real move.
    const origin = origins[lineOf(cite.at)];
    if (!origin || !changesFor(origin).includes(cite.path)) continue;
    const now = lineNow(hunksFor(origin, cite.path), cite.line);
    if (now !== cite.line) moved.push({ raw: cite.raw, now });
  }
  return moved;
}

/** The commit that last wrote each line of a file, or null for a line not committed yet. As of `ref`, with one. */
function blame(root: string, path: string, ref?: string): (string | null)[] {
  const out = gitOrNull(root, ["blame", "--porcelain", ...(ref ? [ref] : []), "--", path]) ?? "";
  const origins: (string | null)[] = [];
  for (const m of out.matchAll(/^([0-9a-f]{40}) \d+ (\d+)/gm))
    origins[Number(m[2]) - 1] = /^0+$/.test(m[1] as string) ? null : (m[1] as string);
  return origins;
}

/** One `@@ -a,b +c,d @@` header: `b` old lines from `a` became `d` new ones. */
interface Hunk {
  oldStart: number;
  oldCount: number;
  newCount: number;
}

function diffHunks(root: string, sha: string, path: string, ref?: string): Hunk[] {
  const range = ref ? [sha, ref] : [sha];
  const diff = gitOrNull(root, ["diff", "--no-color", "--no-ext-diff", "-U0", ...range, "--", path]) ?? "";
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)].map((m) => ({
    oldStart: Number(m[1]),
    oldCount: m[2] === undefined ? 1 : Number(m[2]),
    newCount: m[3] === undefined ? 1 : Number(m[3]),
  }));
}

/**
 * Where old line `line` sits after the hunks, or null when a hunk rewrote or removed it. A pure
 * insertion (`oldCount` 0) goes *after* its `oldStart`, so that line itself does not move.
 */
function lineNow(hunks: Hunk[], line: number): number | null {
  let shift = 0;
  for (const h of hunks) {
    if (h.oldCount === 0 ? line <= h.oldStart : line < h.oldStart) break;
    if (h.oldCount > 0 && line < h.oldStart + h.oldCount) return null;
    shift += h.newCount - h.oldCount;
  }
  return line + shift;
}

function repoAxis(root: string, wikiDir: string, { state, ignore }: WikiRead, ref = "HEAD"): RepoAxis {
  const last = state?.last_indexed_commit;
  if (!last) return { status: "no-checkpoint" };
  let since = last;
  if (!commitExists(root, last)) {
    // A shallow clone's grafted root wrote every file it holds, so it would stand in for anything.
    if (gitOrNull(root, ["rev-parse", "--is-shallow-repository"])?.trim() === "true")
      return { status: "unknown-checkpoint", last, shallow: true };
    const file = `${relative(root, wikiDir).split(sep).join(posix.sep)}/${STATE_FILE}`;
    since = gitOrNull(root, ["log", "-1", "--format=%H", ref, "--", file])?.trim() ?? "";
    // Only a commit that wrote this very checkpoint stands in for it: an uncommitted typo stays broken.
    const wrote = since ? parseState(gitOrNull(root, ["show", `${since}:${file}`]) ?? "")?.last_indexed_commit : undefined;
    if (wrote !== last) return { status: "unknown-checkpoint", last };
  }
  const fallback = since === last ? {} : { fallback: since };

  const commits = commitsSince(root, since, ref);
  if (!commits) return { status: "current", last, commits: 0, files: 0, ...fallback };

  const files = indexableChanges(root, wikiDir, `${since}..${ref}`, ignore).length;
  return { status: files ? "behind" : "current", last, commits, files, ...fallback };
}

/** Human report. Silent when everything is current: the hooks depend on it. */
export function report(res: DriftResult, { verbose }: ReportOptions = {}): number {
  let found = 0;
  // Named on every line that compares, so a pasted line still says which code it was measured on.
  const upTo = (sha: string): string => (res.against ? `${sha}..${res.against}` : `since ${sha}`);

  if (res.repo.status === "behind") {
    found++;
    console.log(
      `${color.yellow("behind")}    repo — ${res.repo.commits} commit(s) not indexed ` +
        `(${res.repo.files} code file(s)) ${upTo(shortSha(res.repo.fallback ?? res.repo.last))} ` +
        color.dim("-> wikipoke-ingest"),
    );
    // Only beside a finding: a current wiki keeps the notifier silent, even on a fallback.
    if (res.repo.fallback)
      console.log(
        color.dim(
          `    checkpoint ${shortSha(res.repo.last)} is not a commit here (squash or rebase merge?): ` +
            `counted ${upTo(shortSha(res.repo.fallback))}, the last commit that wrote it`,
        ),
      );
  } else if (res.repo.status === "unknown-checkpoint") {
    found++;
    // In full: the usual cause is a hand-typed sha whose first seven characters are right.
    const hint = res.repo.shallow ? ` — a shallow clone: fetch the full history (fetch-depth: 0)` : "";
    console.log(`${color.red("broken")}    repo — the checkpoint points at ${res.repo.last}, which is not a commit here${hint}`);
  } else if (res.repo.status === "no-checkpoint") {
    found++;
    // On a ref, ingest here cannot fix it: name the commit that holds no checkpoint, or no wiki.
    if (res.against) console.log(`${color.red("broken")}    repo — ${res.against} holds no checkpoint`);
    else console.log(`${color.red("broken")}    repo — no checkpoint yet ${color.dim("-> wikipoke-ingest")}`);
  }

  if (res.pending.length) {
    found++;
    const dir = res.pending[0]?.replace(/[^/]+$/, "");
    console.log(`${color.yellow("pending")}   ${res.pending.length} decision note(s) in ${dir} ${color.dim("-> wikipoke-ingest")}`);
  }

  for (const item of res.stale) {
    found++;
    // Judged by content, there is no diff to name files from: say which sources to re-read, and why
    // the sha in the frontmatter is not the one to reach for.
    const how =
      item.by === "sources_key"
        ? `(its sources changed; ${item.synced} is not a commit here any more — re-read its sources:)`
        : `(${upTo(item.synced)})`;
    console.log(`${color.yellow("stale")}     ${color.bold(item.id)} ${color.dim(how)}`);
    const shown = verbose ? item.files : item.files.slice(0, 8);
    for (const f of shown) console.log(`    ${color.dim(f)}`);
    if (!verbose && item.files.length > shown.length) console.log(color.dim(`    …and ${item.files.length - shown.length} more`));
    printCitations(item.citations, verbose);
  }

  for (const item of res.moved) {
    found++;
    console.log(`${color.yellow("moved")}     ${color.bold(item.id)} ${color.dim("(fresh, but the code moved under its citations)")}`);
    printCitations(item.citations, verbose);
  }

  for (const item of res.skipped) {
    found++;
    console.log(`${color.red("no-check")}  ${color.bold(item.id)} — ${item.reason}`);
  }

  return found;
}

/** Capped like the file list: the notifier puts this into an agent's prompt, and a refactor moves dozens. */
function printCitations(citations: MovedCitation[], verbose: boolean | undefined): void {
  const shown = verbose ? citations : citations.slice(0, 8);
  for (const { raw, now } of shown)
    console.log(`    ${color.dim(`${raw} ${now === null ? "— that line changed, re-read it" : `is now line ${now}`}`)}`);
  if (shown.length < citations.length)
    console.log(color.dim(`    …and ${citations.length - shown.length} more citation(s): wikipoke check drift --json`));
}
