/**
 * build.mjs — write the file `npm start` runs.
 *
 * Purpose:
 *     Start refuses to run until this has copied the server into `dist/`.
 *     A recipe that skips the build and then runs `node dist/server.mjs`
 *     has nothing to start. That is the point of this harness app.
 *
 * Key terms:
 *     - dist: the build output. Gitignored. Not in the checkout until build.
 *
 * Exports:
 *     None. Running this file is the build.
 */

import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("dist", { recursive: true });
copyFileSync("src/server.mjs", "dist/server.mjs");
