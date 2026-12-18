import { HISTORY_LIMIT } from "@heb-stack/acidcat/primes";
import { Schema } from "effect";
import { setup } from "xstate";
import { standardSchemaValidator } from "xstate/validation";

const PageModelContextSchema = Schema.Struct({
  history: Schema.Array(Schema.String),
  line: Schema.String,
  retryable: Schema.Boolean,
});
export type PageModelContext = typeof PageModelContextSchema.Type;

export const PAGE_IDLE_LINE = "Type a whole number to check it.";
export const PAGE_OUT_OF_RANGE_LINE = `Enter a whole number from 2 to ${String(Number.MAX_SAFE_INTEGER)}.`;

function prependHistory(
  history: readonly string[],
  entry: string
): readonly string[] {
  return [entry, ...history].slice(0, HISTORY_LIMIT);
}

const commonCheckHandlers = {
  CHECK_COMPOSITE: {
    context: ({ context }: { readonly context: PageModelContext }) => ({
      history: prependHistory(context.history, "91 is composite"),
      line: "91 = 7 × 13",
      retryable: false,
    }),
    target: "result",
  },
  CHECK_OUT_OF_RANGE: {
    context: () => ({
      line: PAGE_OUT_OF_RANGE_LINE,
      retryable: false,
    }),
    target: "failed",
  },
  CHECK_PRIME: {
    context: ({ context }: { readonly context: PageModelContext }) => ({
      history: prependHistory(context.history, "97 is prime"),
      line: "97 is prime",
      retryable: false,
    }),
    target: "result",
  },
  CHECK_UNANSWERED: {
    context: () => ({
      line: "The check did not answer.",
      retryable: true,
    }),
    target: "failed",
  },
  HOLD_CHECK: {
    context: () => ({
      line: "Checking 97…",
      retryable: false,
    }),
    target: "checking",
  },
} as const;

function clearHistory({ context }: { readonly context: PageModelContext }) {
  return context.history.length > 0 ? { context: { history: [] } } : undefined;
}

/**
 * Targeted browser model for the Prime Checker page (`apps/web`). Models the user-visible lifecycle over capnweb `/rpc`
 * and browser `localStorage` history: prime/composite answers, out-of-range refusal, unanswered RPC failure with Retry
 * recovery, superseding a held in-flight check, reload persistence, and clearing history.
 */
export const checkPageModel = setup({
  schemas: {
    context: Schema.toStandardSchemaV1(PageModelContextSchema),
    events: {
      CHECK_COMPOSITE: Schema.toStandardSchemaV1(Schema.Struct({})),
      CHECK_OUT_OF_RANGE: Schema.toStandardSchemaV1(Schema.Struct({})),
      CHECK_PRIME: Schema.toStandardSchemaV1(Schema.Struct({})),
      CHECK_UNANSWERED: Schema.toStandardSchemaV1(Schema.Struct({})),
      CLEAR_HISTORY: Schema.toStandardSchemaV1(Schema.Struct({})),
      HOLD_CHECK: Schema.toStandardSchemaV1(Schema.Struct({})),
      RELOAD: Schema.toStandardSchemaV1(Schema.Struct({})),
      RETRY: Schema.toStandardSchemaV1(Schema.Struct({})),
    },
  },
  validator: standardSchemaValidator(),
}).createMachine({
  context: {
    history: [],
    line: PAGE_IDLE_LINE,
    retryable: false,
  },
  id: "checkPage",
  initial: "idle",
  states: {
    checking: {
      on: {
        CHECK_COMPOSITE: commonCheckHandlers.CHECK_COMPOSITE,
        CHECK_OUT_OF_RANGE: commonCheckHandlers.CHECK_OUT_OF_RANGE,
      },
    },
    failed: {
      on: {
        CHECK_PRIME: commonCheckHandlers.CHECK_PRIME,
        CLEAR_HISTORY: clearHistory,
        RETRY: ({ context }) =>
          context.retryable
            ? {
                context: {
                  history: prependHistory(context.history, "13 is prime"),
                  line: "13 is prime",
                  retryable: false,
                },
                target: "result",
              }
            : undefined,
      },
    },
    idle: {
      on: {
        ...commonCheckHandlers,
        CLEAR_HISTORY: clearHistory,
      },
    },
    result: {
      on: {
        ...commonCheckHandlers,
        CLEAR_HISTORY: clearHistory,
        RELOAD: {
          context: () => ({
            line: PAGE_IDLE_LINE,
            retryable: false,
          }),
          target: "idle",
        },
      },
    },
  },
});
