import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { assertTestCoverage, testPaths } from "@xstate/test/paths";
import { createPlaywrightSut } from "@xstate/test/playwright";
import type { EventFrom, SnapshotFrom } from "xstate";

import {
  checkPageModel,
  PAGE_OUT_OF_RANGE_LINE,
} from "./check-page.machine.ts";

type CheckPageSnapshot = SnapshotFrom<typeof checkPageModel>;
type CheckPageEvent = EventFrom<typeof checkPageModel>;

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

test("the page follows the prime check lifecycle model", async ({
  page,
}, testInfo) => {
  const heldRoutes: (() => Promise<void>)[] = [];

  const releaseHeldRoutes = async () => {
    const pending = heldRoutes.splice(0);
    await Promise.all(
      pending.map(async (release) => {
        await release();
      })
    );
  };

  const liveRoute = async () => {
    await releaseHeldRoutes();
  };

  const sut = createPlaywrightSut<Page, CheckPageSnapshot, CheckPageEvent>(
    page,
    {
      dispose: async () => {
        await releaseHeldRoutes();
      },
      events: {
        CHECK_COMPOSITE: async (currentPage) => {
          await fillAndWaitForResult(
            currentPage,
            "91",
            "91 = 7 × 13",
            "91 is composite"
          );
        },
        CHECK_OUT_OF_RANGE: async (currentPage) => {
          await currentPage.getByLabel("Number").fill("1");
          await expect(currentPage.getByRole("status")).toHaveText(
            PAGE_OUT_OF_RANGE_LINE
          );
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
          await currentPage.getByLabel("Number").fill("97");
          await expect(currentPage.getByRole("status")).toHaveText(
            "Checking 97…"
          );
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
        CHECK_COMPOSITE: liveRoute,
        CHECK_OUT_OF_RANGE: liveRoute,
        CHECK_PRIME: liveRoute,
        CHECK_UNANSWERED: async (currentPage) => {
          await releaseHeldRoutes();
          await currentPage.route("**/rpc", async (route) => {
            await route.fulfill({
              body: "Service unavailable",
              contentType: "text/plain",
              status: 500,
            });
          });
        },
        HOLD_CHECK: async (currentPage) => {
          await releaseHeldRoutes();
          await currentPage.route("**/rpc", async (route) => {
            const gate = Promise.withResolvers<boolean>();
            heldRoutes.push(async () => {
              try {
                await route.abort("aborted");
              } catch {
                // Already aborted by the browser when a newer check superseded it.
              }
              gate.resolve(true);
            });
            await gate.promise;
          });
        },
        RETRY: liveRoute,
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
        await releaseHeldRoutes();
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
          (snapshot.matches("result") || snapshot.matches("failed")) &&
          snapshot.context.history.length > 0,
      },
      HOLD_CHECK: {
        generate: () => ({}),
        when: ({ snapshot }) =>
          snapshot.matches("idle") || snapshot.matches("result"),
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
