import { matchesGlob } from "node:path";

// Inspect a deliberately bounded, inert subset of workflow YAML. Unsupported
// dynamic matrices, aliases, exclusions, and conditional gates provide no proof.
function unquote(value) {
  return value.replace(/^(["'])(.*)\1$/u, "$2");
}

export function linesWithoutComments(text) {
  return text
    .split(/\r?\n/u)
    .map((line) => {
      let quote = null;
      for (let index = 0; index < line.length; index += 1) {
        const character = line[index];
        if (quote) {
          if (character === "\\" && quote === '"') index += 1;
          else if (character === quote) quote = null;
        } else if (character === '"' || character === "'") quote = character;
        else if (character === "#" && (index === 0 || /\s/u.test(line[index - 1])))
          return line.slice(0, index).trimEnd();
      }
      return line.trimEnd();
    })
    .filter((line) => line.trim().length > 0);
}

function indent(line) {
  let count = 0;
  while (count < line.length && line[count] === " ") count += 1;
  return count;
}

export function blocks(lines, sequence = false) {
  if (lines.length === 0 || lines.some((line) => /^\t/u.test(line))) return [];
  const depth = lines.reduce(
    (minimum, line) => Math.min(minimum, indent(line)),
    Infinity,
  );
  const starts = lines.flatMap((line, index) =>
    indent(line) === depth ? [index] : [],
  );
  if (starts[0] !== 0) return [];
  if (starts.some((index) => lines[index][depth] === "\t")) return [];
  if (sequence && starts.some((index) => !lines[index].trimStart().startsWith("- ")))
    return [];
  return starts.map((start, index) => {
    const body = lines.slice(start, starts[index + 1] ?? lines.length);
    if (sequence) {
      body[0] = body[0].slice(0, depth) + "  " + body[0].slice(depth + 2);
      return { value: "", body };
    }
    const match = /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:\s*(.*)$/u.exec(
      body[0],
    );
    return {
      key: match?.[1] ?? match?.[2] ?? match?.[3],
      value: match ? unquote(match[4]) : null,
      body: body.slice(1),
    };
  });
}

// Parse a YAML mapping block strictly. Duplicate keys, YAML merge keys (`<<:`),
// tab indentation, leading over-indented lines, multiline plain-scalar
// continuations, or unparseable entries fail closed by returning null so
// negative security guards (`!field(...)`) can never pass on malformed input.
export function mappingEntries(block) {
  if (!block || block.value !== "") return null;
  if (block.body.some((line) => /^\t/u.test(line) || /^\s*<<\s*:/u.test(line))) {
    return null;
  }
  if (block.body.length === 0) return [];
  const entries = blocks(block.body);
  if (entries.length === 0) return null;
  const seen = new Set();
  for (const entry of entries) {
    if (!entry.key || seen.has(entry.key)) return null;
    if (
      entry.value !== "" &&
      entry.body.length > 0 &&
      !/^[>|]/u.test(entry.value ?? "")
    ) {
      return null;
    }
    seen.add(entry.key);
  }
  return entries;
}

// Read a single-line scalar value strictly; block scalars and multiline
// continuations have non-empty bodies and fail closed by returning null.
export function scalar(entry) {
  if (!entry || entry.value === null || entry.body.length > 0) return null;
  return entry.value;
}

export function field(block, key) {
  const entries = mappingEntries(block);
  if (!entries) return null;
  return entries.find((entry) => entry.key === key) ?? null;
}

export function items(block) {
  return block?.value === "" ? blocks(block.body, true) : [];
}

function parseFlowList(value) {
  if (!/^\[.*\]$/u.test(value)) return null;
  const inner = value.slice(1, -1);
  if (inner.trim().length === 0) return [];

  const result = [];
  let current = "";
  let quote = null;
  let wasQuoted = false;
  let closedQuote = false;
  let hasToken = false;

  const pushCurrent = () => {
    if (!hasToken) return false;
    result.push(wasQuoted ? current : current.trim());
    current = "";
    wasQuoted = false;
    closedQuote = false;
    hasToken = false;
    return true;
  };

  for (let index = 0; index < inner.length; index += 1) {
    const ch = inner[index];
    const next = inner[index + 1];

    if (quote === "'") {
      if (ch === "'" && next === "'") {
        current += "'";
        index += 1;
      } else if (ch === "'") {
        quote = null;
        closedQuote = true;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === "\\") {
        if (next === undefined) return null;
        current += next;
        index += 1;
      } else if (ch === '"') {
        quote = null;
        closedQuote = true;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "[" || ch === "]" || ch === "{" || ch === "}") return null;

    if (ch === ",") {
      if (!pushCurrent()) return null;
      continue;
    }

    if (ch === "'" || ch === '"') {
      if (hasToken || closedQuote) return null;
      quote = ch;
      wasQuoted = true;
      hasToken = true;
      continue;
    }

    if (/\s/u.test(ch)) {
      if (hasToken && !closedQuote) current += ch;
      continue;
    }

    if (closedQuote) return null;
    current += ch;
    hasToken = true;
  }

  if (quote !== null || !pushCurrent()) return null;
  return result;
}

function parseList(block) {
  if (!block) return null;
  if (/^\[.*\]$/u.test(block.value ?? "")) {
    return block.body.length === 0 ? parseFlowList(block.value) : null;
  }
  if (block.value !== "") return null;
  if (block.body.some((line) => /^[ \t]*\t/u.test(line))) return null;
  if (block.body.length === 0) return [];
  const depth = indent(block.body[0]);
  const result = [];
  for (const line of block.body) {
    if (indent(line) !== depth) return null;
    const match = /^\s*-\s+(.+)$/u.exec(line);
    if (!match) return null;
    const raw = match[1].trim();
    if (raw.startsWith('"') || raw.startsWith("'")) {
      const q = raw[0];
      if (raw.length < 2 || !raw.endsWith(q)) return null;
      result.push(raw.slice(1, -1));
    } else {
      if (/[:[\]{}]/u.test(raw)) return null;
      result.push(raw);
    }
  }
  return result;
}

export function list(block) {
  return parseList(block) ?? [];
}

export function unconditional(block) {
  const entries = mappingEntries(block);
  if (!entries) return false;
  const ifField = entries.find((entry) => entry.key === "if");
  const continueField = entries.find((entry) => entry.key === "continue-on-error");
  return !ifField && (!continueField || scalar(continueField) === "false");
}

export function unconditionalNeeds(
  job,
  jobsByName,
  visiting = new Set(),
  memo = new Map(),
) {
  const entries = mappingEntries(job);
  if (!entries) return false;
  const needs = entries.find((entry) => entry.key === "needs");
  if (!needs) return true;
  const singleNeed = scalar(needs);
  const required =
    singleNeed && !singleNeed.startsWith("[") ? [singleNeed] : parseList(needs);
  if (!required || required.length === 0) return false;
  for (const targetName of required) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_-]*$/u.test(targetName) ||
      visiting.has(targetName) ||
      !jobsByName.has(targetName)
    ) {
      return false;
    }
    if (memo.has(targetName)) {
      if (!memo.get(targetName)) return false;
      continue;
    }
    const targetJob = jobsByName.get(targetName);
    if (!unconditional(targetJob)) {
      memo.set(targetName, false);
      return false;
    }
    visiting.add(targetName);
    const valid = unconditionalNeeds(targetJob, jobsByName, visiting, memo);
    visiting.delete(targetName);
    memo.set(targetName, valid);
    if (!valid) return false;
  }
  return true;
}

function runsInDefaultShell(block) {
  // A custom shell (for example `bash {0}`) or working directory changes what a
  // gate line proves, so neither a step nor its job or workflow defaults may set one.
  const entries = mappingEntries(block);
  if (!entries) return false;
  const defaults = entries.find((entry) => entry.key === "defaults");
  if (defaults && (!mappingEntries(defaults) || field(defaults, "run"))) {
    return false;
  }
  return (
    !entries.some((entry) => entry.key === "shell") &&
    !entries.some((entry) => entry.key === "working-directory")
  );
}

function runCommands(step) {
  if (!unconditional(step) || !runsInDefaultShell(step) || field(step, "uses")) {
    return [];
  }
  const run = field(step, "run");
  if (!run) return [];
  // Literal block scalars keep one command per line; folded scalars and
  // multiline plain-scalar continuations fail closed.
  const commands = /^\|[-+]?$/u.test(run.value ?? "")
    ? run.body.map((line) => line.trim())
    : /^[>|]/u.test(run.value ?? "") || run.body.length > 0
      ? []
      : [run.value];
  // Count executable gate lines, never echoed text, shell branches, or comments.
  return commands.length > 0 &&
    commands.every((line) =>
      /^corepack npm (?:install-scripts ls|run [A-Za-z0-9:_-]+)$/u.test(line),
    )
    ? commands
    : [];
}

// GitHub evaluates branch filters in order and the last matching pattern wins, so
// a later negative pattern can exclude main after a positive entry included it.
// Only a literal `main` proves inclusion. A negative pattern using unsupported
// metacharacters (`?`, `+`, `{`, `\`, `(`) is assumed to exclude main.
function branchesIncludeMain(block) {
  if (!block) return true;
  const patterns = parseList(block);
  if (!patterns || patterns.length === 0) return false;
  let included = false;
  for (const pattern of patterns) {
    if (pattern === "main") included = true;
    else if (
      pattern.startsWith("!") &&
      (/[?+{\\(]/u.test(pattern) || matchesGlob("main", pattern.slice(1)))
    )
      included = false;
  }
  return included;
}

function triggersEveryMainChange(events) {
  if (!events) return false;
  const listed = parseList(events);
  if (listed !== null) {
    return listed.includes("push") && listed.includes("pull_request");
  }
  if (!mappingEntries(events)) return false;
  const push = field(events, "push");
  const pullRequest = field(events, "pull_request");
  const pushEntries = push ? mappingEntries(push) : null;
  const pushCovered = Boolean(
    pushEntries &&
    pushEntries.every((entry) => entry.key === "branches") &&
    branchesIncludeMain(field(push, "branches")),
  );
  const prEntries = pullRequest ? mappingEntries(pullRequest) : null;
  const types = prEntries ? field(pullRequest, "types") : null;
  const typesList = types ? parseList(types) : null;
  const pullRequestCovered = Boolean(
    prEntries &&
    prEntries.every((entry) => entry.key === "branches" || entry.key === "types") &&
    branchesIncludeMain(field(pullRequest, "branches")) &&
    (!types ||
      (typesList !== null &&
        ["opened", "synchronize"].every((type) => typesList.includes(type)))),
  );
  return pushCovered && pullRequestCovered;
}

function nodeVersions(job, steps) {
  const setup = steps.filter((step) =>
    /^actions\/setup-node@[\w.-]+$/u.test(scalar(field(step, "uses")) ?? ""),
  );
  if (setup.length !== 1 || !unconditional(setup[0])) return [];
  const withBlock = field(setup[0], "with");
  if (!mappingEntries(withBlock)) return [];
  const value = scalar(field(withBlock, "node-version")) ?? "";
  if (/^\d+(?:\.\d+){0,2}$/u.test(value)) return [value];
  const reference = /^\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}$/u.exec(value);
  if (!reference) return [];
  const strategy = field(job, "strategy");
  const matrix = field(strategy, "matrix");
  const matrixEntries = mappingEntries(matrix);
  if (!matrixEntries || matrixEntries.length === 0) return [];
  if (matrixEntries.some((entry) => entry.key === "exclude")) return [];
  const include = matrixEntries.find((entry) => entry.key === "include");
  if (include) {
    // Include-only matrices support paired Node/Python coverage. Mixed expansion
    // semantics are intentionally not inferred by this read-only declaration gate.
    if (matrixEntries.length !== 1) return [];
    const includeItems = items(include);
    if (includeItems.length === 0) return [];
    const values = [];
    for (const entry of includeItems) {
      if (!mappingEntries(entry)) return [];
      const version = scalar(field(entry, reference[1])) ?? "";
      if (!/^\d+(?:\.\d+){0,2}$/u.test(version)) return [];
      values.push(version);
    }
    return values;
  }
  const axis = matrixEntries.find((entry) => entry.key === reference[1]);
  if (!axis) return [];
  for (const entry of matrixEntries) {
    const axisValues = parseList(entry);
    if (
      !axisValues ||
      axisValues.length === 0 ||
      axisValues.some((item) => item.includes("${{"))
    ) {
      return [];
    }
  }
  const values = parseList(axis);
  return values &&
    values.length > 0 &&
    values.every((version) => /^\d+(?:\.\d+){0,2}$/u.test(version))
    ? values
    : [];
}

export function hasCompleteCiCoverage(workflows, auditScripts) {
  const covered = new Set();
  for (const text of workflows) {
    const workflow = { value: "", body: linesWithoutComments(text) };
    if (!mappingEntries(workflow)) continue;
    if (!triggersEveryMainChange(field(workflow, "on"))) continue;
    if (!runsInDefaultShell(workflow)) continue;
    const jobEntries = mappingEntries(field(workflow, "jobs"));
    if (!jobEntries) continue;
    const jobsByName = new Map(jobEntries.map((job) => [job.key, job]));
    const needsMemo = new Map();
    for (const job of jobEntries) {
      if (
        !unconditional(job) ||
        !runsInDefaultShell(job) ||
        field(job, "uses") ||
        !unconditionalNeeds(job, jobsByName, new Set(), needsMemo)
      ) {
        continue;
      }
      const steps = items(field(job, "steps"));
      if (steps.length === 0 || steps.some((step) => !mappingEntries(step))) continue;
      const setupIndex = steps.findIndex((step) =>
        /^actions\/setup-node@[\w.-]+$/u.test(scalar(field(step, "uses")) ?? ""),
      );
      if (setupIndex === -1) continue;
      const commands = steps.slice(setupIndex + 1).flatMap(runCommands);
      if (
        ![
          "corepack npm install-scripts ls",
          "corepack npm run test-all",
          ...auditScripts.map((name) => "corepack npm run " + name),
        ].every((command) => commands.includes(command))
      )
        continue;
      for (const version of nodeVersions(job, steps))
        covered.add(version.split(".")[0]);
    }
  }
  return covered.has("22") && covered.has("24");
}
