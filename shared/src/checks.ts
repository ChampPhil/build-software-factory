/**
 * The names of the checks a pull request carries, in one place.
 *
 * The dashboard waits for these names and the runner and the check workflow
 * create them, so the two sides can never drift apart. A test reads the check
 * workflow and fails if its policy job is named anything else.
 */

/** The workflow job that checks a change against the protected-path policy. GitHub names a job's check after the job. */
export const POLICY_CHECK = "policy";

/** The check the runner posts when a change has been built and verified. A merge needs it green. */
export const CLEAR_CHECK = "Factory-Clear";

/** The label the dashboard puts on a pull request that only changes owner-editable settings. */
export const SETTINGS_LABEL = "factory:settings";
