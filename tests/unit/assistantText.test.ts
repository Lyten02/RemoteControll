import { latestAssistantOutcomeAcrossPages, latestAssistantText, latestAssistantTextAcrossPages } from "../../src/omp/assistantText.js";

it("returns the latest assistant text and skips tool calls", () => {
  const payload = { messages: [
    { role: "assistant", content: [{ type: "text", text: "older" }] },
    { role: "assistant", content: [{ type: "toolCall", name: "think" }] },
    { role: "toolResult", content: [{ type: "text", text: "private" }] },
    { role: "assistant", content: [{ type: "text", text: "Привет!" }, { type: "text", text: "Чем помочь?" }] },
  ] };
  expect(latestAssistantText(payload)).toBe("Привет!\nЧем помочь?");
});
it("returns undefined when completion has no text", () => {
  expect(latestAssistantText({ messages: [{ role: "assistant", content: [{ type: "toolCall" }] }] })).toBeUndefined();
});

it("returns the latest assistant text from the final message page", async () => {
  const pages = new Map<string | undefined, unknown>([
    [undefined, {
      messages: [{ role: "assistant", content: [{ type: "text", text: "old response" }] }],
      nextCursor: "page-2",
    }],
    ["page-2", {
      messages: [
        { role: "user", content: [{ type: "text", text: "new request" }] },
        { role: "assistant", content: [{ type: "text", text: "translated plan" }] },
        { role: "assistant", content: [{ type: "text", text: "translation complete" }] },
      ],
    }],
  ]);
  const requested: Array<string | undefined> = [];

  const text = await latestAssistantTextAcrossPages((cursor) => {
    requested.push(cursor);
    return Promise.resolve(pages.get(cursor));
  });

  expect(text).toBe("translated plan\n\ntranslation complete");
  expect(requested).toEqual([undefined, "page-2"]);
});

it("returns the terminal OMP error from the latest user turn", async () => {
  const outcome = await latestAssistantOutcomeAcrossPages(() => Promise.resolve({
    messages: [
      { role: "assistant", content: [{ type: "text", text: "old response" }] },
      { role: "user", content: [{ type: "text", text: "new request" }] },
      { role: "assistant", content: [], stopReason: "error",
        errorMessage: "Cloud Code Assist API error (429): quota exhausted",
        errorStatus: 429, errorId: 659456, errorStack: "ProviderError: quota exhausted\n    at request (provider.js:42:7)" },
    ],
  }));

  expect(outcome).toEqual({
    error: {
      message: "Cloud Code Assist API error (429): quota exhausted",
      status: 429,
      id: 659456,
      stack: "ProviderError: quota exhausted\n    at request (provider.js:42:7)",
    },
  });
});

it("stops when the message API repeats a cursor", async () => {
  const getPage = jest.fn(() => Promise.resolve({
    messages: [{ role: "assistant", content: [{ type: "text", text: "response" }] }],
    nextCursor: "same",
  }));

  await expect(latestAssistantTextAcrossPages(getPage)).resolves.toBe("response\n\nresponse");
  expect(getPage).toHaveBeenCalledTimes(2);
});
