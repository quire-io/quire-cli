import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/quire-client.js", () => ({
  createQuireClient: vi.fn(),
}));

import { registerDownloadCommand } from "../../../src/commands/download.js";
import { createQuireClient } from "../../../src/quire-client.js";
import { captureStderr, captureStdout, makeRootProgram } from "./_helpers.js";

const mockedFactory = vi.mocked(createQuireClient);

const URL = "https://quire.io/att/Ta/oid-t1/k3y/My%20Report.pdf";
const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);

describe("download command", () => {
  let dir: string;
  let cwd: string;
  let downloadFile: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "quire-download-cmd-"));
    cwd = process.cwd();
    process.chdir(dir);
    downloadFile = vi.fn().mockResolvedValue({
      status: 200,
      bytes: BYTES,
      contentType: "application/pdf",
      name: "My Report.pdf",
      contentRange: null,
      etag: '"e"',
      lastModified: null,
    });
    mockedFactory.mockReturnValue({ downloadFile } as never);
  });

  afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  async function run(...args: string[]): Promise<void> {
    const program = makeRootProgram();
    registerDownloadCommand(program);
    await program.parseAsync(["node", "test", ...args]);
  }

  it("saves the file under its own name in the current directory", async () => {
    const err = captureStderr();
    await run("download", URL);
    expect(downloadFile).toHaveBeenCalledWith(URL);
    expect(new Uint8Array(readFileSync(join(dir, "My Report.pdf")))).toEqual(BYTES);
    expect(err.output()).toBe("Wrote 6 bytes to My Report.pdf.\n");
  });

  it("won't overwrite a file of that name, unless --output names it", async () => {
    writeFileSync(join(dir, "My Report.pdf"), "old");
    await expect(run("download", URL)).rejects.toThrow(
      `My Report.pdf already exists; pass --output <file> to choose a path, or --output "My Report.pdf" to overwrite it.`,
    );
    expect(readFileSync(join(dir, "My Report.pdf"), "utf8")).toBe("old");

    captureStderr();
    await run("download", URL, "--output", "My Report.pdf");
    expect(new Uint8Array(readFileSync(join(dir, "My Report.pdf")))).toEqual(BYTES);
  });

  it("keeps a path out of the name", async () => {
    downloadFile.mockResolvedValueOnce({
      status: 200, bytes: BYTES, contentType: null, name: "../../etc/x.pdf",
      contentRange: null, etag: null, lastModified: null,
    });
    captureStderr();
    await run("download", URL);
    expect(new Uint8Array(readFileSync(join(dir, "x.pdf")))).toEqual(BYTES);
  });

  it("--output - writes the bytes to stdout", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await run("download", URL, "--output", "-");
    expect(out).toHaveBeenCalledTimes(1);
    expect(out.mock.calls[0]![0]).toEqual(BYTES);
  });

  it("--json prints the path, name, type and length; --quiet the path", async () => {
    const out = captureStdout();
    await run("--json", "download", URL, "--output", "a.pdf");
    expect(JSON.parse(out.output())).toEqual({
      path: "a.pdf",
      name: "My Report.pdf",
      contentType: "application/pdf",
      length: 6,
    });

    out.writes.length = 0;
    await run("--quiet", "download", URL, "--output", "b.pdf");
    expect(out.output()).toBe("b.pdf\n");
  });
});
