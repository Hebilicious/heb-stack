import assert from "node:assert/strict";

import { createEffectActor, send, waitFor } from "@xstate/effect";
import { assertTestCoverage } from "@xstate/test/paths";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  Schema,
} from "effect";
import type { EventFrom, SnapshotFrom } from "xstate";

import {
  createEffectSut,
  testModelPaths,
} from "../../../features/support/effect-sut.ts";
import { testEffect } from "../../../features/support/vitest-adapter.ts";
import { checkMachine } from "./check-machine.ts";
import { checkLifecycleModel, isInRange } from "./check-model.machine.ts";
import type { CheckFailureKind, CheckStatus } from "./check-model.machine.ts";
import { PrimeChecker, primeCheckerLayer } from "./checker.ts";
import {
  LARGEST_CHECKABLE,
  OutOfRangeSchema,
  SMALLEST_CHECKABLE,
} from "./contracts.ts";
import type { CheckOutput, OutOfRange } from "./contracts.ts";
import { PrimeMath } from "./prime-math.ts";

/** Representative numbers used by the model paths: a prime, a composite, and an out-of-range integer. */
const SMALLEST_FACTORS = new Map<number, number>([
  [91, 7],
  [97, 97],
]);

interface PendingMathCall {
  readonly interrupted: Deferred.Deferred<boolean>;
  readonly n: bigint;
  readonly result: Deferred.Deferred<bigint>;
}

/**
 * Controllable `PrimeMath` service for deterministic model-based tests. Every call waits on a `Deferred` that the
 * model's `RESOLVE` or `FAIL_SERVICE` event settles, and signals `interrupted` when a newer check replaces it.
 */
function controllableMath() {
  return Effect.gen(function* () {
    let awaitingStart = yield* Deferred.make<PendingMathCall>();
    let callCount = 0;

    const armNextStart = Effect.gen(function* () {
      awaitingStart = yield* Deferred.make<PendingMathCall>();
      return awaitingStart;
    });

    const smallestFactor = (n: bigint) =>
      Effect.gen(function* () {
        callCount += 1;
        const result = yield* Deferred.make<bigint>();
        const interrupted = yield* Deferred.make<boolean>();
        yield* Deferred.succeed(awaitingStart, { interrupted, n, result });
        return yield* Deferred.await(result).pipe(
          Effect.onInterrupt(() => Deferred.succeed(interrupted, true))
        );
      });

    return {
      armNextStart,
      callCount: () => callCount,
      layer: Layer.succeed(PrimeMath, PrimeMath.of({ smallestFactor })),
    };
  });
}

function snapshotStatus(snapshot: {
  readonly matches: (value: "checking" | "result" | "failed") => boolean;
}): CheckStatus {
  if (snapshot.matches("checking")) {
    return "checking";
  }
  if (snapshot.matches("result")) {
    return "result";
  }
  if (snapshot.matches("failed")) {
    return "failed";
  }
  return "idle";
}

function factorFor(n: number | null): number {
  const factor = n === null ? undefined : SMALLEST_FACTORS.get(n);
  if (factor === undefined) {
    throw new Error(`No test factor registered for ${String(n)}`);
  }
  return factor;
}

function serializeCheckModelState(
  snapshot: SnapshotFrom<typeof checkLifecycleModel>
): string {
  return JSON.stringify({
    failureKind: snapshot.context.failureKind,
    n: snapshot.context.n,
    status: snapshotStatus(snapshot),
  });
}

function assertOutOfRangeFailure(
  exit: Exit.Exit<CheckOutput, OutOfRange>,
  expectedN: number
): void {
  assert.ok(Exit.isFailure(exit), `Expected ${expectedN} to fail out of range`);
  const failure = Cause.squash(exit.cause);
  const decoded = Schema.decodeUnknownSync(OutOfRangeSchema)(failure);
  assert.deepEqual(
    decoded,
    OutOfRangeSchema.make({
      max: LARGEST_CHECKABLE,
      min: SMALLEST_CHECKABLE,
      n: expectedN,
    })
  );
}

function createPrimeCheckerSut() {
  return createEffectSut(checkLifecycleModel, {
    create: () =>
      Effect.gen(function* () {
        const math = yield* controllableMath();
        const checker = yield* Layer.build(
          primeCheckerLayer.pipe(Layer.provide(math.layer))
        ).pipe(Effect.map(Context.get(PrimeChecker)));

        let inFlight: {
          readonly caller: Fiber.Fiber<CheckOutput, OutOfRange>;
          readonly mathCall: PendingMathCall;
          readonly n: number;
        } | null = null;
        let superseded = 0;

        const verifySuperseded = Effect.fn("verifySuperseded")(function* (
          previous: {
            readonly caller: Fiber.Fiber<CheckOutput, OutOfRange>;
            readonly mathCall: PendingMathCall;
          } | null
        ) {
          if (previous === null) {
            return;
          }
          yield* Deferred.await(previous.mathCall.interrupted);
          const previousExit = yield* Fiber.await(previous.caller);
          assert.ok(
            Exit.hasInterrupts(previousExit),
            "The superseded caller must end interrupted rather than answered"
          );
          superseded += 1;
        });

        const startCheck = Effect.fn("startCheck")(function* (n: number) {
          const previous = inFlight;
          inFlight = null;
          if (!isInRange(n)) {
            const callsBefore = math.callCount();
            const exit = yield* Effect.exit(checker.check(n));
            yield* verifySuperseded(previous);
            assertOutOfRangeFailure(exit, n);
            assert.equal(
              math.callCount(),
              callsBefore,
              "Out-of-range checks must fail before invoking PrimeMath"
            );
            return;
          }
          const started = yield* math.armNextStart;
          const caller = yield* Effect.forkScoped(checker.check(n));
          const mathCall = yield* Deferred.await(started);
          assert.equal(mathCall.n, BigInt(n));
          yield* verifySuperseded(previous);
          inFlight = { caller, mathCall, n };
        });

        return {
          read: () =>
            Effect.gen(function* () {
              const current = yield* checker.current;
              const failureKind: CheckFailureKind | null =
                current.failure === null ? null : current.failure._tag;
              return {
                answer: current.answer,
                failureKind,
                n: current.n,
                status: current.status,
                superseded,
              };
            }),
          send: (event) =>
            Effect.gen(function* () {
              switch (event.type) {
                case "CHECK": {
                  yield* startCheck(event.n);
                  return;
                }
                case "RESOLVE": {
                  if (inFlight === null) {
                    throw new Error("RESOLVE sent without an in-flight check");
                  }
                  const active = inFlight;
                  inFlight = null;
                  yield* Deferred.succeed(
                    active.mathCall.result,
                    BigInt(event.smallestFactor)
                  );
                  const exit = yield* Fiber.await(active.caller);
                  assert.ok(
                    Exit.isSuccess(exit),
                    "Expected resolved check to succeed"
                  );
                  assert.deepEqual(exit.value, {
                    n: active.n,
                    prime: event.smallestFactor === active.n,
                    smallestFactor: event.smallestFactor,
                  });
                  return;
                }
                case "FAIL_SERVICE": {
                  if (inFlight === null) {
                    throw new Error(
                      "FAIL_SERVICE sent without an in-flight check"
                    );
                  }
                  const active = inFlight;
                  inFlight = null;
                  yield* Deferred.die(
                    active.mathCall.result,
                    new Error("The service behind the check failed")
                  );
                  const exit = yield* Fiber.await(active.caller);
                  assert.ok(
                    Exit.isFailure(exit) && Cause.hasDies(exit.cause),
                    "Expected service failure to defect the caller"
                  );
                  return;
                }
                case "RETRY": {
                  const current = yield* checker.current;
                  if (current.n === null) {
                    throw new Error("RETRY sent without a failed number");
                  }
                  yield* startCheck(current.n);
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
      answer: snapshot.context.answer,
      failureKind: snapshot.context.failureKind,
      n: snapshot.context.n,
      status: snapshotStatus(snapshot),
      superseded: snapshot.context.superseded,
    }),
  });
}

function createCheckActorSut() {
  return createEffectSut(checkLifecycleModel, {
    create: () =>
      Effect.gen(function* () {
        const math = yield* controllableMath();
        const actor = yield* createEffectActor(checkMachine).pipe(
          Effect.provide(math.layer)
        );
        let inFlight: PendingMathCall | null = null;
        let superseded = 0;

        const verifySuperseded = Effect.fn("verifyActorSuperseded")(function* (
          previous: PendingMathCall | null
        ) {
          if (previous === null) {
            return;
          }
          yield* Deferred.await(previous.interrupted);
          superseded += 1;
        });

        return {
          read: () =>
            Effect.sync(() => {
              const snapshot = actor.getSnapshot();
              const status = snapshotStatus(snapshot);
              const failureKind: CheckFailureKind | null =
                snapshot.context.failure === null
                  ? null
                  : snapshot.context.failure._tag;
              return {
                answer: snapshot.context.answer,
                failureKind,
                n: status === "idle" ? null : snapshot.context.n,
                status,
                superseded,
                ticket: snapshot.context.ticket,
              };
            }),
          send: (event) =>
            Effect.gen(function* () {
              const current = actor.getSnapshot();
              const nextTicket = current.context.ticket + 1;
              switch (event.type) {
                case "CHECK": {
                  const previous = inFlight;
                  inFlight = null;
                  if (!isInRange(event.n)) {
                    yield* send(actor, {
                      n: event.n,
                      ticket: nextTicket,
                      type: "CHECK",
                    });
                    yield* waitFor(
                      actor,
                      (snapshot) =>
                        snapshot.matches("failed") &&
                        snapshot.context.ticket === nextTicket
                    );
                    yield* verifySuperseded(previous);
                    return;
                  }
                  const started = yield* math.armNextStart;
                  yield* send(actor, {
                    n: event.n,
                    ticket: nextTicket,
                    type: "CHECK",
                  });
                  inFlight = yield* Deferred.await(started);
                  yield* verifySuperseded(previous);
                  return;
                }
                case "RESOLVE": {
                  if (inFlight === null) {
                    throw new Error("RESOLVE sent without an in-flight check");
                  }
                  const active = inFlight;
                  inFlight = null;
                  yield* Deferred.succeed(
                    active.result,
                    BigInt(event.smallestFactor)
                  );
                  yield* waitFor(actor, (snapshot) =>
                    snapshot.matches("result")
                  );
                  return;
                }
                case "FAIL_SERVICE": {
                  if (inFlight === null) {
                    throw new Error(
                      "FAIL_SERVICE sent without an in-flight check"
                    );
                  }
                  const active = inFlight;
                  inFlight = null;
                  yield* Deferred.die(
                    active.result,
                    new Error("The service behind the check failed")
                  );
                  yield* waitFor(actor, (snapshot) =>
                    snapshot.matches("failed")
                  );
                  return;
                }
                case "RETRY": {
                  if (!current.matches("failed")) {
                    // Unhandled RETRY probe: deliver it to the actor and let the comparison prove nothing changed.
                    yield* send(actor, { ticket: nextTicket, type: "RETRY" });
                    return;
                  }
                  if (
                    Predicate.isTagged(current.context.failure, "OutOfRange")
                  ) {
                    yield* send(actor, { ticket: nextTicket, type: "RETRY" });
                    yield* waitFor(
                      actor,
                      (snapshot) =>
                        snapshot.matches("failed") &&
                        snapshot.context.ticket === nextTicket
                    );
                    return;
                  }
                  const started = yield* math.armNextStart;
                  yield* send(actor, { ticket: nextTicket, type: "RETRY" });
                  inFlight = yield* Deferred.await(started);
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
      answer: snapshot.context.answer,
      failureKind: snapshot.context.failureKind,
      n: snapshot.context.n,
      status: snapshotStatus(snapshot),
      superseded: snapshot.context.superseded,
      ticket: snapshot.context.ticket,
    }),
  });
}

const checkModelCases = {
  CHECK: [{ n: 97 }, { n: 91 }, { n: 1 }],
  FAIL_SERVICE: [{}],
  RESOLVE: (snapshot: SnapshotFrom<typeof checkLifecycleModel>) => {
    if (!snapshot.matches("checking") || snapshot.context.n === null) {
      return [];
    }
    return [{ smallestFactor: factorFor(snapshot.context.n) }];
  },
  RETRY: [{}],
};

type CheckModelEvent = EventFrom<typeof checkLifecycleModel>;

/** Multi-step recovery sequences that require settling after a supersede, retry, or out-of-range refusal. */
const MULTI_STEP_SEQUENCES: readonly (readonly CheckModelEvent[])[] = [
  [
    { n: 97, type: "CHECK" },
    { n: 91, type: "CHECK" },
    { smallestFactor: 7, type: "RESOLVE" },
  ],
  [
    { n: 97, type: "CHECK" },
    { n: 1, type: "CHECK" },
    { type: "RETRY" },
    { n: 97, type: "CHECK" },
    { smallestFactor: 97, type: "RESOLVE" },
  ],
  [
    { n: 97, type: "CHECK" },
    { type: "FAIL_SERVICE" },
    { type: "RETRY" },
    { smallestFactor: 97, type: "RESOLVE" },
  ],
  [
    { n: 97, type: "CHECK" },
    { type: "FAIL_SERVICE" },
    { n: 91, type: "CHECK" },
    { smallestFactor: 7, type: "RESOLVE" },
  ],
];

testEffect("PrimeChecker conforms on every reachable lifecycle edge", () =>
  Effect.gen(function* () {
    const { coverage } = yield* testModelPaths(checkLifecycleModel, {
      cases: checkModelCases,
      serializeState: serializeCheckModelState,
      sut: createPrimeCheckerSut(),
    });

    assertTestCoverage(coverage, {
      stateNodes: 1,
      sutComparisons: 1,
      transitions: 1,
    });
  })
);

testEffect(
  "PrimeChecker settles cleanly after superseding, retries and out-of-range recovery",
  () =>
    Effect.gen(function* () {
      for (const fromEvents of MULTI_STEP_SEQUENCES) {
        yield* testModelPaths(checkLifecycleModel, {
          fromEvents,
          strictReplay: true,
          sut: createPrimeCheckerSut(),
        });
      }
    })
);

testEffect(
  "checkMachine preserves tickets across every edge and ignores unhandled RETRY events",
  () =>
    Effect.gen(function* () {
      const { coverage } = yield* testModelPaths(checkLifecycleModel, {
        cases: checkModelCases,
        checkUnhandled: { RETRY: true },
        serializeState: serializeCheckModelState,
        sut: createCheckActorSut(),
      });

      assertTestCoverage(coverage, {
        stateNodes: 1,
        sutComparisons: 1,
        transitions: 1,
      });
    })
);
