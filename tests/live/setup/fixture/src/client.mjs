/**
 * client.mjs — the browser-side read of the public key.
 *
 * Purpose:
 *     The settings scan and the static recipe check look for names the
 *     client bundle reads. This file is that read. The name uses the
 *     NEXT_PUBLIC_ prefix because that is the prefix the factory treats
 *     as a build-time setting. A recipe that omits it is not ready.
 *
 * Key terms:
 *     - NEXT_PUBLIC_SOME_KEY: a non-production placeholder, see .env.example.
 *
 * Exports:
 *     - publicKey: the value, or undefined when the recipe did not set it.
 */

export const publicKey = process.env.NEXT_PUBLIC_SOME_KEY;
