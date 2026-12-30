import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/credentials.js", () => ({
  readCredentials: () => ({ accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 3_600_000, userOid: "u" }),
  writeCredentials: vi.fn(),
  deleteCredentials: vi.fn(),
}));

import { createQuireClient } from "../../src/quire-client.js";
import { captureStderr } from "./commands/_helpers.js";

describe("createQuireClient on a 429", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5); // no jitter
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubFetch(): ReturnType<typeof vi.fn> {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "30" } }))
      .mockResolvedValueOnce(Response.json({ name: "a.txt" }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("sends an upload again after the wait, naming the limit of 4 at once", async () => {
    const fetch = stubFetch();
    const stderr = captureStderr();
    const bytes = new Uint8Array([1, 2, 3]);
    const upload = createQuireClient().attachTaskFile("t1", "a.txt", bytes, "text/plain");
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(upload).resolves.toEqual({ name: "a.txt" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({ body: bytes });
    expect(stderr.output()).toBe("Quire API rate limited, or 4 uploads already running; retrying in 30s…\n");
  });

  it("names only the rate limit for other calls", async () => {
    stubFetch();
    const stderr = captureStderr();
    const call = createQuireClient().getMe();
    await vi.advanceTimersByTimeAsync(30_000);
    await call;
    expect(stderr.output()).toBe("Quire API rate limited; retrying in 30s…\n");
  });
});
