import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { get } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { serve } from "../src/atlas/serve.ts";
import type { Snapshot } from "../src/atlas/snapshot.ts";
import { hookStatus } from "../src/lib/install.ts";
import { DEFAULT_NEVER_SOURCES, neverMatchers, neverSourceHit, parseFrontmatter } from "../src/lib/lib.ts";
import { DEEP_PASS_DAYS, deepPass, logProblems, yamlProblems } from "../src/lib/lint.ts";
import { fromRoot } from "../src/lib/pages.ts";
import { hookChoices } from "../src/lib/setup.ts";
import { shellFiles } from "../src/lib/shell.ts";

// The sources, not the build: Node strips the types as it runs them, so `npm test` needs no
// `npm run build` first and the tests exercise exactly the file a contributor edits.
const cli = fileURLToPath(new URL("../src/bin/wikipoke.ts", import.meta.url));

function put(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function git(root: string, ...args: string[]): string {
  // Piped, so the post-commit notifier that init installs does not print into the test report.
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
}

/** A small repository with some code, committed. */
function repo(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "wikipoke-"));
  git(root, "init", "-q");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "test");
  const all: Record<string, string> = {
    "README.md": "# demo\n",
    "docs/guide.md": "guide\n",
    "src/billing/invoice.js": "export const total = 1;\n",
    "src/billing/tax.js": "export const rate = 0.2;\n",
    "src/cli.js": "console.log('hi');\n",
    ".gitignore": "node_modules/\n",
    ...files,
  };
  for (const [path, content] of Object.entries(all)) put(root, path, content);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return root;
}

function wikipoke(root: string, ...args: string[]): { code: number | null; out: string } {
  const res = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  return { code: res.status, out: res.stdout + res.stderr };
}

/**
 * A PATH with node and the system tools but no wikipoke. Node gets a folder of its own: nvm keeps
 * every global package's binary beside it, a global or linked wikipoke included.
 */
function noCliPath(): string {
  const bin = mkdtempSync(join(tmpdir(), "wikipoke-bin-"));
  symlinkSync(process.execPath, join(bin, "node"));
  return [bin, "/usr/bin", "/bin"].join(":");
}

interface PageOptions {
  type?: string;
  sources?: string[];
  synced?: string;
  key?: string;
  body?: string;
  wiki?: string;
}

function page(root: string, path: string, options: PageOptions = {}): void {
  const { type = "entity", sources = ["src/billing"], synced, key, body = "", wiki = "wiki" } = options;
  put(
    root,
    `${wiki}/${path}`,
    `---\ntitle: ${path}\ntype: ${type}\nresponsibility: documents ${path}\nsources:\n` +
      sources.map((s) => `  - ${s}\n`).join("") +
      `synced: ${synced ?? git(root, "rev-parse", "--short", "HEAD")}\n` +
      (key === undefined ? "" : `sources_key: ${key}\n`) +
      `---\n${body}\n`,
  );
}

/** The content key the CLI prints for a page, as the ingest skill would copy it. */
function keyOf(root: string, id: string): string {
  const printed = json<{ page: string; sources_key: string | null }[]>(root, "key", id, "--json");
  return printed[0]?.sources_key ?? "";
}

/** The UTC day `n` days before today, as the log writes it. */
const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** Seeds the wiki the way the ingest skill would: pages, index, log, checkpoint. */
function seed(root: string, wiki = "wiki"): void {
  wikipoke(root, "init", ...(wiki === "wiki" ? [] : ["--dir", wiki]));
  page(root, "architecture.md", { type: "architecture", sources: ["src/cli.js"], body: "See [billing](./components/billing.md).", wiki });
  page(root, "components/billing.md", { body: "Back to [the map](../architecture.md).", wiki });
  put(root, `${wiki}/index.md`, '---\nokf_version: "0.3"\n---\n\n# Wiki\n\n- [Architecture](./architecture.md)\n- [Billing](./components/billing.md)\n');
  // Seeded today: a log that starts a month back is due a deep lint pass, and check would say so.
  put(root, `${wiki}/log.md`, `# Log\n\n## ${daysAgo(0)}\n\n* **wikipoke-ingest (seed)**: seeded\n`);
  put(root, `${wiki}/.wikipoke-state.json`, JSON.stringify({ version: 1, last_indexed_commit: git(root, "rev-parse", "HEAD") }));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "seed wiki");
  // The checkpoint and every page now point at the commit before the seed, which only touched wiki/.
}

/** The shapes `check --json` returns, as far as the assertions below read them. */
interface DriftJson {
  against?: string;
  pending: string[];
  repo: { status: string; commits?: number; files?: number; last?: string; fallback?: string; shallow?: true };
  stale: { id: string; by: string; files: string[]; citations: { raw: string; now: number | null }[] }[];
  moved: { id: string; citations: { raw: string; now: number | null }[] }[];
  skipped: { id: string; reason: string }[];
  fresh: string[];
}
interface CoverageJson {
  unclaimed: string[];
  ignored: string[];
}
interface LintJson {
  errors: { page?: string; message: string }[];
  warnings: { page?: string; message: string; squash?: true }[];
  lastDeepLint: string | null;
}

/**
 * A wiki pass on a branch, squash-merged into the trunk, then cloned afresh: exactly how a page's
 * `synced:` commit stops existing for everybody (#3). The clone is the point — the commit object
 * survives in the repository that wrote it, so only a fresh clone shows what the rest of the team
 * sees. Returns the clone and the sha the page still names.
 */
function squashMerged(options: { key?: boolean; thenEdit?: string; checkpoint?: boolean } = {}): { clone: string; gone: string } {
  const root = repo();
  seed(root);
  const trunk = git(root, "rev-parse", "--abbrev-ref", "HEAD");

  git(root, "checkout", "-qb", "feature");
  put(root, "src/billing/invoice.js", "export const total = 2;\n");
  git(root, "commit", "-qam", "invoices round per line");
  const gone = git(root, "rev-parse", "--short", "HEAD");
  // The pass re-reads the page against that commit and re-stamps it, with the key wikipoke prints.
  page(root, "components/billing.md", {
    synced: gone,
    ...(options.key === false ? {} : { key: keyOf(root, "components/billing") }),
    body: "Back to [the map](../architecture.md).",
  });
  // A reconcile pass also advances the checkpoint, to the same branch commit (#31).
  if (options.checkpoint)
    put(root, "wiki/.wikipoke-state.json", JSON.stringify({ version: 1, last_indexed_commit: git(root, "rev-parse", "HEAD") }));
  git(root, "commit", "-qam", "wiki: reconcile billing");

  git(root, "checkout", "-q", trunk);
  git(root, "merge", "--squash", "feature");
  git(root, "commit", "-qm", "invoices round per line (#1)");
  git(root, "branch", "-qD", "feature");

  // Through file://, not the path: a plain local clone hardlinks the whole object database across,
  // unreachable commits and all, and the squashed sha would still resolve. Over a transport only
  // what the branch reaches is packed, which is what everyone but the author of the branch gets.
  const clone = mkdtempSync(join(tmpdir(), "wikipoke-clone-"));
  execFileSync("git", ["clone", "-q", `file://${root}`, clone], { stdio: "pipe" });
  git(clone, "config", "user.email", "test@example.com");
  git(clone, "config", "user.name", "test");
  if (options.thenEdit !== undefined) {
    put(clone, "src/billing/invoice.js", options.thenEdit);
    git(clone, "commit", "-qam", "invoices round per total again");
  }
  return { clone, gone };
}

const json = <T>(root: string, ...args: string[]): T => JSON.parse(wikipoke(root, ...args).out) as T;
const read = (root: string, path: string): string => readFileSync(join(root, path), "utf8");
const ALL_HOOKS = ["git", "claude", "opencode", "cursor", "agents"];

test("init writes the schema, the ignore list and the skills in both homes, and no hook unless asked", () => {
  const root = repo();
  const { code, out } = wikipoke(root, "init");
  assert.equal(code, 0);
  for (const home of [".agents/skills", ".claude/skills"])
    for (const skill of ["wikipoke-ingest", "wikipoke-query", "wikipoke-lint", "wikipoke-agents", "wikipoke-implement", "wikipoke-decision"])
      assert.ok(existsSync(join(root, home, skill, "SKILL.md")), `${home}/${skill}`);
  for (const path of ["wiki/CONVENTIONS.md", "wiki/.wikipokeignore"]) assert.ok(existsSync(join(root, path)), path);
  // A skill is inert until someone names it; a hook fires on its own. Only the second needs a yes.
  for (const path of ["wiki/.wikipoke-hook.sh", ".git/hooks/post-commit", ".claude/settings.json", "AGENTS.md", "wiki/.wikipoke-state.json"])
    assert.ok(!existsSync(join(root, path)), path);
  // Nobody to ask when an agent runs it, so the output hands the decision on rather than dropping it.
  assert.match(out, /No hook was installed/);
  assert.match(out, /If you are an agent reading this/);
  assert.match(out, /wikipoke hooks add <name>/);
  // --yes, for an agent in a real terminal, is that same plain run.
  assert.equal(wikipoke(repo(), "init", "--yes").out, out);
});

test("the skills reach Claude Code even in a repository that shows no sign of it", () => {
  // Claude Code reads only .claude/skills and runs fine against a checkout with no CLAUDE.md and
  // no .claude/ in it, so detection cannot decide this: the skills go to both homes always.
  const bare = repo();
  wikipoke(bare, "init");
  assert.ok(existsSync(join(bare, ".claude/skills/wikipoke-ingest/SKILL.md")));
  assert.doesNotMatch(wikipoke(bare, "hooks").out, /claude .* used here/, "and .claude/skills is not itself a sign");

  const settings = '{"permissions":{"allow":["Bash(ls)"]}}';
  const root = repo({ "CLAUDE.md": "# rules\n", ".claude/settings.json": settings });
  const { out } = wikipoke(root, "init");
  assert.equal(read(root, ".claude/settings.json"), settings, "init never touches the settings");
  assert.match(out, /claude .* used here/);
});

test("the notifier says when it finds no CLI, and runs wikipoke from source in wikipoke's own repository", () => {
  const root = repo();
  seed(root);
  wikipoke(root, "hooks", "add", "git");
  // No global wikipoke and no node_modules: only the tools the notifier itself needs.
  const env = { ...process.env, PATH: noCliPath() };
  const notify = (): string => execFileSync("sh", ["wiki/.wikipoke-hook.sh"], { cwd: root, env, encoding: "utf8" });
  assert.match(notify(), /the CLI is not installed here, so the wiki goes unchecked/);

  // The same repository, named wikipoke and holding its CLI's source: that CLI answers.
  put(root, "package.json", '{\n  "name": "wikipoke"\n}\n');
  put(root, "src/bin/wikipoke.ts", "console.log(`from source: ${process.argv.slice(2).join(' ')}`);\n");
  assert.equal(notify(), "from source: check drift\n");
});

test("a repository with no hook installed is told so, and told what to run", () => {
  const root = repo();
  wikipoke(root, "init");
  assert.match(wikipoke(root, "hooks").out, /No hook was installed/);
  wikipoke(root, "hooks", "add", "agents");
  assert.doesNotMatch(wikipoke(root, "hooks").out, /No hook was installed/, "silent once one is in");
  assert.doesNotMatch(wikipoke(root, "init").out, /No hook was installed/, "and so is a re-run of init");
});

test("the interactive checklist ticks what is used or installed, and unticking never removes", () => {
  const root = repo();
  put(root, "CLAUDE.md", "# project\n");
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "git");
  const choices = hookChoices(hookStatus(root));
  assert.deepEqual(choices.initial, ["git", "claude"]);
  // An installed, current hook ticked again changes nothing; one left unticked stays installed.
  assert.deepEqual(choices.wanted(["git", "claude", "agents"]), ["claude", "agents"]);
  assert.deepEqual(choices.wanted([]), []);
  // Every row fits 80 columns with its hint; a narrower terminal drops the hint instead of wrapping.
  assert.ok(choices.options.every((option) => option.hint));
  assert.match(choices.options[0]?.hint ?? "", /installed$/);
  assert.ok(hookChoices(hookStatus(root), 30).options.every((option) => !option.hint));
});

test("hooks add wires every agent, keeps what the files already hold, and is idempotent", () => {
  const root = repo({
    "CLAUDE.md": "# rules\n",
    ".claude/settings.json": '{"permissions":{"allow":["Bash(ls)"]}}',
    "AGENTS.md": "# Rules\n\nBe kind.\n",
  });
  wikipoke(root, "init");
  assert.equal(wikipoke(root, "hooks", "add", ...ALL_HOOKS).code, 0);

  assert.match(read(root, "wiki/.wikipoke-hook.sh"), /managed by wikipoke/);
  assert.match(read(root, ".git/hooks/post-commit"), /wiki\/\.wikipoke-hook\.sh/);
  const settings = JSON.parse(read(root, ".claude/settings.json"));
  assert.deepEqual(settings.permissions, { allow: ["Bash(ls)"] });
  assert.equal(settings.hooks.SessionStart[0].hooks[0].command, 'sh "$CLAUDE_PROJECT_DIR/wiki/.wikipoke-hook.sh"');
  assert.match(read(root, ".opencode/plugin/wikipoke.js"), /experimental\.chat\.system\.transform/);
  assert.match(read(root, ".cursor/rules/wikipoke.mdc"), /alwaysApply: true/);
  assert.match(read(root, "AGENTS.md"), /^# Rules\n\nBe kind\.\n\n<!-- wikipoke:start/);

  const list = wikipoke(root, "hooks").out.trim().split("\n");
  assert.equal(list.filter((line) => /installed/.test(line)).length, ALL_HOOKS.length, list.join("\n"));

  assert.doesNotMatch(wikipoke(root, "hooks", "add", ...ALL_HOOKS).out, /created|updated/);
  assert.equal(JSON.parse(read(root, ".claude/settings.json")).hooks.SessionStart.length, 1);
  assert.equal(read(root, "AGENTS.md").match(/wikipoke:start/g)?.length, 1);
});

test("a Claude hook written by 0.4 shows as outdated, and hooks add replaces it instead of adding a second", () => {
  const root = repo();
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "claude");
  const old = { hooks: { SessionStart: [{ matcher: "startup|resume", hooks: [{ type: "command", command: "sh wiki/.wikipoke-hook.sh", timeout: 15 }] }] } };
  put(root, ".claude/settings.json", JSON.stringify(old, null, 2));
  assert.match(wikipoke(root, "hooks").out, /claude.*installed, outdated/);
  wikipoke(root, "hooks", "add", "claude");
  const start = JSON.parse(read(root, ".claude/settings.json")).hooks.SessionStart;
  assert.equal(start.length, 1);
  assert.equal(start[0].hooks[0].command, 'sh "$CLAUDE_PROJECT_DIR/wiki/.wikipoke-hook.sh"');
  assert.doesNotMatch(wikipoke(root, "hooks").out, /claude.*outdated/);
  wikipoke(root, "hooks", "remove", "claude");
  assert.ok(!existsSync(join(root, ".claude/settings.json")));
});

test("hooks remove takes out one hook at a time, and the notifier goes with the last one", () => {
  const root = repo({ "AGENTS.md": "# Rules\n\nBe kind.\n" });
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "git", "agents");
  wikipoke(root, "hooks", "remove", "agents");
  assert.equal(read(root, "AGENTS.md"), "# Rules\n\nBe kind.\n");
  assert.ok(existsSync(join(root, "wiki/.wikipoke-hook.sh")), "git still runs it");
  wikipoke(root, "hooks", "remove", "git");
  assert.ok(!existsSync(join(root, ".git/hooks/post-commit")));
  assert.ok(!existsSync(join(root, "wiki/.wikipoke-hook.sh")));

  // An AGENTS.md that only ever held wikipoke's block goes with it.
  const bare = repo();
  wikipoke(bare, "hooks", "add", "agents");
  assert.ok(existsSync(join(bare, "AGENTS.md")));
  wikipoke(bare, "hooks", "remove", "agents");
  assert.ok(!existsSync(join(bare, "AGENTS.md")));
  assert.ok(!existsSync(join(bare, "CLAUDE.md")), "the CLAUDE.md that only imported it goes too");
});

test("size budgets are off until .wikipoke.json sets them, and then lint warns past each", () => {
  const root = repo();
  seed(root);
  const lintOut = (): string => wikipoke(root, "check", "lint").out;
  const quiet = lintOut();
  assert.doesNotMatch(quiet, /budget/, "no budgets, no word about them");

  // A long page, a deep page behind it, and budgets small enough to trip.
  page(root, "components/billing/invoice.md", { body: "Up to [billing](../billing.md).\n\n" + "word ".repeat(400) });
  page(root, "components/billing/invoice/rounding.md", { body: "Up to [invoice](../invoice.md)." });
  put(root, "wiki/components/billing.md", read(root, "wiki/components/billing.md").replace("Back to", "See [invoice](./billing/invoice.md). Back to"));
  put(root, "wiki/components/billing/invoice.md", read(root, "wiki/components/billing/invoice.md").replace("Up to", "Down to [rounding](./invoice/rounding.md). Up to"));
  put(root, ".wikipoke.json", JSON.stringify({ budgets: { index: 10, page: 300, hops: 2 } }));
  const out = lintOut();
  assert.match(out, /wiki\/index\.md is about \d+ tokens, over its budget of 10/);
  assert.match(out, /components\/billing\/invoice — about \d+ tokens, over the page budget of 300/);
  assert.match(out, /components\/billing\/invoice\/rounding — 3 links from index\.md, past the budget of 2/);
  // With a hops budget, a page reached through its area's page need not be listed in the index.
  assert.doesNotMatch(out, /components\/billing\/invoice — not listed in index\.md/);

  // A page nothing reaches from the index, and a budget that is not one.
  put(root, ".wikipoke.json", JSON.stringify({ budgets: { hops: 1, pages: 9, page: "big" } }));
  page(root, "concepts/lonely.md", { body: "Nobody links here." });
  const odd = lintOut();
  assert.match(odd, /concepts\/lonely — no chain of links reaches it from index\.md/);
  assert.match(odd, /`budgets\.pages` is not a budget/);
  assert.match(odd, /`budgets\.page` must be a whole number above 0/);

  // init --dir keeps what else the project set in .wikipoke.json.
  wikipoke(root, "init", "--dir", "docs/wiki");
  const config = JSON.parse(read(root, ".wikipoke.json")) as { wiki?: string; budgets?: unknown };
  assert.equal(config.wiki, "docs/wiki");
  assert.deepEqual(config.budgets, { hops: 1, pages: 9, page: "big" });
  wikipoke(root, "init", "--dir", "wiki");
  assert.deepEqual(JSON.parse(read(root, ".wikipoke.json")), { budgets: { hops: 1, pages: 9, page: "big" } });
});

test("the agents hook makes CLAUDE.md import AGENTS.md, so Claude Code reads the block too", () => {
  // No CLAUDE.md: one is created holding only the import.
  const fresh = repo();
  seed(fresh);
  assert.match(wikipoke(fresh, "hooks", "add", "agents").out, /created\s+CLAUDE\.md/);
  assert.equal(read(fresh, "CLAUDE.md"), "@AGENTS.md\n");

  // A CLAUDE.md of the project's own: the line is added, and nothing else is touched.
  const own = repo({ "CLAUDE.md": "# Rules\n\nUse pnpm.\n" });
  seed(own);
  wikipoke(own, "hooks", "add", "agents");
  assert.equal(read(own, "CLAUDE.md"), "# Rules\n\nUse pnpm.\n\n@AGENTS.md\n");
  assert.doesNotMatch(wikipoke(own, "hooks", "add", "agents").out, /created|updated/, "idempotent");

  // Already imported, in either spelling, or a link to AGENTS.md itself: left as it is.
  const imported = repo({ "CLAUDE.md": "@./AGENTS.md\n", "AGENTS.md": "# Rules\n" });
  seed(imported);
  wikipoke(imported, "hooks", "add", "agents");
  assert.equal(read(imported, "CLAUDE.md"), "@./AGENTS.md\n");
  const linked = repo({ "AGENTS.md": "# Rules\n" });
  symlinkSync("AGENTS.md", join(linked, "CLAUDE.md"));
  seed(linked);
  wikipoke(linked, "hooks", "add", "agents");
  assert.match(read(linked, "CLAUDE.md"), /<!-- wikipoke:start/, "the link is the same file");
  assert.doesNotMatch(read(linked, "AGENTS.md"), /@AGENTS\.md/);

  // Only .claude/CLAUDE.md: the import goes there, a level up.
  const nested = repo({ ".claude/CLAUDE.md": "# Rules\n" });
  seed(nested);
  wikipoke(nested, "hooks", "add", "agents");
  assert.equal(read(nested, ".claude/CLAUDE.md"), "# Rules\n\n@../AGENTS.md\n");
  assert.ok(!existsSync(join(nested, "CLAUDE.md")));

  // An install from before this: the hook reads as outdated, and update adds the import.
  rmSync(join(own, "CLAUDE.md"));
  assert.match(wikipoke(own, "hooks").out, /agents .* outdated/);
  wikipoke(own, "update");
  assert.equal(read(own, "CLAUDE.md"), "@AGENTS.md\n");

  // Removing the block keeps the import while AGENTS.md holds the project's own rules.
  const kept = repo({ "AGENTS.md": "# Rules\n" });
  seed(kept);
  wikipoke(kept, "hooks", "add", "agents");
  wikipoke(kept, "hooks", "remove", "agents");
  assert.equal(read(kept, "AGENTS.md"), "# Rules\n");
  assert.equal(read(kept, "CLAUDE.md"), "@AGENTS.md\n");
});

test("the decisions hook asks agents for notes in its own block, and the inbox ignores itself", () => {
  const root = repo({ "AGENTS.md": "# Rules\n\nBe kind.\n" });
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "agents", "decisions");
  const agents = read(root, "AGENTS.md");
  assert.match(agents, /<!-- wikipoke:decisions:start[\s\S]*wiki\/CONVENTIONS\.md[\s\S]*<!-- wikipoke:decisions:end -->/);
  assert.match(agents, /Decisions worth recording/, "it points at the bar, it does not restate it");
  assert.match(read(root, "wiki/.inbox/.gitignore"), /^\*$/m);
  put(root, "wiki/.inbox/2026-10-02-ring-buffer.md", "---\ndecided_by: agent\n---\nChose a ring buffer.\n");
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=all", "wiki/.inbox"), "", "notes never reach git");
  assert.doesNotMatch(wikipoke(root, "hooks", "add", "decisions").out, /created|updated/, "idempotent");

  // A note is not a notifier: on its own it installs none, and `hooks` still says none is.
  const bare = repo();
  wikipoke(bare, "init");
  wikipoke(bare, "hooks", "add", "decisions");
  assert.ok(!existsSync(join(bare, "wiki/.wikipoke-hook.sh")));
  assert.match(wikipoke(bare, "hooks").out, /decisions .* installed[\s\S]*No notifier hook was installed/);

  // Removing it leaves the agents block, and keeps the ignore file while notes still wait.
  const removed = wikipoke(root, "hooks", "remove", "decisions").out;
  assert.doesNotMatch(read(root, "AGENTS.md"), /wikipoke:decisions/);
  assert.match(read(root, "AGENTS.md"), /^# Rules\n\nBe kind\.\n\n<!-- wikipoke:start/);
  assert.match(removed, /still holds 1 file/);
  assert.ok(existsSync(join(root, "wiki/.inbox/.gitignore")));
  assert.ok(existsSync(join(root, "wiki/.wikipoke-hook.sh")), "the agents hook still runs the notifier");
  rmSync(join(root, "wiki/.inbox/2026-10-02-ring-buffer.md"));
  wikipoke(root, "hooks", "remove", "decisions");
  assert.ok(!existsSync(join(root, "wiki/.inbox")), "an empty inbox goes with the hook");
});

test("the decisions hook keeps an agent's own `*`, warns about a schema with no bar, and follows --dir", () => {
  const root = repo({ "AGENTS.md": "# Rules\n" });
  wikipoke(root, "init", "--dir", "docs/wiki");
  // In a fresh clone the ignore file is gone (it ignores itself), and an agent writes a bare `*`.
  put(root, "docs/wiki/.inbox/.gitignore", "*\n");
  const added = wikipoke(root, "hooks", "add", "decisions").out;
  assert.doesNotMatch(added, /not managed by wikipoke|CONVENTIONS\.md has no/);
  assert.equal(read(root, "docs/wiki/.inbox/.gitignore"), "*\n", "left as the agent wrote it");
  assert.match(read(root, "AGENTS.md"), /docs\/wiki\/CONVENTIONS\.md[\s\S]*docs\/wiki\/\.inbox\//);
  put(root, "docs/wiki/.inbox/2026-10-02-ring-buffer.md", "note\n");
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").pending, ["docs/wiki/.inbox/2026-10-02-ring-buffer.md"]);
  rmSync(join(root, "docs/wiki/.inbox/2026-10-02-ring-buffer.md"));
  assert.match(wikipoke(root, "hooks", "remove", "decisions").out, /removed\s+docs\/wiki\/\.inbox\/\.gitignore/);

  // A schema older than the hook has no bar, and says so rather than letting agents invent one.
  writeFileSync(join(root, "docs/wiki/CONVENTIONS.md"), "---\ntype: schema\n---\n# our own\n");
  assert.match(wikipoke(root, "hooks", "add", "decisions").out, /has no "## Decisions worth recording" section/);
});

test("a managed block is updated where it sits, and AGENTS.md goes only with the last block", () => {
  const root = repo({ "AGENTS.md": "# Rules\n" });
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "agents", "decisions");
  const tail = "\n## Later\n\nWritten after the blocks.\n";
  const edited = `${read(root, "AGENTS.md").replace("## Decisions while implementing", "## An older wording")}${tail}`;
  writeFileSync(join(root, "AGENTS.md"), edited);
  assert.match(wikipoke(root, "hooks").out, /decisions .* installed, outdated/);
  assert.doesNotMatch(wikipoke(root, "hooks").out, /^ {2}agents .* outdated/m);
  wikipoke(root, "hooks", "add", "decisions");
  const now = read(root, "AGENTS.md");
  assert.ok(now.endsWith(tail), "the project's text after the block stays after it");
  assert.match(now, /## Decisions while implementing/);
  assert.doesNotMatch(wikipoke(root, "hooks").out, /outdated/);

  // Removing agents keeps decisions and drops the notifier; removing both leaves only the project's text.
  wikipoke(root, "hooks", "remove", "agents");
  assert.match(read(root, "AGENTS.md"), /wikipoke:decisions:start/);
  assert.ok(!existsSync(join(root, "wiki/.wikipoke-hook.sh")), "no notifier hook is left to run it");
  wikipoke(root, "hooks", "remove", "decisions");
  assert.equal(read(root, "AGENTS.md"), `# Rules\n${tail}`);

  const bare = repo();
  wikipoke(bare, "hooks", "add", "agents", "decisions");
  wikipoke(bare, "hooks", "remove", "decisions", "agents");
  assert.ok(!existsSync(join(bare, "AGENTS.md")));
});

test("before seeding, check still names the decision notes waiting for the seed", () => {
  const root = repo();
  wikipoke(root, "init");
  put(root, "wiki/.inbox/2026-10-02-ring-buffer.md", "note\n");
  const { code, out } = wikipoke(root, "check");
  assert.equal(code, 0);
  assert.match(out, /unseeded[\s\S]*pending\s+1 decision note\(s\) in wiki\/\.inbox\//);
  assert.deepEqual(json(root, "check", "--json"), { seeded: false, pending: 1 });
});

test("drift counts the decision notes waiting in the inbox, and they never fail check or become pages", () => {
  const root = repo();
  seed(root);
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").pending, []);
  put(root, "wiki/.inbox/.gitignore", "*\n");
  put(root, "wiki/.inbox/2026-10-02-ring-buffer.md", "---\ndecided_by: agent\n---\nChose a ring buffer.\n");
  put(root, "wiki/.inbox/2026-10-02-overflow.md", "---\ndecided_by: agent\n---\nDrop the oldest.\n");
  const { code, out } = wikipoke(root, "check");
  assert.equal(code, 0, "pending notes are debt, not breakage");
  assert.match(out, /pending\s+2 decision note\(s\) in wiki\/\.inbox\//);
  assert.equal(wikipoke(root, "check", "--strict").code, 1);
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").pending, [
    "wiki/.inbox/2026-10-02-overflow.md",
    "wiki/.inbox/2026-10-02-ring-buffer.md",
  ]);
  const lint = json<LintJson & { pages: number }>(root, "check", "lint", "--json");
  assert.equal(lint.pages, 2, "the inbox is never walked as pages");
  assert.deepEqual(lint.errors, []);
});

test("--dir moves the wiki, and everything written names the new place", () => {
  const root = repo({ "CLAUDE.md": "# rules\n", "AGENTS.md": "# Rules\n" });
  seed(root, "docs/wiki");
  assert.deepEqual(JSON.parse(read(root, ".wikipoke.json")), { wiki: "docs/wiki" });
  assert.ok(!existsSync(join(root, "wiki")));
  for (const path of [".agents/skills/wikipoke-ingest/SKILL.md", ".claude/skills/wikipoke-lint/SKILL.md", "docs/wiki/CONVENTIONS.md"]) {
    assert.match(read(root, path), /docs\/wiki\//, path);
    assert.doesNotMatch(read(root, path), /(^|[^/\w])wiki\//m, path);
  }

  wikipoke(root, "hooks", "add", ...ALL_HOOKS);
  assert.match(read(root, ".git/hooks/post-commit"), /docs\/wiki\/\.wikipoke-hook\.sh/);
  assert.equal(JSON.parse(read(root, ".claude/settings.json")).hooks.SessionStart[0].hooks[0].command, 'sh "$CLAUDE_PROJECT_DIR/docs/wiki/.wikipoke-hook.sh"');
  assert.match(read(root, ".opencode/plugin/wikipoke.js"), /docs\/wiki\/\.wikipoke-hook\.sh/);
  assert.match(read(root, "AGENTS.md"), /docs\/wiki/);

  // The checks read the same place, and the notifier speaks from it.
  const { code, out } = wikipoke(root, "check");
  assert.equal(code, 0, out);
  assert.match(out, /current, covered and sound/);
  // With no CLI to run, it says so: silence would read as a current wiki.
  assert.match(execFileSync("sh", ["docs/wiki/.wikipoke-hook.sh"], { cwd: root, encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }), /CLI is not installed/);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  symlinkSync(cli, join(root, "node_modules/.bin/wikipoke"));
  assert.equal(execFileSync("sh", ["docs/wiki/.wikipoke-hook.sh"], { cwd: root, encoding: "utf8" }), "");

  wikipoke(root, "uninstall");
  assert.ok(existsSync(join(root, "docs/wiki/index.md")), "the wiki stays");
  assert.ok(!existsSync(join(root, "docs/wiki/.wikipoke-hook.sh")));
});

test("--dir refuses git's own directory, ignored folders, ~, backslashes and symlinks out, each for its reason", () => {
  const root = repo({ ".gitignore": "node_modules/\ndist\n" });
  symlinkSync(tmpdir(), join(root, "out"));
  symlinkSync(".git", join(root, "g"));
  const refused: [string, RegExp][] = [
    [".git/wiki", /git keeps its own files there/],
    [".GIT/wiki", /git keeps its own files there/],
    ["a/.git/wiki", /git keeps its own files there/],
    ["././.git/wiki", /git keeps its own files there/],
    ["node_modules/wiki", /git ignores it/],
    ["dist/wiki", /git ignores it/],
    ["~/wiki", /~ is not expanded here/],
    ["docs\\wiki", /Separate folders with "\/"/],
    ["out/wiki", /leads outside the repository/],
    ["g/wiki", /leads into git's own directory/],
    ["../wiki", /Give a path inside the repository/],
    ["src/billing/invoice.js", /It is a file/],
  ];
  for (const [dir, reason] of refused) {
    const { code, out } = wikipoke(root, "init", "--dir", dir);
    assert.equal(code, 2, dir);
    assert.match(out, /^Not a usable wiki directory: /, dir);
    assert.match(out, reason, dir);
  }
  assert.ok(!existsSync(join(root, ".agents")), "nothing written");
  // Fine: a folder that does not exist yet, one that only looks like .git, and ./ spelled out.
  for (const dir of ["docs/.git-notes", "./docs/./wiki/"]) assert.equal(wikipoke(root, "init", "--dir", dir).code, 0, dir);
  assert.deepEqual(JSON.parse(read(root, ".wikipoke.json")), { wiki: "docs/wiki" });

  // A wiki already set up under an ignore rule is the project's: init re-runs on it.
  put(root, ".gitignore", "node_modules/\ndist\ndocs/\n");
  assert.equal(wikipoke(root, "init", "--dir", "docs/wiki").code, 0);
  assert.equal(wikipoke(root, "init", "--dir", "docs/other").code, 2);
});

test("init and hooks leave files they do not manage alone and say what to do by hand", () => {
  const root = repo({ ".agents/skills/wikipoke-query/SKILL.md": "mine\n", ".cursor/rules/wikipoke.mdc": "ours\n" });
  put(root, ".git/hooks/post-commit", "#!/bin/sh\necho mine\n");
  put(root, "wiki/CONVENTIONS.md", "# our own schema\n");
  wikipoke(root, "init");
  const { out } = wikipoke(root, "hooks", "add", "git", "cursor");
  assert.equal(read(root, ".agents/skills/wikipoke-query/SKILL.md"), "mine\n");
  assert.equal(read(root, ".git/hooks/post-commit"), "#!/bin/sh\necho mine\n");
  assert.equal(read(root, ".cursor/rules/wikipoke.mdc"), "ours\n");
  assert.equal(read(root, "wiki/CONVENTIONS.md"), "# our own schema\n");
  assert.match(out, /post-commit already exists\. Add this line to it/);
  assert.match(out, /wikipoke\.mdc exists and is not managed by wikipoke/);

  // Following that line to the letter is what installs it.
  const line = out.match(/Add this line to it: (.*)/)?.[1] ?? "";
  put(root, ".git/hooks/post-commit", `#!/bin/sh\necho mine\n${line}\n`);
  assert.match(wikipoke(root, "hooks").out, /git .* installed/);
  assert.doesNotMatch(wikipoke(root, "hooks").out, /git .* outdated/);
});

test("with husky 9, the git hook goes where husky keeps it, not in the wrappers it regenerates", () => {
  const root = repo();
  put(root, ".husky/_/h", "#!/usr/bin/env sh\n");
  put(root, ".husky/_/post-commit", '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
  git(root, "config", "core.hooksPath", ".husky/_");
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "git");
  assert.match(read(root, ".husky/post-commit"), /wiki\/\.wikipoke-hook\.sh/);
  assert.equal(read(root, ".husky/_/post-commit"), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
  assert.match(wikipoke(root, "hooks").out, /git .* installed/);
});

test("uninstall takes out skills and hooks, keeps the wiki and the rest of the settings", () => {
  const root = repo({ "CLAUDE.md": "# rules\n", ".claude/settings.json": '{"model":"opus"}' });
  seed(root);
  wikipoke(root, "hooks", "add", ...ALL_HOOKS);
  assert.equal(wikipoke(root, "uninstall").code, 0);
  for (const path of [".agents", ".claude/skills", ".opencode", ".cursor", "AGENTS.md", ".git/hooks/post-commit", "wiki/.wikipoke-hook.sh"])
    assert.ok(!existsSync(join(root, path)), path);
  assert.deepEqual(JSON.parse(read(root, ".claude/settings.json")), { model: "opus" });
  for (const path of ["wiki/CONVENTIONS.md", "wiki/.wikipokeignore", "wiki/index.md", "wiki/architecture.md", "wiki/.wikipoke-state.json"])
    assert.ok(existsSync(join(root, path)), path);
});

test("before seeding, check says so, and coverage still runs for the seed to read", () => {
  const root = repo();
  wikipoke(root, "init");
  const all = wikipoke(root, "check");
  assert.equal(all.code, 0);
  assert.match(all.out, /unseeded/);

  const cov = json<CoverageJson>(root, "check", "coverage", "--json");
  // `*.md` in .wikipokeignore reaches README.md at the root and docs/guide.md alike.
  assert.deepEqual(cov.unclaimed, ["src/billing/invoice.js", "src/billing/tax.js", "src/cli.js"]);
});

test("a seeded wiki is current, covered and sound", () => {
  const root = repo();
  seed(root);
  const { code, out } = wikipoke(root, "check");
  assert.equal(code, 0, out);
  assert.match(out, /current, covered and sound \(2 pages\)/);
});

test("drift finds the pages whose code moved, and the commits nobody indexed", () => {
  const root = repo();
  seed(root);
  put(root, "src/billing/tax.js", "export const rate = 0.21;\n");
  git(root, "commit", "-qam", "raise tax");
  const drift = json<DriftJson>(root, "check", "drift", "--json");
  assert.equal(drift.repo.status, "behind");
  assert.deepEqual(drift.stale.map((s) => [s.id, s.files]), [["components/billing", ["src/billing/tax.js"]]]);
  assert.deepEqual(drift.fresh, ["architecture"]);
  // Debt, not breakage: a plain run passes, a strict one does not.
  assert.equal(wikipoke(root, "check").code, 0);
  assert.equal(wikipoke(root, "check", "--strict").code, 1);
});

test("lint catches broken links, dead sources, orphans and wikilinks, and fails on errors", () => {
  const root = repo();
  seed(root);
  page(root, "concepts/money.md", {
    type: "concept",
    sources: ["src/money/**"],
    body: "See [gone](./gone.md), [code](../../src/nope.js) and [[billing]].",
  });
  const { code } = wikipoke(root, "check", "lint");
  assert.equal(code, 1);
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const messages = [...lint.errors, ...lint.warnings].map((f) => `${f.page}: ${f.message}`);
  for (const expected of [
    /concepts\/money: dead source/,
    /concepts\/money: broken link: `\.\/gone\.md`/,
    /concepts\/money: broken link to a repository file/,
    /concepts\/money: `\[\[billing\]\]` is not a link/,
    /concepts\/money: orphan/,
    /concepts\/money: not listed in index\.md/,
  ])
    assert.ok(messages.some((m) => expected.test(m)), `${expected} in\n${messages.join("\n")}`);
});

test("a source that changes with most commits is warned about, from the list CONVENTIONS.md owns", () => {
  const root = repo({ "package-lock.json": "{}\n", "src/routes.js": "export const routes = [];\n", "src/config/app.js": "x\n" });
  const defaults = neverMatchers(DEFAULT_NEVER_SOURCES);
  assert.equal(neverSourceHit("package-lock.json", defaults, root), "package-lock.json");
  assert.equal(neverSourceHit("./apps/web/pnpm-lock.yaml", defaults, root), "pnpm-lock.yaml");
  // A folder or a glob is the over-broad rule's business, and package.json is not a lock file.
  for (const source of ["apps/", "**/*.lock", "package.json", "src/lock.ts"]) assert.equal(neverSourceHit(source, defaults, root), undefined, source);
  assert.equal(neverSourceHit("src/config", neverMatchers(["config"]), root), undefined, "a folder, even without its slash");
  // Entries are read the way sources are: `./` dropped, a trailing `/` meaning everything under it.
  assert.equal(neverSourceHit("src/bin/cli.ts", neverMatchers(["./src/bin/cli.ts"]), root), "./src/bin/cli.ts");
  assert.equal(neverSourceHit("src/routes/users.ts", neverMatchers(["src/routes/"]), root), "src/routes/");
  assert.equal(neverSourceHit("other/src/bin/cli.ts", neverMatchers(["src/bin/cli.ts"]), root), undefined);

  seed(root);
  page(root, "components/billing.md", { sources: ["src/billing/invoice.js", "package-lock.json", "src/routes.js"] });
  const warned = (): string[] =>
    json<LintJson>(root, "check", "lint", "--json").warnings.map((f) => f.message).filter((m) => /changes with most commits/.test(m));
  assert.deepEqual(warned().map((m) => m.match(/^source `([^`]+)`/)?.[1]), ["package-lock.json"]);
  assert.match(warned()[0] ?? "", /under "Never a source" in CONVENTIONS\.md/);
  assert.equal(wikipoke(root, "check", "lint").code, 0, "a warning, not an error");

  // The project adds its registry, in any of the ways a list item gets written, or empties the list.
  const conventions = join(root, "wiki/CONVENTIONS.md");
  const text = readFileSync(conventions, "utf8");
  const section = (items: string): string => text.replace(/(## Never a source\n[\s\S]*?\n)- `package-lock\.json`[\s\S]*?- `go\.sum`\n/, `$1${items}`);
  writeFileSync(conventions, section("- `package-lock.json`, `src/routes.js`\n"));
  assert.equal(warned().length, 2);
  writeFileSync(conventions, section("- package-lock.json, src/routes.js\n"));
  assert.equal(warned().length, 2);
  writeFileSync(conventions, section("```\n- `src/routes.js`\n```\n"));
  assert.equal(warned().length, 0, "an example in a code block is not the list");

  // A CONVENTIONS.md from before the list: the defaults stand in, and the message says whose they are.
  writeFileSync(conventions, text.replace(/## Never a source\n[\s\S]*?(?=\n## )/, ""));
  assert.match(warned()[0] ?? "", /wikipoke's default list; a "## Never a source" section/);
});

test("lint warns about frontmatter a strict YAML parser reads differently, and its fix reads the same in both", () => {
  const front = (...lines: string[]): string => `---\n${lines.join("\n")}\n---\nbody\n`;
  const warns: [string, RegExp][] = [
    ["responsibility: The map: who writes", /holds `: `/],
    ["title: Setup:", /holds `: `/],
    ["title: Colours #red", /holds ` #`/],
    ...["]", "{", "}", ",", "#", "&", "*", "!", "|", ">", "%", "@", "`"].map((c): [string, RegExp] => [`title: ${c}x`, /starts with/]),
    ["title: [x", /`\[…\]` list/],
    ["title: - a list", /starts with `-`/],
    ["sources:\n  - src/a: b.ts", /holds `: `/],
    ["title: 'it's'", /single-quoted with a lone `'`/],
    ['title: "match \\d+"', /double-quoted with a backslash/],
    ["sources: [**/*.js]", /`\[…\]` list with an item/],
    ["sources:\n  - [a, b]", /list inside a list/],
    ["title:Billing", /no space after `title:`/],
    ["title:\tBilling", /holds a tab/],
    ["summary: first\n  second line", /is not `key: value` or `- item`/],
    ["generated: { by: opus }", /is not `\{ by: <actor>, at: <datetime> \}`/],
    ["generated: { by: opus, at: 2026-10-11T14:00:00Z }", /not an actor/],
    ["verified: { by: human:daniel, at: 2026-10-11T14:00 }", /not an ISO 8601 time/],
  ];
  for (const [line, reason] of warns) {
    const found = yamlProblems(front(line));
    assert.equal(found.length, 1, `${line}\n${found.join("\n")}`);
    assert.match(found[0] ?? "", reason, line);
  }
  for (const line of [
    "responsibility: 'The map: who writes'",
    'responsibility: "The map: who writes"',
    "title: 'it''s'",
    'title: "C:\\\\dir"',
    "related: [./a.md, ./b.md]",
    "title: C# for money",
    "title: -\"q\"",
    "title: https://example.com/x",
    "sources:\n  - src/billing/invoice.ts",
    "generated: { by: claude-code/claude-opus-5-5, at: 2026-10-11T14:00:00Z }",
    "verified: { by: human:daniel, at: 2026-10-11T16:30:00+02:00 }",
    "verified: { by: process:nightly, at: 2026-10-11T02:00Z }",
    // OKF v0.3: any `<scheme>:<id>` is an actor, and a bare date or a quoted time is a time.
    "verified: { by: human:daniel, at: 2026-10-11 }",
    "verified: { by: team:billing, at: '2026-10-11T16:30:00Z' }",
  ])
    assert.deepEqual(yamlProblems(front(line)), [], line);

  // The fix is single-quoted, whole, and wikipoke reads it back as the text that was there.
  const [message] = yamlProblems(front("title: Paths: C:\\dir, it's here"));
  assert.match(message ?? "", /quote it, `title: 'Paths: C:\\dir, it''s here'`$/);
  const fixed = front("title: 'Paths: C:\\dir, it''s here'");
  assert.deepEqual(yamlProblems(fixed), []);
  assert.equal(parseFrontmatter(fixed).data?.title, "Paths: C:\\dir, it's here");

  // A warning: wikipoke reads the page, other tools do not. --strict turns it into a failure.
  const root = repo();
  seed(root);
  page(root, "components/billing.md");
  const path = join(root, "wiki/components/billing.md");
  writeFileSync(path, readFileSync(path, "utf8").replace(/^title: .*$/m, "title: Billing: invoices and tax"));
  const { code, out } = wikipoke(root, "check", "lint");
  assert.equal(code, 0, out);
  assert.match(out, /warn .*components\/billing — frontmatter `title: …` holds `: `/);
  assert.equal(wikipoke(root, "check", "lint", "--strict").code, 1);
});

test("the log is newest first, one heading per day, and the old shape is named for the next ingest to rewrite", () => {
  const log = (...days: string[]): string => `# Log\n\n${days.join("\n\n")}\n`;
  assert.deepEqual(logProblems(log("## 2026-09-12\n\n* **wikipoke-query**: filed\n* **wikipoke-ingest**: reconciled", "## 2026-09-11\n\n* **wikipoke-ingest (seed)**: seeded")), []);
  const cases: [string, RegExp][] = [
    [log("## 2026-09-11 · wikipoke-ingest (seed)\n- seeded", "## 2026-09-12 · wikipoke-ingest\n- more"), /old shape/],
    [log("## 2026-09-11\n\n* **a**: x", "## 2026-09-12\n\n* **b**: y"), /not newest first: `## 2026-09-12` comes after `## 2026-09-11`/],
    [log("## 2026-09-12\n\n* **a**: x", "## 2026-09-12\n\n* **b**: y"), /two `## 2026-09-12` headings/],
    [log("## 2026-09-12 wikipoke-ingest\n\n* **a**: x"), /holds more than the date/],
    [log("Nothing yet."), /no `## YYYY-MM-DD` heading/],
    [log("## 2026-09-12\n\n* **a**: x", "## 2026-02-31\n\n* **b**: y"), /`## 2026-02-31` is not a real date/],
    [log("## 2026-09-12\n\n* **a**: x", "## 2026-09-11 · wikipoke-ingest\n- y"), /mixes the new shape with the old one/],
  ];
  for (const [raw, reason] of cases) {
    const found = logProblems(raw);
    assert.equal(found.length, 1, `${raw}\n${found.join("\n")}`);
    assert.match(found[0] ?? "", reason);
  }
  // A heading inside a code block is an example, not a day; a day seen twice far apart is both.
  assert.deepEqual(logProblems(log("## 2026-09-12\n\n* **a**: x\n\n```\n## 2020-01-01\n## 2030-01-01\n```")), []);
  assert.equal(logProblems(log("## 2026-09-20\n\n* **a**: x", "## 2026-09-10\n\n* **b**: y", "## 2026-09-20\n\n* **c**: z")).length, 2);

  // A seeded wiki in the new shape is clean; one in the old shape warns, and still passes.
  const root = repo();
  seed(root);
  assert.match(wikipoke(root, "check").out, /current, covered and sound/);
  put(root, "wiki/log.md", "# Log\n\n## 2026-09-11 · wikipoke-ingest\n- seeded\n");
  const { code, out } = wikipoke(root, "check", "lint");
  assert.equal(code, 0, out);
  assert.match(out, /wiki\/log\.md has the old shape/);
});

test("the last deep lint pass is read from both shapes of the log, and a plain pass does not count", () => {
  const today = "2026-10-11";
  const log = (...days: string[]): string => `# Log\n\n${days.join("\n\n")}\n`;
  // Never: the log starts on the seed day, so the wiki is judged by its age, not nagged on day one.
  assert.deepEqual(deepPass(log("## 2026-10-01\n\n* **wikipoke-ingest (seed)**: seeded"), today), { last: null, days: 10, due: false });
  assert.deepEqual(deepPass(log("## 2026-09-01\n\n* **wikipoke-ingest (seed)**: seeded"), today), { last: null, days: 40, due: true });
  assert.deepEqual(deepPass("", today), { last: null, days: null, due: false });
  // The new shape: an entry under its day, newest first, a target after the mode allowed.
  const current = log(
    "## 2026-10-01\n\n* **wikipoke-lint**: 2 findings\n* **wikipoke-ingest**: reconciled",
    "## 2026-08-31\n\n* **wikipoke-lint --deep --path=src/billing**: 4 findings (1 critical) · fine",
    "## 2026-08-01\n\n* **wikipoke-lint --deep**: 9 findings",
  );
  assert.deepEqual(deepPass(current, today), { last: "2026-08-31", days: 41, due: true });
  // The old shape: a heading per pass, oldest first, so the newest date wins and not the first.
  const old = log("## 2026-08-01 · wikipoke-lint --deep\n- 9 findings", "## 2026-09-20 · wikipoke-lint --deep\n- 2 findings", "## 2026-10-01 · wikipoke-lint\n- clean");
  assert.deepEqual(deepPass(old, today), { last: "2026-09-20", days: 21, due: false });
  // A plain pass reads no page; an example in a code block is not a pass.
  assert.equal(deepPass(log("## 2026-10-01\n\n* **wikipoke-lint**: clean\n\n```\n* **wikipoke-lint --deep**: N findings\n```"), today).last, null);
  assert.equal(deepPass(log("## 2026-10-11\n\n* **wikipoke-lint --deep**: 0 findings"), today).days, 0);
});

test("check says when the last deep pass was; drift and the notifier never do; no exit code moves", () => {
  const root = repo();
  seed(root);
  wikipoke(root, "hooks", "add", "git");
  // The notifier runs the wikipoke a project installs; this one is the source under test.
  put(root, "node_modules/.bin/wikipoke", `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`);
  chmodSync(join(root, "node_modules/.bin/wikipoke"), 0o755);
  const hook = (): string => execFileSync("sh", ["wiki/.wikipoke-hook.sh"], { cwd: root, encoding: "utf8" });
  const set = (log: string): void => put(root, "wiki/log.md", `# Log\n\n${log}\n`);

  // A fresh seed: check says "never", drift and the notifier stay silent.
  let out = wikipoke(root, "check").out;
  assert.match(out, /current, covered and sound/);
  assert.match(out, /lint +last deep pass: never -> wikipoke-lint --deep/);
  assert.match(wikipoke(root, "check", "lint").out, /last deep pass: never/);
  assert.equal(wikipoke(root, "check", "drift").out, "");
  assert.equal(hook(), "");
  assert.equal(json<LintJson>(root, "check", "lint", "--json").lastDeepLint, null);
  assert.equal(json<{ lint: LintJson }>(root, "check", "--json").lint.lastDeepLint, null);

  // A pass inside the threshold: named by check, still silent in drift.
  const recent = daysAgo(DEEP_PASS_DAYS);
  set(`## ${daysAgo(0)}\n\n* **wikipoke-ingest**: reconciled\n\n## ${recent}\n\n* **wikipoke-lint --deep**: 3 findings`);
  assert.match(wikipoke(root, "check").out, new RegExp(`last deep pass: ${DEEP_PASS_DAYS} days ago`));
  assert.equal(wikipoke(root, "check", "drift").out, "");
  assert.equal(json<LintJson>(root, "check", "lint", "--json").lastDeepLint, recent);

  // Past the threshold: check and check lint say it, once; drift and the notifier stay silent; nothing
  // fails, not even --strict.
  const overdue = DEEP_PASS_DAYS + 11;
  set(`## ${daysAgo(0)}\n\n* **wikipoke-lint**: clean\n\n## ${daysAgo(overdue)}\n\n* **wikipoke-lint --deep**: 3 findings`);
  const drift = wikipoke(root, "check", "drift");
  assert.equal(drift.code, 0);
  assert.equal(drift.out, "");
  assert.equal(hook(), "");
  assert.match(wikipoke(root, "check", "lint").out, new RegExp(`lint +last deep pass: ${overdue} days ago -> wikipoke-lint --deep`));
  out = wikipoke(root, "check").out;
  assert.equal(out.match(/last deep pass/g)?.length, 1, out);
  for (const args of [["check"], ["check", "--strict"], ["check", "drift", "--strict"], ["check", "lint", "--strict"]])
    assert.equal(wikipoke(root, ...args).code, 0, args.join(" "));
  assert.equal(json<DriftJson & { lastDeepLint?: string }>(root, "check", "drift", "--json").lastDeepLint, undefined, "drift's JSON keeps its shape");

  // Never, on a current wiki whose log starts past the threshold: due, said by check lint, not by
  // drift or the notifier (#34).
  set(`## ${daysAgo(0)}\n\n* **wikipoke-lint**: clean\n\n## ${daysAgo(overdue)}\n\n* **wikipoke-ingest (seed)**: seeded`);
  assert.equal(wikipoke(root, "check", "drift").out, "");
  assert.equal(hook(), "");
  assert.match(wikipoke(root, "check", "lint").out, new RegExp(`last deep pass: never, in a log that starts ${overdue} days ago`));
});

test("the wiki is an OKF bundle: CONVENTIONS.md carries a type, and an older one is named on upgrade", () => {
  const root = repo();
  seed(root);
  const conventions = parseFrontmatter(read(root, "wiki/CONVENTIONS.md"));
  assert.equal(conventions.data?.type, "schema");
  assert.doesNotMatch(conventions.body, /^\s*---/);
  assert.doesNotMatch(wikipoke(root, "check", "lint").out, /CONVENTIONS/);

  // A CONVENTIONS.md written by an older wikipoke: lint warns, and init says what to carry over.
  put(root, "wiki/CONVENTIONS.md", conventions.body.replace(/^\s+/, ""));
  assert.match(wikipoke(root, "check", "lint").out, /CONVENTIONS\.md has no frontmatter with a `type`/);
  assert.match(wikipoke(root, "init").out, /predates the Open Knowledge Format shape: .*"State and log"/);

  // One that never closes keeps its text in atlas instead of losing it to the next `---`.
  put(root, "wiki/CONVENTIONS.md", `---\ntype: schema\n${conventions.body}`);
  assert.equal(wikipoke(root, "atlas", "--out", "site").code, 0);
  assert.match(read(root, "site/wiki.js"), /# Wiki conventions/);
});

test("the page types come from the CONVENTIONS.md table, so a project can add its own", () => {
  const root = repo();
  seed(root);
  page(root, "runbooks/deploy.md", { type: "runbook", sources: ["src/cli.js"], body: "[map](../architecture.md)" });
  const before = json<LintJson>(root, "check", "lint", "--json");
  assert.ok(before.errors.some((f) => /unknown type `runbook`/.test(f.message)));

  const conventions = readFileSync(join(root, "wiki/CONVENTIONS.md"), "utf8").replace(
    "| `decision`",
    "| `runbook`      | how to operate something in production    | `runbooks/deploy.md`       |\n| `decision`",
  );
  writeFileSync(join(root, "wiki/CONVENTIONS.md"), conventions);
  const after = json<LintJson>(root, "check", "lint", "--json");
  assert.ok(!after.errors.some((f) => /unknown type/.test(f.message)), JSON.stringify(after.errors));
  assert.ok(!after.errors.some((f) => /unknown type `type`/.test(f.message)));
});

test("a source claiming a whole package or the whole repository is over-broad; a folder is not", () => {
  const root = repo({ "packages/api/package.json": "{}\n", "packages/api/server.js": "//\n" });
  seed(root);
  page(root, "components/api.md", { sources: ["packages/api", "src/billing"], body: "[map](../architecture.md)" });
  page(root, "concepts/all.md", { type: "concept", sources: ["**"], body: "[map](../architecture.md)" });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const broad = lint.warnings.filter((f) => /over-broad/.test(f.message)).map((f) => f.message.match(/`([^`]+)`/)?.[1]);
  assert.deepEqual(broad.sort(), ["**", "packages/api"]);
});

test("the notifier is silent when the wiki is current, and the git hook speaks after a commit it has not seen", () => {
  const root = repo();
  seed(root);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  // A symlink, the way npm links a dependency's bin. Node follows it to the real path before it
  // decides whether it may strip types, so the .ts entry point runs from there just as it does here.
  symlinkSync(cli, join(root, "node_modules/.bin/wikipoke"));
  wikipoke(root, "hooks", "add", "git");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "add the notifier");
  assert.equal(execFileSync("sh", ["wiki/.wikipoke-hook.sh"], { cwd: root, encoding: "utf8" }), "");

  // Uncovered code is a backlog meant to outlive every pass: the notifier leaves it to `check`,
  // or it would never be silent again.
  put(root, "src/extra.js", "//\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "add uncovered code");
  put(root, "wiki/.wikipoke-state.json", JSON.stringify({ version: 1, last_indexed_commit: git(root, "rev-parse", "HEAD") }));
  git(root, "commit", "-qam", "index it");
  assert.match(wikipoke(root, "check", "coverage").out, /uncovered 1 of/);
  assert.equal(execFileSync("sh", ["wiki/.wikipoke-hook.sh"], { cwd: root, encoding: "utf8" }), "");

  put(root, "src/cli.js", "console.log('bye');\n");
  // Git runs hooks with their output on stderr.
  const commit = spawnSync("git", ["commit", "-qam", "change cli"], { cwd: root, encoding: "utf8" });
  assert.equal(commit.status, 0);
  assert.match(commit.stderr, /behind[\s\S]*stale\s+architecture/);
});

test("a `!` line in .wikipokeignore brings paths back, and coverage says how many it hid", () => {
  const root = repo({ "prompts/agent.md": "do the thing\n" });
  seed(root);
  // The starting ignore list drops every .md, product or not.
  const hidden = json<CoverageJson>(root, "check", "coverage", "--json");
  assert.equal(hidden.unclaimed.includes("prompts/agent.md"), false);
  assert.equal(hidden.ignored.includes("prompts/agent.md"), true);
  assert.equal(hidden.ignored.includes("wiki/index.md"), false, "the wiki's own pages are not code it hid");

  writeFileSync(join(root, "wiki/.wikipokeignore"), "wiki/**\n*.md\n!prompts/**\n");
  const back = json<CoverageJson>(root, "check", "coverage", "--json");
  assert.equal(back.unclaimed.includes("prompts/agent.md"), true, "a ! line wins over the plain one above it");
  assert.equal(back.ignored.includes("prompts/agent.md"), false);
  assert.match(wikipoke(root, "check", "coverage").out, /file\(s\) ignored by wiki\/\.wikipokeignore/);

  // Read through `tail`, the verbose list still tells an ignored path from an uncovered one.
  const verbose = wikipoke(root, "check", "coverage", "-v").out.trim().split("\n");
  assert.match(verbose.at(-1) ?? "", /file\(s\) ignored by wiki\/\.wikipokeignore$/);
  assert.ok(verbose.some((line) => /^ {4}ignored {2}README\.md$/.test(line)), verbose.join("\n"));
  assert.ok(!verbose.some((line) => /^ {4}README\.md$/.test(line)), "never bare, like an uncovered file");
});

test("a re-included path counts for the repo axis of drift too", () => {
  const root = repo({ "prompts/agent.md": "do the thing\n" });
  seed(root);
  writeFileSync(join(root, "wiki/.wikipokeignore"), "wiki/**\n*.md\n!prompts/**\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "re-include the prompts");
  put(root, "prompts/agent.md", "do the other thing\n");
  git(root, "commit", "-qam", "edit a prompt");
  const drift = json<DriftJson>(root, "check", "drift", "--json");
  assert.equal(drift.repo.status, "behind");
  assert.equal(drift.repo.files, 1);
});

test("lint re-reads every path:line citation and reports the ones the code moved out from under", () => {
  const root = repo({ "src/cli.js": "a\nb\nc\nd\ne\n" });
  seed(root);
  page(root, "components/cited.md", {
    sources: ["src/cli.js"],
    body: [
      "Real: `src/cli.js:3`. Gone: `src/cli.js:99`. Deleted: `src/old/gone.js:4`.",
      "Not a path at all: 12:30, and version 0.2:1.",
      "```\nsrc/cli.js:400\n```",
      "[map](../architecture.md)",
    ].join("\n\n"),
  });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const cites = lint.warnings.filter((f) => f.page === "components/cited" && /src\//.test(f.message)).map((f) => f.message);
  assert.equal(cites.length, 1, `one citation is wrong, got: ${cites.join(" | ")}`);
  assert.match(cites[0] as string, /`src\/cli\.js:99` is past the end of src\/cli\.js \(5 lines\)/);
  assert.equal(lint.errors.length, 0, "a drifted pointer is debt, not a broken wiki");

  // A file the repository does not have is an example; one whose folder exists is a dead pointer.
  put(root, "src/old/other.js", "//\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "add src/old");
  const after = json<LintJson>(root, "check", "lint", "--json");
  assert.ok(after.warnings.some((f) => /`src\/old\/gone\.js:4` points at a file that is not tracked/.test(f.message)));
});

test("drift carries a stale page's citations through the diff, so re-stamping cannot hide them", () => {
  const lines = (n: number, tag: string): string => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/billing/invoice.js": lines(10, "line") });
  seed(root);
  page(root, "components/billing.md", {
    body: [
      "Totals: `src/billing/invoice.js:2`. Rounding: `src/billing/invoice.js:5`.",
      "Tax: `src/billing/invoice.js:8`. Rate: `src/billing/tax.js:1`.",
      "Back to [the map](../architecture.md).",
    ].join("\n\n"),
  });
  git(root, "commit", "-qam", "cite");
  // Three lines in above line 5, line 8 rewritten; line 2 and tax.js stay where they were.
  const text = lines(10, "line").split("\n");
  text.splice(7, 1, "rewritten");
  text.splice(3, 0, "new a", "new b", "new c");
  put(root, "src/billing/invoice.js", text.join("\n"));
  git(root, "commit", "-qam", "reshape invoice");

  const drift = json<DriftJson>(root, "check", "drift", "--json");
  const billing = drift.stale.find((s) => s.id === "components/billing");
  assert.deepEqual(billing?.citations, [
    { raw: "src/billing/invoice.js:5", now: 8 },
    { raw: "src/billing/invoice.js:8", now: null },
  ]);
  const out = wikipoke(root, "check", "drift").out;
  assert.match(out, /src\/billing\/invoice\.js:5 is now line 8/);
  assert.match(out, /src\/billing\/invoice\.js:8 — that line changed, re-read it/);
});

test("check finishes its report when a cited file is deleted but the deletion is not committed", () => {
  const root = repo({ "src/cli.js": "a\nb\nc\n" });
  seed(root);
  page(root, "components/cli.md", { sources: ["src/cli.js"], body: "`src/cli.js:2`. [map](../architecture.md)" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "cite");
  rmSync(join(root, "src/cli.js"));
  const { out } = wikipoke(root, "check");
  assert.doesNotMatch(out, /ENOENT/);
  assert.match(out, /`src\/cli\.js:2` points at src\/cli\.js, deleted in the working tree/);
  assert.match(out, /\d+ error\(s\) · \d+ warning\(s\)/, "the whole report, not a stack trace");
});

test("drift places each citation on its own page line, not the first line that contains its text", () => {
  const lines = (n: number, tag: string): string => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/a.ts": lines(30, "line") });
  seed(root);
  page(root, "components/a.md", { sources: ["src/a.ts"], body: "Twenty: `src/a.ts:20`.\n\n[map](../architecture.md)" });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "cite :20");
  // Five lines in at the top, five out further down: line 20 stays where it was, line 2 is now 7.
  const text = lines(30, "line").split("\n");
  text.splice(9, 5);
  text.splice(0, 0, "n1", "n2", "n3", "n4", "n5");
  put(root, "src/a.ts", text.join("\n"));
  git(root, "commit", "-qam", "reshape a");
  // A later pass re-stamps the page and cites line 2 as it is now, below the older `:20`.
  page(root, "components/a.md", {
    sources: ["src/a.ts"],
    body: "Twenty: `src/a.ts:20`.\n\n[map](../architecture.md)\n\nTwo: `src/a.ts:2`.",
  });
  git(root, "commit", "-qam", "cite :2");

  const drift = json<DriftJson>(root, "check", "drift", "--json");
  assert.deepEqual(drift.moved.filter((m) => m.id === "components/a"), []);
  assert.ok(drift.fresh.includes("components/a"));
});

test("lint warns about a citation that lands on the end of a block", () => {
  const root = repo({ "src/cli.js": "function a() {\n  return 1;\n}\n" });
  seed(root);
  page(root, "components/cli.md", { sources: ["src/cli.js"], body: "`src/cli.js:1` and `src/cli.js:3`. [map](../architecture.md)" });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const cites = lint.warnings.filter((f) => f.page === "components/cli" && /src\/cli\.js/.test(f.message)).map((f) => f.message);
  assert.deepEqual(cites, ["`src/cli.js:3` lands on `}`, the end of a block: the code moved"]);
});

test("a checkpoint that is not a commit is broken and shown in full, since its first characters may be right", () => {
  // Typed by hand over a committed one: the commit that wrote the file names another sha, so it
  // cannot stand in for this one.
  const root = repo();
  seed(root);
  const head = git(root, "rev-parse", "HEAD");
  const invented = head.slice(0, 7) + "0".repeat(33);
  put(root, "wiki/.wikipoke-state.json", JSON.stringify({ version: 1, last_indexed_commit: invented }));
  assert.match(wikipoke(root, "check", "drift").out, new RegExp(`broken.*checkpoint points at ${invented}, which is not a commit here`));
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").repo, { status: "unknown-checkpoint", last: invented });
  assert.equal(wikipoke(root, "check", "drift", "--strict").code, 1);
});

test("a checkpoint a squash merge threw away is measured from the commit that wrote it, and --strict passes (#31)", () => {
  // The bug #31 reports: a pass on a branch stamps page and checkpoint, the branch is squashed.
  const { clone, gone } = squashMerged({ checkpoint: true });
  const trunk = git(clone, "rev-parse", "--abbrev-ref", "HEAD");
  const squash = git(clone, "rev-parse", "HEAD");
  const last = (JSON.parse(read(clone, "wiki/.wikipoke-state.json")) as { last_indexed_commit: string }).last_indexed_commit;
  assert.ok(last.startsWith(gone) && !json<DriftJson>(clone, "check", "drift", "--json").skipped.length);

  for (const ref of [[], ["--against", `origin/${trunk}`]]) {
    const drift = json<DriftJson>(clone, "check", "drift", ...ref, "--json");
    assert.deepEqual(drift.repo, { status: "current", last, commits: 0, files: 0, fallback: squash }, "the squash commit wrote it");
    assert.equal(wikipoke(clone, "check", "drift", ...ref).out, "", "current: the notifier stays silent");
    const { code, out } = wikipoke(clone, "check", ...ref, "--strict");
    assert.equal(code, 0, out);
    assert.doesNotMatch(out, /broken/);
  }
  // Still a warning, in --json and in the report: debt the next pass clears, never a failure.
  const lint = json<LintJson>(clone, "check", "lint", "--json");
  assert.match(lint.warnings.map((w) => w.message).join("\n"), /squash or rebase merge/);
  assert.equal(lint.warnings.find((w) => /squash or rebase merge/.test(w.message))?.squash, true, "marked, so --strict can leave it out");
  assert.match(wikipoke(clone, "check", "lint").out, /warn.*squash or rebase merge/);
  assert.equal(wikipoke(clone, "check", "lint", "--strict").code, 0);

  // Code lands after the squash: behind, counted from the fallback, and the line says why.
  put(clone, "src/cli.js", "console.log('bye');\n");
  git(clone, "commit", "-qam", "say bye");
  const behind = json<DriftJson>(clone, "check", "drift", "--against", "HEAD", "--json").repo;
  assert.deepEqual(behind, { status: "behind", last, commits: 1, files: 1, fallback: squash });
  const short = squash.slice(0, 7);
  assert.match(
    wikipoke(clone, "check", "drift").out,
    new RegExp(`behind.*1 commit\\(s\\).*since ${short}.*\\n.*checkpoint ${last.slice(0, 7)} is not a commit here.*counted since ${short}, the last commit that wrote it`),
  );
  assert.match(wikipoke(clone, "check", "drift", "--against", "HEAD").out, new RegExp(`counted ${short}\\.\\.HEAD`));
});

test("a shallow clone never stands a commit in for a lost checkpoint, and says to fetch the history", () => {
  // Its grafted root wrote every file it holds, the checkpoint included: it would read as current.
  const { clone } = squashMerged({ checkpoint: true });
  const shallow = mkdtempSync(join(tmpdir(), "wikipoke-shallow-"));
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${clone}`, shallow], { stdio: "pipe" });
  const last = (JSON.parse(read(shallow, "wiki/.wikipoke-state.json")) as { last_indexed_commit: string }).last_indexed_commit;
  assert.deepEqual(json<DriftJson>(shallow, "check", "drift", "--json").repo, { status: "unknown-checkpoint", last, shallow: true });
  const { code, out } = wikipoke(shallow, "check", "drift", "--strict");
  assert.equal(code, 1);
  assert.match(out, /broken.*shallow clone: fetch the full history \(fetch-depth: 0\)/);
});

test("a squash merge blinds drift and fails lint on a page that carries no content key", () => {
  // The bug #3 reports, reproduced: nothing about the page is wrong, and the wiki reads as broken.
  const { clone, gone } = squashMerged({ key: false });
  const drift = json<DriftJson>(clone, "check", "drift", "--json");
  assert.deepEqual(
    drift.skipped.map((s) => s.reason),
    [`unknown sha: ${gone}`],
    "drift cannot judge the page at all",
  );
  const check = wikipoke(clone, "check");
  assert.equal(check.code, 1, "and a plain check fails, as if the wiki were broken");
  assert.match(check.out, new RegExp(`error.*\`synced: ${gone}\` is not a commit`));
});

test("with a content key, a squashed page is judged by its sources and lint only warns", () => {
  const { clone, gone } = squashMerged();
  const drift = json<DriftJson>(clone, "check", "drift", "--json");
  assert.deepEqual(drift.skipped, [], "nothing is skipped any more");
  assert.ok(drift.fresh.includes("components/billing"), "the sources did not move: the page is fresh");

  const lint = json<LintJson>(clone, "check", "lint", "--json");
  assert.deepEqual(lint.errors, [], "a lost commit is debt, not a broken wiki");
  assert.match(
    lint.warnings.find((w) => w.page === "components/billing")?.message ?? "",
    new RegExp(`\`synced: ${gone}\`.*squash or rebase merge`),
    "and the warning names the cause, so nobody goes looking for a typo",
  );
  assert.equal(wikipoke(clone, "check").code, 0);
});

test("a content key still reports the page stale once its sources really move", () => {
  const { clone } = squashMerged({ thenEdit: "export const total = 3;\n" });
  const drift = json<DriftJson>(clone, "check", "drift", "--json");
  const stale = drift.stale.find((s) => s.id === "components/billing");
  assert.equal(stale?.by, "sources_key", "judged by content, so it names no diff it cannot read");
  assert.deepEqual(stale?.files, []);
  assert.match(wikipoke(clone, "check", "drift").out, /stale.*components\/billing.*its sources changed/s);

  // A change reverted hashes back to what it was: something a commit distance can never see.
  put(clone, "src/billing/invoice.js", "export const total = 2;\n");
  git(clone, "commit", "-qam", "revert");
  assert.ok(json<DriftJson>(clone, "check", "drift", "--json").fresh.includes("components/billing"));
});

test("wikipoke key prints what a page's sources hash to, and only for pages that exist", () => {
  const root = repo();
  seed(root);
  const printed = wikipoke(root, "key");
  assert.equal(printed.code, 0);
  assert.match(printed.out, /^[0-9a-f]{12} {2}architecture$/m);
  assert.match(printed.out, /^[0-9a-f]{12} {2}components\/billing$/m);

  // The key follows the contents, not the commits: an uncommitted edit moves it, as drift's page
  // axis does, and naming the page with or without .md is the same page.
  const before = keyOf(root, "components/billing");
  assert.equal(keyOf(root, "components/billing.md"), before);
  put(root, "src/billing/tax.js", "export const rate = 0.21;\n");
  assert.notEqual(keyOf(root, "components/billing"), before);
  assert.equal(keyOf(root, "architecture"), keyOf(root, "architecture"), "and a page it does not touch is unchanged");

  const missing = wikipoke(root, "key", "components/nope");
  assert.equal(missing.code, 2);
  assert.match(missing.out, /no such page: components\/nope/);
});

test("a sources_key that is not a key is warned about, and never softens the broken-commit error", () => {
  const root = repo();
  seed(root);
  const head = git(root, "rev-parse", "HEAD");
  page(root, "components/billing.md", {
    synced: head.slice(0, 7) + "0".repeat(33),
    key: "not-a-key",
    body: "Back to [the map](../architecture.md).",
  });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  assert.match(lint.warnings.find((w) => w.message.includes("sources_key"))?.message ?? "", /is not a content key/);
  assert.ok(lint.errors.some((e) => e.message.includes("is not a commit in this repository")), "the error stands");
});

test("a link with a line anchor is a citation too, for lint and for drift", () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/billing/invoice.js": lines(10) });
  seed(root);
  page(root, "components/billing.md", {
    body: [
      "Totals ([invoice.js:4](../../src/billing/invoice.js#L4)), and [a range](../../src/billing/invoice.js#L6-L8).",
      "Gone: [invoice.js:40](../../src/billing/invoice.js#L40). A heading is not a line: [map](../architecture.md#top).",
    ].join("\n\n"),
  });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const cites = lint.warnings.filter((f) => f.page === "components/billing").map((f) => f.message);
  assert.deepEqual(cites, ["`../../src/billing/invoice.js#L40` is past the end of src/billing/invoice.js (10 lines): the code moved"]);

  git(root, "add", "-A");
  git(root, "commit", "-qm", "cite by link");
  put(root, "src/billing/invoice.js", "new 1\nnew 2\n" + lines(10));
  git(root, "commit", "-qam", "two lines on top");
  const billing = json<DriftJson>(root, "check", "drift", "--json").stale.find((s) => s.id === "components/billing");
  assert.deepEqual(billing?.citations, [
    { raw: "../../src/billing/invoice.js#L4", now: 6 },
    { raw: "../../src/billing/invoice.js#L6-L8", now: 8 },
    { raw: "../../src/billing/invoice.js#L40", now: 42 },
  ]);
});

test("a source that claims most of the repository is over-broad even without a manifest", () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 12; i++) files[`src/mod/f${i}.js`] = "//\n";
  const root = repo(files);
  seed(root);
  page(root, "concepts/everything.md", { type: "concept", sources: ["src/"], body: "[map](../architecture.md)" });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const broad = lint.warnings.filter((f) => /over-broad/.test(f.message)).map((f) => f.message);
  assert.equal(broad.length, 1, broad.join("\n"));
  assert.match(broad[0] as string, /`src\/` claims 15 of the 15 indexable files/);
});

test("a folder claiming more than fifty files is over-broad, however small a share of the repository", () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 60; i++) files[`app/features/f${i}.js`] = "//\n";
  for (let i = 0; i < 70; i++) files[`app/other/f${i}.js`] = "//\n";
  const root = repo(files);
  seed(root);
  page(root, "concepts/layer.md", { type: "concept", sources: ["app/features", "src/billing"], body: "[map](../architecture.md)" });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const broad = lint.warnings.filter((f) => /over-broad/.test(f.message)).map((f) => f.message);
  assert.equal(broad.length, 1, broad.join("\n"));
  assert.match(broad[0] as string, /`app\/features` claims 60 of the \d+ indexable files/);

  // Split into subfolders under the limit, the page still claims them all.
  for (let i = 0; i < 60; i++) put(root, `app/features/${i < 30 ? "a" : "b"}/g${i}.js`, "//\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "split");
  page(root, "concepts/layer.md", { type: "concept", sources: ["app/features/a", "app/features/b/*.js"], body: "[map](../architecture.md)" });
  const split = json<LintJson>(root, "check", "lint", "--json").warnings.filter((f) => /over-broad/.test(f.message));
  assert.equal(split.length, 1, split.map((f) => f.message).join("\n"));
  assert.match(split[0]?.message ?? "", /folders and wildcards claim 60 indexable files together/);
});

test("a --json larger than a pipe's buffer reaches the reader whole", () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 400; i++) files[`src/gen/${"x".repeat(200)}${i}.js`] = "//\n";
  const root = repo(files);
  seed(root);
  // spawnSync reads through a pipe, like `wikipoke check --json | jq` does.
  const out = wikipoke(root, "check", "coverage", "--json").out;
  assert.ok(out.length > 65536, `${out.length} bytes`);
  assert.ok(json<CoverageJson>(root, "check", "coverage", "--json").unclaimed.length >= 400);

  // `wikipoke key --json` is read by the ingest skill over a pipe too, a page at a line.
  for (let i = 0; i < 400; i++) page(root, `components/${"x".repeat(150)}-${i}.md`, { sources: ["src/cli.js"] });
  const keys = wikipoke(root, "key", "--json").out;
  assert.ok(keys.length > 65536, `${keys.length} bytes`);
  assert.equal((JSON.parse(keys) as unknown[]).length, 402);
});

test("a sources_key that cannot answer leaves the page unjudged rather than stale for ever", () => {
  const { clone, gone } = squashMerged();
  // A typo in the key would never match anything the sources hash to: trusting it would pin the
  // page to "stale" however often it was re-read, which is the one thing this must not do.
  const body = read(clone, "wiki/components/billing.md");
  put(clone, "wiki/components/billing.md", body.replace(/sources_key: .*/, "sources_key: ffff"));
  const typo = json<DriftJson>(clone, "check", "drift", "--json");
  assert.deepEqual(typo.stale, []);
  assert.match(typo.skipped[0]?.reason ?? "", new RegExp(`unknown sha: ${gone}, and \`sources_key: ffff\` is not a content key`));

  // Nor is a page git cannot hash — a submodule under its sources — evidence that the code moved.
  put(clone, "wiki/components/billing.md", body);
  const dep = mkdtempSync(join(tmpdir(), "wikipoke-dep-"));
  git(dep, "init", "-q");
  git(dep, "config", "user.email", "test@example.com");
  git(dep, "config", "user.name", "test");
  put(dep, "index.js", "export const dep = 1;\n");
  git(dep, "add", "-A");
  git(dep, "commit", "-qm", "dep");
  git(clone, "-c", "protocol.file.allow=always", "submodule", "add", "-q", dep, "src/billing/dep");
  const withSub = json<DriftJson>(clone, "check", "drift", "--json");
  assert.deepEqual(withSub.stale, [], "a submodule under the sources is not a change to them");
  assert.ok(withSub.fresh.includes("components/billing") || withSub.skipped.length === 1);
  assert.doesNotMatch(wikipoke(clone, "key", "components/billing").out, /could not be hashed/);
});

test("a citation is moved from the commit that wrote it, not from synced:", () => {
  const lines = (n: number, tag = "line"): string => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/billing/invoice.js": lines(10) });
  seed(root);
  const synced = git(root, "rev-parse", "--short", "HEAD");
  const cite = (body: string): void => page(root, "components/billing.md", { synced, body: `${body}\n\n[map](../architecture.md)` });

  // Written in the same commit that added the file, after synced: already current.
  put(root, "src/billing/rounding.js", lines(5));
  cite("Rounding: `src/billing/rounding.js:3`.");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "add rounding, and cite it");
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").stale[0]?.citations, []);

  // Re-pointed in the working tree and not re-stamped: current, not moved a second time.
  put(root, "src/billing/invoice.js", "new\n" + lines(10));
  git(root, "commit", "-qam", "one line on top");
  cite("Rounding: `src/billing/rounding.js:3`. Total: `src/billing/invoice.js:5`.");
  git(root, "commit", "-qam", "cite the total");
  put(root, "src/billing/invoice.js", "newer\nnew\n" + lines(10));
  git(root, "commit", "-qam", "another line on top");
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").stale[0]?.citations, [{ raw: "src/billing/invoice.js:5", now: 6 }]);
  cite("Rounding: `src/billing/rounding.js:3`. Total: `src/billing/invoice.js:6`.");
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").stale[0]?.citations, []);
});

test("a page re-stamped without re-pointing its citations is still reported", () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/billing/invoice.js": lines(10) });
  seed(root);
  page(root, "components/billing.md", { body: "Total: `src/billing/invoice.js:5`. [map](../architecture.md)" });
  git(root, "commit", "-qam", "cite");
  put(root, "src/billing/invoice.js", "a\nb\nc\n" + lines(10));
  git(root, "commit", "-qam", "three lines on top");
  // The laundering: synced: moves to HEAD, the number stays.
  const text = read(root, "wiki/components/billing.md").replace(/^synced: .*$/m, `synced: ${git(root, "rev-parse", "--short", "HEAD")}`);
  writeFileSync(join(root, "wiki/components/billing.md"), text);
  git(root, "commit", "-qam", "re-stamp only");

  const drift = json<DriftJson>(root, "check", "drift", "--json");
  assert.ok(drift.fresh.includes("components/billing"));
  assert.deepEqual(drift.moved, [{ id: "components/billing", citations: [{ raw: "src/billing/invoice.js:5", now: 8 }] }]);
  const out = wikipoke(root, "check", "drift");
  assert.match(out.out, /moved\s+components\/billing[\s\S]*invoice\.js:5 is now line 8/);
  assert.equal(wikipoke(root, "check").code, 0, "debt, not breakage");
});

test("an outdated hook is reported by init and hooks, and only hooks add changes it", () => {
  const root = repo({ "AGENTS.md": "# Rules\n" });
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "opencode", "agents");
  const plugin = ".opencode/plugin/wikipoke.js";
  const old = "// managed by wikipoke: an older plugin\n";
  writeFileSync(join(root, plugin), old);

  for (const args of [["hooks"], ["init"]]) {
    const out = wikipoke(root, ...args).out;
    assert.match(out, /opencode .* installed, outdated/, args.join(" "));
    assert.match(out, /opencode: installed by an older wikipoke .* `wikipoke hooks add opencode` updates them/);
    assert.doesNotMatch(out, /agents .* outdated/);
  }
  assert.equal(read(root, plugin), old, "reported, never rewritten");

  wikipoke(root, "hooks", "add", "opencode");
  assert.doesNotMatch(wikipoke(root, "hooks").out, /outdated/);
});

test("update refreshes the skills and the outdated hooks, and installs no other", () => {
  const root = repo({ "AGENTS.md": "# Rules\n" });
  assert.equal(wikipoke(root, "update").code, 1, "nothing to update before init");
  wikipoke(root, "init");
  wikipoke(root, "hooks", "add", "opencode");
  const plugin = ".opencode/plugin/wikipoke.js";
  const fresh = read(root, plugin);
  writeFileSync(join(root, plugin), "// managed by wikipoke: an older plugin\n");
  writeFileSync(join(root, ".agents/skills/wikipoke-query/SKILL.md"), "<!-- managed by wikipoke -->\nold\n");
  writeFileSync(join(root, "wiki/CONVENTIONS.md"), "# our own schema\n");

  const { code, out } = wikipoke(root, "update");
  assert.equal(code, 0);
  assert.match(out, /updated\s+\.opencode\/plugin\/wikipoke\.js/);
  assert.match(out, /updated\s+\.agents\/skills\/wikipoke-query\/SKILL\.md/);
  assert.equal(read(root, plugin), fresh);
  assert.equal(read(root, "wiki/CONVENTIONS.md"), "# our own schema\n");
  assert.match(out, /differs from the template this version ships/);
  assert.doesNotMatch(wikipoke(root, "hooks").out, /outdated/);
  assert.ok(!existsSync(join(root, ".git/hooks/post-commit")), "a hook nobody installed stays out");
});

test("init says when the project's CONVENTIONS.md differs from the template, and keeps it", () => {
  const root = repo();
  wikipoke(root, "init");
  assert.doesNotMatch(wikipoke(root, "init").out, /differs from the template/, "a copy still equal to the template is news to nobody");
  writeFileSync(join(root, "wiki/CONVENTIONS.md"), "# our own schema\n");
  const out = wikipoke(root, "init").out;
  assert.match(out, /wiki\/CONVENTIONS\.md differs from the template this version ships/);
  // Said so an agent running it does not take it as a to-do: twice one replaced the project's file.
  assert.match(out, /the person's call/);
  assert.match(out, /If you are an agent: tell the person what differs, and do not replace or rewrite the file yourself/);
  assert.equal(read(root, "wiki/CONVENTIONS.md"), "# our own schema\n");
});

test("drift caps the moved citations it prints, like the files", () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/billing/invoice.js": lines(20) });
  seed(root);
  const cites = Array.from({ length: 10 }, (_, i) => `\`src/billing/invoice.js:${i + 1}\``).join(", ");
  page(root, "components/billing.md", { body: `${cites}. [map](../architecture.md)` });
  git(root, "commit", "-qam", "cite");
  put(root, "src/billing/invoice.js", "top\n" + lines(20));
  git(root, "commit", "-qam", "one line on top");
  const out = wikipoke(root, "check", "drift").out;
  assert.equal(out.match(/is now line/g)?.length, 8);
  assert.match(out, /…and 2 more citation\(s\)/);
  assert.equal(wikipoke(root, "check", "drift", "-v").out.match(/is now line/g)?.length, 10);
});

test("--against measures a ref, not the checkout: fresh here, stale and moved on the branch everyone shares", () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/billing/invoice.js": lines(10) });
  seed(root);
  page(root, "components/billing.md", { body: "Total: `src/billing/invoice.js:5`. [map](../architecture.md)" });
  git(root, "commit", "-qam", "cite");
  // Someone else moves the code on a shared branch; this checkout never sees it.
  git(root, "switch", "-qc", "shared");
  put(root, "src/billing/invoice.js", "a\nb\nc\n" + lines(10));
  git(root, "commit", "-qam", "three lines on top");
  git(root, "switch", "-q", "-");

  const here = json<DriftJson>(root, "check", "drift", "--json");
  assert.equal(here.against, undefined, "without the flag, the shape does not change");
  assert.ok(here.fresh.includes("components/billing"));

  const there = json<DriftJson>(root, "check", "drift", "--against", "shared", "--json");
  assert.equal(there.against, "shared");
  assert.equal(there.repo.status, "behind");
  assert.deepEqual(there.stale.map((s) => [s.id, s.files, s.citations]), [
    ["components/billing", ["src/billing/invoice.js"], [{ raw: "src/billing/invoice.js:5", now: 8 }]],
  ]);
  const out = wikipoke(root, "check", "drift", "--against", "shared").out;
  assert.match(out, /stale\s+components\/billing \([0-9a-f]+\.\.shared\)/);
  assert.match(out, /invoice\.js:5 is now line 8/);
  assert.equal(json<{ drift: DriftJson }>(root, "check", "--against", "shared", "--json").drift.against, "shared");
});

test("--against leaves the checkout out: uncommitted and untracked files are stale here, not on the ref", () => {
  const root = repo();
  seed(root);
  put(root, "src/billing/tax.js", "export const rate = 0.21;\n");
  put(root, "src/billing/discount.js", "export const off = 0;\n");
  const here = json<DriftJson>(root, "check", "drift", "--json");
  assert.deepEqual(here.stale.map((s) => [s.id, s.files]), [["components/billing", ["src/billing/discount.js", "src/billing/tax.js"]]]);
  const there = json<DriftJson>(root, "check", "drift", "--against", "HEAD", "--json");
  assert.deepEqual(there.stale, []);
  assert.equal(there.repo.status, "current");
  assert.equal(wikipoke(root, "check", "drift", "--against", "HEAD").out, "", "silent when current, as the hooks expect");
});

test("--against judges a squashed page by its sources on the ref, and leaves the inbox out", () => {
  const { clone } = squashMerged();
  // Edited here, not committed: the working tree moved, the ref did not.
  put(clone, "src/billing/invoice.js", "export const total = 3;\n");
  put(clone, "wiki/.inbox/2026-10-13-a-choice.md", "---\ndecided_by: agent\n---\nA note.\n");
  const here = json<DriftJson>(clone, "check", "drift", "--json");
  assert.equal(here.stale.find((s) => s.id === "components/billing")?.by, "sources_key");
  assert.equal(here.pending.length, 1);

  const there = json<DriftJson>(clone, "check", "drift", "--against", "HEAD", "--json");
  assert.ok(there.fresh.includes("components/billing"), "the key is hashed from the ref's tree, not the checkout");
  assert.deepEqual(there.pending, [], "the inbox lives in this working copy, not in the ref");

  git(clone, "commit", "-qam", "invoices change again");
  const moved = json<DriftJson>(clone, "check", "drift", "--against", "HEAD", "--json");
  assert.equal(moved.stale.find((s) => s.id === "components/billing")?.by, "sources_key", "and stale once the ref holds the change");
});

test("a committed symlink under a page's sources keys the same in the checkout and on the ref", () => {
  const root = repo({ "src/a.txt": "a\n" });
  symlinkSync("a.txt", join(root, "src/b.txt"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "link");
  seed(root);
  // A synced commit nobody has, so drift judges the page by its key alone.
  page(root, "components/linked.md", { sources: ["src"], synced: "0000000" });
  page(root, "components/linked.md", { sources: ["src"], synced: "0000000", key: keyOf(root, "components/linked") });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "page");
  const there = json<DriftJson>(root, "check", "drift", "--against", "HEAD", "--json");
  assert.ok(there.fresh.includes("components/linked"), "the tree drops the symlink, so the working tree must too");

  // Where git cannot make links (Windows, core.symlinks=false) it checks one out as a plain file.
  const clone = mkdtempSync(join(tmpdir(), "wikipoke-"));
  git(tmpdir(), "clone", "-q", "-c", "core.symlinks=false", root, clone);
  assert.equal(keyOf(clone, "components/linked"), keyOf(root, "components/linked"), "dropped by its git mode, not by lstat");
  assert.ok(json<DriftJson>(clone, "check", "drift", "--against", "HEAD", "--json").fresh.includes("components/linked"));
});

test("--against reads the wiki from the ref too: a branch's re-stamped pages and checkpoint do not answer for main (#32)", () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const root = repo({ "src/billing/invoice.js": lines(10) });
  seed(root);
  const main = git(root, "rev-parse", "--abbrev-ref", "HEAD");
  page(root, "components/billing.md", { body: "Total: `src/billing/invoice.js:5`. [map](../architecture.md)" });
  git(root, "commit", "-qam", "cite");
  // Main moves on: the billing page is stale there, its citation moved.
  put(root, "src/billing/invoice.js", "a\nb\nc\n" + lines(10));
  git(root, "commit", "-qam", "three lines on top");
  const onMain = json<DriftJson>(root, "check", "drift", "--json");
  assert.deepEqual(onMain.stale.map((s) => s.id), ["components/billing"]);

  // A pass on a branch re-reads it, re-points the citation and re-stamps page and checkpoint. The
  // accents are bytes `cat-file --batch` counts: read as characters, every page after this one shifts.
  git(root, "switch", "-qc", "feature");
  page(root, "components/billing.md", { body: "Facturación, ñ y €: `src/billing/invoice.js:8`. [map](../architecture.md)" });
  put(root, "wiki/.wikipoke-state.json", JSON.stringify({ version: 1, last_indexed_commit: git(root, "rev-parse", "HEAD") }));
  git(root, "commit", "-qam", "wiki pass");
  assert.deepEqual(json<DriftJson>(root, "check", "drift", "--json").stale, [], "current on the branch");

  const { against, ...fromBranch } = json<DriftJson>(root, "check", "drift", "--against", main, "--json");
  assert.equal(against, main);
  assert.deepEqual(fromBranch, onMain, "the same answer as on main itself");
});

test("--against on a ref with no checkpoint says so and never reads the checkout's", () => {
  const root = repo();
  seed(root);
  git(root, "switch", "-qc", "bare");
  git(root, "rm", "-q", "wiki/.wikipoke-state.json");
  git(root, "commit", "-qm", "no checkpoint");
  git(root, "switch", "-q", "-");

  assert.equal(json<DriftJson>(root, "check", "drift", "--json").repo.status, "current", "the checkout has one");
  assert.equal(json<DriftJson>(root, "check", "drift", "--against", "bare", "--json").repo.status, "no-checkpoint");
  const { code, out } = wikipoke(root, "check", "drift", "--against", "bare", "--strict");
  assert.equal(code, 1);
  assert.match(out, /repo — bare holds no checkpoint/);
});

test("--against from a checkout with no wiki, or an unseeded one, still reads the ref's", () => {
  const root = repo();
  const bare = git(root, "rev-parse", "HEAD");
  seed(root);
  const main = git(root, "rev-parse", "--abbrev-ref", "HEAD");
  put(root, "src/billing/tax.js", "export const rate = 0.21;\n");
  git(root, "commit", "-qam", "tax moves on main");

  git(root, "switch", "-q", "--detach", bare);
  const drift = json<DriftJson>(root, "check", "drift", "--against", main, "--json");
  assert.deepEqual(drift.stale.map((s) => s.id), ["components/billing"], "no wiki here at all");

  wikipoke(root, "init");
  const all = json<{ seeded?: boolean; drift: DriftJson }>(root, "check", "--against", main, "--json");
  assert.equal(all.seeded, undefined, "not \"unseeded\": the question is about the ref");
  assert.deepEqual(all.drift.stale.map((s) => s.id), ["components/billing"]);
  assert.match(wikipoke(root, "check").out, /unseeded/, "without the flag, still the checkout's");
});

test("--against fails on a ref that is not a commit, and on a check that is not drift", () => {
  const root = repo();
  seed(root);
  for (const args of [["check", "drift"], ["check"]]) {
    const { code, out } = wikipoke(root, ...args, "--against", "origin/nowhere", "--json");
    assert.equal(code, 2, out);
    assert.match(out, /--against: origin\/nowhere is not a commit here/);
    assert.doesNotMatch(out, /"stale"/, "an error, never an empty result");
  }
  const { code, out } = wikipoke(root, "check", "lint", "--against", "HEAD");
  assert.equal(code, 2);
  assert.match(out, /--against applies to drift/);
});

test("lint warns when a link's text and its line anchor disagree", () => {
  const root = repo({ "src/billing/invoice.js": "a\nb\nc\nd\n" });
  seed(root);
  page(root, "components/billing.md", {
    body:
      "[invoice.js:2](../../src/billing/invoice.js#L2) and [invoice.js:1](../../src/billing/invoice.js#L3). " +
      "An example is not a link: `[a.js:1](../../src/billing/invoice.js#L4)`. [map](../architecture.md)",
  });
  const lint = json<LintJson>(root, "check", "lint", "--json");
  const found = lint.warnings.filter((f) => f.page === "components/billing").map((f) => f.message);
  assert.deepEqual(found, ["`[invoice.js:1](../../src/billing/invoice.js#L3)` says line 1 and links to line 3: one of them moved"]);
});

/** GET through node:http, which, unlike fetch, lets a test send a Host header of its own. */
function fetchWith(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    get(url, { headers }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => done({ status: res.statusCode ?? 0, body }));
    }).on("error", fail);
  });
}

test("atlas --out writes the page and a snapshot of the wiki, and only where it may", () => {
  const root = repo();
  seed(root);
  put(root, "src/billing/tax.js", "export const rate = 0.21;\n");
  git(root, "commit", "-qam", "raise tax");
  git(root, "remote", "add", "origin", "https://someone:s3cret@github.com/acme/demo.git");

  const { code, out } = wikipoke(root, "atlas", "--out", "site");
  assert.equal(code, 0, out);
  for (const file of ["index.html", "atlas.css", "atlas.js", "graph.js", "logo.webp", "marked.js", "marked.LICENSE.md", "wiki.js"])
    assert.ok(existsSync(join(root, "site", file)), file);
  assert.match(read(root, "site/index.html"), /Created with 🧡 by <a href="https:\/\/webreactiva.dev\/wikipoke">wikipoke<\/a>/);

  const script = read(root, "site/wiki.js");
  const snap = JSON.parse(script.replace(/^window\.ATLAS = /, "").replace(/;\n$/, "")) as Snapshot;
  assert.equal(snap.live, false);
  assert.deepEqual(snap.pages.map((p) => p.id), ["architecture", "components/billing"]);
  assert.deepEqual(snap.docs.map((d) => d.id), ["index", "log", "CONVENTIONS"]);
  // CONVENTIONS.md opens with a frontmatter for other tools: atlas shows the text, not the block.
  assert.doesNotMatch(snap.docs.find((d) => d.id === "CONVENTIONS")?.body ?? "---", /^\s*---/);
  const billing = snap.pages.find((p) => p.id === "components/billing");
  assert.deepEqual(billing?.backlinks, ["architecture"]);
  assert.deepEqual(billing?.stale, ["src/billing/tax.js"]);
  assert.equal(snap.pages.find((p) => p.id === "architecture")?.stale, null);
  // Citations open on the remote, built from its host and path: the token never reaches the page.
  assert.equal(snap.blob, "https://github.com/acme/demo/blob/");
  assert.doesNotMatch(script, /s3cret/);

  // Never into the wiki, never into a directory it did not make; a previous export is its own.
  assert.equal(wikipoke(root, "atlas", "--out", "wiki/site").code, 2);
  assert.ok(!existsSync(join(root, "wiki/site")));
  assert.equal(wikipoke(root, "atlas", "--out", "docs").code, 2);
  assert.ok(!existsSync(join(root, "docs/index.html")));
  assert.equal(wikipoke(root, "atlas", "--out", "site").code, 0);
});

test("atlas serves the wiki live, hands out only tracked files, and says when a page changes", async () => {
  const root = repo();
  seed(root);
  put(root, "secret.env", "TOKEN=1\n"); // untracked, like a real one
  const outside = mkdtempSync(join(tmpdir(), "wikipoke-outside-"));
  put(outside, "hosts", "127.0.0.1 localhost\n");
  symlinkSync(join(outside, "hosts"), join(root, "leak.txt"));
  symlinkSync("src/cli.js", join(root, "inner.js"));
  git(root, "add", "leak.txt", "inner.js");
  git(root, "commit", "-qm", "links");
  const served = await serve({ root, wikiDir: join(root, "wiki"), wiki: "wiki" }, { port: 0, exact: true });
  try {
    const snap = JSON.parse((await fetchWith(`${served.url}wiki.json`)).body) as Snapshot;
    assert.equal(snap.live, true);
    assert.equal(snap.pages.length, 2);
    assert.equal((await fetchWith(`${served.url}marked.js`)).status, 200);
    assert.equal((await fetchWith(`${served.url}graph.js`)).status, 200);

    assert.deepEqual(await fetchWith(`${served.url}code/src/cli.js`), { status: 200, body: "console.log('hi');\n" });
    assert.equal((await fetchWith(`${served.url}code/secret.env`)).status, 404);
    assert.equal((await fetchWith(`${served.url}code/src%2F..%2F..%2Fetc%2Fpasswd`)).status, 404);
    // A name git tracks is not enough when it is a link out of the repository.
    assert.equal((await fetchWith(`${served.url}code/leak.txt`)).status, 404);
    assert.equal((await fetchWith(`${served.url}code/inner.js`)).status, 200, "a link that stays inside is a file here");
    // A page elsewhere that rebinds its own name to 127.0.0.1 is still not this machine.
    assert.equal((await fetchWith(`${served.url}wiki.json`, { host: "evil.example" })).status, 403);

    const changed = new Promise<string>((done, fail) => {
      get(`${served.url}events`, (res) => {
        res.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("data: change")) done("change");
          else page(root, "components/tax.md", { body: "Back to [the map](../architecture.md)." });
        });
      }).on("error", fail);
      setTimeout(() => fail(new Error("no change event within 3s")), 3000).unref();
    });
    assert.equal(await changed, "change");
    // The change is in the snapshot the tab fetches next: rebuilt when the wiki changed, not served stale.
    const after = JSON.parse((await fetchWith(`${served.url}wiki.json`)).body) as Snapshot;
    assert.equal(after.pages.length, 3);
  } finally {
    await served.close();
  }
});

interface PagesJson {
  file: string;
  pages: { id: string; type: string; via: string[]; lines: number[]; state: string; status?: string; planned?: boolean }[];
  ignored?: true;
}

test("pages names the pages that claim or cite a file, decisions first, and whether the code moved past them", () => {
  const root = repo({ "lib/util.js": "export const id = (x) => x;\n" });
  seed(root);
  page(root, "decisions/round-per-total.md", { type: "decision", sources: ["src/cli.js"], body: "Totals are rounded once, `src/billing/invoice.js:1`." });
  page(root, "decisions/old-rounding.md", { type: "decision", sources: ["src/billing/invoice.js"] });
  put(root, "wiki/decisions/old-rounding.md", read(root, "wiki/decisions/old-rounding.md").replace("---\n\n", "status: deprecated\n---\n\n"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "decisions");

  const [invoice] = json<PagesJson[]>(root, "pages", "src/billing/invoice.js", "--json");
  assert.deepEqual(invoice?.pages.map((p) => [p.id, p.via.join("+"), p.state]), [
    ["decisions/round-per-total", "cites", "current"],
    ["components/billing", "sources", "current"],
    ["decisions/old-rounding", "sources", "current"],
  ], "a live decision first, a reversed one last");
  assert.deepEqual(invoice?.pages[0]?.lines, [1]);

  // A path from a subdirectory reads from where it is typed; an edit makes the page stale.
  put(root, "src/billing/invoice.js", "export const total = 2;\n");
  const res = spawnSync(process.execPath, [cli, "pages", "invoice.js"], { cwd: join(root, "src/billing"), encoding: "utf8" });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /^src\/billing\/invoice\.js\n {2}decisions\/round-per-total .*\(cites :1\)\n {2}components\/billing .* stale/m);

  // A file nothing documents says where to go, unless the ignore list keeps it out on purpose.
  assert.match(wikipoke(root, "pages", "lib/util.js").out, /no page documents it -> wikipoke-ingest lib\/util\.js/);
  put(root, "wiki/.wikipokeignore", "docs/**\n");
  assert.equal(json<PagesJson[]>(root, "pages", "docs/guide.md", "--json")[0]?.ignored, true);
  // The ignore list is named by its path: an agent told only ".wikipokeignore" looks at the root.
  assert.match(wikipoke(root, "pages", "docs/guide.md").out, /wiki\/\.wikipokeignore keeps it out of the wiki/);
  // Nothing to look up is a usage error, and so is a path outside the repository.
  assert.equal(wikipoke(root, "pages").code, 2);
  assert.match(wikipoke(root, "pages", "../elsewhere.js").out, /not code in this repository/);
});

test("the context hook names a file's pages once per session, and its decisions again when the agent edits it", () => {
  const root = repo();
  seed(root);
  page(root, "decisions/round-per-total.md", { type: "decision", sources: ["src/billing/invoice.js"] });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "decision");
  const session = `test-${process.pid}-${Date.now()}`;
  const call = (tool: string, file: string, extra: Record<string, unknown> = {}): string =>
    spawnSync(process.execPath, [cli, "pages", "--hook"], {
      cwd: root,
      encoding: "utf8",
      input: JSON.stringify({ session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: { file_path: join(root, file) }, ...extra }),
    }).stdout;
  const context = (out: string): string => (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;

  const first = context(call("Read", "src/billing/invoice.js"));
  assert.match(first, /The code wiki documents src\/billing\/invoice\.js/);
  assert.match(first, /- wiki\/decisions\/round-per-total\.md: documents decisions\/round-per-total\.md/);
  assert.match(first, /- wiki\/components\/billing\.md \(entity\)/);
  assert.equal(call("Read", "src/billing/tax.js"), "", "the same pages are not named twice in a session");
  const edit = context(call("Edit", "src/billing/invoice.js"));
  assert.match(edit, /is constrained by a decision recorded in the code wiki/);
  assert.doesNotMatch(edit, /components\/billing/, "only the decision comes back, the moment the code it constrains changes");
  assert.equal(call("Edit", "src/billing/invoice.js"), "");

  // Silent for a shell call with no command, a file no page documents, a page itself, or bad input.
  assert.equal(call("Bash", "src/billing/invoice.js"), "");
  assert.equal(call("Read", "README.md"), "");
  assert.equal(call("Read", "wiki/components/billing.md"), "");
  const garbage = spawnSync(process.execPath, [cli, "pages", "--hook"], { cwd: root, encoding: "utf8", input: "not json" });
  assert.equal(garbage.status, 0);
  assert.equal(garbage.stdout, "");
});

test("a file named through a linked folder is the same file: git reports the real root", () => {
  const root = repo();
  const link = join(mkdtempSync(join(tmpdir(), "wikipoke-link-")), "project");
  symlinkSync(root, link);
  const wiki = join(root, "wiki");
  assert.equal(fromRoot(root, wiki, join(link, "src/billing/invoice.js")), "src/billing/invoice.js");
  assert.equal(fromRoot(root, wiki, "invoice.js", join(link, "src/billing")), "src/billing/invoice.js", "relative to a linked cwd");
  assert.equal(fromRoot(root, wiki, join(link, "src/new/file.js")), "src/new/file.js", "a file not created yet");
  assert.equal(fromRoot(root, wiki, join(link, "wiki/components/billing.md")), null, "a page is still not code");
});

test("the context hook reads plain shell commands: what they read gets the pages, what they change gets the decisions", () => {
  const root = repo();
  seed(root);
  page(root, "decisions/round-per-total.md", { type: "decision", sources: ["src/billing/invoice.js"] });
  git(root, "add", "-A");
  git(root, "commit", "-qm", "decision");
  const session = `shell-${process.pid}-${Date.now()}`;
  const shell = (command: string, cwd = root): string =>
    spawnSync(process.execPath, [cli, "pages", "--hook"], {
      cwd: root,
      encoding: "utf8",
      input: JSON.stringify({ session_id: session, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd }),
    }).stdout;
  const context = (out: string): string => (JSON.parse(out) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;

  // A read through `sed -n`, from a subdirectory: the path resolves against the command's cwd.
  const read = context(shell("sed -n 1,20p invoice.js | head -5", join(root, "src/billing")));
  assert.match(read, /The code wiki documents src\/billing\/invoice\.js\./);
  assert.match(read, /components\/billing/);
  // An edit in place: the decision comes back, the pages already named do not.
  const edit = context(shell("sed -i 's/round/floor/' src/billing/invoice.js"));
  assert.match(edit, /src\/billing\/invoice\.js is constrained by a decision/);
  assert.doesNotMatch(edit, /components\/billing/);
  // Nothing it can read with confidence, and nothing documented, say nothing.
  assert.equal(shell("cat src/billing/*.js"), "");
  assert.equal(shell("npm test && git status"), "");
  assert.equal(shell("cat README.md"), "");
});

test("shellFiles picks out what a plain command reads or changes, and nothing it would have to guess", () => {
  const files = (command: string): string[] => shellFiles(command).map(({ path, edit }) => `${edit ? "edit" : "read"} ${path}`);
  assert.deepEqual(files("cat src/a.js"), ["read src/a.js"]);
  assert.deepEqual(files("sed -n 20,40p lib/p.js && echo -- && sed -n 1,9p lib/p.js"), ["read lib/p.js"]);
  assert.deepEqual(files("head -n 30 src/x.ts | grep foo"), ["read src/x.ts"]);
  assert.deepEqual(files('sed -i "s/a/b/" src/a.js src/b.js'), ["edit src/a.js", "edit src/b.js"]);
  assert.deepEqual(files("sed -e s/a/b/ src/a.js"), ["read src/a.js"]);
  assert.deepEqual(files('perl -pi -e "s/x/y/" src/c.js'), ["edit src/c.js"]);
  assert.deepEqual(files("perl tool.pl src/c.js"), [], "a script perl runs is code, not a file it reads");
  assert.deepEqual(files("echo hi | tee -a src/log.txt"), ["edit src/log.txt"]);
  assert.deepEqual(files("sed s/a/b/ src/in.js > src/out.js 2>&1"), ["read src/in.js", "edit src/out.js"]);
  assert.deepEqual(files("cat > src/new.js <<'EOF'\ncat src/inside.js\nEOF\ncat src/after.js"), ["edit src/new.js", "read src/after.js"]);
  assert.deepEqual(files("FOO=1 cat src/env.js"), ["read src/env.js"]);
  assert.deepEqual(files("node build.js > /dev/null"), []);
  for (const unread of ["cat src/*.js", 'cat "$FILE"', "cat ~/x.js", "git status && ls", "grep -rn foo src", "cat 'unbalanced"])
    assert.deepEqual(files(unread), [], unread);
});

test("hooks add context wires Claude Code before its file tools, and OpenCode only where it is used", () => {
  const root = repo({ ".claude/settings.json": '{"permissions":{"allow":["Bash(ls)"]}}' });
  seed(root);
  wikipoke(root, "hooks", "add", "claude", "context");
  const settings = JSON.parse(read(root, ".claude/settings.json"));
  assert.deepEqual(settings.permissions, { allow: ["Bash(ls)"] });
  assert.equal(settings.hooks.SessionStart.length, 1);
  assert.equal(settings.hooks.PreToolUse[0].matcher, "^(Read|Edit|MultiEdit|Write|NotebookEdit|Bash)$");
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'sh "$CLAUDE_PROJECT_DIR/wiki/.wikipoke-hook.sh" context');
  assert.ok(!existsSync(join(root, ".opencode/plugin/wikipoke-context.js")), "no OpenCode here");
  assert.match(wikipoke(root, "hooks").out, /claude .* installed\n[\s\S]*context .* installed/);
  assert.doesNotMatch(wikipoke(root, "hooks", "add", "context").out, /created|updated/, "idempotent");

  // The notifier in context mode is what the entry runs: a tool call in, the pages out.
  const answer = execFileSync("sh", ["wiki/.wikipoke-hook.sh", "context"], {
    cwd: root,
    encoding: "utf8",
    input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: join(root, "src/billing/tax.js") } }),
    env: { ...process.env, PATH: noCliPath() },
  });
  assert.equal(answer, "", "with no CLI to find, context mode says nothing at all");

  // Removing one leaves the other's entry, and context alone is not a notifier.
  wikipoke(root, "hooks", "remove", "claude");
  const left = JSON.parse(read(root, ".claude/settings.json"));
  assert.equal(left.hooks.SessionStart, undefined);
  assert.equal(left.hooks.PreToolUse.length, 1);
  assert.ok(existsSync(join(root, "wiki/.wikipoke-hook.sh")), "context still runs the script");
  assert.match(wikipoke(root, "hooks").out, /No notifier hook was installed: context says nothing about that/);
  wikipoke(root, "hooks", "remove", "context");
  assert.deepEqual(JSON.parse(read(root, ".claude/settings.json")), { permissions: { allow: ["Bash(ls)"] } });
  assert.ok(!existsSync(join(root, "wiki/.wikipoke-hook.sh")));

  const opencode = repo({ "opencode.json": "{}\n" });
  seed(opencode);
  wikipoke(opencode, "hooks", "add", "context");
  assert.match(read(opencode, ".opencode/plugin/wikipoke-context.js"), /tool\.execute\.after/);
  assert.match(read(opencode, ".opencode/plugin/wikipoke-context.js"), /"wiki\/\.wikipoke-hook\.sh", "context"/);
  wikipoke(opencode, "hooks", "remove", "context");
  assert.ok(!existsSync(join(opencode, ".opencode/plugin/wikipoke-context.js")));
});

test("the wiki is an OKF 0.3 bundle: index.md declares it, and a reversed decision names what replaced it", () => {
  const root = repo();
  seed(root);
  const lint = (): LintJson => json<LintJson>(root, "check", "lint", "--json");
  assert.deepEqual(lint().warnings.filter((w) => /index\.md/.test(w.message)), [], "the seed declares 0.3");

  put(root, "wiki/index.md", read(root, "wiki/index.md").replace('"0.3"', '"0.2"'));
  assert.match(lint().warnings.map((w) => w.message).join("\n"), /index\.md declares `okf_version: "0\.2"`; wikipoke writes Open Knowledge Format 0\.3/);
  put(root, "wiki/index.md", read(root, "wiki/index.md").replace(/^---[\s\S]*?---\n\n/, ""));
  assert.match(lint().warnings.map((w) => w.message).join("\n"), /index\.md has no frontmatter/);
  put(root, "wiki/index.md", `---\nokf_version: "0.3"\ntitle: Demo\ndescription: What the demo knows about itself.\n---\n\n${read(root, "wiki/index.md")}`);
  assert.deepEqual(lint().warnings.filter((w) => /index\.md/.test(w.message)), [], "a root title and description are OKF's too");

  page(root, "decisions/queue.md", { type: "decision", body: "Replaces [the old queue](./old-queue.md); see [billing](../components/billing.md)." });
  page(root, "decisions/old-queue.md", { type: "decision", body: "Reversed by [queue](./queue.md)." });
  put(root, "wiki/index.md", `${read(root, "wiki/index.md")}- [Queue](./decisions/queue.md)\n- [Old](./decisions/old-queue.md)\n`);
  const mark = (extra: string): void =>
    put(root, "wiki/decisions/old-queue.md", read(root, "wiki/decisions/old-queue.md").replace(/^(status|superseded_by): .*\n/gm, "").replace(/\n---\n/, `\n${extra}---\n`));
  const about = (id: string): string => [...lint().warnings, ...lint().errors].filter((f) => f.page === id).map((f) => f.message).join("\n");

  mark("status: deprecated\n");
  assert.match(about("decisions/old-queue"), /names no `superseded_by:`/);
  mark("status: deprecated\nsuperseded_by: ./queue.md\n");
  assert.equal(about("decisions/old-queue"), "");
  mark("status: deprecated\nsuperseded_by: ./gone.md\n");
  assert.match(about("decisions/old-queue"), /gone\.md/, "a successor that is not there is a broken link");
  mark("status: retired\nsuperseded_by: ./queue.md\n");
  assert.match(about("decisions/old-queue"), /unknown `status: retired`[\s\S]*goes with `status: deprecated`/);
});

test("the project's own release skill is one file in both skill homes, and wikipoke never ships it", () => {
  const repo = fileURLToPath(new URL("..", import.meta.url));
  const neutral = readFileSync(join(repo, ".agents/skills/release/SKILL.md"), "utf8");
  // Claude Code reads only .claude/skills; Codex, OpenCode and the rest read .agents/skills.
  assert.equal(readFileSync(join(repo, ".claude/skills/release/SKILL.md"), "utf8"), neutral);
  assert.match(neutral, /^---\nname: release\n/);
  const files: string[] = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).files;
  assert.ok(!files.some((f) => f.startsWith(".agents") || f.startsWith(".claude")));
  assert.ok(!existsSync(join(repo, "templates/skills/release")));
});
