"use strict";
/**
 * The adapter registry.
 *
 * An adapter is data, not code: the runner never launches an agent, and gh-aw
 * never learns about the factory. Everything a harness needs is either a gh-aw
 * engine id (for the two gh-aw ships built in) or a gh-aw engine definition
 * file in this directory (for the other three).
 *
 * What is recorded here is only what has been confirmed from gh-aw's source
 * and memex's documentation. In particular the memex *source name* for each
 * harness is deliberately not hardcoded: memex documents the store paths but
 * not the full list of `--source` values, so a guessed name would fail
 * silently — the step report would simply carry no tokens. Instead setup asks
 * the installed memex for its source list and matches on the store path,
 * which fails loudly when it cannot (`resolveMemexSource`).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.NOT_VERIFIED_NOTE = exports.MINING_SOURCES = exports.GH_AW_ENGINES_NOT_YET_ADOPTED = exports.ADAPTERS = void 0;
exports.readyHarnesses = readyHarnesses;
exports.blockedHarnesses = blockedHarnesses;
exports.keysNeeded = keysNeeded;
exports.resolveMemexSource = resolveMemexSource;
exports.describeMiningSource = describeMiningSource;
exports.ADAPTERS = {
    "claude-code": {
        id: "claude-code",
        engineId: "claude",
        engineDefinition: null,
        keySecret: "ANTHROPIC_API_KEY",
        memex: { engineLabel: "Claude Code", source: "claude", store: null, tokenUsage: "yes", verified: true },
        localHook: { path: ".claude/settings.json", kind: "hooks" },
        status: {
            kind: "builtin",
            conformance: "not_run",
            needs: ["a conformance run proving the step yields token data"],
            spendCap: {
                kind: "enforced",
                evidence: "bsf-fixtures/go-cli run 44946845429: a 2-credit cap; the proxy refused the second request with 403 max-AI-credits and the agent stopped",
            },
        },
    },
    pi: {
        id: "pi",
        engineId: "pi",
        engineDefinition: null,
        keySecret: "ANTHROPIC_API_KEY",
        memex: { engineLabel: "Pi", source: "pi", store: null, tokenUsage: "yes", verified: true },
        localHook: { path: ".pi/config.json", kind: "none" },
        status: {
            kind: "builtin",
            conformance: "not_run",
            needs: ["a conformance run proving the step yields token data"],
            spendCap: { kind: "untested" },
        },
    },
    "cursor-cli": {
        id: "cursor-cli",
        // gh-aw's own definition declares the engine as `cursor`, and the id in
        // the definition is what a role workflow must set.
        engineId: "cursor",
        engineDefinition: "cursor-cli.md",
        keySecret: "CURSOR_API_KEY",
        memex: { engineLabel: "Cursor", source: "cursor", store: null, tokenUsage: "yes", verified: true },
        localHook: { path: ".cursor/rules", kind: "none" },
        status: {
            kind: "vendored",
            conformance: "not_run",
            needs: ["a conformance run proving the step yields token data"],
            spendCap: {
                kind: "not_enforced",
                evidence: "bsf-fixtures/go-cli run 44940807705: a 2-credit cap; Cursor talks to its own servers, the proxy never saw its requests, and the agent made 49 tool calls (about 29 times the cap)",
            },
        },
    },
    "kilo-code": {
        id: "kilo-code",
        engineId: "kilo-code",
        engineDefinition: "kilo-code.md",
        keySecret: "ANTHROPIC_API_KEY",
        memex: {
            engineLabel: "KiloCode CLI",
            source: "kilocode",
            store: "~/.local/share/kilo/kilo.db (or $XDG_DATA_HOME/kilo/kilo.db; KILO_DATA_DIR adds stores)",
            tokenUsage: "yes",
            verified: true,
        },
        localHook: { path: ".kilo/kilo.jsonc", kind: "none" },
        status: {
            kind: "definition",
            conformance: "not_run",
            needs: [
                "gh-aw ships no engine for this CLI, built in or shared, so the definition is written here",
                "a log parser: its CLI is a fork of OpenCode, so gh-aw's OpenCode parser is the starting point",
                "the version pin confirmed against the npm registry, rather than the one its docs named",
                "a conformance run proving the step yields token data",
            ],
            spendCap: { kind: "untested" },
        },
    },
    "hermes-agent": {
        id: "hermes-agent",
        engineId: "hermes-agent",
        engineDefinition: "hermes-agent.md",
        keySecret: "ANTHROPIC_API_KEY",
        // memex reads Hermes's usage counters and metadata only, not message
        // content — enough for a step report, not enough for correction mining.
        // memex says "a local state.db" without a path; Hermes's own docs and
        // ccusage both name it.
        memex: { engineLabel: "Hermes", source: "hermes", store: "~/.hermes/state.db (or $HERMES_HOME/state.db)", tokenUsage: "yes", verified: true },
        localHook: { path: ".hermes/", kind: "none" },
        status: {
            kind: "definition",
            conformance: "not_run",
            needs: [
                "gh-aw ships no engine for this CLI, built in or shared, so the definition is written here",
                "a pinned install: its own installer clones the latest stable tag and downloads its own uv, Python, Node and ffmpeg, which is neither a package-manager install nor a pin — it needs a harness script that fetches a fixed release, as gh-aw's Cursor definition does",
                "a log parser for its stream-json events",
                "a conformance run proving the step yields token data",
                "correction mining cannot use Hermes sessions: memex reads its counters and metadata, not message content",
            ],
            spendCap: { kind: "untested" },
        },
    },
};
/**
 * The harnesses that can run a role today — those whose engine gh-aw ships,
 * either built into its compiler or as a maintained definition this project
 * vendors. Nothing here waits on anyone installing a CLI.
 */
function readyHarnesses() {
    // A harness the budget cannot stop is not ready, however well gh-aw runs it.
    return Object.keys(exports.ADAPTERS).filter((id) => exports.ADAPTERS[id].status.kind !== "definition" && exports.ADAPTERS[id].status.spendCap.kind === "enforced");
}
/**
 * The harnesses that cannot be finished without the CLI in hand, with the
 * reason. Kept as a function rather than a list so the answer comes from the
 * registry and cannot drift from it.
 */
function blockedHarnesses() {
    return Object.keys(exports.ADAPTERS)
        .filter((id) => exports.ADAPTERS[id].status.kind === "definition")
        .map((id) => ({ id, needs: exports.ADAPTERS[id].status.needs }));
}
/**
 * Engines gh-aw can run that this factory does not list as a harness.
 *
 * Recorded because it is the cheapest way the supported set can grow: each of
 * these is an engine gh-aw already installs, runs and parses, so adding one is
 * a registry entry and a conformance run rather than an integration. The
 * memex column says whether local correction mining would also work, which is
 * the only thing gh-aw cannot supply.
 */
exports.GH_AW_ENGINES_NOT_YET_ADOPTED = [
    { engineId: "codex", how: "builtin", memexSource: "codex" },
    { engineId: "copilot", how: "builtin", memexSource: "copilot" },
    { engineId: "gemini", how: "builtin", memexSource: null },
    { engineId: "agy", how: "builtin", memexSource: "antigravity" },
    { engineId: "opencode", how: "shared definition", memexSource: "opencode" },
    { engineId: "goose", how: "shared definition", memexSource: "goose" },
    { engineId: "kiro", how: "shared definition", memexSource: "kiro" },
    { engineId: "aider", how: "shared definition", memexSource: null },
    { engineId: "crush", how: "shared definition", memexSource: null },
    { engineId: "factory", how: "shared definition", memexSource: null },
    { engineId: "langgraph", how: "shared definition", memexSource: null },
    { engineId: "mini-swe-agent", how: "shared definition", memexSource: null },
    { engineId: "deepseek-harness", how: "shared definition", memexSource: null },
];
/** memex's 18 `--source` values (its docs/search.md). Kiro is deliberately absent: `--source kiro` is not established. */
const MEMEX_SOURCE_NAMES = [
    "claude", "codex", "cursor", "opencode", "pi", "omp", "openclaw", "copilot", "grok",
    "hermes", "jcode", "muse", "antigravity", "bob", "zcode", "kilocode", "kimi", "goose",
];
/**
 * Every memex source, through the one plug-in point: the five that are
 * harnesses take their entry from ADAPTERS (so a name or store cannot drift);
 * the rest rely on memex's own discovery and are marked unverified.
 */
exports.MINING_SOURCES = Object.fromEntries(MEMEX_SOURCE_NAMES.map((name) => {
    const adapter = Object.values(exports.ADAPTERS).find((a) => a.memex.source === name);
    return [
        name,
        adapter !== undefined
            ? { source: name, store: adapter.memex.store, verified: adapter.memex.verified }
            : { source: name, store: null, verified: false },
    ];
}));
exports.NOT_VERIFIED_NOTE = "not verified on real data";
/** One key covers four of the five; Cursor needs its own account (doc 07). */
function keysNeeded(ids) {
    return [...new Set(ids.map((id) => exports.ADAPTERS[id].keySecret))];
}
/**
 * Match a harness to one of the installed memex's own source names.
 *
 * Nothing is guessed. If memex's list contains no source for this harness,
 * that is reported — because the alternative is a step report that silently
 * carries no tokens, and a cost of zero that the budget then believes.
 */
function resolveMemexSource(id, sources) {
    const adapter = exports.ADAPTERS[id];
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    // memex's own name for this engine, as recorded from its SourceKind enum.
    const byName = sources.find((s) => norm(s.name) === norm(adapter.memex.source));
    if (byName !== undefined)
        return { ok: true, source: byName.name, how: "recorded_name" };
    const byLabel = sources.find((s) => norm(s.name) === norm(adapter.memex.engineLabel) || norm(s.engine ?? "") === norm(adapter.memex.engineLabel));
    if (byLabel !== undefined)
        return { ok: true, source: byLabel.name, how: "engine_label" };
    // Fall back to the documented store path, which is the fact memex publishes
    // for the engines whose source name it does not.
    const store = adapter.memex.store;
    if (store !== null) {
        const stem = /([a-z0-9_-]+)\.db/.exec(store)?.[1];
        if (stem !== undefined) {
            const byPath = sources.find((s) => (s.path ?? "").includes(`${stem}.db`));
            if (byPath !== undefined)
                return { ok: true, source: byPath.name, how: "store_path" };
        }
    }
    return {
        ok: false,
        reason: `the installed memex lists no source for ${adapter.memex.engineLabel}. ` +
            `Its sources are: ${sources.map((s) => s.name).join(", ") || "(none)"}. ` +
            `Without one, this harness's steps would report no tokens and a cost of zero, ` +
            `so the factory refuses the harness rather than mis-reporting its spend.`,
    };
}
/**
 * How a mining source is named in setup output and a mining result. A source
 * never checked against real session data says so, and an unknown name is
 * treated the same way rather than assumed good.
 */
function describeMiningSource(source) {
    const entry = exports.MINING_SOURCES[source];
    return entry?.verified === true ? source : `${source} (${exports.NOT_VERIFIED_NOTE})`;
}
