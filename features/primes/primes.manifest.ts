import assert from "node:assert/strict";

import { openAcidCat } from "@heb-stack/acidcat";
import type { AcidCat, Result } from "@heb-stack/acidcat";
import {
  CheckOutputSchema,
  NextOutputSchema,
  OutOfRangeSchema,
  checkHistoryLayer,
  primeMathWasmLayer,
} from "@heb-stack/acidcat/primes";
import { Effect, Layer } from "effect";

import {
  integerPairStepArguments,
  integerStepArgument,
  integerTripleStepArguments,
  noStepArguments,
  step,
  stringStepArgument,
} from "../support/manifest.ts";
import type { ExecutableFeatureManifest } from "../support/manifest.ts";
import {
  compiledCrate,
  decode,
  required,
  scopedSession,
} from "../support/sessions.ts";

interface World {
  cleared?: number;
  root?: AcidCat;
  result?: Result<unknown, unknown>;
}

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

function answer(world: World) {
  const result = required(world.result, "answer");
  assert.ok(result.ok, `The call failed: ${JSON.stringify(result)}`);
  return result.value;
}

export const primesFeature: ExecutableFeatureManifest<World> = {
  capabilityIds: [
    "primes.check",
    "primes.next",
    "primes.history.list",
    "primes.history.clear",
  ],
  createWorld: () => ({}),
  id: "primes",
  steps: [
    step("a session over the compiled crate", noStepArguments, (world) =>
      Effect.gen(function* () {
        const module = yield* compiledCrate;
        const services = Layer.merge(
          primeMathWasmLayer(module),
          memoryHistoryLayer()
        );
        world.root = yield* scopedSession(
          async () => await openAcidCat(services, { target: "cli" })
        );
      })
    ),
    step("the session checks {int}", integerStepArgument, (world, n) =>
      Effect.gen(function* () {
        const { check } = required(world.root, "session").catalog.primes;
        world.result = yield* Effect.promise(
          async () => await check.invokeExternal({ n })
        );
      })
    ),
    step(
      "the session checks {int} numbers starting at {int}",
      integerPairStepArguments,
      (world, count, start) =>
        Effect.gen(function* () {
          const { check } = required(world.root, "session").catalog.primes;
          for (let index = 0; index < count; index += 1) {
            const n = start + index;
            world.result = yield* Effect.promise(
              async () => await check.invokeExternal({ n })
            );
          }
        })
    ),
    step(
      "the session asks for the next prime after {int}",
      integerStepArgument,
      (world, after) =>
        Effect.gen(function* () {
          const { next } = required(world.root, "session").catalog.primes;
          world.result = yield* Effect.promise(
            async () => await next.invokeExternal({ after })
          );
        })
    ),
    step("the session clears the history", noStepArguments, (world) =>
      Effect.gen(function* () {
        const { clear } = required(world.root, "session").catalog.primes
          .history;
        const result = yield* Effect.promise(
          async () => await clear.execute({})
        );
        assert.ok(
          result.ok,
          `Expected clear to succeed: ${JSON.stringify(result)}`
        );
        world.cleared = result.value.cleared;
      })
    ),
    step("the answer is prime", noStepArguments, (world) => {
      assert.equal(decode(CheckOutputSchema, answer(world)).prime, true);
    }),
    step("the answer is composite", noStepArguments, (world) => {
      assert.equal(decode(CheckOutputSchema, answer(world)).prime, false);
    }),
    step(
      "its smallest factor is {int}",
      integerStepArgument,
      (world, factor) => {
        assert.equal(
          decode(CheckOutputSchema, answer(world)).smallestFactor,
          factor
        );
      }
    ),
    step("the next prime is {int}", integerStepArgument, (world, prime) => {
      assert.equal(decode(NextOutputSchema, answer(world)).prime, prime);
    }),
    step(
      "the call is refused as out of range from {int} to {int}",
      integerPairStepArguments,
      (world, min, max) => {
        const result = required(world.result, "answer");
        assert.ok(!result.ok, "An out-of-range number must be refused");
        const failure = decode(OutOfRangeSchema, result.error);
        assert.deepEqual([failure.min, failure.max], [min, max]);
      }
    ),
    step(
      "the history numbers are {string}",
      stringStepArgument,
      (world, expected) =>
        Effect.gen(function* () {
          const { list } = required(world.root, "session").catalog.primes
            .history;
          const result = yield* Effect.promise(
            async () => await list.execute({})
          );
          assert.ok(result.ok, "Expected history list to succeed");
          assert.equal(
            result.value.entries.map((entry) => entry.n).join(", "),
            expected
          );
        })
    ),
    step(
      "{int} history entries were cleared",
      integerStepArgument,
      (world, expected) => {
        assert.equal(required(world.cleared, "cleared count"), expected);
      }
    ),
    step("the history is empty", noStepArguments, (world) =>
      Effect.gen(function* () {
        const { list } = required(world.root, "session").catalog.primes.history;
        const result = yield* Effect.promise(
          async () => await list.execute({})
        );
        assert.ok(result.ok, "Expected history list to succeed");
        assert.deepEqual(result.value.entries, []);
      })
    ),
    step(
      "the history has {int} entries starting with {int} and ending with {int}",
      integerTripleStepArguments,
      (world, count, first, last) =>
        Effect.gen(function* () {
          const { list } = required(world.root, "session").catalog.primes
            .history;
          const result = yield* Effect.promise(
            async () => await list.execute({})
          );
          assert.ok(result.ok, "Expected history list to succeed");
          assert.equal(result.value.entries.length, count);
          assert.equal(result.value.entries[0]?.n, first);
          assert.equal(result.value.entries.at(-1)?.n, last);
        })
    ),
  ],
  uri: "features/primes/primes.feature",
};
