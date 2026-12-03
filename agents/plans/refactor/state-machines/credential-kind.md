---
state: proposed
observed-commit: e40aa03
touches:
  - plugin/src/spending.ts
  - plugin/hooks/edges.ts
  - plugin/test/spending.test.ts
---

# SM10 The session's credential as one kind

## Observed state

`Credential` in `plugin/src/spending.ts` is three booleans (`remote`, `apiKey`, `elsewhere`), giving eight combinations for four real kinds.
`payerOf` resolves them by test order (`elsewhere`, then `remote`, then `apiKey`, else the plan), while `plugin/hooks/edges.ts` constructs the triple from the environment.

## Desired state

- `Credential` is a four-member union: `type Credential = "elsewhere" | "remote" | "key" | "plan"`.
- `plugin/hooks/edges.ts` classifies the environment once in `payerOf`'s existing precedence order, and `payerOf` switches exhaustively on `Credential`.
- `plugin/test/spending.test.ts` covers all four kinds and produces identical payers.

## Transition

1. Replace the boolean-triple `Credential` type with the four-member string union in `plugin/src/spending.ts`.
2. Update `plugin/hooks/edges.ts` to compute the union value once and update `payerOf` to switch on it.
3. Rewrite the payer cases in `plugin/test/spending.test.ts` over the four kinds and verify `tests` and `typecheck` pass.
