import { Schema } from "effect";
import { setup } from "xstate";
import { standardSchemaValidator } from "xstate/validation";

import {
  CheckOutputSchema,
  LARGEST_CHECKABLE,
  SMALLEST_CHECKABLE,
} from "./contracts.ts";

export const CheckFailureKindSchema = Schema.Literals([
  "OutOfRange",
  "CheckUnanswered",
]);
export type CheckFailureKind = typeof CheckFailureKindSchema.Type;

export const CheckStatusSchema = Schema.Literals([
  "idle",
  "checking",
  "result",
  "failed",
]);
export type CheckStatus = typeof CheckStatusSchema.Type;

const CheckModelContextSchema = Schema.Struct({
  answer: Schema.NullOr(CheckOutputSchema),
  failureKind: Schema.NullOr(CheckFailureKindSchema),
  n: Schema.NullOr(Schema.Int),
  superseded: Schema.Int,
  ticket: Schema.Int,
});
export type CheckModelContext = typeof CheckModelContextSchema.Type;

export function isInRange(n: number): boolean {
  return n >= SMALLEST_CHECKABLE && n <= LARGEST_CHECKABLE;
}

function checkTransition(
  context: CheckModelContext,
  n: number,
  options: {
    readonly reenterChecking: boolean;
    readonly reenterFailed: boolean;
    readonly supersede: boolean;
  }
) {
  const superseded = options.supersede
    ? context.superseded + 1
    : context.superseded;
  const ticket = context.ticket + 1;
  if (!isInRange(n)) {
    return {
      context: {
        answer: null,
        failureKind: "OutOfRange" as const,
        n,
        superseded,
        ticket,
      },
      reenter: options.reenterFailed,
      target: "failed" as const,
    };
  }
  return {
    context: {
      answer: null,
      failureKind: null,
      n,
      superseded,
      ticket,
    },
    reenter: options.reenterChecking,
    target: "checking" as const,
  };
}

/**
 * Pure specification model of the `primes.check` lifecycle for `@xstate/test`:
 *
 * - `CHECK(n)` is accepted from every state. In-range integers enter `checking` with a fresh `ticket`; out-of-range
 *   integers settle immediately in `failed` (`OutOfRange`). A `CHECK` arriving while `checking` supersedes the
 *   in-flight check.
 * - `RESOLVE(smallestFactor)` and `FAIL_SERVICE` settle an in-flight check into `result` or `failed`
 *   (`CheckUnanswered`).
 * - `RETRY` is accepted only in `failed` (unhandled in `idle`, `checking` and `result`): retrying `CheckUnanswered`
 *   re-enters `checking` with a fresh `ticket`; retrying `OutOfRange` remains in `failed` (`OutOfRange`) with a fresh
 *   `ticket`.
 */
export const checkLifecycleModel = setup({
  schemas: {
    context: Schema.toStandardSchemaV1(CheckModelContextSchema),
    events: {
      CHECK: Schema.toStandardSchemaV1(Schema.Struct({ n: Schema.Int })),
      FAIL_SERVICE: Schema.toStandardSchemaV1(Schema.Struct({})),
      RESOLVE: Schema.toStandardSchemaV1(
        Schema.Struct({ smallestFactor: Schema.Int })
      ),
      RETRY: Schema.toStandardSchemaV1(Schema.Struct({})),
    },
  },
  validator: standardSchemaValidator(),
}).createMachine({
  context: {
    answer: null,
    failureKind: null,
    n: null,
    superseded: 0,
    ticket: 0,
  },
  id: "checkModel",
  initial: "idle",
  states: {
    checking: {
      on: {
        CHECK: ({ context, event }) =>
          checkTransition(context, event.n, {
            reenterChecking: true,
            reenterFailed: false,
            supersede: true,
          }),
        FAIL_SERVICE: {
          context: () => ({
            answer: null,
            failureKind: "CheckUnanswered",
          }),
          target: "failed",
        },
        RESOLVE: {
          context: ({ context, event }) => {
            if (context.n === null) {
              throw new Error("RESOLVE reached without an active number");
            }
            return {
              answer: {
                n: context.n,
                prime: event.smallestFactor === context.n,
                smallestFactor: event.smallestFactor,
              },
              failureKind: null,
            };
          },
          target: "result",
        },
      },
    },
    failed: {
      on: {
        CHECK: ({ context, event }) =>
          checkTransition(context, event.n, {
            reenterChecking: false,
            reenterFailed: true,
            supersede: false,
          }),
        RETRY: ({ context }) =>
          context.failureKind === "OutOfRange"
            ? {
                context: {
                  answer: null,
                  failureKind: "OutOfRange",
                  ticket: context.ticket + 1,
                },
                reenter: true,
                target: "failed",
              }
            : {
                context: {
                  answer: null,
                  failureKind: null,
                  ticket: context.ticket + 1,
                },
                target: "checking",
              },
      },
    },
    idle: {
      on: {
        CHECK: ({ context, event }) =>
          checkTransition(context, event.n, {
            reenterChecking: false,
            reenterFailed: false,
            supersede: false,
          }),
      },
    },
    result: {
      on: {
        CHECK: ({ context, event }) =>
          checkTransition(context, event.n, {
            reenterChecking: false,
            reenterFailed: false,
            supersede: false,
          }),
      },
    },
  },
});
