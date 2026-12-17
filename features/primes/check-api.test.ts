import assert from "node:assert/strict";

import { openAcidCat } from "@heb-stack/acidcat";
import {
  HISTORY_LIMIT,
  OutOfRangeSchema,
  checkHistoryLayer,
  primeMathWasmLayer,
} from "@heb-stack/acidcat/primes";
import { assertTestCoverage } from "@xstate/test/paths";
import { Deferred, Effect, Layer } from "effect";
import type { EventFrom, SnapshotFrom } from "xstate";

import { createEffectSut, testModelPaths } from "../support/effect-sut.ts";
import { compiledCrate, scopedSession } from "../support/sessions.ts";
import { testEffect } from "../support/vitest-adapter.ts";
import {
  API_LARGEST_CHECKABLE,
  API_SMALLEST_CHECKABLE,
  KNOWN_CHECK_OUTPUTS,
  checkApiModel,
  isCheckableInteger,
} from "./check-api.machine.ts";
import type { HistorySummary } from "./check-api.machine.ts";

function memoryHistoryLayer() {
  let stored: string | null = null;
  return checkHistoryLayer({
    read: Effect.sync(() => stored),
    remove: Effect.sync(() => {
      stored = null;
    }),
    write: (text) =>
      Effect.sync(() => {
        stored = text;
      }),
  });
}

function modelStatus(
  snapshot: SnapshotFrom<typeof checkApiModel>
): "idle" | "result" | "failed" {
  if (snapshot.matches("result")) {
    return "result";
  }
  if (snapshot.matches("failed")) {
    return "failed";
  }
  return "idle";
}

function createAcidCatSut(module: WebAssembly.Module) {
  return createEffectSut(checkApiModel, {
    create: () =>
      Effect.gen(function* () {
        const services = Layer.merge(
          primeMathWasmLayer(module),
          memoryHistoryLayer()
        );
        const root = yield* scopedSession(
          async () => await openAcidCat(services, { target: "cli" })
        );
        const { check, history } = root.catalog.primes;
        if (check.snapshot === undefined) {
          throw new Error("primes.check publishes no lifecycle snapshot");
        }
        const snapshotSource = check.snapshot;

        // Track settled lifecycle emissions across the session so repeated checks of the same number still wait for
        // their own snapshot propagation, while `read()` always observes the live `snapshotSource.getSnapshot()`.
        let settledCount = 0;
        let waitingFor = 0;
        let waiter: Deferred.Deferred<boolean> | null = null;

        yield* Effect.acquireRelease(
          Effect.sync(() =>
            snapshotSource.subscribe((snapshot) => {
              if (
                snapshot.status === "result" ||
                snapshot.status === "failed"
              ) {
                settledCount += 1;
                if (waiter !== null && settledCount >= waitingFor) {
                  const pending = waiter;
                  waiter = null;
                  Deferred.doneUnsafe(pending, Effect.succeed(true));
                }
              }
            })
          ),
          (subscription) =>
            Effect.sync(() => {
              subscription.unsubscribe();
            })
        );

        const awaitSettledCount = Effect.fn("awaitSettledCount")(function* (
          target: number
        ) {
          if (settledCount >= target) {
            return;
          }
          const gate = yield* Deferred.make<boolean>();
          waitingFor = target;
          waiter = gate;
          if (settledCount >= target) {
            waiter = null;
            return;
          }
          yield* Deferred.await(gate);
        });

        return {
          read: () =>
            Effect.gen(function* () {
              const current = snapshotSource.getSnapshot();
              const listed = yield* Effect.promise(
                async () => await history.list.execute({})
              );
              assert.ok(listed.ok, "Expected primes.history.list to succeed");
              const entries: readonly HistorySummary[] =
                listed.value.entries.map(({ n, prime }) => ({
                  n,
                  prime,
                }));
              const failureKind =
                current.failure?._tag === "OutOfRange"
                  ? ("OutOfRange" as const)
                  : null;
              return {
                failureKind,
                history: entries,
                n: current.n,
                prime: current.answer?.prime ?? null,
                status: current.status,
              };
            }),
          send: (event) =>
            Effect.gen(function* () {
              switch (event.type) {
                case "CHECK": {
                  const targetSettled = settledCount + 1;
                  const outcome = yield* Effect.promise(
                    async () => await check.execute({ n: event.n })
                  );
                  if (isCheckableInteger(event.n)) {
                    const expected = KNOWN_CHECK_OUTPUTS.get(event.n);
                    assert.ok(
                      outcome.ok,
                      `Expected primes.check(${event.n}) to succeed`
                    );
                    assert.deepEqual(outcome.value, expected);
                  } else {
                    assert.ok(
                      !outcome.ok,
                      `Expected primes.check(${event.n}) to fail out of range`
                    );
                    assert.deepEqual(
                      outcome.error,
                      OutOfRangeSchema.make({
                        max: API_LARGEST_CHECKABLE,
                        min: API_SMALLEST_CHECKABLE,
                        n: event.n,
                      })
                    );
                  }
                  yield* awaitSettledCount(targetSettled);
                  break;
                }
                case "CLEAR_HISTORY": {
                  const before = yield* Effect.promise(
                    async () => await history.list.execute({})
                  );
                  assert.ok(before.ok);
                  const cleared = yield* Effect.promise(
                    async () => await history.clear.execute({})
                  );
                  assert.ok(cleared.ok);
                  assert.equal(
                    cleared.value.cleared,
                    before.value.entries.length
                  );
                  break;
                }
                default: {
                  const exhaustive: never = event;
                  throw new Error(`Unhandled event: ${String(exhaustive)}`);
                }
              }
            }),
        };
      }),
    projectModel: (snapshot) => ({
      failureKind: snapshot.context.failureKind,
      history: snapshot.context.history,
      n: snapshot.context.n,
      prime: snapshot.context.prime,
      status: modelStatus(snapshot),
    }),
  });
}

testEffect(
  "AcidCat primes capabilities follow the check and history model over the compiled crate",
  () =>
    Effect.gen(function* () {
      const module = yield* compiledCrate;
      const { coverage } = yield* testModelPaths(checkApiModel, {
        cases: {
          CHECK: [{ n: 97 }, { n: 91 }, { n: 1 }],
          CLEAR_HISTORY: [{}],
        },
        serializeState: (snapshot) =>
          JSON.stringify({
            failureKind: snapshot.context.failureKind,
            hasHistory: snapshot.context.history.length > 0,
            n: snapshot.context.n,
            status: modelStatus(snapshot),
          }),
        sut: createAcidCatSut(module),
      });

      assertTestCoverage(coverage, {
        stateNodes: 1,
        sutComparisons: 1,
        transitions: 1,
      });
    })
);

testEffect(
  "AcidCat primes history truncates at HISTORY_LIMIT entries newest first",
  () =>
    Effect.gen(function* () {
      const module = yield* compiledCrate;
      const overflowSequence: EventFrom<typeof checkApiModel>[] = Array.from(
        { length: HISTORY_LIMIT + 1 },
        (_, index) => ({
          n: index % 2 === 0 ? 97 : 91,
          type: "CHECK",
        })
      );
      yield* testModelPaths(checkApiModel, {
        fromEvents: overflowSequence,
        strictReplay: true,
        sut: createAcidCatSut(module),
      });
    })
);
