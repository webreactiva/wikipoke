// Puts the wiki's working parts into a repository and takes them out again.
//
// `init` writes what every wiki needs: the schema, the ignore list and the skills. Hooks are
// optional and only installed on request (`wikipoke hooks add <name>`). Most run the wiki's
// notifier at a moment where knowing that the wiki is behind is useful: after a commit, or when an
// agent starts a session. `context` runs the same script in its other mode, to name the pages of
// each file an agent opens or edits. One, `decisions`, asks the agent to jot down the decisions it
// makes in the wiki's inbox instead. None of them writes the wiki.
//
// Everything written here is spelled for this repository's wiki directory: the templates carry a
// {{WIKI}} placeholder, so a project that keeps its wiki in docs/wiki gets skills, hooks and a
// schema that say docs/wiki. Nothing downstream has to look the path up.
//
// Every file wikipoke rewrites carries MARKER. A file without it belongs to the project and is
// never touched: it is reported as a step to do by hand instead.
//
// `templates/` sits next to `src/` in the repository and next to `dist/` in an install, and this
// file is two levels down in both, so one relative URL reaches it either way.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG_FILE, DEFAULT_WIKI, HOOK_FILE, IGNORE_FILE, INBOX_DIR, chooseWiki, gitOrNull, wikiDir } from "./lib.ts";

export const MARKER = "managed by wikipoke";
export const SKILLS = ["wikipoke-ingest", "wikipoke-query", "wikipoke-lint", "wikipoke-agents", "wikipoke-implement", "wikipoke-decision"];
const NEUTRAL_SKILLS = ".agents/skills";
const CLAUDE_SKILLS = ".claude/skills";
const SETTINGS = ".claude/settings.json";
const AGENTS = "AGENTS.md";
const BLOCK = /<!-- wikipoke:start[\s\S]*?<!-- wikipoke:end -->\n?/;
const DECISIONS_BLOCK = /<!-- wikipoke:decisions:start[\s\S]*?<!-- wikipoke:decisions:end -->\n?/;
const templates = fileURLToPath(new URL("../../templates/", import.meta.url));

/** What every command that writes returns: one bucket per outcome, all of them paths but `manual`. */
export interface Report {
  created: string[];
  updated: string[];
  removed: string[];
  kept: string[];
  manual: string[];
}

/** The buckets that hold a path, as opposed to a sentence for a person to act on. */
type Placed = "created" | "updated" | "removed" | "kept";

/** One optional hook: where it lives, when it speaks, and what suggests the project uses it. */
export interface Hook {
  where: string;
  when: string;
  signs: string[];
}

export type HookName = "git" | "claude" | "opencode" | "cursor" | "agents" | "decisions" | "context";

/**
 * A hook plus what this repository says about it right now. `outdated` means installed, but its
 * file or the notifier it runs differs from what this version of wikipoke would write.
 */
export interface HookState extends Hook {
  name: HookName;
  installed: boolean;
  outdated: boolean;
  detected: boolean;
}

export interface InitOptions {
  dir?: string;
}

/** Installing or removing one hook: everything each needs, and the report it writes into. */
type HookAction = (root: string, wiki: string, out: Report) => void;

const notifier = (wiki: string): string => `${wiki}/${HOOK_FILE}`;
// Claude Code runs it from wherever the session started: anchor it to the project, quoted for spaces.
const notify = (wiki: string): string => `sh "$CLAUDE_PROJECT_DIR/${notifier(wiki)}"`;
/** Whether settings text runs this wiki's notifier, as written now or as 0.4 wrote it (`sh wiki/…`). */
const runsNotifier = (text: string, wiki: string): boolean =>
  text.includes(`$CLAUDE_PROJECT_DIR/${notifier(wiki)}`) || text.includes(`sh ${notifier(wiki)}`);
/** The context hook's command: the same script, in the mode that names a file's pages. */
const contextCommand = (wiki: string): string => `${notify(wiki)} context`;
const CONTEXT_PLUGIN = ".opencode/plugin/wikipoke-context.js";
/** Claude Code's file tools and its shell, by name: anchored, so a tool whose name merely starts with Read is left alone. */
const CONTEXT_TOOLS = "^(Read|Edit|MultiEdit|Write|NotebookEdit|Bash)$";
/** The two entries wikipoke keeps in `.claude/settings.json`, each under its own event. */
const CLAUDE_ENTRIES = {
  claude: {
    event: "SessionStart",
    entry: (wiki: string) => ({ matcher: "startup|resume", hooks: [{ type: "command", command: notify(wiki), timeout: 15 }] }),
    // Any entry that runs the notifier in its plain mode, as written now or by an older version.
    ours: (entry: string, wiki: string) => runsNotifier(entry, wiki) && !entry.includes(`${HOOK_FILE}\\" context`),
  },
  context: {
    event: "PreToolUse",
    entry: (wiki: string) => ({ matcher: CONTEXT_TOOLS, hooks: [{ type: "command", command: contextCommand(wiki), timeout: 10 }] }),
    ours: (entry: string, wiki: string) => runsNotifier(entry, wiki) && entry.includes(`${HOOK_FILE}\\" context`),
  },
} as const;
type ClaudeHook = keyof typeof CLAUDE_ENTRIES;
const inboxIgnore = (root: string, wiki: string): string => join(root, wiki, INBOX_DIR, ".gitignore");
const INBOX_IGNORE = `# ${MARKER}: decision notes are scratch work, never committed\n*\n`;
const DECISIONS_SECTION = /^##\s+decisions worth recording\s*$/im;

/** Whether an ignore file does nothing but ignore everything: wikipoke's, or an agent's bare `*`. */
const ignoresAll = (text: string | null): boolean =>
  text !== null &&
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .join("\n") === "*";

/**
 * The hooks that tell someone the wiki is behind. `decisions` asks for notes instead, and
 * `context` names the pages of a file an agent opens: neither says the wiki owes work.
 */
export const NOTIFIES = (name: HookName): boolean => name !== "decisions" && name !== "context";
/** The hooks that run the notifier script, in either of its modes: it lives as long as one does. */
const RUNS_SCRIPT = (name: HookName): boolean => name !== "decisions";
/** Whether the project shows signs of OpenCode, where the context hook has a plugin to write. */
const usesOpencode = (root: string): boolean => HOOKS.opencode.signs.some((sign) => existsSync(join(root, sign)));

/** The optional hooks: where each one lives, when it speaks, and what suggests the project uses it. */
export const HOOKS: Record<HookName, Hook> = {
  git: { where: ".git/hooks/post-commit", when: "after each commit, in your terminal", signs: [] },
  // Not a bare `.claude`: init writes .claude/skills itself, so the directory's existence would
  // only prove wikipoke had run. These are files a project puts there, or does not.
  claude: { where: SETTINGS, when: "when a Claude Code session starts", signs: ["CLAUDE.md", SETTINGS, ".claude/settings.local.json"] },
  opencode: { where: ".opencode/plugin/wikipoke.js", when: "when an OpenCode session starts", signs: [".opencode", "opencode.json"] },
  cursor: { where: ".cursor/rules/wikipoke.mdc", when: "a rule Cursor reads in every session", signs: [".cursor", ".cursorrules"] },
  agents: { where: AGENTS, when: "a note for Codex, Claude Code and any agent that reads AGENTS.md", signs: [AGENTS] },
  // No signs: capturing decisions is a habit a project chooses, nothing in a repository implies it.
  decisions: { where: AGENTS, when: "agents note their decisions for the next ingest", signs: [] },
  // No signs either: it speaks on every file an agent opens, so it is asked for, never suggested.
  // Claude Code always (like the skills, it cannot be detected), OpenCode where the project uses it.
  context: { where: `${SETTINGS}, ${CONTEXT_PLUGIN}`, when: "names the pages of each file an agent opens", signs: [] },
};

const template = (name: string, wiki: string): string =>
  readFileSync(join(templates, name), "utf8").replaceAll("{{WIKI}}", wiki);
const read = (path: string | null): string | null => (path && existsSync(path) ? readFileSync(path, "utf8") : null);
const report = (): Report => ({ created: [], updated: [], removed: [], kept: [], manual: [] });

function write(path: string, content: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mode) chmodSync(path, mode);
}

/** Removes empty directories upwards, stopping at the first one that still holds something. */
function prune(dir: string, root: string): void {
  while (dir !== root && dir.startsWith(root)) {
    try {
      rmdirSync(dir);
    } catch {
      return;
    }
    dir = dirname(dir);
  }
}

/** Writes a file wikipoke manages: when missing, or when it is still wikipoke's. */
function place(
  root: string,
  path: string,
  content: string,
  out: Report,
  { mode, foreign }: { mode?: number; foreign?: string } = {},
): void {
  const rel = relative(root, path);
  const old = read(path);
  if (old !== null && !old.includes(MARKER)) {
    out.manual.push(foreign ?? `${rel} exists and is not managed by wikipoke: left unchanged.`);
    return;
  }
  if (old === content) return;
  write(path, content, mode);
  out[old === null ? "created" : "updated"].push(rel);
}

/** Deletes a file wikipoke manages; a file that is not its own stays. */
function unplace(root: string, path: string, out: Report, { keepDirs = false }: { keepDirs?: boolean } = {}): void {
  const old = read(path);
  if (old === null) return;
  if (!old.includes(MARKER)) {
    out.manual.push(`${relative(root, path)} is not managed by wikipoke: left in place.`);
    return;
  }
  rmSync(path);
  if (!keepDirs) prune(dirname(path), root);
  out.removed.push(relative(root, path));
}

function postCommitPath(root: string): string | null {
  const hooks = gitOrNull(root, ["rev-parse", "--git-path", "hooks"])?.trim();
  if (!hooks) return null;
  const dir = resolve(root, hooks);
  // Husky 9 points git at .husky/_ and rewrites every file in it on each install. Its wrapper, `h`,
  // runs the hook of the same name one level up, which is the one that lasts.
  return join(existsSync(join(dir, "h")) ? dirname(dir) : dir, "post-commit");
}

/**
 * The homes an agent looks in. Claude Code reads only `.claude/skills`; OpenCode, Codex and the
 * rest read the neutral `.agents/skills`. Both are written every time, because a skill nobody can
 * see is a skill that does not exist, and detecting Claude Code from the repository does not work:
 * it runs perfectly well against a checkout with no `.claude/` and no `CLAUDE.md` in it. They are
 * inert Markdown either way — nothing runs them until a person names one — which is the whole
 * difference between a skill and a hook.
 */
const SKILL_HOMES = [NEUTRAL_SKILLS, CLAUDE_SKILLS];

function writeSkills(root: string, home: string, wiki: string, out: Report): void {
  for (const skill of SKILLS) place(root, join(root, home, skill, "SKILL.md"), template(`skills/${skill}/SKILL.md`, wiki), out);
}

/**
 * The schema, the ignore list and the skills. No hooks: those are asked for separately.
 * `dir` moves the wiki, and is remembered in .wikipoke.json so every later command agrees.
 */
export function init(root: string, { dir }: InitOptions = {}): Report {
  const out = report();
  let wiki = wikiDir(root);
  if (dir !== undefined) {
    // The CLI rejects a bad `--dir` before it gets here, so this only catches a programmatic
    // caller. It throws rather than reporting: a report that says nothing went wrong while none
    // of the files were written is worse than no report at all.
    const choice = chooseWiki(dir, root);
    if (!choice.ok) throw new Error(choice.problem);
    wiki = choice.wiki;
    const path = join(root, CONFIG_FILE);
    const current = read(path);
    // The default needs no configuration; anything else is written down so nothing has to guess.
    // Only `wiki` is this command's: whatever else the project set there (budgets) stays.
    let rest: Record<string, unknown> = {};
    try {
      const parsed: unknown = current === null ? {} : JSON.parse(current);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) rest = { ...(parsed as Record<string, unknown>) };
    } catch {
      // unreadable: rewritten with the wiki alone, as before
    }
    delete rest.wiki;
    const config = wiki === DEFAULT_WIKI ? rest : { wiki, ...rest };
    const wanted_ = Object.keys(config).length ? `${JSON.stringify(config, null, 2)}\n` : null;
    if (wanted_ === null && current !== null) {
      rmSync(path);
      out.removed.push(CONFIG_FILE);
    } else if (wanted_ !== null && wanted_ !== current) {
      write(path, wanted_);
      out[current === null ? "created" : "updated"].push(CONFIG_FILE);
    }
  }

  // The schema and the ignore list are the project's the moment they exist: never overwritten.
  for (const [file, source] of [["CONVENTIONS.md", "CONVENTIONS.md"], [IGNORE_FILE, "wikipokeignore"]] as const) {
    const path = join(root, wiki, file);
    if (existsSync(path)) out.kept.push(relative(root, path));
    else {
      write(path, template(source, wiki));
      out.created.push(relative(root, path));
    }
  }
  // Kept, but not in silence: a schema that fell behind the skills reading it is how rules go
  // missing. The ignore list is left out on purpose — every project tailors it, so it always differs.
  const conventions = join(root, wiki, "CONVENTIONS.md");
  if (out.kept.includes(relative(root, conventions)) && read(conventions) !== template("CONVENTIONS.md", wiki))
    out.manual.push(
      // Worded for the agent that runs `update` as much as for a person: twice an agent read "carry
      // over what you want" as a to-do and replaced the project's file with the template.
      `${relative(root, conventions)} differs from the template this version ships. It is the project's file and was ` +
        `kept on purpose; what to carry over from the template is the person's call. To compare: ` +
        `diff <(sed 's/{{WIKI}}/${wiki}/g' ${join(templates, "CONVENTIONS.md")}) ${relative(root, conventions)}. ` +
        `If you are an agent: tell the person what differs, and do not replace or rewrite the file yourself.` +
        // The one change the skills depend on: they now write the log newest first, one heading per day.
        (read(conventions)?.startsWith("---")
          ? ""
          : ` It predates the Open Knowledge Format shape: take at least its frontmatter (\`type: schema\`) and its "State and log" section, which the skills now follow.`),
    );
  for (const home of SKILL_HOMES) writeSkills(root, home, wiki, out);
  return out;
}

/** Where each hook's own file is, and what this version would put there; claude has no file of its own. */
const HOOK_FILES: Record<HookName, (root: string, wiki: string) => { path: string | null; content: string } | null> = {
  git: (root, wiki) => ({ path: postCommitPath(root), content: template("post-commit", wiki) }),
  claude: () => null,
  opencode: (root, wiki) => ({ path: join(root, HOOKS.opencode.where), content: template("opencode-plugin.js", wiki) }),
  cursor: (root, wiki) => ({ path: join(root, HOOKS.cursor.where), content: template("cursor-rule.mdc", wiki) }),
  agents: (root, wiki) => ({ path: join(root, AGENTS), content: template("agents-block.md", wiki) }),
  decisions: (root, wiki) => ({ path: join(root, AGENTS), content: template("agents-decisions.md", wiki) }),
  context: (root, wiki) => ({ path: join(root, CONTEXT_PLUGIN), content: template("opencode-context.js", wiki) }),
};

/**
 * Whether an installed hook differs from what `hooks add` would write now. Nothing here writes:
 * a hook changes what someone's terminal or agent sees, so updating it waits for them to ask.
 */
function outdated(root: string, wiki: string, name: HookName): boolean {
  if (RUNS_SCRIPT(name) && read(join(root, notifier(wiki))) !== template("wikipoke-hook.sh", wiki)) return true;
  if (name === "claude") return !claudeEntryCurrent(root, wiki, "claude");
  if (name === "context") {
    if (!claudeEntryCurrent(root, wiki, "context")) return true;
    // The plugin only where it was written: a project without OpenCode never had one.
    const plugin = read(join(root, CONTEXT_PLUGIN));
    return plugin !== null && plugin.includes(MARKER) && plugin !== template("opencode-context.js", wiki);
  }
  const file = HOOK_FILES[name](root, wiki);
  if (!file) return false;
  const current = read(file.path) ?? "";
  // AGENTS.md is shared: only wikipoke's block is compared. A post-commit the project owns holds
  // only the line it was told to add, and the notifier that line runs was compared above.
  if (name === "agents") return current.match(BLOCK)?.[0] !== file.content.match(BLOCK)?.[0] || !claudeImport(root).has;
  if (name === "decisions") return current.match(DECISIONS_BLOCK)?.[0] !== file.content.match(DECISIONS_BLOCK)?.[0] || !claudeImport(root).has;
  return current.includes(MARKER) && current !== file.content;
}

const INSTALLED: Record<HookName, (root: string, wiki: string) => boolean> = {
  // By the notifier it runs, not the marker: a post-commit the project owns gets that line added by
  // hand, and never the marker, which would hand the whole file to wikipoke.
  git: (root, wiki) => read(postCommitPath(root))?.includes(notifier(wiki)) ?? false,
  claude: (root, wiki) => claudeEntries(root, wiki, "claude").length > 0,
  opencode: (root) => read(join(root, HOOKS.opencode.where))?.includes(MARKER) ?? false,
  cursor: (root) => read(join(root, HOOKS.cursor.where))?.includes(MARKER) ?? false,
  agents: (root) => BLOCK.test(read(join(root, AGENTS)) ?? ""),
  decisions: (root) => DECISIONS_BLOCK.test(read(join(root, AGENTS)) ?? ""),
  context: (root, wiki) => claudeEntries(root, wiki, "context").length > 0 || (read(join(root, CONTEXT_PLUGIN))?.includes(MARKER) ?? false),
};

/** Every optional hook, whether it is installed, and whether the project shows signs of using it. */
export function hookStatus(root: string, wiki: string = wikiDir(root)): HookState[] {
  return (Object.entries(HOOKS) as [HookName, Hook][]).map(([name, hook]) => {
    const installed = INSTALLED[name](root, wiki);
    return {
      name,
      ...hook,
      installed,
      outdated: installed && outdated(root, wiki, name),
      detected: hook.signs.some((sign) => existsSync(join(root, sign))),
    };
  });
}

const ADD: Record<HookName, HookAction> = {
  git(root, wiki, out) {
    const path = postCommitPath(root);
    if (!path) {
      out.manual.push("No git hooks directory was found for this repository.");
      return;
    }
    place(root, path, template("post-commit", wiki), out, {
      mode: 0o755,
      foreign: `${relative(root, path)} already exists. Add this line to it: sh "$(git rev-parse --show-toplevel)/${notifier(wiki)}"`,
    });
  },
  claude(root, wiki, out) {
    // The briefing points at a skill, so Claude Code has to be able to see the skills.
    writeSkills(root, CLAUDE_SKILLS, wiki, out);
    const outcome = wireClaude(root, wiki, "claude");
    if (outcome === "manual") out.manual.push(`${SETTINGS} could not be read as JSON. Add a SessionStart hook running \`${notify(wiki)}\` to it.`);
    else if (outcome !== "kept") out[outcome].push(SETTINGS);
  },
  context(root, wiki, out) {
    const outcome = wireClaude(root, wiki, "context");
    if (outcome === "manual")
      out.manual.push(`${SETTINGS} could not be read as JSON. Add a PreToolUse hook on ${CONTEXT_TOOLS} running \`${contextCommand(wiki)}\` to it.`);
    else if (outcome !== "kept") out[outcome].push(SETTINGS);
    if (usesOpencode(root)) place(root, join(root, CONTEXT_PLUGIN), template("opencode-context.js", wiki), out);
  },
  opencode: (root, wiki, out) => place(root, join(root, HOOKS.opencode.where), template("opencode-plugin.js", wiki), out),
  cursor: (root, wiki, out) => place(root, join(root, HOOKS.cursor.where), template("cursor-rule.mdc", wiki), out),
  agents(root, wiki, out) {
    addBlock(root, BLOCK, template("agents-block.md", wiki), out);
    importAgents(root, out);
  },
  decisions(root, wiki, out) {
    addBlock(root, DECISIONS_BLOCK, template("agents-decisions.md", wiki), out);
    importAgents(root, out);
    // The inbox ignores itself, so no project has to touch its own .gitignore for scratch notes.
    // It is never committed, so in a fresh clone the agent that writes the first note creates it:
    // a bare `*` is the same file, and is left as it is.
    if (!ignoresAll(read(inboxIgnore(root, wiki)))) place(root, inboxIgnore(root, wiki), INBOX_IGNORE, out);
    // The block points at a section a CONVENTIONS.md older than this hook does not have, and
    // without it capture has no bar. Said, not written: the schema is the project's.
    const conventions = read(join(root, wiki, "CONVENTIONS.md"));
    if (conventions !== null && !DECISIONS_SECTION.test(conventions))
      out.manual.push(
        `${wiki}/CONVENTIONS.md has no "## Decisions worth recording" section, so agents have no bar to capture by: ` +
          `copy it from ${join(templates, "CONVENTIONS.md")}.`,
      );
  },
};

const REMOVE: Record<HookName, HookAction> = {
  git(root, _wiki, out) {
    const path = postCommitPath(root);
    if (path) unplace(root, path, out, { keepDirs: true });
  },
  claude(root, wiki, out) {
    // The skills in .claude/skills stay: they are skills, not a hook, and `uninstall` takes them.
    const outcome = unwireClaude(root, wiki, "claude");
    if (outcome === "removed") out.removed.push(`${SETTINGS} (SessionStart hook)`);
    if (outcome === "manual") out.manual.push(`Remove the \`${notify(wiki)}\` SessionStart hook from ${SETTINGS} by hand.`);
  },
  context(root, wiki, out) {
    const outcome = unwireClaude(root, wiki, "context");
    if (outcome === "removed") out.removed.push(`${SETTINGS} (PreToolUse hook)`);
    if (outcome === "manual") out.manual.push(`Remove the \`${contextCommand(wiki)}\` PreToolUse hook from ${SETTINGS} by hand.`);
    unplace(root, join(root, CONTEXT_PLUGIN), out);
  },
  opencode: (root, _wiki, out) => unplace(root, join(root, HOOKS.opencode.where), out),
  cursor: (root, _wiki, out) => unplace(root, join(root, HOOKS.cursor.where), out),
  agents(root, _wiki, out) {
    removeBlock(root, BLOCK, "wikipoke block", out);
    dropDeadImport(root, out);
  },
  decisions(root, wiki, out) {
    removeBlock(root, DECISIONS_BLOCK, "decisions block", out);
    dropDeadImport(root, out);
    // Anything still in the inbox would reach git without the ignore file, so it stays until the
    // folder holds nothing else. Every entry counts, not only the notes drift reports.
    const path = inboxIgnore(root, wiki);
    const left = existsSync(dirname(path)) ? readdirSync(dirname(path)).filter((name) => name !== ".gitignore").length : 0;
    if (left) out.manual.push(`${wiki}/${INBOX_DIR}/ still holds ${left} file(s): integrate the notes with wikipoke-ingest, then remove the folder.`);
    else if (ignoresAll(read(path))) {
      rmSync(path);
      prune(dirname(path), root);
      out.removed.push(relative(root, path));
    } else unplace(root, path, out);
  },
};

/** Adds a managed block to the end of AGENTS.md, or replaces the one already there. */
function addBlock(root: string, pattern: RegExp, block: string, out: Report): void {
  const path = join(root, AGENTS);
  const old = read(path);
  const match = old?.match(pattern);
  const next =
    old && match
      ? old.replace(pattern, block)
      : old?.trim()
        ? `${old.replace(/\n+$/, "")}\n\n${block}`
        : block;
  if (next === old) return;
  write(path, next);
  out[old === null ? "created" : "updated"].push(AGENTS);
}

function removeBlock(root: string, pattern: RegExp, label: string, out: Report): void {
  const path = join(root, AGENTS);
  const old = read(path);
  if (old === null || !pattern.test(old)) return;
  const rest = withoutBlock(old, pattern);
  if (rest.trim()) write(path, rest);
  else rmSync(path);
  out.removed.push(`${AGENTS} (${label})`);
}

/**
 * Where Claude Code would import AGENTS.md from, and whether it already does. Claude Code reads
 * AGENTS.md only where no CLAUDE.md exists, and some of its sessions never do, so the agents block
 * reaches it for certain only through an `@AGENTS.md` line: in
 * ./CLAUDE.md, or in .claude/CLAUDE.md when that is the only one, where the path climbs a level. A
 * CLAUDE.md that is a link to AGENTS.md already is the same file.
 */
function claudeImport(root: string): { path: string; line: string; has: boolean; imports: RegExp } {
  const top = join(root, "CLAUDE.md");
  const nested = join(root, ".claude", "CLAUDE.md");
  const [path, line] = existsSync(top) || !existsSync(nested) ? [top, "@AGENTS.md"] : [nested, "@../AGENTS.md"];
  const imports = new RegExp(`^[ \\t]*${line === "@AGENTS.md" ? "@(\\./)?" : "@\\.\\./"}AGENTS\\.md[ \\t]*$\\n?`, "m");
  const content = read(path);
  if (content === null) return { path, line, has: false, imports };
  const agents = join(root, AGENTS);
  if (existsSync(agents) && realpathSync(path) === realpathSync(agents)) return { path, line, has: true, imports };
  return { path, line, has: imports.test(content), imports };
}

/** Makes CLAUDE.md import AGENTS.md: a line added, or the file created holding only that line. */
function importAgents(root: string, out: Report): void {
  const { path, line, has } = claudeImport(root);
  if (has) return;
  const old = read(path);
  write(path, old?.trim() ? `${old.replace(/\n+$/, "")}\n\n${line}\n` : `${line}\n`);
  out[old === null ? "created" : "updated"].push(relative(root, path));
}

/**
 * The import is left alone while AGENTS.md exists: it is the project's way to give Claude Code the
 * same instructions, block or no block, and nothing tells a line wikipoke added from one a person
 * did. Once AGENTS.md is gone it points at nothing, so it goes, and a CLAUDE.md it was all of with it.
 */
function dropDeadImport(root: string, out: Report): void {
  if (existsSync(join(root, AGENTS))) return;
  const { path, line, has, imports } = claudeImport(root);
  const old = read(path);
  if (old === null || !has) return;
  const rest = old.replace(imports, "").replace(/\n{3,}/g, "\n\n");
  if (rest.trim()) write(path, rest);
  else rmSync(path);
  out.removed.push(`${relative(root, path)} (${line})`);
}

/** Installs the named hooks, and the notifier they all run. */
export function addHooks(root: string, names: HookName[], wiki: string = wikiDir(root)): Report {
  const out = report();
  if (names.some(RUNS_SCRIPT)) place(root, join(root, notifier(wiki)), template("wikipoke-hook.sh", wiki), out, { mode: 0o755 });
  for (const name of names) ADD[name](root, wiki, out);
  return out;
}

/**
 * After an upgrade: what `init` refreshes, plus the hooks already installed that an older version
 * wrote. Running it is the yes a hook update waits for; a hook that is not installed stays out.
 */
export function update(root: string): Report {
  const out = init(root);
  const stale = hookStatus(root).filter((hook) => hook.outdated).map((hook) => hook.name);
  if (!stale.length) return out;
  const hooks = addHooks(root, stale);
  for (const label of Object.keys(out) as (keyof Report)[]) out[label].push(...hooks[label]);
  return out;
}

/** Removes the named hooks, and the notifier once no hook is left to run it. */
export function removeHooks(root: string, names: HookName[], wiki: string = wikiDir(root)): Report {
  const out = report();
  for (const name of names) REMOVE[name](root, wiki, out);
  if (!hookStatus(root, wiki).some((hook) => hook.installed && RUNS_SCRIPT(hook.name))) unplace(root, join(root, notifier(wiki)), out);
  return out;
}

/** Takes out the skills and every hook. The wiki itself (pages, schema, checkpoint) stays. */
export function uninstall(root: string): Report {
  const wiki = wikiDir(root);
  const out = removeHooks(root, Object.keys(HOOKS) as HookName[], wiki);
  for (const home of SKILL_HOMES)
    for (const skill of SKILLS) unplace(root, join(root, home, skill, "SKILL.md"), out);
  return out;
}

/** The file without one of wikipoke's blocks, and without the blank lines the block sat between. */
function withoutBlock(text: string, pattern: RegExp): string {
  const match = text.match(pattern);
  if (!match || match.index === undefined) return text;
  const before = text.slice(0, match.index).replace(/\n+$/, "");
  const after = text.slice(match.index + match[0].length).replace(/^\n+/, "");
  if (!before) return after;
  return after ? `${before}\n\n${after}` : `${before}\n`;
}

/** `.claude/settings.json` as far as wikipoke reads it: its entries among whatever else is in there. */
interface ClaudeSettings {
  hooks?: Record<string, unknown[] | undefined>;
  [key: string]: unknown;
}

function readSettings(root: string): ClaudeSettings | null {
  try {
    const settings: unknown = JSON.parse(read(join(root, SETTINGS)) ?? "{}");
    return settings && typeof settings === "object" && !Array.isArray(settings) ? (settings as ClaudeSettings) : null;
  } catch {
    return null;
  }
}

/** The entries under one hook's event that are wikipoke's, as JSON text. */
function claudeEntries(root: string, wiki: string, hook: ClaudeHook): string[] {
  const { event, ours } = CLAUDE_ENTRIES[hook];
  const list = readSettings(root)?.hooks?.[event];
  return (Array.isArray(list) ? list : []).map((entry) => JSON.stringify(entry)).filter((entry) => ours(entry, wiki));
}

/**
 * Whether the one entry wikipoke keeps for a hook runs what this version would, on the tools it
 * would. A timeout the project changed by hand is the project's, and does not make it outdated.
 */
function claudeEntryCurrent(root: string, wiki: string, hook: ClaudeHook): boolean {
  const entries = claudeEntries(root, wiki, hook);
  const wanted = CLAUDE_ENTRIES[hook].entry(wiki);
  const [only] = entries;
  if (entries.length !== 1 || !only) return false;
  const entry = JSON.parse(only) as { matcher?: unknown };
  return entry.matcher === wanted.matcher && wanted.hooks.every((h) => only.includes(JSON.stringify(h.command)));
}

/** Adds one hook entry to `.claude/settings.json`, keeping everything else in it. */
function wireClaude(root: string, wiki: string, hook: ClaudeHook): Placed | "manual" {
  const path = join(root, SETTINGS);
  const raw = read(path);
  const config = readSettings(root);
  if (!config) return "manual";
  if (claudeEntryCurrent(root, wiki, hook)) return "kept";
  const { event, entry, ours } = CLAUDE_ENTRIES[hook];
  config.hooks ??= {};
  // An older entry for the same hook is replaced, not kept beside the new one.
  const others = (config.hooks[event] ?? []).filter((e) => !ours(JSON.stringify(e), wiki));
  config.hooks[event] = [...others, entry(wiki)];
  write(path, `${JSON.stringify(config, null, 2)}\n`);
  return raw === null ? "created" : "updated";
}

function unwireClaude(root: string, wiki: string, hook: ClaudeHook): "removed" | "manual" | null {
  const path = join(root, SETTINGS);
  const raw = read(path);
  if (raw === null || !runsNotifier(raw, wiki)) return null;
  const config = readSettings(root);
  if (!config) return "manual";
  const { event, ours } = CLAUDE_ENTRIES[hook];
  const list = config.hooks?.[event] ?? [];
  const kept = list.filter((e) => !ours(JSON.stringify(e), wiki));
  if (kept.length === list.length || !config.hooks) return null;
  if (kept.length) config.hooks[event] = kept;
  else delete config.hooks[event];
  if (!Object.keys(config.hooks).length) delete config.hooks;
  if (!Object.keys(config).length) {
    rmSync(path);
    prune(dirname(path), root);
  } else write(path, `${JSON.stringify(config, null, 2)}\n`);
  return "removed";
}
