# Upgrade or Repair an Existing Software Factory

Use this playbook when `.factory/definition/factory.yaml` already exists and the user wants to upgrade to the latest release or fix a broken setup.

---

## 1. Upgrade to the Latest Factory Release

Run from the repository root:

```bash
npx --yes build-software-factory upgrade
```

This updates `.factory/bin/`, `.factory/prompts/`, and `.github/workflows/factory-*.yml` while preserving your repository's `.factory/sandbox/`, `.factory/guardrails/guardrails.yaml`, and custom settings in `.factory/definition/factory.yaml`.

The factory's own automatic upgrade (the `factory/update` pull request) checks itself: it refuses a release whose runner does not match the digest that release's `VERSION` records, and the policy check passes that pull request only when every file in it is exactly what the release ships.

To check an upgrade pull request by hand against the trusted release manifest:

```bash
npx --yes build-software-factory verify-upgrade --release <path-to-release> --into . --base <base-sha>
```

---

## 2. Diagnose & Repair Common Issues

Run the full diagnostic check first:

```bash
./.factory/bin/bsf doctor --verify-remote
```

Common fixes:
- **Expired or missing harness credentials (`FACTORY_HARNESS_AUTH`):**
  ```bash
  ./.factory/bin/bsf connect --refresh
  ```
- **Missing GitHub App credentials (`FACTORY_APP_ID` / `FACTORY_APP_PRIVATE_KEY`):**
  ```bash
  npx --yes build-software-factory setup-app --repo <owner>/<name>
  ```
- **Missing hidden data/media refs (Dashboard shows empty/missing state):**
  ```bash
  npx --yes build-software-factory init-data-refs --repo <owner>/<name>
  ```
- **Stale `GUARDRAILS.md`:**
  ```bash
  ./.factory/bin/bsf guardrails sync
  ```
- **Broken or stale test-only sandbox secrets:**
  ```bash
  npx --yes build-software-factory env-screen --list-only
  npx --yes build-software-factory env-screen --upload --repo <owner>/<name>
  ```
- **Broken local learning hook:**
  ```bash
  ./.factory/bin/bsf local-hook --uninstall
  ./.factory/bin/bsf local-hook --install
  ```

Always re-run `./.factory/bin/bsf doctor --verify-remote` and `./.factory/bin/bsf check-local` after repairing to confirm everything is green.
