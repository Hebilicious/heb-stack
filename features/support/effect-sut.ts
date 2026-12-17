import { testPaths } from "@xstate/test/paths";
import type { TestSut, TestSutSession } from "@xstate/test/paths";
import { Effect, Exit, Scope } from "effect";
import type {
  AnyActorLogic,
  EventFromLogic,
  EventObject,
  Snapshot,
  SnapshotFrom,
} from "xstate";

type SutCreateContext<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
> = Parameters<TestSut<TSnapshot, TEvent>["create"]>[0];

type SutSendContext<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
> = Parameters<TestSutSession<TSnapshot, TEvent>["send"]>[1];

/** One model-based test session whose lifecycle, events and observations run as Effects in a dedicated Scope. */
export interface EffectSutSession<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TObserved,
  E = never,
> {
  readonly send: (
    event: TEvent,
    context: SutSendContext<TSnapshot, TEvent>
  ) => Effect.Effect<void, E, Scope.Scope>;
  readonly read: () => Effect.Effect<TObserved, E, Scope.Scope>;
  readonly check?: () => Effect.Effect<void, E, Scope.Scope>;
}

/** Configuration for {@link createEffectSut}. */
export interface EffectSutConfig<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TObserved,
  E = never,
> {
  readonly create: (
    context: SutCreateContext<TSnapshot, TEvent>
  ) => Effect.Effect<
    EffectSutSession<TSnapshot, TEvent, TObserved, E>,
    E,
    Scope.Scope
  >;
  readonly projectModel: (snapshot: TSnapshot) => TObserved;
}

/**
 * Bridges `@xstate/test` to Effect-backed systems under test. Each generated path gets its own `Scope.Closeable`, so
 * Layers, actors and forked fibers acquired in `create` or `send` are always released when the path finishes.
 */
export function createEffectSut<
  TLogic extends AnyActorLogic,
  TObserved,
  E = never,
>(
  _logic: TLogic,
  config: EffectSutConfig<
    SnapshotFrom<TLogic>,
    EventFromLogic<TLogic>,
    TObserved,
    E
  >
): TestSut<SnapshotFrom<TLogic>, EventFromLogic<TLogic>> {
  return {
    create: async (context) => {
      const scope = Scope.makeUnsafe();
      const runInScope = async <A>(effect: Effect.Effect<A, E, Scope.Scope>) =>
        await Effect.runPromise(Scope.provide(effect, scope));
      let session: EffectSutSession<
        SnapshotFrom<TLogic>,
        EventFromLogic<TLogic>,
        TObserved,
        E
      >;
      try {
        session = await runInScope(config.create(context));
      } catch (error) {
        await Effect.runPromise(Scope.close(scope, Exit.void));
        throw error;
      }
      const dispose = async () => {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      };
      const read = async () => await runInScope(session.read());
      const send = async (
        event: EventFromLogic<TLogic>,
        sendContext: SutSendContext<
          SnapshotFrom<TLogic>,
          EventFromLogic<TLogic>
        >
      ) => {
        await runInScope(session.send(event, sendContext));
      };
      const { check } = session;
      if (check === undefined) {
        return { dispose, read, send };
      }
      return {
        check: async () => {
          await runInScope(check());
        },
        dispose,
        read,
        send,
      };
    },
    projectModel: config.projectModel,
  };
}

/** Runs `@xstate/test/paths`'s `testPaths()` as an Effect so domain tests stay inside `testEffect` and `Effect.gen`. */
export function testModelPaths<TSource extends Parameters<typeof testPaths>[0]>(
  source: TSource,
  options?: Parameters<typeof testPaths<TSource>>[1]
): Effect.Effect<Awaited<ReturnType<typeof testPaths<TSource>>>> {
  return Effect.promise(async () => await testPaths(source, options));
}
