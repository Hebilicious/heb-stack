import assert from "node:assert/strict";

import { openAcidCat } from "@heb-stack/acidcat";
import type { Handles } from "@heb-stack/acidcat";
import {
  checkHistoryLayer,
  primeMathWasmLayer,
} from "@heb-stack/acidcat/primes";
import type { CheckSnapshot } from "@heb-stack/acidcat/primes";
import { assertTestCoverage } from "@xstate/test/paths";
import { Effect, Layer } from "effect";
import type { SnapshotFrom } from "xstate";

import { createEffectSut, testModelPaths } from "../support/effect-sut.ts";
import { compiledCrate, scopedSession } from "../support/sessions.ts";
import { testEffect } from "../support/vitest-adapter.ts";
import { checkApiModel } from "./check-api.machine.ts";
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

function isSettledFor(
  snapshot: CheckSnapshot,
  expectedN: number,
  expectedStatus: "result" | "failed"
): boolean {
  return snapshot.status === expectedStatus && snapshot.n === expectedN;
}

function awaitSettledSnapshot(
  source: Handles.Observable<CheckSnapshot>,
  expectedN: number,
  expectedStatus: "result" | "failed"
): Effect.Effect<CheckSnapshot> {
  return Effect.callback((resume) => {
    const current = source.getSnapshot();
    if (isSettledFor(current, expectedN, expectedStatus)) {
      resume(Effect.succeed(current));
      return Effect.void;
    }
    const subscription = source.subscribe((snapshot) => {
      if (isSettledFor(snapshot, expectedN, expectedStatus)) {
        subscription.unsubscribe();
        resume(Effect.succeed(snapshot));
      }
    });
    return Effect.sync(() => {
      subscription.unsubscribe();
    });
  });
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
        let lastSnapshot = snapshotSource.getSnapshot();

        return {
          read: () =>
            Effect.gen(function* () {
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
                lastSnapshot.failure?._tag === "OutOfRange"
                  ? ("OutOfRange" as const)
                  : null;
              return {
                failureKind,
                history: entries,
                n: lastSnapshot.n,
                prime: lastSnapshot.answer?.prime ?? null,
                status: lastSnapshot.status,
              };
            }),
          send: (event) =>
            Effect.gen(function* () {
              switch (event.type) {
                case "CHECK": {
                  const outcome = yield* Effect.promise(
                    async () => await check.execute({ n: event.n })
                  );
                  lastSnapshot = yield* awaitSettledSnapshot(
                    snapshotSource,
                    event.n,
                    outcome.ok ? "result" : "failed"
                  );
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
