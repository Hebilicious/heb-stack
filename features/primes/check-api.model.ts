import { HISTORY_LIMIT } from "@heb-stack/acidcat/primes";
import type { CheckOutput } from "@heb-stack/acidcat/primes";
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

export const API_SMALLEST_CHECKABLE = 2;
export const API_LARGEST_CHECKABLE = Number.MAX_SAFE_INTEGER;

export const KNOWN_CHECK_OUTPUTS = new Map<number, CheckOutput>([
  [91, { n: 91, prime: false, smallestFactor: 7 }],
  [97, { n: 97, prime: true, smallestFactor: 97 }],
]);

export function isCheckableInteger(n: number): boolean {
  return n >= API_SMALLEST_CHECKABLE && n <= API_LARGEST_CHECKABLE;
}

function checkTransition(context: CheckApiContext, n: number) {
  if (!isCheckableInteger(n)) {
    return {
      context: {
        failureKind: "OutOfRange" as const,
        n,
        prime: null,
      },
      target: ".failed" as const,
    };
  }
  const expected = KNOWN_CHECK_OUTPUTS.get(n);
  if (expected === undefined) {
    throw new Error(`Unregistered in-range check fixture: ${String(n)}`);
  }
  return {
    context: {
      failureKind: null,
      history: [{ n, prime: expected.prime }, ...context.history].slice(
        0,
        HISTORY_LIMIT
      ),
      n,
      prime: expected.prime,
    },
    target: ".result" as const,
  };
}

/**
 * Pure specification model for an AcidCat `primes` session over the real Rust/Wasm crate:
 *
 * - Valid checks transition to `result` and prepend to the history (newest first, capped at `HISTORY_LIMIT`).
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
  on: {
    CHECK: ({ context, event }) => checkTransition(context, event.n),
    CLEAR_HISTORY: {
      context: () => ({ history: [] }),
    },
  },
  states: {
    failed: {},
    idle: {},
    result: {},
  },
});
