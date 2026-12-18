# Features

The behaviour, in Gherkin, and the adapter proofs. Each step returns its Effect to the runner in `support/`, which runs it in the scenario's Scope.

- `primes/primes.feature`: the capabilities over the crate.
- `primes/check-api.mbt.test.ts`: model-based tests (`check-api.model.ts`) of `primes.check`, its lifecycle snapshot, and `primes.history.*` over the compiled crate via `support/effect-sut.ts`.
- `primes/targets.feature`: a capability reaches only the targets its audience names.
- `adapters/`: the built CLI records a check in its history file, and the Worker's MCP endpoint answers `tools/call`.

`moon run features:test` runs them all.
