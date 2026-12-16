import { revokeToken } from "@quire-io/api-client";
import { Command } from "commander";

import { getApiServer, resolveConfigPaths } from "../config.js";
import { deleteCredentials, readCredentials } from "../credentials.js";
import { createLogger } from "../log.js";
import { QUIRE_CLI_CLIENT_ID } from "../oauth/config.js";

interface GlobalOpts {
  verbose?: boolean;
  quiet?: boolean;
  colorMode?: "always" | "never" | "auto";
  profile?: string;
}

/** How long `logout` waits for Quire to revoke the token before giving up. */
const REVOKE_TIMEOUT_MS = 10_000;

const APPS_URL = "https://quire.io/apps";

export function registerLogoutCommand(program: Command): void {
  program
    .command("logout")
    .description(
      `Revoke this computer's access token on the Quire server and delete the local credentials file. Quire CLI stays listed at ${APPS_URL}, and signed in on your other computers; removing it there signs them all out.`,
    )
    .action(async () => {
      const root = program.opts<GlobalOpts>();
      const log = createLogger({ verbose: root.verbose === true, color: root.colorMode });

      const stored = readCredentials(root.profile);
      const { credentialsPath } = resolveConfigPaths(root.profile);

      if (!stored) {
        if (root.quiet !== true) {
          log.info(`No credentials found at ${credentialsPath} — already logged out.`);
        }
        return;
      }

      // Best effort: whatever happens to the revoke, the local file goes.
      // A PKCE access token is revoked with client_id alone, so no secret.
      const apiServer = getApiServer();
      let revoked = false;
      try {
        log.debug(`revoking the access token at ${apiServer}/oauth/revoke`);
        await revokeToken({
          apiServer,
          clientId: QUIRE_CLI_CLIENT_ID,
          token: stored.accessToken,
          tokenTypeHint: "access_token",
          signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
        });
        revoked = true;
      } catch (err) {
        log.debug(`token revocation failed: ${describeRevokeError(err)}`);
      }

      deleteCredentials(root.profile);
      if (root.quiet === true) return;

      if (revoked) {
        log.info(`Logged out — revoked the access token on the Quire server and removed ${credentialsPath}.`);
        log.info(
          `Quire CLI stays listed at ${APPS_URL}, and signed in on your other computers. Removing it there signs them all out.`,
        );
      } else {
        log.info(`Logged out — removed ${credentialsPath}.`);
        log.warn(
          `couldn't revoke the access token on the Quire server, so it may still work. To revoke it, remove Quire CLI at ${APPS_URL}; that signs out your other computers too.`,
        );
      }
    });
}

// What `--verbose` logs for a failed revoke: the HTTP status from
// revokeToken's message, the timeout, or the network error and its cause.
function describeRevokeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === "TimeoutError") return `no reply within ${REVOKE_TIMEOUT_MS / 1000} s`;
  const cause = err.cause;
  return cause instanceof Error ? `${err.message} (${cause.message})` : err.message;
}
