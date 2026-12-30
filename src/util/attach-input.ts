import { basename } from "node:path";

import { CliError, ValidationError } from "../errors.js";
import { readBytesWithLimit } from "./read-sized.js";

// Cap attachments at 256 MiB. Quire takes a file as large as the plan allows,
// up to 5 GB (Dec 30 2026 server release), but the CLI can't send one safely:
// - The whole file is in memory, and `fetch` copies it: 256 MiB peaks at about
//   1 GB (1.4 GB from stdin), and 2 GiB fails in the socket write on macOS.
// - Node's `fetch` drops an upload with no response after 5 minutes, and only
//   the `undici` package can raise that. 256 MiB in 5 minutes takes 7 Mbit/s;
//   `explainUploadTimeout` words the failure on a slower connection.
// It also makes an accidental `attach <id> /var/log/system.log` fail fast.
const MAX_ATTACHMENT_BYTES = 256 * 1024 * 1024;

/** For the help of the attach commands. */
export const ATTACH_LIMIT_HELP =
  "Up to 256 MiB, or less if your plan's file limit is lower, and the upload must finish within 5 minutes.";

const CONTENT_TYPE_BY_EXT: Readonly<Record<string, string>> = {
  ".bmp": "image/bmp",
  ".csv": "text/csv",
  ".gif": "image/gif",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".tar": "application/x-tar",
  ".txt": "text/plain",
  ".webp": "image/webp",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".zip": "application/zip",
};

export interface AttachInput {
  filename: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface ResolveAttachOptions {
  /** Filename override; required when reading from stdin (`-`). */
  filename?: string;
  /** Content-Type override; falls back to extension-based guess, then `application/octet-stream`. */
  contentType?: string;
}

/**
 * Resolve a positional `<file>` argument into bytes + filename + content-type.
 *
 * `path = "-"` reads stdin to EOF; `--filename` is then required (we have no
 * path to derive it from). Otherwise the path is read with `readFileSync`
 * and the filename defaults to its `basename`.
 */
export async function resolveAttachInput(
  path: string,
  opts: ResolveAttachOptions = {},
): Promise<AttachInput> {
  if (path === "-" && opts.filename === undefined) {
    throw new ValidationError("--filename is required when reading attachment data from stdin (`-`).");
  }
  const bytes = await readBytesWithLimit(path, MAX_ATTACHMENT_BYTES, "Attachment");
  const filename = path === "-"
    ? (opts.filename as string)
    : opts.filename ?? basename(path);

  validateFilename(filename);

  const contentType = opts.contentType ?? guessContentType(filename);
  return { filename, bytes, contentType };
}

// Reject a filename before we send it to the server. Defense-in-depth on
// top of whatever the server itself validates: catch the obvious
// path-traversal / control-char shapes here so failures surface as a
// clean ValidationError instead of a confusing 4xx round-trip.
function validateFilename(filename: string): void {
  if (filename.length === 0) {
    throw new ValidationError("Attachment filename cannot be empty.");
  }
  if (filename === "." || filename === "..") {
    throw new ValidationError(`Attachment filename "${filename}" is not allowed.`);
  }
  // Path separators (POSIX `/`, Windows `\`) and ASCII control characters
  // (0x00–0x1f, including NUL — null bytes are a string-truncation classic
  // for downstream C-based consumers).
  const bad = filename.match(/[\x00-\x1f/\\]/);
  if (bad) {
    const ch = bad[0] as string;
    const code = ch.charCodeAt(0);
    const display = code < 0x20 ? `\\x${code.toString(16).padStart(2, "0")}` : ch;
    throw new ValidationError(
      `Attachment filename contains a disallowed character "${display}" — got "${filename}".`,
    );
  }
}

/**
 * `.catch()` handler of an upload: `fetch` rejects with a bare "fetch failed"
 * when its 5 minutes are up. Any other error is rethrown as is.
 */
export function explainUploadTimeout(err: unknown): never {
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  if (cause?.code === "UND_ERR_HEADERS_TIMEOUT") {
    throw new CliError(
      "The upload didn't finish within 5 minutes, the most the CLI can wait. Try a faster connection or a smaller file, or attach it in the Quire app.",
    );
  }
  throw err;
}

function guessContentType(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  const ext = filename.slice(dot).toLowerCase();
  return CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream";
}
