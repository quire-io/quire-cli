/**
 * Builds the whole `quire` command tree.
 *
 * Kept separate from cli.ts — which is the executable entry point and runs
 * on import — so that tooling can construct the tree without invoking the
 * CLI. scripts/gen-coverage.ts walks the object this returns, which is what
 * keeps COVERAGE.md honest: the doc is generated from the same tree the CLI
 * actually registers, not a second hand-written list of it.
 */
import { Command } from "commander";

import { registerChatCommand } from "./commands/chat.js";
import { registerColorsCommand } from "./commands/colors.js";
import { registerCommentCommand } from "./commands/comment.js";
import { registerDashboardCommand } from "./commands/dashboard.js";
import { registerDocCommand } from "./commands/doc.js";
import { registerDownloadCommand } from "./commands/download.js";
import { registerInsightCommand } from "./commands/insight.js";
import { registerLoginCommand } from "./commands/login.js";
import { registerLogoutCommand } from "./commands/logout.js";
import { registerMineCommand } from "./commands/mine.js";
import { registerNotifyCommand } from "./commands/notify.js";
import { registerOrgCommand } from "./commands/org.js";
import { registerPartnerCommand } from "./commands/partner.js";
import { registerProjectCommand } from "./commands/project.js";
import { registerReminderCommand } from "./commands/reminder.js";
import { registerResolveCommand } from "./commands/resolve.js";
import { registerStatusCommand } from "./commands/status.js";
import { registerSublistCommand } from "./commands/sublist.js";
import { registerTagCommand } from "./commands/tag.js";
import { registerTaskCommand } from "./commands/task.js";
import { registerUndoCommand } from "./commands/undo.js";
import { registerUserCommand } from "./commands/user.js";
import { registerWhoamiCommand } from "./commands/whoami.js";
import { readVersion } from "./version.js";


export function buildProgram(): Command {
  const program = new Command();

  program
    .name("quire")
    .description("Command-line interface for the Quire API.")
    .version(readVersion(), "-v, --version", "Print the CLI version")
    .option("--verbose", "Enable verbose (debug) logging on stderr")
    .option("--json", "Emit raw API JSON (no human formatting)")
    .option("-q, --quiet", "Print only IDs (one per line) — designed for xargs pipelines")
    .option("--color-mode <mode>", "Color output mode: always|never|auto", "auto")
    .option(
      "--profile <name>",
      "Use a named credential profile (default: $QUIRE_PROFILE or 'default')",
    )
    .option("--yes", "Auto-confirm destructive prompts (required for non-interactive mutating commands)")
    .option("--no-truncate", "Disable per-cell truncation in human-readable tables");

  registerLoginCommand(program);
  registerLogoutCommand(program);
  registerWhoamiCommand(program);
  registerUserCommand(program);
  registerOrgCommand(program);
  registerProjectCommand(program);
  registerPartnerCommand(program);
  registerTaskCommand(program);
  registerMineCommand(program);
  registerTagCommand(program);
  registerSublistCommand(program);
  registerStatusCommand(program);
  registerCommentCommand(program);
  registerChatCommand(program);
  registerDocCommand(program);
  registerInsightCommand(program);
  registerDashboardCommand(program);
  registerReminderCommand(program);
  registerResolveCommand(program);
  registerDownloadCommand(program);
  registerColorsCommand(program);
  registerNotifyCommand(program);
  registerUndoCommand(program);

  program.addHelpText(
    "after",
    `
Auth:
  quire login                  Sign in via OAuth (loopback + PKCE)
  quire logout                 Remove local credentials (server-side token stays valid; revoke at quire.io/apps)
  quire whoami                 Show the signed-in user
  quire user get <oid>         Show one user by OID

Orgs / projects:
  quire org list               List your organizations
  quire org get <id>           Show one organization
  quire org update <id>        Update name / description / followers (--follower / --add-follower / --remove-follower)
  quire org limit <id>         Show API rate-limit usage for an organization
  quire project list           List projects you can see (or --org <id> to scope)
  quire project get <id>       Show one project
  quire project update <id>    Update name / description / dates / archive / public / followers (--follower / --add-follower / --remove-follower)
  quire project members <id>   List a project's members
  quire project export <id>    Export the project as CSV (default) or JSON (--format json [--output file])
                               --status active|completed exports only those tasks; --merge (CSV) puts a repeated column's values in one
                               --comments (CSV) adds each task's comments

Tasks (read):
  quire task list <project>    List tasks in a project ([--status active|completed|0-100])
  quire task get <id>          Show task details (id = OID, slug/#N, or URL)
  quire task tree <id>         Render the recursive subtree (default depth 3)
  quire task search <query>    Search tasks; scope with --project / --org / --folder; filter with --assignee / --follower / --tag / --source-ref
  quire task subtasks <id>     List a task's direct subtasks ([--status active|completed|0-100])
  quire task comments <id>     List a task's comments
  quire mine                   List tasks assigned to me; scope with --project / --inbox / --org / --all-orgs

Tasks (write):
  quire task create <project> --name "..."   Create a new task (--parent / --sibling+--position to nest; --assignee / --follower / --partner / --source-ref)
  quire task subtask <parent> --name "..."   Shorthand for "task create --parent"
  quire task update <id>                     Update fields: --name / --status / --priority / --add-tag / etc.
                                             Followers: --follower (full replace) / --add-follower / --remove-follower
                                             Follower values: OID, ID, email, 'me', 'app', or 'inherit' (the parent task's followers)
                                             --partner <team> / --source-ref <json> ('null' removes the source ref)
                                             --peekaboo [days|date] hides it ('false' shows it again); create / subtask take it too
  quire task complete <id> / uncomplete <id> Toggle status to 100 / 0
  quire task move <id> --to <id|root>        Re-parent within the same project
  quire task transfer <id> --to <project>    Cross-project transfer (--keep-tags / --keep-status / --invite)
  quire task dates <id> --start ... --due ... Set / clear dates (pass 'null' to clear)
  quire task peekaboo <id> [--days N | --reshow-at DATE | --show] Hide or un-hide a task
  quire task delete <id>                     Delete a task (prompts unless --yes)
  quire task undo-remove <oid>               Restore a deleted task
  quire task attach <id> <file>              Attach a file to a task ('-' = stdin; --filename / --content-type / --field optional)

Tasks (bulk):
  quire task bulk-create <project>     --from-file tasks.json   Create up to 300 tasks atomically (fewer on Free)
  quire task bulk-subtasks <parent>    --from-file tasks.json   Create up to 300 subtasks under one parent (fewer on Free)
  quire task bulk-update <project>     --from-file updates.json Update many tasks atomically (each item needs an oid)
  quire task bulk-delete <project>     --from-file ids.txt      Delete many (prompts unless --yes); refs one per line or JSON array
  quire task bulk-move <project>       --to <id|root> --from-file ids.txt
  quire task bulk-transfer <project>   --to <project> --from-file ids.txt
  quire task bulk-approve <project>    --state request|approve|reject|change --from-file ids.txt

Tasks (approval / timelogs / recurrence):
  quire task approve <id> --state ...           Set a task's approval state
                                                Add --comment <text|-|@file> [--comment-pinned / --comment-as-app] to post a companion comment
  quire task revoke-approval <id>               Revoke any approval state
  quire task timelog add <id>     --start --end [--user / --billable / --note]
  quire task timelog update <id>  --start --end [--new-start / --new-end / --note / ...]
  quire task timelog remove <id>  --start --end                                (prompts unless --yes)
  --recurrence-freq / --recurrence-interval / --recurrence-byweekday / --recurrence-until
                                                Add / clear recurrence on "task create" / "task subtask" / "task update"

Project metadata (approval categories):
  quire project approval-category add <project>          --id ... --name ... [--claimer / --approver]
  quire project approval-category update <project> <id>  [--name / --claimer / --approver / --claimers-anyone / --claimers-admins-only / ...]
  quire project approval-category remove <project> <id>  (prompts unless --yes)

Project metadata (custom-field definitions):
  quire project field add <project>          --name --type [--hidden / --private / --percent / --multiple / --clear-on-dup / --extra k=v]
  quire project field update <project> <name>  [--type / --hidden / --private / --no-private / --percent / --multiple / --extra k=v]
                                             Access: --view-member / --view-members-admins-only, --edit-member / --edit-members-admins-only,
                                             --locked; update also takes --view-members-anyone / --edit-members-anyone / --no-locked
  quire project field rename <project> <name> --new-name ...
  quire project field move <project> <name>   [--before <name>] [--to-end]
  quire project field remove <project> <name> (prompts unless --yes)
  quire insight field add <insight-oid>       --name --type [...]   (formula / lookup only)
  quire insight field {update / rename / move / remove}              (same flag shape as project field)

Project metadata (read):
  quire tag list <project>      List tags defined on a project (also: 'tag get <oid>')
  quire sublist list <project>  List sublists on a project (also: 'sublist get <oid>')
  quire status list <project>   List custom statuses on a project (also: 'status get <project> <value>')
  quire partner list <project>  List partner orgs (external teams) on a project
  quire partner get <oid>       Show one partner organization

Project metadata (write):
  quire tag create <project>      Create a tag (--name / --color)
  quire tag update <oid>          Update tag --name / --color
  quire tag delete <oid>          Delete a tag (prompts unless --yes)
  quire sublist create <project>      Create a sublist (--name / --description / --start / --due / --include / --all / --member / --members-admins-only / --private)
  quire sublist update <oid>          Update sublist (--name / --description / --start / --due / --archive / --unarchive / --private / --no-private)
  quire sublist add-task <oid> <task> Add a task, with its subtasks, to a sublist (--single: the task alone)
  quire sublist remove-task <oid> <task>  Remove a task, with its subtasks, from a sublist (--single: the task alone)
  quire sublist delete <oid>          Delete a sublist (prompts unless --yes)
  quire sublist undo-remove <oid>     Restore a deleted sublist
  quire status create <project>   Create a status (--name / --value / --color)
  quire status update <project> <value>  Update a status (--name / --color / --new-value)
  quire status delete <project> <value>  Delete a status (prompts unless --yes)

Comments / chats / docs / insights / dashboards (read):
  quire comment list <task>    List comments on a task (alias for "quire task comments"; also: 'comment get <oid>')
  quire chat list <project>    List chats / chat get <id> / chat comments <id>
  quire doc list <project>     List documents / doc get <id>
  quire insight list <owner>   List insights / insight get <id> ([--owner-type project|organization|folder|smart-folder])
  quire dashboard list <owner> List dashboards / dashboard get <id> ([--owner-type project|organization|folder|smart-folder])

Comments (write):
  quire comment add <task> --text "..."   Add a comment ('-' = stdin, '@file' = read file) [--pin / --as-app]
  quire comment update <oid>              Update --text and/or --pin / --unpin [--as-app]
  quire comment add-emoji <oid> <emoji...>     Add your reactions to a task or chat comment (emoji or shortcode: +1, tada, :heart:)
  quire comment remove-emoji <oid> <emoji...>  Remove your reactions
  quire comment attach <oid> <file>       Attach a file to a comment ('-' = stdin; --filename / --content-type optional)
  quire comment delete <oid>              Delete a comment (prompts unless --yes)

Chats / docs / insights / dashboards (write):
  quire chat create <project>             --name [--description / --partner / --follower / --member / --members-admins-only / --private]
  quire chat update <oid>                 [--name / --description / --archive / --unarchive / --private / --no-private / --follower / --add-follower / --remove-follower]
  quire chat delete <oid>                 (prompts unless --yes)
  quire chat undo-remove <oid>
  quire chat comment add <chat-id>        --text [--pin / --as-app]
  quire doc create <project>              --name [--description / --follower / --member / --members-admins-only / --private]
  quire doc update <oid>                  [--name / --description / --archive / --unarchive / --private / --no-private / --follower / --add-follower / --remove-follower]
  quire doc delete <oid>                  (prompts unless --yes)
  quire doc undo-remove <oid>
  quire insight create <owner>            --name [--owner-type / --id / --description / --icon-color / --image / --partner / --member / --private]
  quire insight update <oid>              [--name / --description / --icon-color / --image / --archive / --unarchive / --private / --no-private]
  quire insight delete <oid>              (prompts unless --yes)
  quire insight undo-remove <oid>
  quire insight run <oid>                 Run an insight and print the aggregated rows ([--group-by member|section] [--status active|completed|all])
  quire dashboard create <owner>          --name [--owner-type / --id / --description / --icon-color / --image / --partner / --member / --private]
  quire dashboard update <oid>            [--id / --name / --description / --icon-color / --image / --archive / --unarchive / --private / --no-private]
  quire dashboard delete <oid>            (prompts unless --yes)
  quire dashboard undo-remove <oid>

Reminders:
  quire reminder list <owner>    List reminders ([--owner-type project|organization|folder|smart-folder|task]; '-' = your Inbox)
                                 Filter with --timing standalone|anchored and --status active|all
                                 A project's list includes its tasks' reminders; ordered by OID, not fire time
  quire reminder get <oid>       Show one reminder
  quire reminder create <owner>  [--owner-type / --when / --lead / --name / --partner / --member / --recurrence-*]
                                 --when is required unless the task already has a start or due date (that supplies the fire time)
                                 --lead '<n>m' | '<n>d' | '<n>d@HH:mm', repeatable (max 30); omit for one notification at the fire time
  quire reminder update <oid>    [--when / --lead / --name / --clear-recurrence / --recurrence-*] ('null' clears --when / --name)
                                 Members and partner are create-only — recreate the reminder to change who can see it
  quire reminder delete <oid>    Delete permanently — no trash, no undo (prompts unless --yes)

Record visibility:
  --member <user>                Restrict a sublist / doc / chat / insight / dashboard / reminder to these users; repeat for multiple
  --members-admins-only          Restrict it to the owner's admins
                                 Omit both for every member of the owner. Create-only: cannot be changed after creation.
  --private / --no-private       Hide a sublist / doc / chat / insight / dashboard from guests and from visitors of a public
                                 project or share link. Only for one visible to every member; can be changed with update.

Generic undo:
  quire undo <kind> <oid>                 kind = task | chat | comment | dashboard | document | insight | sublist

URL resolver:
  quire resolve <url>          Paste any Quire URL, get the typed resource back

Files:
  quire download <url>         Download an attachment, or a file in a File field, by its url ('task get --json' shows it)
                               Saved under its own name here unless --output <file> ('-' = stdout)

Notifications:
  quire notify --message ...   Send an in-app notification to yourself ('-' / '@file' for stdin / file)

Reference:
  quire colors                 List Quire's 48-slot palette (code, hex, name)
`,
  );

  return program;
}
