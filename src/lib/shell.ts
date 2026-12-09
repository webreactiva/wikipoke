// Shell: which files a shell command plainly reads or changes, for the context hook.
//
// An agent does not only open files through its file tools. It also runs `cat`, `sed -n` or
// `head` to read, and `sed -i`, `perl -pi`, `tee` or a redirection to change one. This reads a
// command line the way a person skimming it would: simple commands, literal paths. Anything it
// cannot read with confidence (a variable, a glob, a subshell, an unknown program) yields nothing,
// because the hook would rather stay silent than name the wrong pages. It never runs the command.

/** A file a command reads, or changes when `edit` is true, as the command spells it. */
export interface ShellFile {
  path: string;
  edit: boolean;
}

/** Programs whose plain arguments are files they read. */
const READERS = new Set(["cat", "head", "tail", "less", "more", "nl", "bat", "batcat", "view"]);
/** Options of those programs that take the next word as their value, not as a file. */
const VALUED: Record<string, Set<string>> = {
  head: new Set(["-n", "-c", "--lines", "--bytes"]),
  tail: new Set(["-n", "-c", "--lines", "--bytes"]),
  sed: new Set(["-e", "-f", "--expression", "--file", "-l", "--line-length"]),
  perl: new Set(["-M", "-I"]), // -e, alone or bundled (`-pie`), is read below
  bat: new Set(["-r", "--line-range", "-l", "--language", "-H", "--highlight-line"]),
  batcat: new Set(["-r", "--line-range", "-l", "--language", "-H", "--highlight-line"]),
};
/** Words that run the rest of the line as a command of their own. */
const PREFIXES = new Set(["sudo", "command", "exec", "time", "nice", "nohup", "env"]);

/** A word holds something the shell would expand: no literal path can be read from it. */
const expands = (word: string): boolean => /[$`*?[\]{}~]/.test(word);

/**
 * Split a command line into simple commands, each a list of words, with each command's output
 * redirections apart. Quotes are honoured; a here-document's body is skipped, not read as commands.
 */
function commands(text: string): { words: string[]; writes: string[] }[] {
  const out: { words: string[]; writes: string[] }[] = [];
  let words: string[] = [];
  let writes: string[] = [];
  let word = "";
  let quoted = false; // the current word had quotes, so an empty one still counts
  let redirect: "write" | "read" | "heredoc" | null = null;
  const heredocs: string[] = [];
  const endWord = (): void => {
    if (!word && !quoted) return;
    if (redirect === "write") writes.push(word);
    else if (redirect === "heredoc") heredocs.push(word);
    else if (redirect !== "read") words.push(word);
    redirect = null;
    word = "";
    quoted = false;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length || writes.length) out.push({ words, writes });
    words = [];
    writes = [];
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return []; // unbalanced: not something to guess at
      word += text.slice(i + 1, end);
      quoted = true;
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === "\\" && j + 1 < text.length) j++;
        word += text[j];
      }
      if (j >= text.length) return [];
      quoted = true;
      i = j;
    } else if (c === "\\" && i + 1 < text.length) {
      if (text[i + 1] !== "\n") word += text[i + 1];
      i++;
    } else if (c === "\n") {
      endCommand();
      // The body of each here-document opened on this line, up to its delimiter, is data.
      while (heredocs.length) {
        const delimiter = heredocs.shift() as string;
        let end = i;
        for (;;) {
          const next = text.indexOf("\n", end + 1);
          const line = text.slice(end + 1, next < 0 ? text.length : next);
          end = next < 0 ? text.length : next;
          if (line.replace(/^\t+/, "") === delimiter || next < 0) break;
        }
        i = end;
      }
    } else if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
      if (c === "&" && text[i + 1] === ">") {
        endWord();
        redirect = "write";
        i += text[i + 2] === ">" ? 2 : 1;
      } else endCommand();
    } else if (c === ">" || c === "<") {
      // A digit right before it is the descriptor (`2>`), not a word.
      if (/^\d+$/.test(word) && !quoted) word = "";
      endWord();
      if (c === "<" && text[i + 1] === "<") {
        redirect = "heredoc";
        i += text[i + 2] === "-" ? 2 : 1;
        if (text[i + 1] === "<") i++; // a here-string, `<<<`: its word is data too
      } else {
        redirect = c === ">" ? "write" : "read";
        if (text[i + 1] === ">" || text[i + 1] === "|") i++;
        if (text[i + 1] === "&") {
          // `2>&1`, `>&2`: a descriptor, not a file
          i++;
          redirect = null;
          while (/\d|-/.test(text[i + 1] ?? "")) i++;
        }
      }
    } else if (c === " " || c === "\t") {
      endWord();
    } else if (c === "#" && !word && !quoted) {
      const end = text.indexOf("\n", i);
      i = (end < 0 ? text.length : end) - 1;
    } else word += c;
  }
  endCommand();
  return out;
}

/** The files one simple command reads or changes, or none when it is not one this knows. */
function filesOf(words: string[]): ShellFile[] {
  let rest = words;
  while (rest.length && (PREFIXES.has(rest[0] as string) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0] as string))) rest = rest.slice(1);
  const program = (rest[0] ?? "").split("/").pop() as string;
  const args = rest.slice(1);
  const valued = VALUED[program] ?? new Set<string>();

  // The plain arguments, options and their values set aside; `--` ends the options.
  const plain: string[] = [];
  let script = false; // sed and perl take their program as the first plain word unless -e gave it
  let edit = false;
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (options && arg === "--") options = false;
    else if (options && arg.startsWith("-") && arg !== "-") {
      if (valued.has(arg)) {
        i++;
        if (arg === "-e" || arg === "-E" || arg === "-f" || arg === "--expression" || arg === "--file") script = true;
      } else if (/^--(expression|file)=/.test(arg)) script = true;
      if (program === "sed" && (/^-[a-zA-Z]*i/.test(arg) || arg.startsWith("--in-place"))) edit = true;
      if (program === "perl" && /^-[a-zA-Z]*i/.test(arg)) edit = true;
      if (program === "perl" && /^-[a-zA-Z]*[eE]$/.test(arg)) {
        script = true;
        i++;
      }
    } else plain.push(arg);
  }

  let paths: string[];
  if (READERS.has(program)) paths = plain;
  else if (program === "sed") paths = script ? plain : plain.slice(1);
  else if (program === "perl") {
    if (!script) return []; // `perl script.pl file`: the script is code it runs, not a file it reads
    paths = plain;
  } else if (program === "tee") {
    paths = plain;
    edit = true;
  } else return [];
  return paths.filter((p) => p !== "-" && !expands(p)).map((path) => ({ path, edit }));
}

/**
 * The files a shell command reads or changes, each once, a change winning over a read. Paths are
 * as the command spells them: resolving them against the working directory is the caller's.
 */
export function shellFiles(command: string): ShellFile[] {
  const found = new Map<string, boolean>();
  const add = ({ path, edit }: ShellFile): void => {
    found.set(path, (found.get(path) ?? false) || edit);
  };
  for (const { words, writes } of commands(command)) {
    filesOf(words).forEach(add);
    for (const path of writes) if (!expands(path) && path !== "/dev/null") add({ path, edit: true });
  }
  return [...found].map(([path, edit]) => ({ path, edit }));
}
