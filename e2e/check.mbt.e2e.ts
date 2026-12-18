import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import { assertTestCoverage, testPaths } from "@xstate/test/paths";
import { createPlaywrightSut } from "@xstate/test/playwright";
import type { EventFrom, SnapshotFrom } from "xstate";

import { checkPageModel, PAGE_OUT_OF_RANGE_LINE } from "./check.model.ts";

type CheckPageSnapshot = SnapshotFrom<typeof checkPageModel>;
type CheckPageEvent = EventFrom<typeof checkPageModel>;

interface HeldRpc {
  readonly handler: (route: Route) => Promise<void>;
  readonly intercepted: PromiseWithResolvers<boolean>;
  release: (() => Promise<void>) | null;
}

function modelStatus(
  snapshot: CheckPageSnapshot
): "idle" | "checking" | "result" | "failed" {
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

async function fillAndWaitForResult(
  page: Page,
  input: string,
  expectedLine: string,
  expectedHistoryHead: string
): Promise<void> {
  await page.getByLabel("Number").fill(input);
  await expect(page.getByRole("status")).toHaveText(expectedLine);
  const firstEntry = page
    .getByRole("list", { name: "Checks" })
    .getByRole("listitem")
    .first();
  await expect(firstEntry).toContainText(expectedHistoryHead);
}

// No-op mock that causes `createPlaywrightSut` to unroute `CHECK_UNANSWERED`'s 500 stub before live Worker requests.
function useLiveWorker(): void {
  // Intentionally empty: route teardown is handled by `createPlaywrightSut`.
}

test("the page follows the prime check lifecycle model over capnweb and localStorage", async ({
  page,
}, testInfo) => {
  let heldRpc: HeldRpc | null = null;

  const releaseHeldRpc = async (currentPage: Page) => {
    const active = heldRpc;
    heldRpc = null;
    if (active === null) {
      return;
    }
    if (active.release !== null) {
      await active.release();
    }
    await currentPage.unroute("**/rpc", active.handler);
  };

  const sut = createPlaywrightSut<Page, CheckPageSnapshot, CheckPageEvent>(
    page,
    {
      dispose: async (currentPage) => {
        await releaseHeldRpc(currentPage);
      },
      events: {
        CHECK_COMPOSITE: async (currentPage) => {
          const answered = currentPage.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === "/rpc" &&
              response.request().method() === "POST"
          );
          await fillAndWaitForResult(
            currentPage,
            "91",
            "91 = 7 × 13",
            "91 is composite"
          );
          const rpc = await answered;
          expect(rpc.status()).toBe(200);
          expect(await rpc.text()).toContain('"smallestFactor":7');
          await releaseHeldRpc(currentPage);
        },
        CHECK_OUT_OF_RANGE: async (currentPage) => {
          await currentPage.getByLabel("Number").fill("1");
          await expect(currentPage.getByRole("status")).toHaveText(
            PAGE_OUT_OF_RANGE_LINE
          );
          await releaseHeldRpc(currentPage);
        },
        CHECK_PRIME: async (currentPage) => {
          await fillAndWaitForResult(
            currentPage,
            "97",
            "97 is prime",
            "97 is prime"
          );
        },
        CHECK_UNANSWERED: async (currentPage) => {
          await currentPage.getByLabel("Number").fill("13");
          await expect(currentPage.getByRole("status")).toHaveText(
            "The check did not answer."
          );
          await expect(
            currentPage.getByRole("button", { name: "Retry" })
          ).toBeVisible();
        },
        CLEAR_HISTORY: async (currentPage) => {
          await currentPage.getByRole("button", { name: "Clear" }).click();
          await expect(currentPage.getByText("No checks yet.")).toBeVisible();
        },
        HOLD_CHECK: async (currentPage) => {
          await releaseHeldRpc(currentPage);
          const intercepted = Promise.withResolvers<boolean>();
          const captured: HeldRpc = {
            handler: async (route) => {
              const gate = Promise.withResolvers<boolean>();
              captured.release = async () => {
                try {
                  await route.abort("aborted");
                } catch {
                  // Already aborted by the browser when a newer check superseded it.
                }
                gate.resolve(true);
              };
              intercepted.resolve(true);
              await gate.promise;
            },
            intercepted,
            release: null,
          };
          heldRpc = captured;
          // Intercept exactly one /rpc request outside `mocks` so switching to the next event does not `unroute` and
          // release the held request to the live Worker before the replacement input supersedes it.
          await currentPage.route("**/rpc", captured.handler, { times: 1 });
          await currentPage.getByLabel("Number").fill("97");
          await expect(currentPage.getByRole("status")).toHaveText(
            "Checking 97…"
          );
          await intercepted.promise;
        },
        RELOAD: async (currentPage) => {
          await currentPage.reload();
          await expect(currentPage.getByRole("status")).toHaveAttribute(
            "data-status",
            "idle"
          );
          await expect(
            currentPage
              .getByRole("list", { name: "Checks" })
              .getByRole("listitem")
              .first()
          ).toBeVisible();
        },
        RETRY: async (currentPage) => {
          await currentPage.getByRole("button", { name: "Retry" }).click();
          await expect(currentPage.getByRole("status")).toHaveText(
            "13 is prime"
          );
          const firstEntry = currentPage
            .getByRole("list", { name: "Checks" })
            .getByRole("listitem")
            .first();
          await expect(firstEntry).toContainText("13 is prime");
        },
      },
      mocks: {
        CHECK_COMPOSITE: useLiveWorker,
        CHECK_OUT_OF_RANGE: useLiveWorker,
        CHECK_PRIME: useLiveWorker,
        CHECK_UNANSWERED: async (currentPage) => {
          await releaseHeldRpc(currentPage);
          await currentPage.route("**/rpc", async (route) => {
            await route.fulfill({
              body: "Service unavailable",
              contentType: "text/plain",
              status: 500,
            });
          });
        },
        HOLD_CHECK: useLiveWorker,
        RELOAD: useLiveWorker,
        RETRY: useLiveWorker,
      },
      // A mocked 500 response for CHECK_UNANSWERED logs Chromium's built-in network console error, so keep
      // pageError, unhandledRejection and non-mocked HTTP >= 400 oracles enabled.
      oracles: {
        http: 400,
        pageError: true,
        unhandledRejection: true,
      },
      projectModel: (snapshot) => ({
        clearDisabled: snapshot.context.history.length === 0,
        history: snapshot.context.history,
        line: snapshot.context.line,
        retryVisible: snapshot.context.retryable,
        status: modelStatus(snapshot),
      }),
      read: async (currentPage) => {
        const status = currentPage.getByRole("status");
        const statusValue = await status.getAttribute("data-status");
        const line = ((await status.textContent()) ?? "").trim();
        const retryVisible = await currentPage
          .getByRole("button", { name: "Retry" })
          .isVisible();
        const clearDisabled = await currentPage
          .getByRole("button", { name: "Clear" })
          .isDisabled();
        const historyList = currentPage.getByRole("list", { name: "Checks" });
        const history =
          (await historyList.count()) === 0
            ? []
            : await historyList
                .getByRole("listitem")
                .locator("span")
                .allTextContents();
        return {
          clearDisabled,
          history,
          line,
          retryVisible,
          status: statusValue,
        };
      },
      reset: async (currentPage) => {
        await releaseHeldRpc(currentPage);
        await currentPage.goto("/");
        await currentPage.evaluate(() => {
          localStorage.clear();
        });
        await currentPage.reload();
        await expect(currentPage.getByRole("status")).toHaveAttribute(
          "data-status",
          "idle"
        );
      },
      step: async (name, body) => {
        await test.step(name, body);
      },
      testInfo,
    }
  );

  const { coverage } = await testPaths(checkPageModel, {
    cover: {
      maxPaths: 4,
      requirements: {
        "failed RPC recovers through Retry": [
          ({ event }) => event.type === "CHECK_UNANSWERED",
          ({ event }) => event.type === "RETRY",
        ],
        "history survives a reload": [
          ({ event }) => event.type === "CHECK_COMPOSITE",
          ({ event }) => event.type === "RELOAD",
        ],
        "in-flight check superseded by composite check": [
          ({ event }) => event.type === "HOLD_CHECK",
          ({ event }) => event.type === "CHECK_COMPOSITE",
        ],
        "in-flight check superseded by out-of-range check": [
          ({ event }) => event.type === "HOLD_CHECK",
          ({ event }) => event.type === "CHECK_OUT_OF_RANGE",
        ],
        "out-of-range refusal recovers on prime check": [
          ({ event }) => event.type === "CHECK_OUT_OF_RANGE",
          ({ event }) => event.type === "CHECK_PRIME",
        ],
        "prime check recorded and cleared from history": [
          ({ event }) => event.type === "CHECK_PRIME",
          ({ event }) => event.type === "CLEAR_HISTORY",
        ],
      },
    },
    events: {
      CHECK_COMPOSITE: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("idle") ||
          snapshot.matches("checking") ||
          snapshot.matches("result"),
      },
      CHECK_OUT_OF_RANGE: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("idle") ||
          snapshot.matches("checking") ||
          snapshot.matches("result"),
      },
      CHECK_PRIME: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("idle") ||
          snapshot.matches("result") ||
          snapshot.matches("failed"),
      },
      CHECK_UNANSWERED: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("idle") || snapshot.matches("result"),
      },
      CLEAR_HISTORY: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          (snapshot.matches("idle") ||
            snapshot.matches("result") ||
            snapshot.matches("failed")) &&
          snapshot.context.history.length > 0,
      },
      HOLD_CHECK: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("idle") || snapshot.matches("result"),
      },
      RELOAD: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("result") && snapshot.context.history.length > 0,
      },
      RETRY: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("failed") && snapshot.context.retryable,
      },
    },
    samples: 1,
    serializeState: (snapshot) =>
      JSON.stringify({
        hasHistory: snapshot.context.history.length > 0,
        retryable: snapshot.context.retryable,
        status: modelStatus(snapshot),
      }),
    sut,
  });

  assertTestCoverage(coverage, {
    stateNodes: 1,
    sutComparisons: 1,
  });
});
