import type { RunOptions } from "@grammyjs/runner";
import type { Update } from "grammy/types";

const POLLING_RETRY_BUDGET_MS = 24 * 60 * 60 * 1_000;

export function pollingOptions(concurrency: number): RunOptions<Update> {
  return {
    runner: {
      maxRetryTime: POLLING_RETRY_BUDGET_MS,
      retryInterval: "quadratic",
      silent: true,
    },
    sink: { concurrency },
  };
}
