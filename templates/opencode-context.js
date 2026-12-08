// managed by wikipoke: `wikipoke hooks add context` rewrites this file.
//
// OpenCode loads every .js file in .opencode/plugin/ on its own. This one is the context hook:
// when the agent reads or edits a file a wiki page documents, it appends to the tool's result the
// pages that document it, and the decisions that constrain it, once per page and session. The
// answer comes from the wiki's notifier in context mode, which never calls a model and says
// nothing when no page documents the file.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const TOOLS = new Set(["read", "edit", "write", "patch", "multiedit"]);

function context(directory, sessionID, tool, path) {
  try {
    const call = { session_id: sessionID, tool_name: tool, tool_input: { file_path: resolve(directory, path) }, hook_event_name: "PreToolUse" };
    const out = execFileSync("sh", ["{{WIKI}}/.wikipoke-hook.sh", "context"], {
      cwd: directory,
      input: JSON.stringify(call),
      encoding: "utf8",
      timeout: 10000,
      stdio: ["pipe", "pipe", "ignore"],
    }).trim();
    return out ? JSON.parse(out).hookSpecificOutput?.additionalContext ?? "" : "";
  } catch {
    return ""; // a hook that cannot answer says nothing, like a file no page documents
  }
}

export const wikipokeContext = async ({ directory }) => ({
  "tool.execute.after": async (input, output) => {
    const path = input?.args?.filePath ?? input?.args?.file_path;
    if (!TOOLS.has(input?.tool) || typeof path !== "string" || typeof output?.output !== "string") return;
    const text = context(directory, input.sessionID ?? directory, input.tool, path);
    if (text) output.output += `\n\n<code-wiki>\n${text}\n</code-wiki>`;
  },
});

export default wikipokeContext;
