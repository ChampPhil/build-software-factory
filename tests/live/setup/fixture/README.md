# Status board

A one-page status board used as the factory's live setup harness.

Build copies `src/server.mjs` to `dist/server.mjs`. Start runs only that
built file, on port 3000. There is no database and no docker image.

The page shows `NEXT_PUBLIC_SOME_KEY`. That name is read in `src/client.mjs`.
A recipe that does not set it is not ready to boot. The value in
`.env.example` is a placeholder, not a production secret.

`artifacts/` and `*.png` are gitignored. A decoy `process.env.FROM_IGNORED`
lives only in those ignored files. The settings scan must not ask for it.
