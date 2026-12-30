import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ATTACH_LIMIT_HELP, explainUploadTimeout, resolveAttachInput } from "../../../src/util/attach-input.js";

describe("resolveAttachInput", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "quire-attach-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads bytes from a path and derives filename + content-type from the extension", async () => {
    const path = join(dir, "report.pdf");
    writeFileSync(path, Buffer.from([0x25, 0x50, 0x44, 0x46])); // %PDF
    const r = await resolveAttachInput(path);
    expect(r.filename).toBe("report.pdf");
    expect(r.contentType).toBe("application/pdf");
    expect(Buffer.from(r.bytes).toString("hex")).toBe("25504446");
  });

  it("falls back to application/octet-stream for unknown extensions", async () => {
    const path = join(dir, "snapshot.bin");
    writeFileSync(path, "x");
    const r = await resolveAttachInput(path);
    expect(r.contentType).toBe("application/octet-stream");
  });

  it("honors --filename and --content-type overrides", async () => {
    const path = join(dir, "blob.dat");
    writeFileSync(path, "x");
    const r = await resolveAttachInput(path, { filename: "renamed.txt", contentType: "text/x-custom" });
    expect(r.filename).toBe("renamed.txt");
    expect(r.contentType).toBe("text/x-custom");
  });

  it("rejects filenames containing '/'", async () => {
    const path = join(dir, "ok.txt");
    writeFileSync(path, "x");
    await expect(
      resolveAttachInput(path, { filename: "sub/dir/file.txt" }),
    ).rejects.toThrow(/disallowed character "\/"/);
  });

  it("rejects filenames containing backslash (Windows path separator)", async () => {
    const path = join(dir, "ok.txt");
    writeFileSync(path, "x");
    await expect(
      resolveAttachInput(path, { filename: "sub\\dir\\file.txt" }),
    ).rejects.toThrow(/disallowed character "\\"/);
  });

  it("rejects filenames containing a NUL byte", async () => {
    const path = join(dir, "ok.txt");
    writeFileSync(path, "x");
    await expect(
      resolveAttachInput(path, { filename: "evil\x00.txt" }),
    ).rejects.toThrow(/disallowed character "\\x00"/);
  });

  it("rejects filenames containing other ASCII control characters", async () => {
    const path = join(dir, "ok.txt");
    writeFileSync(path, "x");
    await expect(
      resolveAttachInput(path, { filename: "a\nb.txt" }),
    ).rejects.toThrow(/disallowed character "\\x0a"/);
  });

  it("rejects '.' and '..' as filenames", async () => {
    const path = join(dir, "ok.txt");
    writeFileSync(path, "x");
    await expect(resolveAttachInput(path, { filename: "." })).rejects.toThrow(
      /not allowed/,
    );
    await expect(resolveAttachInput(path, { filename: ".." })).rejects.toThrow(
      /not allowed/,
    );
  });

  it("requires --filename when reading from stdin", async () => {
    await expect(resolveAttachInput("-")).rejects.toThrow(/--filename is required/);
  });

  it("rejects a file over 256 MiB before reading it, and the help names the limit", async () => {
    const path = join(dir, "video.bin");
    writeFileSync(path, "");
    truncateSync(path, 256 * 1024 * 1024 + 1); // sparse
    await expect(resolveAttachInput(path)).rejects.toMatchObject({
      name: "ValidationError",
      message: expect.stringMatching(/cap: 256\.0 MiB/),
    });
    expect(ATTACH_LIMIT_HELP).toContain("256 MiB");
  });

  it("takes a file over the former 100 MiB cap", async () => {
    const path = join(dir, "video.bin");
    writeFileSync(path, "");
    truncateSync(path, 100 * 1024 * 1024 + 1);
    const r = await resolveAttachInput(path);
    expect(r.bytes.byteLength).toBe(100 * 1024 * 1024 + 1);
  });
});

describe("explainUploadTimeout", () => {
  it("words fetch's 5-minute timeout", () => {
    const err = new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
    expect(() => explainUploadTimeout(err)).toThrow(/didn't finish within 5 minutes/);
  });

  it("rethrows any other error as is", () => {
    for (const err of [
      new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }),
      new Error("Quire API error 413 (content too large)"),
    ]) {
      let thrown: unknown;
      try {
        explainUploadTimeout(err);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBe(err);
    }
  });
});
