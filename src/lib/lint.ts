// Integrity: "is the wiki internally sound?", everything a machine can decide.
//
// Frontmatter contract, link graph, dead sources, over-broad sources, orphans, index coverage, and
// the size budgets a project turned on. It
// never judges the prose: contradictions between pages, expired claims and thin pages are the
// wikipoke-lint skill's deep pass, which reads the pages.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import type { CheckContext, Citation, Link } from "./lib.ts";
import {
  CONFIDENCE,
  INDEX_SCALE_LIMIT,
  KEY_SHAPE,
  CONFIG_FILE,
  NON_PAGES,
  REQUIRED_KEYS,
  STATE_FILE,
  approxTokens,
  asList,
  color,
  commitExists,
  globToRegExp,
  indexableFiles,
  isOverBroad,
  listPages,
  markdownLinks,
  neverMatchers,
  neverSourceHit,
  neverSources,
  normalizeSource,
  pageCitations,
  pageTypes,
  parseFrontmatter,
  readBudgets,
  readPage,
  relatedLinks,
  trackedFiles,
  wikilinks,
} from "./lib.ts";

/** An error breaks the wiki; a warning is debt. Only errors fail a plain `check`. */
export type Level = "error" | "warn";

/**
 * One thing lint found. `page` is a page id, or undefined for a finding about the wiki itself.
 * `squash`: the warning a squash or rebase merge leaves on every re-stamped page. It is reported
 * like any warning but fails nothing, not even `--strict`: the merge style, not the wiki, made it.
 */
export interface Finding {
  level: Level;
  message: string;
  page: string | undefined;
  squash?: true;
}

export interface LintResult {
  errors: Finding[];
  warnings: Finding[];
  pages: number;
  /** The day of the newest `wikipoke-lint --deep` pass in the log, or null. Information, never a finding. */
  lastDeepLint: string | null;
}

/** Records a finding. Everything in this file reports through one of these. */
type Add = (level: Level, message: string, page?: string) => void;

/**
 * Reads a repository file, split into lines, once per file however often it is cited. Null when git
 * tracks the path but the working tree has no file there: deleted and not committed yet.
 */
type ReadSource = (path: string) => string[] | null;

export function run({ root, wikiDir, wiki }: CheckContext): LintResult {
  const findings: Finding[] = [];
  const add: Add = (level, message, page) => void findings.push({ level, message, page });

  const pages = listPages(wikiDir).map(readPage);
  const types = pageTypes(wikiDir);
  const never = neverSources(wikiDir);
  const neverMatch = neverMatchers(never.entries);
  const pageFiles = new Set(pages.map((p) => p.rel));
  const inbound = new Map(pages.map((p) => [p.rel, 0]));
  // Which pages each page and the index link to: only measured when a `hops` budget asks.
  const edges = new Map<string, Set<string>>();
  const { budgets, problems: budgetProblems } = readBudgets(root);
  for (const problem of budgetProblems) add("warn", `${CONFIG_FILE}: ${problem}; it is ignored`);
  const tracked = trackedFiles(root);
  const trackedSet = new Set(tracked);
  const readSource = sourceReader(root);
  const indexable = indexableFiles(root, wikiDir);

  const indexRaw = readIfExists(join(wikiDir, "index.md"));
  if (!indexRaw) add("error", `${wiki}/index.md is missing`);
  else for (const problem of indexProblems(indexRaw)) add("warn", `${wiki}/index.md ${problem}`);

  const logRaw = readIfExists(join(wikiDir, "log.md"));
  if (!logRaw) add("error", `${wiki}/log.md is missing`);
  else for (const problem of logProblems(logRaw)) add("warn", `${wiki}/log.md ${problem}`);

  const conventionsRaw = readIfExists(join(wikiDir, "CONVENTIONS.md"));
  if (!conventionsRaw) add("error", `${wiki}/CONVENTIONS.md is missing: the schema this check enforces`);
  // Not a page, but a Markdown file in the bundle, so OKF asks it for a frontmatter with a `type`.
  else if (parseFrontmatter(conventionsRaw).data?.type === undefined)
    add(
      "warn",
      `${wiki}/CONVENTIONS.md has no frontmatter with a \`type\`, so tools that read the wiki as an Open Knowledge Format bundle reject it: ` +
        "open it with `---`, `type: schema`, `title: Wiki conventions`, `---`",
    );
  else for (const problem of yamlProblems(conventionsRaw)) add("warn", `${wiki}/CONVENTIONS.md ${problem}`);
  if (!existsSync(join(wikiDir, STATE_FILE)))
    add("error", `${wiki}/${STATE_FILE} is missing: no repository checkpoint`);

  // The index is the map: a broken link there is as bad as one on a page.
  if (indexRaw)
    checkLinks(markdownLinks(indexRaw, "index.md", wikiDir, root), { pageFiles, root, add, page: "index.md", self: "index.md", edges });
  if (indexRaw && budgets?.index && approxTokens(indexRaw) > budgets.index)
    add(
      "warn",
      `${wiki}/index.md is about ${approxTokens(indexRaw)} tokens, over its budget of ${budgets.index}: ` +
        `list areas instead of every page, each area's page linking down to its own`,
    );

  for (const page of pages) {
    const meta = page.meta;
    if (!meta) {
      add("error", "no frontmatter", page.id);
      continue;
    }

    for (const problem of yamlProblems(page.raw)) add("warn", problem, page.id);

    for (const key of REQUIRED_KEYS) {
      const value = meta[key];
      if (value === undefined || value === "" || (Array.isArray(value) && !value.length))
        add("error", `missing \`${key}:\``, page.id);
    }

    if (typeof meta.type === "string" && meta.type && !types.includes(meta.type))
      add("error", `unknown type \`${meta.type}\` (valid: ${types.join(", ")}; CONVENTIONS.md lists them)`, page.id);

    if (typeof meta.confidence === "string" && meta.confidence && !CONFIDENCE.includes(meta.confidence))
      add("error", `unknown confidence \`${meta.confidence}\` (valid: ${CONFIDENCE.join(", ")})`, page.id);

    // OKF's lifecycle keys: an OKF reader filters a page out of current knowledge on any `status`
    // but `stable`, and follows `superseded_by` only from a deprecated page.
    const status = typeof meta.status === "string" ? meta.status : "";
    if (status && !OKF_STATUS.includes(status))
      add("warn", `unknown \`status: ${status}\` (OKF knows ${OKF_STATUS.join(", ")}): readers treat it as not current`, page.id);
    const successor = typeof meta.superseded_by === "string" ? meta.superseded_by : "";
    if (successor && status !== "deprecated")
      add("warn", `\`superseded_by:\` goes with \`status: deprecated\`: on a page in force, readers ignore it`, page.id);
    if (status === "deprecated" && meta.type === "decision" && !successor)
      add("warn", "a deprecated decision names no `superseded_by:`: point it at the decision that replaced it", page.id);

    // A `sources_key:` that is not the shape `wikipoke key` prints answers nothing, so it must not
    // be what turns the error below into a warning: a typo there would hide a genuinely broken page.
    const key = typeof meta.sources_key === "string" ? meta.sources_key : "";
    if (key && !KEY_SHAPE.test(key))
      add("warn", `\`sources_key: ${key}\` is not a content key: \`wikipoke key ${page.id}\` prints the one this page should carry`, page.id);

    if (typeof meta.synced === "string" && meta.synced && !commitExists(root, meta.synced)) {
      // Squash and rebase merges throw away the commit a wiki pass stamped. With a content key the
      // page is still checkable — drift compares the sources themselves — so it is debt, not a
      // broken wiki, and `check` must not fail the branch that merged, not even with --strict.
      if (key && KEY_SHAPE.test(key))
        findings.push({
          level: "warn",
          message:
            `\`synced: ${meta.synced}\` is not a commit in this repository, which is what a squash or rebase merge leaves behind: ` +
            "`sources_key:` answers instead, so drift still judges this page. The next reconcile pass re-reads it and re-stamps both.",
          page: page.id,
          squash: true,
        });
      else add("error", `\`synced: ${meta.synced}\` is not a commit in this repository`, page.id);
    }

    // What the page's folders and wildcards claim together: fifty files split across subfolders are
    // still more than one page read, and splitting them is how the limit below gets dodged.
    const swept = new Set<string>();
    let broad = false;
    for (const source of asList(meta.sources)) {
      // A warning, not an error: a page that really is about the lock file keeps it.
      const hit = neverSourceHit(source, neverMatch, root);
      if (hit)
        add(
          "warn",
          `source \`${source}\` changes with most commits, whatever they are about, so it flags this page stale for work ` +
            `unrelated to it: cite the files the claim rests on (` +
            (never.owned
              ? `\`${hit}\` is under "Never a source" in CONVENTIONS.md)`
              : `\`${hit}\` is on wikipoke's default list; a "## Never a source" section in CONVENTIONS.md makes the list the project's)`),
          page.id,
        );
      const glob = normalizeSource(source, root);
      const re = globToRegExp(glob);
      if (!tracked.some((f) => re.test(f))) {
        add("error", `dead source (matches no tracked file): \`${source}\``, page.id);
        continue;
      }
      const claimed = indexable.filter((f) => re.test(f));
      const n = claimed.length;
      if (/[*?]/.test(glob)) for (const f of claimed) swept.add(f);
      const whole = isOverBroad(source, root);
      // A package's code usually sits in one folder, not at its root: `src/` in a single-package
      // repository claims the package just the same. Ten files keeps a small repository quiet. In a
      // large one no share is telling: a layer holding thirty modules can be a third of the
      // repository, so past fifty files a claim is more than any one page read.
      const most = n >= 10 && (n * 2 > indexable.length || n > 50);
      broad ||= whole || most;
      if (whole)
        add(
          "warn",
          `over-broad source \`${source}\` claims a whole package (${n} indexable file(s)): ` +
            `narrow it to what this page really documents, or coverage reads green for code nobody wrote up`,
          page.id,
        );
      else if (most)
        add(
          "warn",
          `over-broad source \`${source}\` claims ${n} of the ${indexable.length} indexable files: ` +
            `narrow it to what this page really documents, or coverage reads green for code nobody wrote up`,
          page.id,
        );
    }
    if (!broad && swept.size > 50)
      add(
        "warn",
        `over-broad sources: this page's folders and wildcards claim ${swept.size} indexable files together: ` +
          `list the files you read instead, or coverage reads green for code nobody wrote up`,
        page.id,
      );

    checkLinks(
      [
        ...markdownLinks(page.body, page.rel, wikiDir, root),
        ...relatedLinks(meta, page.rel, wikiDir, root),
        ...relatedLinks({ related: successor ? [successor] : [] }, page.rel, wikiDir, root),
      ],
      { pageFiles, root, add, page: page.id, self: page.rel, inbound, edges },
    );
    if (budgets?.page && approxTokens(page.raw) > budgets.page)
      add("warn", `about ${approxTokens(page.raw)} tokens, over the page budget of ${budgets.page}: split it, one page per thing it explains`, page.id);

    for (const raw of wikilinks(page.body))
      add("warn", `\`${raw}\` is not a link in this wiki: write [text](./page.md)`, page.id);

    // `path:line` is how a page points at code without transcribing it, so it is worth as much as
    // a link and rots the same way — silently, as soon as the file is edited above that line.
    for (const cite of pageCitations(page.body, page.rel, wikiDir, root))
      checkCitation(cite, { root, trackedSet, readSource, add, page: page.id });

    // `[event.ts:41](…#L41)` carries its line twice, and re-pointing the anchor leaves the text.
    // Code is stripped the way markdownLinks() strips it: a link shown in backticks is an example.
    for (const m of page.body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "").matchAll(/\[[^\]]*?:(\d+)(?:-\d+)?\]\([^)\s]*#L(\d+)[^)\s]*\)/g))
      if (m[1] !== m[2]) add("warn", `\`${m[0]}\` says line ${m[1]} and links to line ${m[2]}: one of them moved`, page.id);

    // With a hops budget the index may list areas rather than every page: distance replaces this.
    if (indexRaw && !budgets?.hops && !indexRaw.includes(page.rel)) add("warn", "not listed in index.md", page.id);
  }

  if (indexRaw && budgets?.hops) {
    // Breadth first from the index: a page is as far as the fewest links an agent follows to it.
    const distance = new Map<string, number>([["index.md", 0]]);
    let frontier = ["index.md"];
    while (frontier.length) {
      const next: string[] = [];
      for (const from of frontier)
        for (const to of edges.get(from) ?? [])
          if (!distance.has(to)) {
            distance.set(to, (distance.get(from) ?? 0) + 1);
            next.push(to);
          }
      frontier = next;
    }
    for (const page of pages) {
      const hops = distance.get(page.rel);
      if (hops === undefined) add("warn", `no chain of links reaches it from index.md (budget: ${budgets.hops}): link it from the index or from a page near it`, page.id);
      else if (hops > budgets.hops)
        add("warn", `${hops} links from index.md, past the budget of ${budgets.hops}: link it from the index or from a page nearer it`, page.id);
    }
  }

  for (const [rel, count] of inbound)
    if (count === 0) add("warn", "orphan: no other page links here", rel.replace(/\.md$/, ""));

  // The wikipoke-query skill reads index.md first and drills down. Past a certain page count that
  // stops ranking and only lists; saying so here keeps the "do we need search?" decision alive.
  if (pages.length > INDEX_SCALE_LIMIT)
    add(
      "warn",
      `${pages.length} pages: past ~${INDEX_SCALE_LIMIT}, reading index.md first stops telling ` +
        `pages apart. Decide on ranked search over page bodies.`,
    );

  return {
    errors: findings.filter((f) => f.level === "error"),
    warnings: findings.filter((f) => f.level === "warn"),
    pages: pages.length,
    lastDeepLint: deepPass(logRaw).last,
  };
}

/** Past this many days without a deep pass, `check` shows the line in yellow. `check drift` never prints it. */
export const DEEP_PASS_DAYS = 30;

/** How long since the wikipoke-lint skill last read the pages, as `log.md` records it. */
export interface DeepPass {
  /** The day of the newest `wikipoke-lint --deep` entry, or null when the log has none. */
  last: string | null;
  /** Days since that pass or, with none, since the oldest day in the log; null with no day at all. */
  days: number | null;
  /** Older than DEEP_PASS_DAYS. A wiki seeded this month is not due, pass or no pass. */
  due: boolean;
}

/**
 * Reads both shapes of the log: a `* **wikipoke-lint --deep**: …` entry under its day, and the old
 * `## YYYY-MM-DD · wikipoke-lint --deep` heading. The newest date wins, not the first one: the old
 * shape is oldest first. A plain `wikipoke-lint` entry does not count; it reads no page.
 */
export function deepPass(raw: string, today = new Date().toISOString().slice(0, 10)): DeepPass {
  const text = raw.replace(/^```[\s\S]*?^```/gm, "");
  let day: string | undefined;
  let first: string | undefined;
  let last: string | null = null;
  for (const line of text.split("\n")) {
    const heading = /^## (\d{4}-\d{2}-\d{2})(?=\s|$)(.*)$/.exec(line);
    if (heading) {
      day = heading[1] as string;
      if (!first || day < first) first = day;
    }
    const deep = heading
      ? /^\s*·\s*wikipoke-lint --deep\b/.test(heading[2] as string)
      : /^\s*[*-] \*\*wikipoke-lint --deep\b/.test(line);
    if (deep && day && (!last || day > last)) last = day;
  }
  const from = last ?? first;
  const days = from === undefined ? null : Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000);
  return { last, days, due: days !== null && days > DEEP_PASS_DAYS };
}

/** The one line `check` prints about it. Yellow past the threshold, with the skill to run. */
export function deepPassLine({ last, days, due }: DeepPass): string {
  const ago = (n: number): string => (n === 0 ? "today" : n === 1 ? "1 day ago" : `${n} days ago`);
  const when = last === null ? `never${due && days !== null ? `, in a log that starts ${ago(days)}` : ""}` : ago(days ?? 0);
  return `${due ? color.yellow("lint") : color.dim("lint")}      last deep pass: ${when} ${color.dim("-> wikipoke-lint --deep")}`;
}

/** A plain value opening with one of these is read by YAML as something else: a list, a map, a tag, an anchor… */
const INDICATOR = /^(?:[[\]{},#&*!|>'"%@`]|[-?:](?:[ \t]|$))/;

/**
 * Frontmatter lines a strict YAML parser reads differently from wikipoke, or not at all. wikipoke's
 * own reader splits a line at the first ": " on purpose, so it accepts them, while Obsidian, static
 * site generators and every YAML library reject or misread the page. The same line walk as
 * `parseFrontmatter`: `key: value` and `  - item`. A warning, not an error: wikipoke itself reads
 * the page fine, and what breaks is every other tool.
 */
export function yamlProblems(raw: string): string[] {
  if (!raw.startsWith("---")) return [];
  const end = raw.indexOf("\n---", 3);
  if (end === -1) return [];
  const problems: string[] = [];
  let list = false; // whether a `- item` line has an empty `key:` above it to belong to
  for (const line of raw.slice(raw.indexOf("\n") + 1, end).split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (line.includes("\t")) {
      problems.push(`frontmatter line \`${line.trim()}\` holds a tab, which YAML rejects there: use spaces`);
      continue;
    }
    const item = line.match(/^( +- +)(.*)$/);
    const pair = item ? null : line.match(/^([A-Za-z_][\w-]*:)(.*)$/);
    if (item && !list) continue; // wikipoke skips it too; nothing to compare
    if (!item && !pair) {
      problems.push(`frontmatter line \`${line.trim()}\` is not \`key: value\` or \`- item\`: wikipoke skips it, YAML reads it into the value above or rejects it`);
      continue;
    }
    const [, lead = "", rest = ""] = item ?? pair ?? [];
    if (pair) list = rest.trim() === "";
    if (pair && rest && !/^ /.test(rest)) {
      problems.push(`frontmatter \`${line.trim()}\` has no space after \`${lead}\`, so YAML reads the whole line as text: write \`${lead} ${rest}\``);
      continue;
    }
    const value = rest.trim();
    const key = pair?.[1]?.slice(0, -1);
    if (key && PROVENANCE.has(key) && value.startsWith("{")) {
      // Meant as a map: the Open Knowledge Format's `{ by, at }`, which wikipoke keeps as text.
      const problem = provenanceProblem(value);
      if (problem) problems.push(`frontmatter \`${key}: …\` ${problem}`);
      continue;
    }
    // `- [a, b]` is a list inside the list to YAML, and one string to wikipoke.
    const reason = value && (item && value.startsWith("[") ? "is a `[…]` list inside a list" : misread(value));
    if (!reason) continue;
    const fix = value.startsWith("[")
      ? "write it as a block list, one `- item` per line"
      : `quote it, \`${lead.trim()} ${singleQuoted(value)}\``;
    problems.push(`frontmatter \`${lead.trim()} …\` ${reason}, which a strict YAML parser reads differently: ${fix}`);
  }
  return problems;
}

/**
 * The value a quoted line should hold. Single quotes, because inside them YAML reads every character
 * as written, backslashes included, and an inner `'` is written twice; `unquote` reads it back the
 * same. A value that was already quoted, badly, keeps what is inside its quotes.
 */
function singleQuoted(value: string): string {
  const text = /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
  return `'${text.replaceAll("'", "''")}'`;
}

/** The trust keys of the Open Knowledge Format (§5.2), the only frontmatter values meant as a map. */
const PROVENANCE = new Set(["generated", "verified"]);

/** OKF's `status` values (§5.4); absent means `stable`. */
export const OKF_STATUS = ["draft", "stable", "deprecated"];

/** The OKF version wikipoke writes, as `index.md` declares it. */
export const OKF_VERSION = "0.3";

/**
 * What is wrong with a `{ by: <actor>, at: <datetime> }` value, or null. The actor follows OKF §7:
 * `<producer>/<version>` for an agent, or `<scheme>:<id>`, where `human:` is a person and any other
 * scheme (`process:`, `team:`) is not. The time is a date-time with its offset or a bare date, as
 * OKF v0.3 §5 allows, quoted or not.
 */
export function provenanceProblem(value: string): string | null {
  const map = value.match(/^\{\s*by:\s*([^,{}\s]+)\s*,\s*at:\s*([^,{}\s]+)\s*\}$/);
  if (!map) return "is not `{ by: <actor>, at: <datetime> }`";
  const [, by = "", quoted = ""] = map;
  if (!/^(?:[a-z][\w+.-]*:[\w.@:-]+|[\w.-]+\/[\w.:-]+)$/.test(by))
    return `names \`${by}\`, not an actor: \`<harness>/<model>\`, \`human:<id>\` or \`process:<id>\``;
  const at = /^(["']).*\1$/.test(quoted) ? quoted.slice(1, -1) : quoted;
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(at))
    return `has \`at: ${quoted}\`, not an ISO 8601 time with its offset, such as \`2026-10-11T14:00:00Z\``;
  return null;
}

/**
 * What OKF readers would trip on in the bundle's root `index.md` (§8.1): a frontmatter declaring the
 * version, and only the keys a root index carries. Warnings: wikipoke reads the index as it is.
 */
export function indexProblems(raw: string): string[] {
  const data = parseFrontmatter(raw).data;
  if (!data)
    return [`has no frontmatter, so OKF readers cannot tell which version the bundle follows: open it with \`---\`, \`okf_version: "${OKF_VERSION}"\`, \`---\``];
  const problems = yamlProblems(raw);
  const version = data.okf_version;
  if (version === undefined) problems.push(`declares no \`okf_version\`: add \`okf_version: "${OKF_VERSION}"\` to its frontmatter`);
  else if (version !== OKF_VERSION)
    problems.push(`declares \`okf_version: ${JSON.stringify(version)}\`; wikipoke writes Open Knowledge Format ${OKF_VERSION} bundles: make it \`"${OKF_VERSION}"\``);
  else if (!/^okf_version:\s*["']/m.test(raw)) problems.push(`has \`okf_version\` unquoted, which YAML reads as a number: write \`okf_version: "${OKF_VERSION}"\``);
  return problems;
}

function misread(value: string): string | null {
  if (value.startsWith("'")) return /^'(?:[^']|'')*'$/.test(value) ? null : "is single-quoted with a lone `'` inside";
  // Only the escapes `unquote` decodes: YAML reads any other backslash differently, or rejects it.
  if (value.startsWith('"')) return /^"(?:[^"\\]|\\["\\/])*"$/.test(value) ? null : 'is double-quoted with a backslash or a lone `"` inside';
  if (value.startsWith("["))
    // wikipoke splits a flow list at every comma, so an item YAML reads another way is a different list.
    return /^\[[^[\]{}]*\]$/.test(value) && value.slice(1, -1).split(",").every((item) => !item.trim() || !misread(item.trim()))
      ? null
      : "is a `[…]` list with an item YAML reads as something else";
  if (INDICATOR.test(value)) return `starts with \`${value[0]}\``;
  if (/:(?:[ \t]|$)/.test(value)) return "holds `: `";
  if (/[ \t]#/.test(value)) return "holds ` #`, where YAML starts a comment";
  return null;
}

/**
 * The log's shape is the Open Knowledge Format's (§9): newest first, one `## YYYY-MM-DD` heading per
 * day, each pass a `* **<skill>**: …` entry under it. Wikis written before that have one
 * `## YYYY-MM-DD · <skill>` heading per pass, oldest first: still read, and named as the old shape,
 * because the next pass that writes the log rewrites it. Warnings only: the log is history, not the
 * wiki's truth. Headings inside fenced code are examples, not days.
 */
export function logProblems(raw: string): string[] {
  const text = raw.replace(/^```[\s\S]*?^```/gm, "");
  const headings = [...text.matchAll(/^## (\d{4}-\d{2}-\d{2})(?=\s|$)(.*)$/gm)].map((m) => ({ date: m[1] as string, rest: (m[2] as string).trim() }));
  if (!headings.length) return ["has no `## YYYY-MM-DD` heading: one per day, newest first"];
  const old = headings.filter((h) => h.rest.startsWith("·")).length;
  if (old)
    return [
      `${old === headings.length ? "has the old shape" : "mixes the new shape with the old one"}, a \`## YYYY-MM-DD · <skill>\` heading per pass, oldest first: ` +
        "the next pass that writes the log rewrites it newest first, one heading per day, each pass a `* **<skill>**: …` entry",
    ];
  const problems: string[] = [];
  // A date the calendar does not have (2026-02-31) is not ISO 8601, whatever its digits look like.
  const bad = headings.find((h) => new Date(`${h.date}T00:00:00Z`).toISOString().slice(0, 10) !== h.date);
  if (bad) problems.push(`heading \`## ${bad.date}\` is not a real date`);
  const odd = headings.find((h) => h.rest);
  if (odd) problems.push(`heading \`## ${odd.date} ${odd.rest}\` holds more than the date: the skill goes in the entry, \`* **<skill>**: …\``);
  const seen = new Set<string>();
  const twice = headings.find((h) => (seen.has(h.date) ? true : (seen.add(h.date), false)));
  if (twice) problems.push(`has two \`## ${twice.date}\` headings: one per day, every pass of that day under it`);
  const order = headings.findIndex((h, i) => i > 0 && h.date > (headings[i - 1]?.date ?? ""));
  if (order > 0) problems.push(`is not newest first: \`## ${headings[order]?.date}\` comes after \`## ${headings[order - 1]?.date}\``);
  return problems;
}

/** Reads a repository file once, split into lines. Pages cite the same file many times over. */
function sourceReader(root: string): ReadSource {
  const cache = new Map<string, string[] | null>();
  return (path) => {
    if (cache.has(path)) return cache.get(path) ?? null;
    let body: string[] | null = null;
    // `git ls-files` still lists a file deleted in the working tree, which is exactly when someone
    // checks before committing (#49): no file, or a directory, is a finding and never a crash.
    if (statSync(join(root, path), { throwIfNoEntry: false })?.isFile())
      // The trailing newline is not a line: "past the end of a 5-line file" must say 5.
      body = readFileSync(join(root, path), "utf8").replace(/\n$/, "").split("\n");
    cache.set(path, body);
    return body;
  };
}

interface CitationContext {
  root: string;
  trackedSet: Set<string>;
  readSource: ReadSource;
  add: Add;
  page: string;
}

/**
 * A citation is checked as far as a machine can: the file is tracked, and the line is still there,
 * not blank, and not just the end of a block. It cannot know whether line 96 still says what the
 * page claims — that is the wikipoke-lint skill's deep pass, and drift carries each citation
 * through the diff from the commit that wrote it — but "the file lost 40 lines" it can see, and so
 * is a line that holds nothing but `}`: nobody cites a closing brace, so the code moved under it.
 * A warning, never an error: a pointer that drifted is debt.
 */
function checkCitation({ raw, path, line }: Citation, { root, trackedSet, readSource, add, page }: CitationContext): void {
  if (!trackedSet.has(path)) {
    // No directory means it is probably prose, not a path. A missing directory means an example.
    if (path.includes("/") && existsSync(join(root, dirname(path))))
      add("warn", `\`${raw}\` points at a file that is not tracked here`, page);
    return;
  }
  const body = readSource(path);
  if (!body) return add("warn", `\`${raw}\` points at ${path}, deleted in the working tree`, page);
  // Indexed, not compared against the length: the line either is there or it is not, and asserting
  // it is there because a regexp elsewhere only ever captures 1 upwards is how this once crashed.
  const text = body[line - 1];
  if (text === undefined) add("warn", `\`${raw}\` is past the end of ${path} (${body.length} lines): the code moved`, page);
  else if (!text.trim()) add("warn", `\`${raw}\` lands on a blank line: the code moved`, page);
  else if (/^[)\]};,]+$/.test(text.trim())) add("warn", `\`${raw}\` lands on \`${text.trim()}\`, the end of a block: the code moved`, page);
}

function readIfExists(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

interface LinkContext {
  pageFiles: Set<string>;
  root: string;
  add: Add;
  page: string;
  self: string;
  inbound?: Map<string, number>;
  /** Filled with the pages each page links to, for the distance from the index. */
  edges?: Map<string, Set<string>>;
}

function checkLinks(links: Link[], { pageFiles, root, add, page, self, inbound, edges }: LinkContext): void {
  for (const link of links) {
    if (link.kind === "external" || link.target === null) continue;
    if (link.kind === "repo") {
      if (!existsSync(join(root, link.target))) add("error", `broken link to a repository file: \`${link.raw}\``, page);
      continue;
    }
    if (pageFiles.has(link.target)) {
      if (inbound && link.target !== self) inbound.set(link.target, (inbound.get(link.target) ?? 0) + 1);
      if (edges && link.target !== self) {
        const out = edges.get(self) ?? new Set<string>();
        edges.set(self, out.add(link.target));
      }
      continue;
    }
    if (NON_PAGES.has(link.target)) continue;
    add("error", `broken link: \`${link.raw}\``, page);
  }
}

/** Human report. Prints an OK line when clean: this one is run by a person. */
export function report(res: LintResult): number {
  if (!res.errors.length && !res.warnings.length) {
    console.log(color.green(`✓ lint: OK (${res.pages} pages)`));
    return 0;
  }
  for (const f of res.errors) console.log(`${color.red("error")}     ${f.page ? color.bold(f.page) + " — " : ""}${f.message}`);
  for (const f of res.warnings) console.log(`${color.yellow("warn")}      ${f.page ? color.bold(f.page) + " — " : ""}${f.message}`);
  console.log(color.dim(`\n${res.errors.length} error(s) · ${res.warnings.length} warning(s) · ${res.pages} pages`));
  return res.errors.length + res.warnings.length;
}
