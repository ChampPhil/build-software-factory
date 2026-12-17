/**
 * Starting the sandbox happens in steps. When one fails, the step is the first thing anyone
 * needs to know, so every failure carries it. The names are what a person would say out loud.
 */
export type BootStage = "setup" | "service_download" | "service_ready" | "app_start" | "app_ready" | "seed";

export const BOOT_STAGES: readonly BootStage[] = ["setup", "service_download", "service_ready", "app_start", "app_ready", "seed"];

const STAGE_PHRASE: Readonly<Record<BootStage, string>> = {
  setup: "while getting the sandbox ready (the setup commands)",
  service_download: "while downloading a helper service for the sandbox",
  service_ready: "while waiting for a helper service to answer",
  app_start: "while starting the app on the sandbox",
  app_ready: "while waiting for the app to answer",
  seed: "while filling the sandbox with starting data",
};

export function describeStage(stage: BootStage): string {
  return STAGE_PHRASE[stage];
}

/** One failed step of starting the sandbox, with what the machine really said (secrets already removed). */
export class BootError extends Error {
  readonly stage: BootStage;
  readonly detail: string;
  /** The service, app or command that failed, when one did. */
  readonly subject: string | undefined;

  constructor(stage: BootStage, detail: string, subject?: string) {
    const clean = detail.trim().slice(-2000);
    // The message is one plain sentence. What the machine really said stays in `detail`, for a details fold.
    super(`The sandbox failed ${STAGE_PHRASE[stage]}.`);
    this.name = "BootError";
    this.stage = stage;
    this.detail = clean;
    this.subject = subject;
  }
}

export function isBootError(err: unknown): err is BootError {
  return err instanceof BootError;
}
