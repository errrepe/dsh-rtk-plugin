/**
 * RTK (Reusable Token Kompressor) tool for DeepSeek Harness.
 *
 * Exposes the installed RTK CLI (https://github.com/rtk-ai/rtk) as a
 * model-facing tool through the standard `ctx.shell` capability seam — the
 * same executor, sandbox policy, timeout handling, and cancellation the
 * native bash tool uses. RTK filters and compresses command output before
 * it reaches the model context, saving substantial tokens on reads,
 * listings, git, search, tests, and JSON/logs.
 *
 * @module dsh-rtk-plugin
 */
import { defineTool } from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";

const name = "rtk-tool";

// Hard dependencies: the plugin parks (waits) until the host composition
// provides the tool registry, a shell executor, and the DSH_* env collector.
const inject = ["tools", "shell", "shellEnv", "systemPrompt"];

/** Runtime configuration schema. */
const Config = z.object({
  // Path or name of the rtk binary. Defaults to PATH resolution; override
  // when rtk lives somewhere the shell executor's PATH does not include.
  rtkPath: z.string().default("rtk"),
  // Enforce RTK as the default for wrapped commands: when true the plugin
  // registers a tools/guard that denies bash calls for single commands that
  // map 1:1 to RTK wrappers unless the command contains the bypass marker.
  guardBash: z.boolean().default(true),
});

/**
 * Subcommands where RTK is a clear token win and 1:1 wrapper fidelity is
 * safe. Keep the set minimal — compound/piped commands are exempt.
 */
const WRAPPABLE = new Set(["grep", "rg", "ls", "cat", "git", "wc", "find"]);
const BYPASS_RE = /#\s*(no-rtk|raw)\b/;
const CAT_TO_READ = { cat: "read" };

function hasCompoundSyntax(cmd) {
  if (cmd.includes("\n")) return true;
  return /(?:\|\||&&|[|;`><()])/.test(cmd);
}

function firstToken(cmd) {
  const parts = cmd.trim().split(/\s+/);
  let i = 0;
  while (i < parts.length) {
    const t = parts[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=.*/.test(t) || t === "sudo" || t === "env") {
      i += 1;
      continue;
    }
    break;
  }
  if (i >= parts.length) return "";
  let tok = parts[i];
  const slash = tok.lastIndexOf("/");
  if (slash !== -1) tok = tok.slice(slash + 1);
  return tok;
}

/** Pure helper for tests: returns a denial reason or undefined. */
function guardReason(command) {
  if (typeof command !== "string") return undefined;
  const trimmed = command.trim();
  if (trimmed.length === 0) return undefined;
  if (BYPASS_RE.test(trimmed)) return undefined;
  if (hasCompoundSyntax(trimmed)) return undefined;
  const tok = firstToken(trimmed);
  if (!WRAPPABLE.has(tok)) return undefined;
  const rtkSub = CAT_TO_READ[tok] ?? tok;
  const rest = trimmed.slice(trimmed.indexOf(tok) + tok.length).trim();
  const rtkCmd = rest.length > 0 ? `${rtkSub} ${rest}` : rtkSub;
  return `Route '${tok}' through the rtk tool for token-optimized output. Retry as rtk command '${rtkCmd}' (or append '# no-rtk' to the bash command to use raw output).`;
}

/** Rendered tool description — the tested text from the dynamic plugin. */
function toolDescription() {
  return (
    "Execute an RTK (Reusable Token Kompressor) command — a high-performance CLI proxy that filters and compresses command output to save model context tokens. " +
    "RTK wraps common commands (ls, read, git, grep, err, test, json, deps, diff, log, smart, summary, find, wc, and many more) with token-optimized output. " +
    "Prefer this over raw bash when reading files, listing directories, running git, searching code, running tests, or viewing JSON/logs — output arrives pre-filtered and compact. " +
    "`command` is the rtk subcommand with its arguments (e.g. 'read -n -m 50 package.json', 'git status', 'grep TODO -r src', 'err -- npm run build'); do NOT include the leading 'rtk' itself. " +
    "Each call runs in a fresh shell under the same sandbox policy as bash; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]` — a policy denial, not a bug. " +
    "Non-zero exits are reported as `[exit code: N]`. Long output is truncated to its tail with the full-output file path reported when available."
  );
}

/** Shell-quote one path for the `rtk <subcommand>` prefix. */
function quoteRtkPath(rtkPath) {
  if (rtkPath === "rtk") return "rtk";
  return `'${String(rtkPath).replace(/'/g, `'\\''`)}'`;
}

/** Resolve the workdir: explicit model path, else the session cwd. */
function resolveWorkdir(modelWorkdir, exec) {
  const headerCwd = exec.agent === undefined ? undefined : exec.agent.session.header.cwd;
  if (modelWorkdir === undefined) return headerCwd;
  return modelWorkdir;
}

/** Append the truncation notice (with spill path) to one stream's text. */
function streamText(output) {
  if (!output.truncated) return output.text;
  return `${output.text}\n[output truncated; full output: ${output.spillPath !== undefined ? output.spillPath : "(unavailable)"}]`;
}

/**
 * Shape one finished run into the text the model sees: stdout, then a marked
 * stderr section, then exit-status markers — the same vocabulary the native
 * bash tool renders, so downstream consumers (UI pills, parsers) match.
 * @param result - the completed foreground run from the executor.
 * @returns the model-facing text with any timeout/signal/exit markers.
 */
function renderResult(result) {
  const out = streamText(result.stdout);
  const err = streamText(result.stderr);
  let body = out;
  if (err.length > 0) {
    if (body.length > 0 && !body.endsWith("\n")) body += "\n";
    body += `[stderr]\n${err}`;
  }
  if (body.length === 0) body = "(no output)";
  const markers = [];
  if (result.sandbox !== undefined && result.sandbox.denied) {
    markers.push(`[sandbox: file access denied under ${result.sandbox.mode} mode]`);
  }
  if (result.timedOut) markers.push(`[timed out after ${result.timeoutMs}ms]`);
  if (result.signal !== null) markers.push(`[killed by signal: ${result.signal}]`);
  else if (result.exitCode !== 0) markers.push(`[exit code: ${result.exitCode}]`);
  if (markers.length === 0) return body;
  if (!body.endsWith("\n")) body += "\n";
  return body + markers.join("\n");
}

/** Register the `rtk` tool and optional routing guard. */
function apply(ctx, config = {}) {
  const resolved = Config(config);
  const rtkPrefix = quoteRtkPath(resolved.rtkPath);

  if (resolved.guardBash) {
    ctx.systemPrompt.section({
      name: "tool:rtk",
      order: 106,
      text: "Route single-command shell reads through the rtk tool (grep, rg, ls, cat via read, git, wc, find) for token-optimized output. A tools/guard denies bare bash for those commands — retry as an rtk call (cat maps to read). Append '# no-rtk' to a bash command only when raw output is explicitly required; pipes and compound commands run raw.",
    });
    ctx.tools.guard((exec) => {
      if (exec.name !== "bash") return undefined;
      const args = exec.arguments;
      const cmd = args !== null && typeof args === "object" ? args.command : undefined;
      return guardReason(typeof cmd === "string" ? cmd : "");
    });
  }

  ctx.tools.register(
    defineTool({
      name: "rtk",
      description: toolDescription(),
      parameters: {
        command: {
          type: "string",
          required: true,
          description:
            "The RTK subcommand to execute, WITHOUT the leading 'rtk'. Examples: 'read -n -m 50 src/main.ts', 'git status', 'ls -la', 'grep TODO -r src --include *.ts', 'err -- npm run build', 'test -- pytest -x', 'json --keys-only package.json', 'deps', 'smart src/index.ts'.",
        },
        description: {
          type: "string",
          required: true,
          description:
            'Clear, concise description of what this command does in active voice, 5-10 words (shown in the UI). Examples: "read package.json with filtering"; "git status compact".',
        },
        workdir: {
          type: "string",
          description: "Working directory for this command. Defaults to the session workspace; a relative path is resolved against it.",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry.",
        },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            exitCode: { type: "integer", required: true },
            signal: { oneOf: [{ type: "string" }, { type: "null" }], required: true },
            timedOut: { type: "boolean", required: true },
            stdout: { type: "string", required: true },
            stderr: { type: "string", required: true },
          },
        },
        render(_args, value) {
          return [
            {
              type: "text",
              text: renderResult({
                exitCode: value.exitCode,
                signal: value.signal !== undefined ? value.signal : null,
                timedOut: value.timedOut,
                timeoutMs: 0,
                stdout: { text: value.stdout, truncated: false },
                stderr: { text: value.stderr, truncated: false },
              }),
            },
          ];
        },
      },
      async execute(args, exec) {
        const trimmed = String(args.command).trim();
        if (trimmed.length === 0) throw new Error("invalid command: expected a non-empty rtk subcommand");
        if (String(args.description).trim().length === 0) throw new Error("invalid description: expected a non-empty string");
        if (args.timeoutMs !== undefined && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
          throw new Error(`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`);
        }

        const workdir = resolveWorkdir(args.workdir, exec);
        const dshEnv = ctx.shellEnv.collect(exec);
        const request = {
          command: `${rtkPrefix} ${trimmed}`,
          dshEnv,
          signal: exec.signal,
        };
        if (workdir !== undefined) request.workdir = workdir;
        if (args.timeoutMs !== undefined) request.timeoutMs = args.timeoutMs;

        const result = await ctx.shell.run(ctx.shell.resolve(request));
        if (result.aborted) {
          const error = new Error("tool call aborted");
          error.name = "AbortError";
          throw error;
        }
        return {
          exitCode: result.exitCode,
          signal: result.signal,
          timedOut: result.timedOut,
          stdout: result.stdout.text,
          stderr: result.stderr.text,
        };
      },
      presentCall(args) {
        return {
          card: "terminal",
          title: `rtk ${String(args.command)}`,
          description: String(args.description),
          ...(args.workdir !== undefined ? { cwd: args.workdir } : {}),
        };
      },
      presentResult(_args, result) {
        const block = result.content.length === 1 ? result.content[0] : undefined;
        if (block === undefined || block.type !== "text") return undefined;
        if (result.isError) return undefined;
        const raw = block.text;
        const signalMatch = /\n\[killed by signal: ([^\]\n]+)\]$/.exec(raw);
        if (signalMatch !== null) {
          return { card: "terminal", output: raw.slice(0, signalMatch.index), signal: signalMatch[1] };
        }
        const exitMatch = /\n\[exit code: (\d+)\]$/.exec(raw);
        if (exitMatch !== null) {
          return { card: "terminal", output: raw.slice(0, exitMatch.index), exitCode: Number(exitMatch[1]) };
        }
        const timeoutMatch = /\n\[timed out after \d+ms\]$/.exec(raw);
        if (timeoutMatch !== null) {
          return { card: "terminal", output: raw.slice(0, timeoutMatch.index) };
        }
        return { card: "terminal", output: raw };
      },
    }),
  );
}

export { Config, WRAPPABLE, apply, guardReason, inject, name };
