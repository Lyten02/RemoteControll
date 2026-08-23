import { pollingOptions } from "../../src/telegram/pollingOptions.js";

it("retries transient polling failures quietly with bounded backoff", () => {
  const options = pollingOptions(12);

  expect(options.sink).toEqual({ concurrency: 12 });
  expect(options.runner).toEqual({
    maxRetryTime: 24 * 60 * 60 * 1_000,
    retryInterval: "quadratic",
    silent: true,
  });
});
