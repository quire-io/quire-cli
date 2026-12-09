import { existsSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

import { Command } from "commander";

import { ValidationError } from "../errors.js";
import type { GlobalOpts } from "../options.js";
import { createQuireClient } from "../quire-client.js";

/**
 * `quire download <url>` — download a file stored in Quire: an attachment of
 * a task, a comment or a project, or a file in a File custom field. Takes
 * the file's `url` as `task get --json` and `comment get --json` show it
 * (`https://quire.io/att/...`); api-client's `downloadFile` sends it to
 * GET /api/att/... with the signed-in user's token (Dec 9 2026 server
 * release, api-client 1.2.10).
 *
 * Saved under the file's own name in the current directory unless
 * --output names a path, as `project export --output` does; `-` writes the
 * bytes to stdout. The default name never overwrites a file that exists, as
 * an explicit --output does.
 */
export function registerDownloadCommand(program: Command): void {
  program
    .command("download <url>")
    .description(
      "Download a file stored in Quire: an attachment of a task, comment or project, or a file in a File field. <url> = the file's url, as 'task get --json' shows it. Saved under its own name in the current directory unless --output is set.",
    )
    .option("--output <file>", "Write to this path instead (overwrites it); '-' writes the bytes to stdout")
    .action(async (url: string, cmdOpts: { output?: string }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const file = await client.downloadFile(url);

      if (cmdOpts.output === "-") {
        process.stdout.write(file.bytes);
        return;
      }

      const path = cmdOpts.output ?? defaultPath(file.name);
      writeFileSync(path, file.bytes);

      const length = file.bytes.byteLength;
      if (root.json === true) {
        process.stdout.write(
          `${JSON.stringify({ path, name: file.name, contentType: file.contentType, length })}\n`,
        );
      } else if (root.quiet === true) {
        process.stdout.write(`${path}\n`);
      } else {
        process.stderr.write(`Wrote ${length} bytes to ${path}.\n`);
      }
    });
}

// The file's own name, in the current directory. Quire's names can't hold
// `/` or `\`; basename() keeps a path out all the same.
function defaultPath(name: string): string {
  const path = basename(name.replace(/\\/g, "/"));
  if (path === "" || path === "." || path === "..") {
    throw new ValidationError(`Can't save the file under its name "${name}"; pass --output <file>.`);
  }
  if (existsSync(path)) {
    const arg = /^[\w.\-]+$/.test(path) ? path : JSON.stringify(path);
    throw new ValidationError(`${path} already exists; pass --output <file> to choose a path, or --output ${arg} to overwrite it.`);
  }
  return path;
}
