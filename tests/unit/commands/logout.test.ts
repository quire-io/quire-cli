import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { registerLogoutCommand } from "../../../src/commands/logout.js";
import { QUIRE_CLI_CLIENT_ID } from "../../../src/oauth/config.js";
import { captureStderr, captureStdout, makeRootProgram } from "./_helpers.js";

describe("quire logout", () => {
  let dir: string;
  let credentialsPath: string;
  let prevConfigHome: string | undefined;
  let prevApiServer: string | undefined;
  let fetchSpy: MockInstance<typeof fetch>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "quire-logout-"));
    credentialsPath = join(dir, "credentials.json");
    prevConfigHome = process.env.QUIRE_CONFIG_HOME;
    prevApiServer = process.env.QUIRE_API_SERVER;
    process.env.QUIRE_CONFIG_HOME = dir;
    delete process.env.QUIRE_API_SERVER;
    // No test reaches the network: each one sets the reply it wants.
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
  });

  afterEach(() => {
    if (prevConfigHome === undefined) delete process.env.QUIRE_CONFIG_HOME;
    else process.env.QUIRE_CONFIG_HOME = prevConfigHome;
    if (prevApiServer === undefined) delete process.env.QUIRE_API_SERVER;
    else process.env.QUIRE_API_SERVER = prevApiServer;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  function plantCredentials(): void {
    // Legacy plain-JSON form, which readCredentials still accepts.
    writeFileSync(
      credentialsPath,
      JSON.stringify({
        accessToken: "the-access-token",
        refreshToken: "r",
        expiresAt: 4_102_444_800_000,
        userOid: "u",
      }),
    );
  }

  async function run(...args: string[]): Promise<string> {
    captureStdout();
    const { output: stderr } = captureStderr();
    const program = makeRootProgram();
    registerLogoutCommand(program);
    await program.parseAsync(["node", "test", ...args]);
    return stderr();
  }

  it("revokes the access token with client_id alone, then removes the file", async () => {
    plantCredentials();
    fetchSpy.mockResolvedValue(new Response(null, { status: 200 }));

    const text = await run("logout");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe("https://quire.io/oauth/revoke");
    expect(init?.method).toBe("POST");
    const body = new URLSearchParams(String(init?.body));
    expect(body.get("token")).toBe("the-access-token");
    expect(body.get("client_id")).toBe(QUIRE_CLI_CLIENT_ID);
    expect(body.get("token_type_hint")).toBe("access_token");
    expect(body.has("client_secret")).toBe(false);
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    expect(existsSync(credentialsPath)).toBe(false);
    expect(text).toContain("Logged out");
    expect(text).toContain("revoked the access token");
    expect(text).toContain(`removed ${credentialsPath}`);
    // The app stays listed, and removing it signs out the other computers.
    expect(text).toContain("https://quire.io/apps");
    expect(text).toContain("other computers");
    expect(text).not.toContain("warning");
    expect(text.toLowerCase()).not.toContain("still valid");
  });

  it("sends the revoke to QUIRE_API_SERVER", async () => {
    plantCredentials();
    process.env.QUIRE_API_SERVER = "https://quire.example";
    fetchSpy.mockResolvedValue(new Response(null, { status: 200 }));

    await run("logout");

    expect(String(fetchSpy.mock.calls[0]![0])).toBe("https://quire.example/oauth/revoke");
  });

  it.each([
    ["the request rejects", () => Promise.reject(new TypeError("fetch failed"))],
    ["Quire answers 404", () => Promise.resolve(new Response("<html>Not Found</html>", { status: 404 }))],
    [
      "Quire answers 500",
      () => Promise.resolve(new Response(JSON.stringify({ error: "server_error" }), { status: 500 })),
    ],
  ])("still removes the file and warns when %s", async (_label, reply) => {
    plantCredentials();
    fetchSpy.mockImplementation(reply);

    const text = await run("logout");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(existsSync(credentialsPath)).toBe(false);
    expect(text).toContain(`Logged out — removed ${credentialsPath}.`);
    expect(text).not.toContain("revoked the access token");
    expect(text).toContain("warning: couldn't revoke the access token on the Quire server");
    expect(text).toContain("remove Quire CLI at https://quire.io/apps");
    // The failure detail is for --verbose only.
    expect(text).not.toContain("[debug]");
  });

  it("gives up after 10 s, still removes the file and warns", async () => {
    plantCredentials();
    // Run the real TimeoutError path, without waiting 10 s for it.
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => realTimeout(5));
    // A server that never answers: the fetch settles only when aborted.
    fetchSpy.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init!.signal!;
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );

    const text = await run("--verbose", "logout");

    expect(timeoutSpy).toHaveBeenCalledWith(10_000);
    expect(existsSync(credentialsPath)).toBe(false);
    expect(text).toContain(`Logged out — removed ${credentialsPath}.`);
    expect(text).toContain("warning: couldn't revoke the access token on the Quire server");
    expect(text).toContain("https://quire.io/apps");
    expect(text).toContain("token revocation failed: no reply within 10 s");
  });

  it("logs the reply's status with --verbose", async () => {
    plantCredentials();
    fetchSpy.mockResolvedValue(new Response("<html>Not Found</html>", { status: 404 }));

    const text = await run("--verbose", "logout");

    expect(text).toContain("[debug] token revocation failed: Quire token revocation failed: 404");
    expect(existsSync(credentialsPath)).toBe(false);
  });

  it.each([200, 500])("prints nothing with --quiet when Quire answers %i", async (status) => {
    plantCredentials();
    fetchSpy.mockResolvedValue(new Response(null, { status }));

    expect(await run("--quiet", "logout")).toBe("");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(existsSync(credentialsPath)).toBe(false);
  });

  it("sends no request and does not warn when there were no credentials to remove", async () => {
    const text = await run("logout");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(text).toContain("already logged out");
    // No revoke prompt when nothing was logged in.
    expect(text).not.toContain("https://quire.io/apps");
  });
});
