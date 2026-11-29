# Working on Ledgerly

- Money is always integer cents. Never store or compute dollars as floats.
- Never use `any`. Narrow `unknown` instead.
- Every query is scoped by `org_id`. A query without it is a data leak.
- Do not call Stripe or Resend from a page component; go through `lib/`.
- Server actions re-check the session; never trust a hidden form field for the org.
- Do not commit `.env`. New settings go in `.env.example` with a placeholder.
