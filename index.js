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
 * Host contributions:
 *  1. Settings namespace `rtk` (installSettingsSection) — persisted owner
 *     of `{ enabled, guardBash, rtkPath }`. Layers schema defaults,
 *     the composition `base`, and the user document section
 *     (~/.dsh/settings.yaml), in that order. Survives restarts; shared
 *     by every session of the process.
 *  2. Bridge routes on /api/dsh-rtk (webServer.register) — JSON read/write
 *     surface the browser half polls. Loopback-guarded.
 *  3. Prompt section `tool:rtk` (systemPrompt.section, order 106) —
 *     evaluated at each assembly, so a toggle flip re-shapes the very next
 *     model step. Empty text when disabled; renderPrompt drops empty sections.
 *  4. Guard (tools.guard) — denies single bash commands that map 1:1 to RTK
 *     when enabled && guardBash, with bypass marker # no-rtk.
 *  5. Tool `rtk` — always registered; when disabled its execute advises to
 *     enable in Settings.
 *
 * @module dsh-rtk-plugin
 */
import { defineTool } from "@deepseek-ai/dsh-tools";
import { installSettingsSection, settingsNamespace } from "@deepseek-ai/dsh-settings";
import z from "@deepseek-ai/schemastery";

const name = "rtk-tool";
const RTK_NS = settingsNamespace("rtk");
const BRIDGE_PREFIX = "/api/dsh-rtk";
const MAX_JSON_BODY_BYTES = 64 * 1024;

// Keep original hard dependencies for backward compat; additional services are acquired via ctx.inject
const inject = ["tools", "shell", "shellEnv", "systemPrompt"];

/** Runtime configuration schema — composition + settings layers. */
const Config = z.object({
  enabled: z.boolean().default(true),
  rtkPath: z.string().default("rtk"),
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

/** Build the system prompt text for the current resolved settings. */
function buildPromptText(resolved) {
  if (!resolved.enabled) return "";
  // When enabled, always instruct to prefer RTK. When guardBash is true, mention denial.
  const base =
    "RTK (Reusable Token Kompressor) is installed. Prefer the rtk tool for token-optimized output over raw bash. " +
    "Use rtk read for file reads (cat maps to read), rtk grep/rg for search, rtk ls/find for listings, rtk git for git status/log/diff, plus rtk json, smart, diff, log, wc, deps, err, test, summary. ";
  const guardNote = resolved.guardBash
    ? "Single bash commands with wrappable tokens (grep, rg, ls, cat, git, wc, find) will be denied — retry as rtk <subcommand> without leading rtk. "
    : "Guard is off: rtk is opt-in, but prefer it for the listed commands. ";
  const bypass =
    "Compound, piped, or multi-line commands run raw. Append '# no-rtk' or '# raw' to force raw output. " +
    "rtk gain tracking needs workspace-write and may fail under sandbox — expected, not a bug.";
  return base + guardNote + bypass;
}

//#region bridge helpers

function writeJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "referrer-policy": "no-referrer",
  });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function isLoopbackRequest(request) {
  const address = request.socket.remoteAddress;
  if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
  const host = request.headers.host;
  if (typeof host !== "string") return false;
  let hostUrl;
  try {
    hostUrl = new URL("http://" + host);
  } catch {
    return false;
  }
  if (hostUrl.hostname !== "127.0.0.1" && hostUrl.hostname !== "localhost" && hostUrl.hostname !== "[::1]") return false;
  if (request.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}

function makeBridgeRoutes(settings) {
  const findDescriptor = () =>
    settings
      .describe({ redactSecrets: true })
      .find((candidate) => String(candidate.ns) === String(RTK_NS));

  const describe = async () => {
    const descriptor = findDescriptor();
    if (descriptor === undefined) {
      return { ok: false, code: "settings-not-exposed", message: 'settings namespace "rtk" is not exposed' };
    }
    return { ok: true, value: descriptor.value, revision: descriptor.revision };
  };

  const mutate = async (body) => {
    if (body === undefined || body === null || typeof body !== "object" || !Array.isArray(body.ops)) {
      return { ok: false, code: "settings-rejected", message: "malformed bridge settings request" };
    }
    const expectedRevision = typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;
    try {
      await settings.mutate(RTK_NS, body.ops, expectedRevision);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error?.code === "settings-conflict" || message.includes("conflict")) {
        return { ok: false, code: "settings-conflict", message };
      }
      return { ok: false, code: "settings-write-failed", message };
    }
    const descriptor = findDescriptor();
    if (descriptor === undefined) {
      return { ok: false, code: "internal", message: 'settings namespace "rtk" was disposed after the mutate' };
    }
    return { ok: true, value: descriptor.value, revision: descriptor.revision };
  };

  const guard = (req, res) => {
    if (!isLoopbackRequest(req)) {
      writeJson(res, 403, { error: "loopback requests only" });
      return false;
    }
    if (req.method !== "POST") {
      writeJson(res, 405, { error: "method not allowed: " + (req.method ?? "") });
      return false;
    }
    return true;
  };

  return [
    {
      kind: "exact",
      path: `${BRIDGE_PREFIX}/describe`,
      handler: async (req, res) => {
        if (!guard(req, res)) return;
        writeJson(res, 200, await describe());
      },
    },
    {
      kind: "exact",
      path: `${BRIDGE_PREFIX}/mutate`,
      handler: async (req, res) => {
        if (!guard(req, res)) return;
        const body = await readJsonBody(req);
        writeJson(res, 200, await mutate(body));
      },
    },
  ];
}

//#endregion

/**
 * Register the `rtk` tool and optional routing guard, with persisted settings.
 * @param {import("@deepseek-ai/cordis").Context} ctx - host root context.
 * @param {object} config - composition entry config (the `base` layer).
 */
function apply(ctx, config = {}) {
  const logger = ctx.logger;
  let current = () => {
    try {
      return Config(config ?? {});
    } catch {
      return { enabled: true, rtkPath: "rtk", guardBash: true };
    }
  };
  let refreshPrompt = null;
  let refreshGuard = null;

  // 1. Persisted settings namespace — the single source of truth.
  try {
    installSettingsSection(ctx, RTK_NS, Config, config ?? {}, {
      setSource: (source) => {
        current = source;
      },
      onChange: () => {
        if (typeof refreshPrompt === "function") refreshPrompt();
        if (typeof refreshGuard === "function") refreshGuard();
      },
    });
  } catch (error) {
    logger?.warn("rtk: settings namespace failed, using composition config", { error: String(error) });
  }

  // 2. Prompt section — evaluated at each assembly; reads resolved settings.
  ctx.inject(["systemPrompt"], (sctx) => {
    let disposeSection = null;
    refreshPrompt = () => {
      if (disposeSection) {
        disposeSection();
        disposeSection = null;
      }
      disposeSection = sctx.systemPrompt.section({
        name: "tool:rtk",
        order: 106,
        text: () => buildPromptText(current()),
      });
    };
    sctx.effect(() => {
      refreshPrompt();
      return () => {
        if (disposeSection) {
          disposeSection();
          disposeSection = null;
        }
      };
    }, "rtk: prompt section");
  });

  // 3. Guard — denies wrappable bash when enabled && guardBash.
  ctx.inject(["tools"], (sctx) => {
    let disposeGuard = null;
    refreshGuard = () => {
      if (disposeGuard) {
        disposeGuard();
        disposeGuard = null;
      }
      disposeGuard = sctx.tools.guard((exec) => {
        const resolved = current();
        if (!resolved.enabled || !resolved.guardBash) return undefined;
        if (exec.name !== "bash") return undefined;
        const args = exec.arguments;
        const cmd = args !== null && typeof args === "object" ? args.command : undefined;
        return guardReason(typeof cmd === "string" ? cmd : "");
      });
    };
    sctx.effect(() => {
      refreshGuard();
      return () => {
        if (disposeGuard) {
          disposeGuard();
          disposeGuard = null;
        }
      };
    }, "rtk: guard");
  });

  // 4. Bridge routes — browser half read/write surface.
  ctx.inject(["webServer", "settings"], (sctx) => {
    sctx.effect(() => {
      const disposers = makeBridgeRoutes(sctx.settings).map((route) => sctx.webServer.register(route));
      return () => {
        for (const dispose of disposers) dispose();
      };
    }, "rtk: settings bridge");
  });

  // 5. Tool registration — always registered; execute checks enabled flag.
  ctx.inject(["tools", "shell", "shellEnv"], (sctx) => {
    sctx.effect(() => {
      const dispose = sctx.tools.register(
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
            const resolved = current();
            if (!resolved.enabled) {
              throw new Error("RTK is disabled. Enable it in Settings > General or Settings > Plugins to use the rtk tool. Raw bash is available while disabled.");
            }
            const trimmed = String(args.command).trim();
            if (trimmed.length === 0) throw new Error("invalid command: expected a non-empty rtk subcommand");
            if (String(args.description).trim().length === 0) throw new Error("invalid description: expected a non-empty string");
            if (args.timeoutMs !== undefined && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
              throw new Error(`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`);
            }

            const workdir = resolveWorkdir(args.workdir, exec);
            const dshEnv = sctx.shellEnv.collect(exec);
            const rtkPrefix = quoteRtkPath(resolved.rtkPath);
            const request = {
              command: `${rtkPrefix} ${trimmed}`,
              dshEnv,
              signal: exec.signal,
            };
            if (workdir !== undefined) request.workdir = workdir;
            if (args.timeoutMs !== undefined) request.timeoutMs = args.timeoutMs;

            const result = await sctx.shell.run(sctx.shell.resolve(request));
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
      return () => dispose();
    }, "rtk: tool");
  });

  logger?.info("rtk: ready (settings namespace rtk, prompt order 106, guard wrappable bash)");
}

export { Config, WRAPPABLE, apply, guardReason, inject, name, RTK_NS, BRIDGE_PREFIX, buildPromptText };