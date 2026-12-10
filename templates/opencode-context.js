// managed by wikipoke: `wikipoke hooks add context` rewrites this file.
//
// OpenCode loads every .js file in .opencode/plugin/ on its own. This one is the context hook:
// when the agent reads or edits a file a wiki page documents, through its file tools or a plain
// shell command (`cat`, `sed -n`, `sed -i`, a redirection), it appends to the tool's result the
// pages that document it, and the decisions that constrain it, once per page and session. The
// answer comes from the wiki's notifier in context mode, which never calls a model and says
// nothing when no page documents the file.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const TOOLS = new Set(["read", "edit", "write", "patch", "multiedit"]);
const SHELL = "bash";

function context(directory, sessionID, tool, toolInput) {
  try {
    const call = { session_id: sessionID, tool_name: tool, tool_input: toolInput, cwd: directory, hook_event_name: "PreToolUse" };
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
    if (typeof output?.output !== "string") return;
    let toolInput;
    if (input?.tool === SHELL && typeof input?.args?.command === "string") toolInput = { command: input.args.command };
    else if (TOOLS.has(input?.tool)) {
      const path = input?.args?.filePath ?? input?.args?.file_path;
      if (typeof path !== "string") return;
      toolInput = { file_path: resolve(directory, path) };
    } else return;
    const text = context(directory, input.sessionID ?? directory, input.tool, toolInput);
    if (text) output.output += `\n\n<code-wiki>\n${text}\n</code-wiki>`;
  },
});

export default wikipokeContext;
