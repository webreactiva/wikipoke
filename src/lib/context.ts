// The context hook's answer: when an agent opens or edits a file a page documents, one short note
// naming those pages, so the agent reads the map before it explores, and knows which decisions it
// is about to touch.
//
// The agent's tool call arrives on stdin in Claude Code's hook shape (`session_id`, `tool_name`,
// `tool_input.file_path`, or `tool_input.command` for the shell, whose plain reads and edits
// `shell.ts` picks out); the OpenCode plugin builds the same shape. The answer is Claude Code's
// `hookSpecificOutput` with `additionalContext`, or nothing at all. Like the notifier it never
// calls a model and never edits the wiki: the one thing it writes is a list of the pages it has
// already named in this session, in the system's temporary folder, so a page is named once and
// not every time a file under it is opened.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CheckContext } from "./lib.ts";
import type { PageHit } from "./pages.ts";
import { fromRoot, run } from "./pages.ts";
import { shellFiles } from "./shell.ts";

/** The tools that open a file, the ones that change it, and the shell. Anything else gets no answer. */
const READS = new Set(["Read", "read"]);
const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "edit", "write", "patch", "multiedit"]);
const SHELLS = new Set(["Bash", "bash"]);

/** Pages named per note at most: a note is a pointer, and a file documented by ten pages is rare. */
const MOST = 5;

interface ToolCall {
  session_id?: unknown;
  tool_name?: unknown;
  tool_input?: { file_path?: unknown; notebook_path?: unknown; filePath?: unknown; command?: unknown };
  hook_event_name?: unknown;
  cwd?: unknown;
}

/** Where a session's already-named pages are kept: outside the repository, one file per session. */
function seenFile(root: string, session: string): string {
  const id = createHash("sha1").update(`${root}\0${session}`).digest("hex").slice(0, 16);
  return join(tmpdir(), `wikipoke-context-${id}.json`);
}

function readSeen(path: string): Set<string> {
  try {
    return new Set(existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as string[]) : []);
  } catch {
    return new Set();
  }
}

const line = (wiki: string, hit: PageHit): string =>
  `- ${wiki}/${hit.id}.md` +
  (hit.type && hit.type !== "decision" ? ` (${hit.type})` : "") +
  (hit.planned ? " (planned: the code does not carry it out yet)" : "") +
  `: ${hit.responsibility || hit.title}` +
  (hit.state === "stale" ? " [stale: the code moved since this page was checked; where they disagree, the code is right]" : "");

/**
 * What to tell the agent about one tool call, as the JSON Claude Code reads, or "" for nothing.
 * Exported for the tests and the CLI; `event` is the hook event to answer as.
 */
export function hookAnswer(ctx: CheckContext, stdin: string): string {
  const call = JSON.parse(stdin) as ToolCall;
  const tool = typeof call.tool_name === "string" ? call.tool_name : "";
  const input = call.tool_input ?? {};
  const cwd = typeof call.cwd === "string" ? call.cwd : ctx.root;

  // What the call touches, from the repository root: one file for a file tool, the files a shell
  // command plainly reads or changes for the shell, each with whether it is changed.
  let touched: { file: string; editing: boolean }[];
  if (SHELLS.has(tool)) {
    if (typeof input.command !== "string") return "";
    touched = shellFiles(input.command).flatMap(({ path, edit }) => {
      const file = fromRoot(ctx.root, ctx.wikiDir, path, cwd);
      return file ? [{ file, editing: edit }] : [];
    });
  } else {
    if (!EDITS.has(tool) && !READS.has(tool)) return "";
    const raw = [input.file_path, input.notebook_path, input.filePath].find((v): v is string => typeof v === "string" && v !== "");
    const file = raw ? fromRoot(ctx.root, ctx.wikiDir, raw, cwd) : null;
    touched = file ? [{ file, editing: EDITS.has(tool) }] : [];
  }
  if (!touched.length) return "";

  const session = typeof call.session_id === "string" && call.session_id ? call.session_id : "";
  const path = session ? seenFile(ctx.root, session) : null;
  const seen = path ? readSeen(path) : new Set<string>();
  const results = run(ctx, touched.map((t) => t.file));

  const parts: string[] = [];
  let named = false;
  touched.forEach(({ file, editing }, i) => {
    const hits = (results[i]?.pages ?? []).filter((hit) => hit.status !== "deprecated");
    // A page is named once when the agent first meets it; a decision once more, the first time the
    // agent goes to change code it constrains, which is the moment it matters.
    const decisions = editing ? hits.filter((hit) => hit.type === "decision" && !seen.has(`edit:${hit.id}`)) : [];
    const pages = hits.filter((hit) => !seen.has(`see:${hit.id}`) && !decisions.includes(hit));
    if (!decisions.length && !pages.length) return;
    named = true;
    if (decisions.length)
      parts.push(
        `${file} is constrained by ${decisions.length === 1 ? "a decision" : "decisions"} recorded in the code wiki. ` +
          `Keep to ${decisions.length === 1 ? "it" : "them"}, or tell the person before departing from ${decisions.length === 1 ? "it" : "them"}:`,
        ...decisions.slice(0, MOST).map((hit) => line(ctx.wiki, hit)),
      );
    if (pages.length)
      parts.push(
        `The code wiki documents ${file}${editing ? "; a change here may leave these pages stale" : ""}. ` +
          `Read the page before exploring further: it maps the flow and cites the lines.`,
        ...pages.slice(0, MOST).map((hit) => line(ctx.wiki, hit)),
      );
    const more = decisions.length + pages.length - Math.min(decisions.length, MOST) - Math.min(pages.length, MOST);
    if (more > 0) parts.push(`…and ${more} more: wikipoke pages ${file}`);
    // Two files of one command often share a page: it is named under the first.
    for (const hit of decisions) seen.add(`edit:${hit.id}`);
    for (const hit of [...decisions, ...pages]) seen.add(`see:${hit.id}`);
  });
  if (!named) return "";

  if (path) {
    try {
      writeFileSync(path, JSON.stringify([...seen]));
    } catch {
      // nowhere to remember: the agent is told again next time, which is noise, not harm
    }
  }

  const event = typeof call.hook_event_name === "string" && call.hook_event_name ? call.hook_event_name : "PreToolUse";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: parts.join("\n") } });
}
