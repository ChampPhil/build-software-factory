"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { explain, useApp } from "@/components/app";
import { Bar, Check, Loading, Problem, Spin } from "@/components/ui";
import { useTitle } from "@/components/title";
import { useWaitingSettings, type WaitingSetting } from "@/lib/data";
import {
  countEnvKeys,
  filterWaitingSettings,
  isWaitingDecision,
  settleSentChoices,
  sortWaitingSettings,
  summarizeSettings,
  type EnvChoice,
  type EnvFilter,
} from "@/lib/env-view";
import { sealEnv } from "@/lib/secret";
import { countWord, plural } from "@/lib/view";

const DECISION_LABEL: Readonly<Record<WaitingSetting["decision"], string>> = {
  replace: "Needs replacement",
  missing: "Waiting",
  use: "In secret",
  fake: "Faked",
  ignore: "Ignored",
  sandbox: "Supplied by the sandbox",
};

const CHOICE_LABEL: Readonly<Record<EnvChoice, string>> = {
  use: "Use it",
  fake: "Fake it",
  ignore: "Ignore",
  undo: "Undo ignore",
};

/**
 * Feedback message shown beside the save bar after attempting to save
 * environment decisions.
 *
 * tone: visual emphasis for the status banner (`info`, `done`, or `stop`).
 * text: human-readable status message describing what happened.
 */
interface SaveNotice {
  readonly tone: "info" | "done" | "stop";
  readonly text: string;
}

/**
 * The environment settings screen, opened from the briefing whenever the
 * factory finds configuration names that need a decision.
 *
 * Each scanned name can be backed by a local `.env` value (`Use it`), replaced
 * with a local stand-in (`Fake it`), or skipped (`Ignore this key`, reversible).
 * Secret values stay inside the browser tab until sealed with GitHub's public
 * key into `FACTORY_SANDBOX_ENV`.
 */
export default function EnvScreen() {
  const app = useApp();
  useTitle("Environment settings");
  const settings = useWaitingSettings(app.client, app.version);
  const rows = useMemo(
    () => sortWaitingSettings(settings.state === "ready" ? (settings.data?.names ?? []) : []),
    [settings],
  );
  const dynamic = settings.state === "ready" ? (settings.data?.dynamic ?? []) : [];
  const signIn = settings.state === "ready" ? (settings.data?.sign_in ?? []) : [];

  const [choice, setChoice] = useState<Record<string, EnvChoice>>({});
  // A choice just saved: shown at once as decided, until the scan that read `env/wait.json` agrees
  // (the decision is applied by a GitHub Actions run, which takes real time). Without this, the
  // screen flips straight back to asking the same question the moment the save call returns.
  const [sent, setSent] = useState<Record<string, EnvChoice>>({});
  const [filter, setFilter] = useState<EnvFilter>("all");
  const [query, setQuery] = useState("");
  const [fileText, setFileText] = useState("");
  const [fileName, setFileName] = useState("");
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Drop a sent choice once the row's real decision matches what it promised.
  useEffect(() => {
    setSent((current) => settleSentChoices(rows, current));
  }, [rows]);

  // What a card shows: a fresh unsaved pick, or (failing that) a saved one still applying.
  const overlay = useMemo(() => ({ ...sent, ...choice }), [sent, choice]);

  const persistedWaiting = useMemo(() => rows.filter((r) => isWaitingDecision(r.decision)).length, [rows]);
  const persistedDecided = rows.length - persistedWaiting;
  const summary = useMemo(() => summarizeSettings(rows, overlay), [rows, overlay]);
  const visibleRows = useMemo(() => filterWaitingSettings(rows, filter, query), [rows, filter, query]);
  const fileKeyCount = useMemo(() => countEnvKeys(fileText), [fileText]);

  const stagedUseCount = useMemo(
    () => Object.values(choice).filter((v) => v === "use").length,
    [choice],
  );
  const needsEnvFileHint =
    fileText === "" && (stagedUseCount > 0 || rows.some((row) => row.decision === "replace" && choice[row.name] === undefined));
  const hasPendingWork = summary.staged > 0 || fileText !== "";

  /**
   * Toggle or update a staged choice for one configuration name.
   *
   * name: the environment variable name being updated.
   * value: the decision picked by the user; clicking the active choice clears it.
   */
  const pick = (name: string, value: EnvChoice): void => {
    setNotice(null);
    setChoice((current) => {
      if (current[name] === value) {
        const { [name]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [name]: value };
    });
  };

  /**
   * Read a chosen or dropped `.env` file into browser memory without rendering
   * its contents on the page.
   *
   * file: the browser `File` selected by the user.
   */
  const loadEnvFile = (file: File | undefined): void => {
    if (file === undefined) return;
    setNotice(null);
    setFileName(file.name);
    void file.text().then(setFileText);
  };

  /** Clear the attached `.env` file from memory and reset the hidden input. */
  const clearEnvFile = (): void => {
    setFileText("");
    setFileName("");
    if (fileInputRef.current !== null) fileInputRef.current.value = "";
  };

  /** Clear all staged choices and any attached `.env` file. */
  const resetStaged = (): void => {
    setChoice({});
    clearEnvFile();
    setNotice(null);
  };

  /** Handle drag-over on the `.env` dropzone. */
  const onDragOver = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    if (!dragging) setDragging(true);
  };

  /** Handle drag-leave on the `.env` dropzone. */
  const onDragLeave = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    setDragging(false);
  };

  /** Handle dropping a local `.env` file onto the dropzone. */
  const onDrop = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    setDragging(false);
    loadEnvFile(event.dataTransfer.files?.[0]);
  };

  /**
   * Seal the local `.env` file if attached and dispatch `factory-env-decide.yml`
   * with the staged choices.
   */
  const save = async (): Promise<void> => {
    const use = Object.entries(choice).filter(([, v]) => v === "use").map(([k]) => k);
    const fake = Object.entries(choice).filter(([, v]) => v === "fake").map(([k]) => k);
    const ignore = Object.entries(choice).filter(([, v]) => v === "ignore").map(([k]) => k);
    const undo = Object.entries(choice).filter(([, v]) => v === "undo").map(([k]) => k);

    if (app.demo) {
      setNotice({
        tone: "info",
        text: "This sample does not save a secret. On your repository the file stays in the browser and is sealed directly into the GitHub secret FACTORY_SANDBOX_ENV.",
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      if (fileText !== "" && (use.length > 0 || rows.some((row) => row.decision === "replace"))) {
        const key = await app.client.actionsPublicKey();
        await app.client.putActionsSecret("FACTORY_SANDBOX_ENV", sealEnv(fileText, key.key), key.key_id);
      }
      const branch = await app.client.defaultBranch();
      try {
        await app.client.dispatchWorkflow("factory-env-decide.yml", branch, {
          decisions: JSON.stringify({ use, fake, ignore, undo }),
        });
      } catch {
        await app.client.dispatchIntake("env_decide", "Environment decisions", JSON.stringify({ use, fake, ignore, undo }));
      }
      setSent((current) => ({ ...current, ...choice }));
      setChoice({});
      clearEnvFile();
      app.bump();
      app.toast("Environment decisions saved.");
      setNotice({
        tone: "done",
        text: "Saved. Queued work starts on its own once every name has a decision.",
      });
    } catch (err) {
      setNotice({ tone: "stop", text: explain(err) });
    } finally {
      setSaving(false);
    }
  };

  const leadSentence =
    settings.state === "loading"
      ? "Checking which configuration names the repository reads."
      : persistedWaiting > 0
        ? `${countWord(persistedWaiting)} ${persistedWaiting === 1 ? "setting needs" : "settings need"} a decision before queued work can start. Values stay in this browser tab until sealed into GitHub.`
        : rows.length > 0
          ? "Every configuration name found in this repository has a decision. You can revise any choice or attach a fresh env file here."
          : "Nothing is waiting on a decision right now. When new configuration names appear in the code, they show up here.";

  const readinessFraction = rows.length === 0 ? 1 : summary.decided / rows.length;

  return (
    <main className="wrap">
      <Link className="back" href="/">
        &larr; Back to chat
      </Link>

      <header className="page-head env-head">
        <h1>{persistedWaiting > 0 ? "Settings the factory is waiting on" : "Environment settings"}</h1>
        <p className="rest">{leadSentence}</p>
      </header>

      {settings.state === "loading" && <Loading what="the environment settings" />}
      {settings.state === "error" && <Problem error={settings.error} retry={settings.retry} />}

      {settings.state === "ready" && rows.length === 0 && dynamic.length === 0 && signIn.length === 0 && (
        <section className="callout env-empty">
          <div className="env-empty-head">
            <Check />
            <h2>All clear</h2>
          </div>
          <p className="muted">
            No configuration names are waiting for a decision on this repository yet. When the factory scans new code
            and finds an undecided setting, it pauses queued work and lists it here.
          </p>
          <div className="acts">
            <Link className="btn small" href="/">
              Return to chat
            </Link>
          </div>
        </section>
      )}

      {settings.state === "ready" && (rows.length > 0 || dynamic.length > 0 || signIn.length > 0) && (
        <div className="cols">
          <div className="main-col">
            {rows.length > 0 && (
              <>
                <div className="toolbar">
                  <div className="seg" role="tablist" aria-label="Filter settings by state">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === "all"}
                      onClick={() => setFilter("all")}
                    >
                      All <span>{rows.length}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === "waiting"}
                      onClick={() => setFilter("waiting")}
                    >
                      Waiting <span>{persistedWaiting}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === "decided"}
                      onClick={() => setFilter("decided")}
                    >
                      Decided <span>{persistedDecided}</span>
                    </button>
                  </div>
                  <input
                    className="field find"
                    type="search"
                    value={query}
                    placeholder="Filter by name or file"
                    aria-label="Filter settings by name or file"
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>

                <section className="env-list" aria-label="Configuration names">
                  {visibleRows.map((row) => (
                    <SettingRow
                      key={row.name}
                      row={row}
                      chosen={overlay[row.name]}
                      applying={choice[row.name] === undefined && sent[row.name] !== undefined}
                      onPick={pick}
                    />
                  ))}
                  {visibleRows.length === 0 && (
                    <div className="callout">
                      <p className="muted">
                        No settings match that filter.{" "}
                        <button
                          className="link"
                          type="button"
                          onClick={() => {
                            setFilter("all");
                            setQuery("");
                          }}
                        >
                          Show all {rows.length}
                        </button>
                      </p>
                    </div>
                  )}
                </section>
              </>
            )}

            {(signIn.length > 0 || dynamic.length > 0) && (
              <section className="env-extras" aria-label="Additional notes from the scan">
                <h2 className="sect">Also noted in the scan</h2>
                {signIn.length > 0 && (
                  <article className="callout env-extra-card">
                    <div className="env-extra-head">
                      <h3>Sign-in on someone else&rsquo;s site</h3>
                      <div className="env-chips">
                        {signIn.map((vendor) => (
                          <span className="badge" key={vendor}>
                            {vendor}
                          </span>
                        ))}
                      </div>
                    </div>
                    <p className="muted">
                      Connect the test account for {signIn.length === 1 ? "this provider" : "these providers"}, or skip
                      it and that journey comes off the finish line.
                    </p>
                  </article>
                )}

                {dynamic.length > 0 && (
                  <article className="callout env-extra-card">
                    <div className="env-extra-head">
                      <h3>Computed at runtime</h3>
                      <span className="badge">Does not pause</span>
                    </div>
                    <p className="muted">
                      {dynamic.length === 1 ? "This file reads" : "These files read"} configuration under a name
                      computed at runtime, so the static scan cannot list each key.
                    </p>
                    <ul className="env-dynamic-list">
                      {dynamic.map((file) => (
                        <li key={file}>
                          <code>{file}</code>
                        </li>
                      ))}
                    </ul>
                  </article>
                )}
              </section>
            )}

            <section className="env-upload" aria-labelledby="env-file-heading">
              <div className="env-upload-head">
                <div className="env-upload-title">
                  <LockIcon />
                  <h2 id="env-file-heading">Local environment file</h2>
                </div>
                <span className="badge done">Sealed in browser</span>
              </div>
              <p className="muted small">
                Attach your local env file if you are adding values with <b>Use it</b> or replacing a rejected key. It
                is encrypted in this tab with GitHub&rsquo;s repository public key into <code>FACTORY_SANDBOX_ENV</code>{" "}
                and is never shown again.
              </p>

              {fileName === "" ? (
                <label
                  className={`env-drop${dragging ? " is-drag" : ""}`}
                  onDragOver={onDragOver}
                  onDragLeave={onDragLeave}
                  onDrop={onDrop}
                >
                  <input
                    ref={fileInputRef}
                    className="vh"
                    type="file"
                    aria-label="Local environment file"
                    onChange={(event) => loadEnvFile(event.target.files?.[0])}
                  />
                  <UploadIcon />
                  <span className="env-drop-copy">
                    <b>Choose a local .env file</b> or drop it here
                  </span>
                  <small className="muted">For example .env, .env.local, or .env.development</small>
                </label>
              ) : (
                <div className="env-file-ready" role="status">
                  <div className="env-file-info">
                    <Check />
                    <span>
                      <b>{fileName}</b>
                      <small className="muted">
                        {fileKeyCount > 0
                          ? `${plural(fileKeyCount, "variable")} detected — ready to seal into FACTORY_SANDBOX_ENV`
                          : "Ready to seal into FACTORY_SANDBOX_ENV on save"}
                      </small>
                    </span>
                  </div>
                  <button className="btn small quiet" type="button" onClick={clearEnvFile} disabled={saving}>
                    Remove file
                  </button>
                </div>
              )}
            </section>

            {notice !== null && (
              <p
                className={notice.tone === "stop" ? "note stop env-feedback" : notice.tone === "done" ? "merged-note env-feedback" : "note env-feedback"}
                role="status"
              >
                {notice.tone === "done" && <Check />}
                <span>{notice.text}</span>
              </p>
            )}

            <div className="mergebar env-savebar">
              <div className="in">
                <div className="what">
                  {hasPendingWork ? (
                    <>
                      <b>
                        {summary.staged > 0 ? `${plural(summary.staged, "decision")} staged` : "Env file ready"}
                        {summary.staged > 0 && fileName !== "" ? ` · ${fileName} attached` : ""}
                      </b>
                      {needsEnvFileHint && (
                        <small className="env-save-hint">
                          Attach a local .env file above if these keys aren&rsquo;t already in FACTORY_SANDBOX_ENV.
                        </small>
                      )}
                    </>
                  ) : (
                    <span>Pick a choice on any setting above, or attach a .env file to update secrets.</span>
                  )}
                </div>
                {hasPendingWork && (
                  <button className="btn quiet" type="button" onClick={resetStaged} disabled={saving}>
                    Reset
                  </button>
                )}
                <button
                  className="btn go"
                  type="button"
                  disabled={saving || (!hasPendingWork && !app.demo)}
                  onClick={() => void save()}
                >
                  {saving ? (
                    <>
                      <Spin /> Saving&hellip;
                    </>
                  ) : summary.staged > 0 ? (
                    `Save ${plural(summary.staged, "decision")}`
                  ) : (
                    "Save these decisions"
                  )}
                </button>
              </div>
            </div>
          </div>

          <aside className="rail" aria-label="Environment readiness and guide">
            {rows.length > 0 && (
              <section>
                <h2 className="part">Readiness</h2>
                <div className="meter">
                  <Bar
                    fraction={readinessFraction}
                    label={`${summary.decided} of ${rows.length} settings decided`}
                  />
                  <p>
                    <b>
                      {summary.decided} of {rows.length}
                    </b>{" "}
                    decided.{" "}
                    {summary.waiting === 0
                      ? summary.staged > 0
                        ? "Save to unblock queued work."
                        : "Nothing is blocking the factory."
                      : `${summary.waiting} still waiting.`}
                  </p>
                </div>
                <dl className="kv env-stats">
                  <dt>Waiting</dt>
                  <dd>{summary.waiting}</dd>
                  <dt>In secret</dt>
                  <dd>{summary.use}</dd>
                  <dt>Faked</dt>
                  <dd>{summary.fake}</dd>
                  <dt>Ignored</dt>
                  <dd>{summary.ignore}</dd>
                </dl>
              </section>
            )}

            <section>
              <h2 className="part">What each choice means</h2>
              <dl className="env-guide">
                <div>
                  <dt>Use it</dt>
                  <dd>Seals the value from your local env file into the GitHub secret <code>FACTORY_SANDBOX_ENV</code>.</dd>
                </div>
                <div>
                  <dt>Fake it</dt>
                  <dd>Keeps a real production credential out of the sandbox. Setup creates a local stand-in instead.</dd>
                </div>
                <div>
                  <dt>Ignore this key</dt>
                  <dd>Remembers that this name isn&rsquo;t an app setting so future scans skip it. Reversible here.</dd>
                </div>
              </dl>
            </section>

            <section>
              <h2 className="part">How values stay private</h2>
              <p className="muted small">
                Your env file is sealed in this browser tab with GitHub&rsquo;s public key before anything is sent to{" "}
                <code>api.github.com</code>. Plain values are never written to the factory&rsquo;s records.
              </p>
            </section>
          </aside>
        </div>
      )}
    </main>
  );
}

/**
 * One scanned configuration name, rendered as a card with its source location,
 * current decision badge, and interactive choice buttons.
 *
 * row: the name, file location, browser-bundle flag, and stored decision.
 * chosen: the unsaved choice picked on screen for this name, if any.
 * onPick: records or toggles that choice without touching secret values.
 */
function SettingRow({
  row,
  chosen,
  applying,
  onPick,
}: {
  readonly row: WaitingSetting;
  readonly chosen: EnvChoice | undefined;
  /** This card's choice was already saved and is waiting for the factory to apply it, not freshly picked. */
  readonly applying: boolean;
  readonly onPick: (name: string, value: EnvChoice) => void;
}) {
  const badgeTone =
    row.decision === "replace"
      ? "stop"
      : row.decision === "missing"
        ? "you"
        : row.decision === "use"
          ? "done"
          : "";

  const cardClass = `env-card env-${row.decision}${chosen !== undefined ? " is-staged" : ""}`;

  return (
    <article className={cardClass}>
      <div className="env-card-top">
        <div className="env-meta">
          <h2 className="env-name">
            <code>{row.name}</code>
          </h2>
          <div className="env-sub">
            <span className="env-loc">{row.where}</span>
            {row.client && <span className="badge">Browser bundle · build-time</span>}
          </div>
        </div>
        <div className="env-badges">
          <span className={`badge${badgeTone === "" ? "" : ` ${badgeTone}`}`}>
            {row.decision === "use" && <Check />}
            {DECISION_LABEL[row.decision]}
          </span>
          {chosen !== undefined && (
            <span className="badge env-staged">
              {applying && <Spin />}
              {applying ? `Saved, applying ${CHOICE_LABEL[chosen].toLowerCase()}` : <>&rarr; {CHOICE_LABEL[chosen]}</>}
            </span>
          )}
        </div>
      </div>

      {row.decision === "replace" && chosen === undefined && (
        <p className="env-note warn">
          The previous value was rejected by its service. Upload a fresh value in your env file, or choose Fake it.
        </p>
      )}
      {row.client && (
        <p className="env-note muted">
          The browser bundle reads this name, so it has to be present at build time.
        </p>
      )}

      <div className="env-choices" role="group" aria-label={`Decision for ${row.name}`}>
        <button
          className="env-choice env-choice-use"
          type="button"
          aria-pressed={chosen === "use"}
          onClick={() => onPick(row.name, "use")}
        >
          {chosen === "use" && <ChoiceCheck />}
          Use it
        </button>
        <button
          className="env-choice env-choice-fake"
          type="button"
          aria-pressed={chosen === "fake"}
          onClick={() => onPick(row.name, "fake")}
        >
          {chosen === "fake" && <ChoiceCheck />}
          Fake it
        </button>
        <button
          className="env-choice env-choice-ignore"
          type="button"
          aria-pressed={chosen === "ignore"}
          onClick={() => onPick(row.name, "ignore")}
        >
          {chosen === "ignore" && <ChoiceCheck />}
          Ignore this key
        </button>
        {row.decision === "ignore" && (
          <button
            className="env-choice env-choice-undo"
            type="button"
            aria-pressed={chosen === "undo"}
            onClick={() => onPick(row.name, "undo")}
          >
            {chosen === "undo" && <ChoiceCheck />}
            Undo ignore
          </button>
        )}
      </div>
    </article>
  );
}

/** Small checkmark shown inside an active environment choice button. */
function ChoiceCheck() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path
        d="M3 7.3l2.6 2.6 5.4-5.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Padlock icon marking the browser-sealed local `.env` upload card. */
function LockIcon() {
  return (
    <svg className="env-icon" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="3.2" y="8" width="11.6" height="8" rx="2.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M5.8 8V5.8a3.2 3.2 0 0 1 6.4 0V8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Upload arrow icon displayed inside the `.env` file dropzone. */
function UploadIcon() {
  return (
    <svg className="env-drop-icon" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
