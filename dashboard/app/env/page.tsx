"use client";

import Link from "next/link";
import { useRef, useState, type DragEvent } from "react";
import { explain, useApp } from "@/components/app";
import { Check, Spin } from "@/components/ui";
import { useTitle } from "@/components/title";
import { countEnvKeys } from "@/lib/env-view";
import { sealEnv } from "@/lib/secret";
import { plural } from "@/lib/view";

/**
 * Feedback shown beside the save bar after attempting to save the env file.
 *
 * tone: visual emphasis for the status banner (`info`, `done`, or `stop`).
 * text: human-readable status message describing what happened.
 */
interface SaveNotice {
  readonly tone: "info" | "done" | "stop";
  readonly text: string;
}

/**
 * The environment file screen: where a person gives the factory's sandbox the values its app needs.
 *
 * The file stays inside the browser tab until it is sealed with GitHub's public key into the
 * repository secret `FACTORY_SANDBOX_ENV`. Nothing here lists names or records decisions,
 * because the factory writes no such record: the secret is the whole story.
 */
export default function EnvScreen() {
  const app = useApp();
  useTitle("Environment file");
  const [fileText, setFileText] = useState("");
  const [fileName, setFileName] = useState("");
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileKeyCount = countEnvKeys(fileText);

  /** Read a chosen or dropped `.env` file into browser memory without rendering its contents. */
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

  const onDragOver = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    if (!dragging) setDragging(true);
  };
  const onDragLeave = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    setDragging(false);
  };
  const onDrop = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    setDragging(false);
    loadEnvFile(event.dataTransfer.files?.[0]);
  };

  /** Seal the attached file with GitHub's public key and store it as `FACTORY_SANDBOX_ENV`. */
  const save = async (): Promise<void> => {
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
      const key = await app.client.actionsPublicKey();
      await app.client.putActionsSecret("FACTORY_SANDBOX_ENV", sealEnv(fileText, key.key), key.key_id);
      clearEnvFile();
      app.toast("Environment file saved.");
      setNotice({ tone: "done", text: "Saved. The sandbox uses these values from its next run." });
    } catch (err) {
      setNotice({ tone: "stop", text: explain(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="wrap">
      <Link className="back" href="/">
        &larr; Back to chat
      </Link>

      <header className="page-head env-head">
        <h1>Environment file</h1>
        <p className="rest">
          Give the factory&rsquo;s sandbox the values your app needs to run, such as test keys. Attach your local env file here. It is sealed in this browser tab before it is sent.
        </p>
      </header>

      <div className="cols">
        <div className="main-col">
          <section className="env-upload" aria-labelledby="env-file-heading">
            <div className="env-upload-head">
              <div className="env-upload-title">
                <LockIcon />
                <h2 id="env-file-heading">Local environment file</h2>
              </div>
              <span className="badge done">Sealed in browser</span>
            </div>
            <p className="muted small">
              The file is encrypted in this tab with GitHub&rsquo;s repository public key into <code>FACTORY_SANDBOX_ENV</code>{" "}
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
                        ? `${plural(fileKeyCount, "variable")} detected. Ready to seal into FACTORY_SANDBOX_ENV.`
                        : "Ready to seal into FACTORY_SANDBOX_ENV on save."}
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
                {fileText !== "" ? <b>Env file ready</b> : <span>Attach a .env file to update the sandbox&rsquo;s values.</span>}
              </div>
              <button className="btn go" type="button" disabled={saving || (fileText === "" && !app.demo)} onClick={() => void save()}>
                {saving ? (
                  <>
                    <Spin /> Saving&hellip;
                  </>
                ) : (
                  "Save the file"
                )}
              </button>
            </div>
          </div>
        </div>

        <aside className="rail" aria-label="How the file stays private">
          <section>
            <h2 className="part">How values stay private</h2>
            <p className="muted small">
              Your env file is sealed in this browser tab with GitHub&rsquo;s public key before anything is sent to{" "}
              <code>api.github.com</code>. Plain values are never written to the factory&rsquo;s records.
            </p>
          </section>
        </aside>
      </div>
    </main>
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
