import { HISTORY_LIMIT } from "@heb-stack/acidcat/primes";
import { Schema } from "effect";
import { setup } from "xstate";
import { standardSchemaValidator } from "xstate/validation";

const HistorySummarySchema = Schema.Struct({
  n: Schema.Int,
  prime: Schema.Boolean,
});
export type HistorySummary = typeof HistorySummarySchema.Type;

const CheckApiContextSchema = Schema.Struct({
  failureKind: Schema.NullOr(Schema.Literal("OutOfRange")),
  history: Schema.Array(HistorySummarySchema),
  n: Schema.NullOr(Schema.Int),
  prime: Schema.NullOr(Schema.Boolean),
});
export type CheckApiContext = typeof CheckApiContextSchema.Type;

const KNOWN_PRIMES = new Map<number, boolean>([
  [91, false],
  [97, true],
]);

function checkTransition(context: CheckApiContext, n: number) {
  const prime = KNOWN_PRIMES.get(n);
  if (prime === undefined) {
    return {
      context: {
        failureKind: "OutOfRange" as const,
        n,
        prime: null,
      },
      target: "failed" as const,
    };
  }
  return {
    context: {
      failureKind: null,
      history: [{ n, prime }, ...context.history].slice(0, HISTORY_LIMIT),
      n,
      prime,
    },
    target: "result" as const,
  };
}

/**
 * Pure specification model for an AcidCat `primes` session over the real Rust/Wasm crate:
 *
 * - Valid checks transition to `result` and prepend to the history (newest first).
 * - Out-of-range checks transition to `failed` (`OutOfRange`) without modifying the history.
 * - `CLEAR_HISTORY` empties the history from any state without changing the current check lifecycle state.
 */
export const checkApiModel = setup({
  schemas: {
    context: Schema.toStandardSchemaV1(CheckApiContextSchema),
    events: {
      CHECK: Schema.toStandardSchemaV1(Schema.Struct({ n: Schema.Int })),
      CLEAR_HISTORY: Schema.toStandardSchemaV1(Schema.Struct({})),
    },
  },
  validator: standardSchemaValidator(),
}).createMachine({
  context: {
    failureKind: null,
    history: [],
    n: null,
    prime: null,
  },
  id: "checkApiModel",
  initial: "idle",
  states: {
    failed: {
      on: {
        CHECK: ({ context, event }) => checkTransition(context, event.n),
        CLEAR_HISTORY: {
          context: () => ({ history: [] }),
        },
      },
    },
    idle: {
      on: {
        CHECK: ({ context, event }) => checkTransition(context, event.n),
        CLEAR_HISTORY: {
          context: () => ({ history: [] }),
        },
      },
    },
    result: {
      on: {
        CHECK: ({ context, event }) => checkTransition(context, event.n),
        CLEAR_HISTORY: {
          context: () => ({ history: [] }),
        },
      },
    },
  },
});
