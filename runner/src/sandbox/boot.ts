/**
 * Starting the test machine happens in steps. When one fails, the step is the first thing anyone
 * needs to know, so every failure carries it. The names are what a person would say out loud.
 */
export type BootStage = "setup" | "service_download" | "service_ready" | "app_start" | "app_ready" | "seed";

export const BOOT_STAGES: readonly BootStage[] = ["setup", "service_download", "service_ready", "app_start", "app_ready", "seed"];

const STAGE_PHRASE: Readonly<Record<BootStage, string>> = {
  setup: "while getting the test machine ready (the setup commands)",
  service_download: "while downloading a helper service for the test machine",
  service_ready: "while waiting for a helper service to answer",
  app_start: "while starting the app on the test machine",
  app_ready: "while waiting for the app to answer",
  seed: "while filling the test machine with starting data",
};

export function describeStage(stage: BootStage): string {
  return STAGE_PHRASE[stage];
}

/** One failed step of starting the test machine, with what the machine really said (secrets already removed). */
export class BootError extends Error {
  readonly stage: BootStage;
  readonly detail: string;
  /** The service, app or command that failed, when one did. */
  readonly subject: string | undefined;

  constructor(stage: BootStage, detail: string, subject?: string) {
    const clean = detail.trim().slice(-2000);
    super(`The test machine failed ${STAGE_PHRASE[stage]}${subject ? ` (${subject})` : ""}: ${clean.slice(-400)}`);
    this.name = "BootError";
    this.stage = stage;
    this.detail = clean;
    this.subject = subject;
  }
}

export function isBootError(err: unknown): err is BootError {
  return err instanceof BootError;
}
