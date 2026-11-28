/** Decoy planted into the harness working tree under artifacts/, which is gitignored. The scan must not demand FROM_IGNORED. */
const leak = process.env.FROM_IGNORED;
void leak;
