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
export type HarnessId = "claude-code" | "cursor-cli" | "kilo-code" | "pi" | "hermes-agent";
export interface HarnessAdapter {
    readonly id: HarnessId;
    /** The `engine:` value a role workflow sets. */
    readonly engineId: string;
    /**
     * Null for gh-aw's built-in engines (`pkg/workflow/data/engines/*.md`).
     * Otherwise the definition file in this directory, which the role workflow
     * imports and then selects by id.
     */
    readonly engineDefinition: string | null;
    /** The repo secret the engine reads its model key from. */
    readonly keySecret: string;
    /** How memex is matched to this harness. See resolveMemexSource. */
    readonly memex: {
        /** The engine name memex uses in its own engine-support table. */
        readonly engineLabel: string;
        /**
         * memex's own `--source` value, read from its `SourceKind` enum rather
         * than guessed. Still checked against the installed memex at setup, since
         * a rename there would otherwise fail silently.
         */
        readonly source: string;
        /**
         * Where this harness keeps local sessions, as memex documents it. Used to
         * identify the right source when the name cannot be assumed, and to make a
         * failure diagnosable without reading memex's source. Null where memex
         * documents the engine but not its path.
         */
        readonly store: string | null;
        /** Whether memex reports token counters for this engine. */
        readonly tokenUsage: "yes" | "credits_only" | "no";
        /** Verified on real session data from this harness. See MINING_SOURCES. */
        readonly verified: boolean;
    };
    /** The config that captures local sessions as they happen, if any. */
    readonly localHook: {
        readonly path: string;
        readonly kind: "hooks" | "none";
    };
    readonly status: AdapterStatus;
}
export interface AdapterStatus {
    /**
     * - `builtin`: gh-aw ships the engine in its compiler.
     * - `vendored`: gh-aw ships a maintained engine *definition*, copied here.
     * - `definition`: this project would have to write the definition, and
     *   cannot finish it without running the CLI.
     */
    readonly kind: "builtin" | "vendored" | "definition";
    /** Set once a real step has run on this harness and produced token data. */
    readonly conformance: "passed" | "not_run";
    /** What this adapter still needs, in plain words. Empty when ready. */
    readonly needs: readonly string[];
    /**
     * Whether gh-aw's per-step credit cap actually stops this harness, proven
     * by a live run under a tiny cap. The factory's budget is built on that cap,
     * so a harness it does not stop cannot be run under a budget at all.
     */
    readonly spendCap: {
        readonly kind: "enforced";
        readonly evidence: string;
    } | {
        readonly kind: "not_enforced";
        readonly evidence: string;
    } | {
        readonly kind: "untested";
    };
}
export declare const ADAPTERS: Readonly<Record<HarnessId, HarnessAdapter>>;
/**
 * The harnesses that can run a role today — those whose engine gh-aw ships,
 * either built into its compiler or as a maintained definition this project
 * vendors. Nothing here waits on anyone installing a CLI.
 */
export declare function readyHarnesses(): readonly HarnessId[];
/**
 * The harnesses that cannot be finished without the CLI in hand, with the
 * reason. Kept as a function rather than a list so the answer comes from the
 * registry and cannot drift from it.
 */
export declare function blockedHarnesses(): readonly {
    readonly id: HarnessId;
    readonly needs: readonly string[];
}[];
/**
 * Engines gh-aw can run that this factory does not list as a harness.
 *
 * Recorded because it is the cheapest way the supported set can grow: each of
 * these is an engine gh-aw already installs, runs and parses, so adding one is
 * a registry entry and a conformance run rather than an integration. The
 * memex column says whether local correction mining would also work, which is
 * the only thing gh-aw cannot supply.
 */
export declare const GH_AW_ENGINES_NOT_YET_ADOPTED: readonly {
    readonly engineId: string;
    readonly how: "builtin" | "shared definition";
    readonly memexSource: string | null;
}[];
/**
 * One memex `--source` the factory can mine, whether or not it is a harness the
 * factory runs.
 *
 * `verified` means "verified on real session data". A source that is not
 * verified is registered anyway and labelled, so a person is told the result
 * has never been checked against a real session rather than trusting it.
 * `store` is null where the on-disk path is not documented or not this
 * project's to invent: memex's own discovery finds the sessions, and nothing
 * here guesses a path.
 */
export interface MiningSource {
    readonly source: string;
    readonly store: string | null;
    readonly verified: boolean;
}
/**
 * Every memex source, through the one plug-in point: the five that are
 * harnesses take their entry from ADAPTERS (so a name or store cannot drift);
 * the rest rely on memex's own discovery and are marked unverified.
 */
export declare const MINING_SOURCES: Readonly<Record<string, MiningSource>>;
export declare const NOT_VERIFIED_NOTE = "not verified on real data";
/** One key covers four of the five; Cursor needs its own account (doc 07). */
export declare function keysNeeded(ids: readonly HarnessId[]): readonly string[];
export interface MemexSource {
    readonly name: string;
    readonly engine?: string;
    readonly path?: string;
}
export type MemexResolution = {
    readonly ok: true;
    readonly source: string;
    readonly how: "recorded_name" | "engine_label" | "store_path";
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Match a harness to one of the installed memex's own source names.
 *
 * Nothing is guessed. If memex's list contains no source for this harness,
 * that is reported — because the alternative is a step report that silently
 * carries no tokens, and a cost of zero that the budget then believes.
 */
export declare function resolveMemexSource(id: HarnessId, sources: readonly MemexSource[]): MemexResolution;
/**
 * How a mining source is named in setup output and a mining result. A source
 * never checked against real session data says so, and an unknown name is
 * treated the same way rather than assumed good.
 */
export declare function describeMiningSource(source: string): string;
