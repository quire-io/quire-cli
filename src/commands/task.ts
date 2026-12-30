import { Command } from "commander";
import type { QuireApproval, QuireTask, QuireTaskSearchParams, QuireTimelog, FormulaValue } from "@quire-io/api-client";
import { evaluateTaskFormulaFields, loadProjectTasksForFormula, QureDuration } from "@quire-io/api-client";

import { ValidationError } from "../errors.js";
import type { GlobalOpts } from "../options.js";
import { TASK_GET_FIELDS, TASK_LIST_COLUMNS } from "../output/columns.js";
import { COMMENT_COLUMNS } from "../output/comments.js";
import { renderList, renderObject } from "../output/render.js";
import { printTable } from "../output/table.js";
import { createQuireClient } from "../quire-client.js";
import { ATTACH_LIMIT_HELP, explainUploadTimeout, resolveAttachInput } from "../util/attach-input.js";
import { readBulkItems, readBulkRefs } from "../util/bulk-input.js";
import { confirmDestructive } from "../util/confirm.js";
import { withCreator, withCreatorInItems } from "../util/followers.js";
import { parsePeekaboo, parsePeekabooDays, parsePeekabooReshowAt } from "../util/peekaboo.js";
import { parseRecurrence } from "../util/recurrence.js";
import type { RecurrenceFlags } from "../util/recurrence.js";
import { addDateFilterOptions, dateFilterParams, parseStatus, STATUS_HELP } from "../util/search-filters.js";
import type { DateFilterFlags } from "../util/search-filters.js";
import { resolveSourceRef } from "../util/source-ref.js";
import { resolveTaskOid } from "../util/task-id.js";
import { resolveTextInput } from "../util/text-input.js";

/**
 * Shared help-text fragment for the follower flags. Quire's follower value
 * grammar is wider than the assignee one: besides a user OID / ID / email it
 * takes `me`, `app` (with the `app|team` / `app|team|channel` / `app|/path`
 * hook-path forms), and the task-only `inherit`. See the Followers section of
 * the api-client README.
 */
const FOLLOWER_VALUE_HINT = "OID, ID, email, 'me', 'app', or 'inherit'";

// The example puts `text` first: since the Oct 30 2026 server release Quire
// rejects as "too big" a sourceRef where a nested object or list comes before
// a key with a string value, however small.
const SOURCE_REF_HELP =
  `JSON object stored with the task: 'text' is the Markdown Quire shows as its source line, and your app's data goes under a key named after it, e.g. '{"text":"From [issue 42](https://…)","github":{"issue":42}}'. '-' for stdin or '@file'`;
const PARTNER_HELP = "Share the task with one of the project's external teams (name or OID)";
const PEEKABOO_HELP =
  "Hide the task (peekaboo): with no value indefinitely, for a number of days (1-10000), or until a date (6 AM that day in your Quire time zone) or an ISO 8601 date and time";

const ATTACHMENT_FIELDS = [
  { label: "Name", get: (a: { name: string }) => a.name },
  { label: "URL", get: (a: { url: string }) => a.url },
  { label: "Length", get: (a: { length: number }) => String(a.length) },
  { label: "Created at", get: (a: { createdAt?: string }) => a.createdAt },
];

/** Adds the four shared `--recurrence-*` options to a command. */
function addRecurrenceOptions(cmd: Command): Command {
  return cmd
    .option("--recurrence-freq <freq>", "Recurrence: daily | weekly | monthly | yearly")
    .option("--recurrence-interval <n>", "Recurrence: positive integer, every N freq-units (default 1)")
    .option("--recurrence-byweekday <days>", "Recurrence: comma-separated day numbers 0-6 (0=Sun)")
    .option("--recurrence-until <date>", "Recurrence: ISO 8601 / YYYY-MM-DD end date");
}

const APPROVAL_FIELDS = [
  { label: "State", get: (a: QuireApproval) => a.state },
  { label: "Category", get: (a: QuireApproval) => a.category || "(default)" },
  { label: "Requester", get: (a: QuireApproval) => a.requesterRef?.id ?? a.requester },
  { label: "Approver", get: (a: QuireApproval) => a.approverRef?.id ?? a.approver },
];

const TIMELOG_COLUMNS = [
  { header: "START", get: (t: QuireTimelog) => t.start },
  { header: "END", get: (t: QuireTimelog) => t.end },
  { header: "USER", get: (t: QuireTimelog) => t.user.name ?? t.user.id ?? t.user.oid },
  { header: "BILLABLE", get: (t: QuireTimelog) => (t.billable === true ? "yes" : "") },
  { header: "NOTE", get: (t: QuireTimelog) => (t.note ?? "").replace(/\s+/g, " ").trim() },
];

type BulkResultRow = null | {
  oid: string;
  id?: number | string;
  name?: string;
  nameText?: string;
  status?: { name: string };
};

/**
 * Bulk endpoints can return mixed shapes: full `QuireTask` (with --return
 * full / when the server happens to send it), `{oid, id?}` compact rows,
 * or `null` for items that failed individually inside an atomic call. One
 * column set covers all three; absent fields render as empty cells.
 */
// Server-side dry-run rolls back inside a transaction — the result payload
// matches a real call's shape but no DB changes persist. Surface that on
// stderr so the user can't miss it; stderr keeps `--quiet` OID piping and
// `--json` stdout streams undisturbed.
function noteDryRun(): void {
  process.stderr.write("Dry run — no changes were persisted.\n");
}

function renderBulkResults(results: readonly unknown[], root: GlobalOpts): void {
  if (root.json === true) {
    process.stdout.write(`${JSON.stringify(results)}\n`);
    return;
  }
  if (root.quiet === true) {
    for (const r of results) {
      const oid = (r as { oid?: string } | null)?.oid;
      process.stdout.write(`${oid ?? ""}\n`);
    }
    return;
  }
  const rows = results as readonly BulkResultRow[];
  printTable(rows, [
    { header: "ID", get: (r) => (r?.id !== undefined ? `#${r.id}` : "") },
    { header: "NAME", get: (r) => (r ? (r.nameText ?? r.name ?? "") : "") },
    { header: "STATUS", get: (r) => r?.status?.name ?? "" },
    { header: "OID", get: (r) => (r ? r.oid : "(failed)") },
  ]);
}

interface ListOpts {
  limit?: string;
  cursor?: string;
  status?: string;
}

interface TreeOpts {
  depth: string;
}

interface SearchOpts extends DateFilterFlags {
  project?: string;
  org?: string;
  folder?: string;
  mine?: boolean;
  assignee?: string;
  follower?: string;
  tag?: string;
  status?: string;
  priority?: string;
  sourceRef?: string;
  limit?: string;
}

function parseLimit(input: string | undefined): number | "no" | undefined {
  if (input === undefined) return undefined;
  if (input === "no") return "no";
  const n = Number.parseInt(input, 10);
  if (!Number.isInteger(n) || n <= 0) {
    throw new ValidationError(`--limit must be a positive integer or 'no'; got "${input}"`);
  }
  return n;
}

export function registerTaskCommand(program: Command): void {
  const task = program.command("task").description("Quire tasks.");

  task
    .command("list <project>")
    .description("List tasks in a project. <project> = OID, slug, or URL.")
    .option("--limit <n>", "Page size; positive integer or 'no' for unlimited.")
    .option("--cursor <token>", "Cursor token from a previous page (Apr 2026 cursor pagination).")
    // Filtered server-side before paging, so a page still holds `--limit`
    // tasks while that many match; the same goes for `task subtasks`.
    .option("--status <status>", STATUS_HELP)
    .action(async (project: string, cmdOpts: ListOpts) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const status = parseStatus(cmdOpts.status);
      const oid = await client.resolveProjectOid(project);
      const tasks = await client.listTasks(oid, {
        limit: parseLimit(cmdOpts.limit),
        cursor: cmdOpts.cursor,
        ...(status !== undefined ? { status } : {}),
      });
      renderList(tasks, root, { columns: TASK_LIST_COLUMNS, toId: (t) => t.oid });
    });

  task
    .command("get <id>")
    .description("Show task details. <id> = OID, project-slug/#408, or full URL.")
    .action(async (id: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const t = await client.getTask(oid);
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("tree <id>")
    .description("Render the recursive subtree under a task.")
    .option("--depth <n>", "Tree depth; positive integer (default 3) or 'full'.", "3")
    .action(async (id: string, cmdOpts: TreeOpts) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const depth = cmdOpts.depth === "full" ? "full" : Number.parseInt(cmdOpts.depth, 10);
      if (depth !== "full" && (!Number.isInteger(depth) || depth <= 0)) {
        throw new ValidationError(`--depth must be a positive integer or 'full'; got "${cmdOpts.depth}"`);
      }
      const tree = await client.listTaskTree(oid, { depth });

      if (root.json === true) {
        process.stdout.write(`${JSON.stringify(tree)}\n`);
        return;
      }
      if (root.quiet === true) {
        const visit = (nodes: typeof tree): void => {
          for (const node of nodes) {
            process.stdout.write(`${node.oid}\n`);
            if (node.tasks) visit(node.tasks);
          }
        };
        visit(tree);
        return;
      }
      const printNodes = (nodes: typeof tree, level: number): void => {
        for (const node of nodes) {
          const name = node.nameText ?? node.name;
          const cropped = node.cropped ? "  …(cropped)" : "";
          process.stdout.write(`${"  ".repeat(level)}#${node.id}  ${name}${cropped}\n`);
          if (node.tasks) printNodes(node.tasks, level + 1);
        }
      };
      printNodes(tree, 0);
    });

  const search = task
    .command("search [query]")
    .description("Search tasks by text and filters, subtasks included. Scope with --project, --org, or --folder (one is required). [query] may be left out when a filter is given: `task search --project <p> --status completed --toggled thisWeek`.")
    .option("--project <id>", "Search within one project.")
    .option("--org <id>", "Search within one organization (no project required).")
    .option("--folder <id>", "Search within one folder OID.")
    .option("--mine", "Restrict to tasks assigned to me.")
    .option("--assignee <user>", "Filter by assignee (OID, id, or email).")
    .option("--follower <user>", "Filter by follower (OID, id, or email).")
    .option("--tag <tag>", "Filter by tag.")
    .option("--status <status>", `${STATUS_HELP} 'completed' and 100 include custom completed statuses.`)
    .option("--priority <priority>", "Filter: low / medium / high / urgent or -1 / 0 / 1 / 2.")
    .option("--source-ref <key>", "Only tasks whose source ref has this key, such as an app's name.");
  addDateFilterOptions(search)
    .option("--limit <n>", "Page size.")
    .action(async (query: string | undefined, cmdOpts: SearchOpts) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const status = parseStatus(cmdOpts.status);
      const text = query?.trim();
      const filters: QuireTaskSearchParams = {
        ...(text ? { text } : {}),
        ...(cmdOpts.mine ? { mine: true } : {}),
        ...(cmdOpts.assignee ? { assignee: cmdOpts.assignee } : {}),
        ...(cmdOpts.follower ? { follower: cmdOpts.follower } : {}),
        ...(cmdOpts.tag ? { tag: cmdOpts.tag } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(cmdOpts.priority ? { priority: cmdOpts.priority } : {}),
        ...(cmdOpts.sourceRef ? { sourceRef: cmdOpts.sourceRef } : {}),
        ...dateFilterParams(cmdOpts),
      };
      // A search with neither would match every task in the scope.
      if (Object.keys(filters).length === 0) {
        throw new ValidationError(
          "`task search` needs a query or at least one filter, such as --status, --mine, --assignee, --tag or --due.",
        );
      }
      const params: QuireTaskSearchParams = {
        ...filters,
        ...(cmdOpts.limit ? { limit: parseLimit(cmdOpts.limit) } : {}),
      };

      let tasks;
      if (cmdOpts.project) {
        const oid = await client.resolveProjectOid(cmdOpts.project);
        tasks = await client.searchTasks(oid, params);
      } else if (cmdOpts.org) {
        const oid = await client.resolveOrgOid(cmdOpts.org);
        tasks = await client.searchTasksInOrganization(oid, params);
      } else if (cmdOpts.folder) {
        tasks = await client.searchTasksInFolder(cmdOpts.folder, params);
      } else {
        throw new ValidationError("`task search` requires one of --project, --org, or --folder.");
      }

      renderList(tasks, root, { columns: TASK_LIST_COLUMNS, toId: (t) => t.oid });
    });

  task
    .command("subtasks <id>")
    .description("List a task's direct subtasks.")
    .option("--limit <n>", "Page size.")
    .option("--cursor <token>", "Cursor from a previous page.")
    .option("--status <status>", STATUS_HELP)
    .action(async (id: string, cmdOpts: ListOpts) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const status = parseStatus(cmdOpts.status);
      const oid = await resolveTaskOid(client, id);
      const subs = await client.listSubtasks(oid, {
        limit: parseLimit(cmdOpts.limit),
        cursor: cmdOpts.cursor,
        ...(status !== undefined ? { status } : {}),
      });
      renderList(subs, root, { columns: TASK_LIST_COLUMNS, toId: (t) => t.oid });
    });

  task
    .command("comments <id>")
    .description("List a task's comments.")
    .action(async (id: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const comments = await client.getTaskComments(oid);
      renderList(comments, root, { columns: COMMENT_COLUMNS, toId: (c) => c.oid });
    });

  // -------- Write commands (Phase 5.1) --------

  // Accumulator for repeated CLI flags (e.g. `--tag a --tag b` → ["a","b"]).
  const append = (val: string, prev: string[] | undefined): string[] => [...(prev ?? []), val];

  function parseCustomFields(pairs: string[] | undefined): Record<string, string> | undefined {
    if (!pairs?.length) return undefined;
    const result: Record<string, string> = {};
    for (const pair of pairs) {
      const eq = pair.indexOf("=");
      if (eq <= 0) {
        throw new ValidationError(`Invalid --custom-field "${pair}". Expected key=value.`);
      }
      result[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
    return result;
  }

  function parsePosition(input: string | undefined, allowed: ReadonlyArray<"parent" | "before" | "after">): "parent" | "before" | "after" | undefined {
    if (input === undefined) return undefined;
    if (!(allowed as readonly string[]).includes(input)) {
      throw new ValidationError(`--position must be one of ${allowed.join(", ")}; got "${input}"`);
    }
    return input as "parent" | "before" | "after";
  }

  addRecurrenceOptions(task
    .command("create <project>")
    .description("Create a task in a project. Combine with --parent or --sibling+--position to nest / position.")
    .requiredOption("--name <name>", "Task name (required)")
    .option("--description <text>", "Task description")
    .option("--priority <priority>", "low|medium|high|urgent")
    .option("--due <date>", "Due date (YYYY-MM-DD or ISO 8601)")
    .option("--start <date>", "Start date")
    .option("--assignee <user>", "Assignee (OID, id, or email); repeat for multiple", append, [] as string[])
    .option("--follower <user>", `Follower (${FOLLOWER_VALUE_HINT}); repeat for multiple. You follow the new task either way`, append, [] as string[])
    .option("--tag <tag>", "Tag; repeat for multiple", append, [] as string[])
    .option("--partner <team>", PARTNER_HELP)
    .option("--source-ref <json>", SOURCE_REF_HELP)
    .option("--peekaboo [when]", PEEKABOO_HELP)
    .option("--parent <id>", "Create as a subtask of this parent task")
    .option("--sibling <id>", "Create relative to this sibling task (use with --position)")
    .option("--position <pos>", "Used with --sibling: 'before' or 'after'"))
    .action(async (project: string, cmdOpts: {
      name: string; description?: string; priority?: string; due?: string; start?: string;
      assignee?: string[]; follower?: string[]; tag?: string[]; partner?: string; sourceRef?: string;
      peekaboo?: string | true; parent?: string; sibling?: string; position?: string;
    } & RecurrenceFlags) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });

      if (cmdOpts.parent !== undefined && cmdOpts.sibling !== undefined) {
        throw new ValidationError("Cannot combine --parent and --sibling.");
      }

      const recurrence = parseRecurrence(cmdOpts);
      const peekaboo = cmdOpts.peekaboo !== undefined ? parsePeekaboo(cmdOpts.peekaboo, "--peekaboo") : undefined;
      const sourceRef = cmdOpts.sourceRef !== undefined ? await resolveSourceRef(cmdOpts.sourceRef) : undefined;
      const body = {
        name: cmdOpts.name,
        ...(cmdOpts.description !== undefined ? { description: cmdOpts.description } : {}),
        ...(cmdOpts.priority !== undefined ? { priority: cmdOpts.priority } : {}),
        ...(cmdOpts.due !== undefined ? { due: cmdOpts.due } : {}),
        ...(cmdOpts.start !== undefined ? { start: cmdOpts.start } : {}),
        ...((cmdOpts.assignee?.length ?? 0) > 0 ? { assignees: cmdOpts.assignee } : {}),
        followers: withCreator(cmdOpts.follower),
        ...((cmdOpts.tag?.length ?? 0) > 0 ? { tags: cmdOpts.tag } : {}),
        ...(cmdOpts.partner !== undefined ? { partner: cmdOpts.partner } : {}),
        ...(sourceRef !== undefined ? { sourceRef } : {}),
        ...(peekaboo !== undefined ? { peekaboo } : {}),
        ...(recurrence !== undefined ? { recurrence } : {}),
      };

      let created: QuireTask;
      if (cmdOpts.parent !== undefined) {
        const parentOid = await resolveTaskOid(client, cmdOpts.parent);
        created = await client.createSubtask(parentOid, body);
      } else if (cmdOpts.sibling !== undefined) {
        const pos = parsePosition(cmdOpts.position, ["before", "after"]);
        if (pos !== "before" && pos !== "after") {
          throw new ValidationError("--sibling requires --position before|after.");
        }
        const siblingOid = await resolveTaskOid(client, cmdOpts.sibling);
        created = await client.createTaskRelative(siblingOid, body, pos);
      } else {
        const projectOid = await client.resolveProjectOid(project);
        created = await client.createTask(projectOid, body);
      }

      renderObject(created, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  addRecurrenceOptions(task
    .command("subtask <parent-id>")
    .description("Create a subtask of an existing task. Alias for `task create --parent`.")
    .requiredOption("--name <name>", "Task name (required)")
    .option("--description <text>")
    .option("--priority <priority>", "low|medium|high|urgent")
    .option("--due <date>")
    .option("--start <date>")
    .option("--assignee <user>", "Repeat for multiple", append, [] as string[])
    .option("--follower <user>", `Follower (${FOLLOWER_VALUE_HINT}); repeat for multiple. You follow the new task either way`, append, [] as string[])
    .option("--tag <tag>", "Repeat for multiple", append, [] as string[])
    .option("--partner <team>", PARTNER_HELP)
    .option("--source-ref <json>", SOURCE_REF_HELP)
    .option("--peekaboo [when]", PEEKABOO_HELP))
    .action(async (parentId: string, cmdOpts: {
      name: string; description?: string; priority?: string; due?: string; start?: string;
      assignee?: string[]; follower?: string[]; tag?: string[]; partner?: string; sourceRef?: string;
      peekaboo?: string | true;
    } & RecurrenceFlags) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const recurrence = parseRecurrence(cmdOpts);
      const peekaboo = cmdOpts.peekaboo !== undefined ? parsePeekaboo(cmdOpts.peekaboo, "--peekaboo") : undefined;
      const parentOid = await resolveTaskOid(client, parentId);
      const sourceRef = cmdOpts.sourceRef !== undefined ? await resolveSourceRef(cmdOpts.sourceRef) : undefined;
      const t = await client.createSubtask(parentOid, {
        name: cmdOpts.name,
        ...(cmdOpts.description !== undefined ? { description: cmdOpts.description } : {}),
        ...(cmdOpts.priority !== undefined ? { priority: cmdOpts.priority } : {}),
        ...(cmdOpts.due !== undefined ? { due: cmdOpts.due } : {}),
        ...(cmdOpts.start !== undefined ? { start: cmdOpts.start } : {}),
        ...((cmdOpts.assignee?.length ?? 0) > 0 ? { assignees: cmdOpts.assignee } : {}),
        followers: withCreator(cmdOpts.follower),
        ...((cmdOpts.tag?.length ?? 0) > 0 ? { tags: cmdOpts.tag } : {}),
        ...(cmdOpts.partner !== undefined ? { partner: cmdOpts.partner } : {}),
        ...(sourceRef !== undefined ? { sourceRef } : {}),
        ...(peekaboo !== undefined ? { peekaboo } : {}),
        ...(recurrence !== undefined ? { recurrence } : {}),
      });
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  addRecurrenceOptions(task
    .command("update <id>")
    .description("Update task fields. Pass any subset of flags.")
    .option("--name <name>")
    .option("--description <text>")
    .option("--status <value>", "Numeric 0-100 (see `quire status list`)")
    .option("--priority <priority>", "low|medium|high|urgent")
    .option("--due <date>")
    .option("--start <date>")
    .option("--add-tag <tag>", "Repeat for multiple", append, [] as string[])
    .option("--remove-tag <tag>", "Repeat for multiple", append, [] as string[])
    .option("--add-assignee <user>", "Repeat for multiple", append, [] as string[])
    .option("--remove-assignee <user>", "Repeat for multiple", append, [] as string[])
    .option("--follower <user>", `Replace the full follower list (${FOLLOWER_VALUE_HINT}); repeat for multiple`, append, [] as string[])
    .option("--add-follower <user>", `Add follower; repeat for multiple. 'inherit' pulls in the parent task's followers`, append, [] as string[])
    .option("--remove-follower <user>", `Remove follower; repeat for multiple. 'inherit' drops the ones inherited from the parent`, append, [] as string[])
    .option("--add-successor <id>", "Repeat for multiple", append, [] as string[])
    .option("--remove-successor <id>", "Repeat for multiple", append, [] as string[])
    .option("--partner <team>", `${PARTNER_HELP}. The API can't take a task off its team, and a subtask of a team's task stays with that team`)
    .option("--source-ref <json>", `${SOURCE_REF_HELP}. Replaces the whole object, other apps' keys included; 'null' removes it`)
    .option("--peekaboo [when]", `${PEEKABOO_HELP}. 'false' shows it again, with its hidden ancestors and descendants. On a hidden task, it changes when the task shows again; with no value, never`)
    .option("--custom-field <kv>", "key=value; repeat for multiple", append, [] as string[]))
    .action(async (id: string, cmdOpts: {
      name?: string; description?: string; status?: string; priority?: string;
      due?: string; start?: string;
      addTag?: string[]; removeTag?: string[];
      addAssignee?: string[]; removeAssignee?: string[];
      follower?: string[]; addFollower?: string[]; removeFollower?: string[];
      addSuccessor?: string[]; removeSuccessor?: string[];
      partner?: string; sourceRef?: string; peekaboo?: string | true;
      customField?: string[];
    } & RecurrenceFlags) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });

      if ((cmdOpts.follower?.length ?? 0) > 0 && ((cmdOpts.addFollower?.length ?? 0) > 0 || (cmdOpts.removeFollower?.length ?? 0) > 0)) {
        throw new ValidationError("Cannot combine --follower (full replace) with --add-follower / --remove-follower.");
      }

      // The literal 'false' shows the task again, as `task peekaboo --show`.
      let peekaboo: boolean | number | string | undefined;
      if (cmdOpts.peekaboo === "false") peekaboo = false;
      else if (cmdOpts.peekaboo !== undefined) peekaboo = parsePeekaboo(cmdOpts.peekaboo, "--peekaboo");

      const oid = await resolveTaskOid(client, id);

      let status: number | undefined;
      if (cmdOpts.status !== undefined) {
        const n = Number.parseInt(cmdOpts.status, 10);
        if (!Number.isInteger(n) || n < 0 || n > 100) {
          throw new ValidationError(`--status must be an integer 0-100; got "${cmdOpts.status}"`);
        }
        status = n;
      }

      const recurrence = parseRecurrence(cmdOpts);
      // The literal 'null' removes it, as on `task dates`.
      let sourceRef: Record<string, unknown> | null | undefined;
      if (cmdOpts.sourceRef === "null") sourceRef = null;
      else if (cmdOpts.sourceRef !== undefined) sourceRef = await resolveSourceRef(cmdOpts.sourceRef);
      const body = {
        ...(cmdOpts.name !== undefined ? { name: cmdOpts.name } : {}),
        ...(cmdOpts.description !== undefined ? { description: cmdOpts.description } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(cmdOpts.priority !== undefined ? { priority: cmdOpts.priority } : {}),
        ...(cmdOpts.due !== undefined ? { due: cmdOpts.due } : {}),
        ...(cmdOpts.start !== undefined ? { start: cmdOpts.start } : {}),
        ...((cmdOpts.addTag?.length ?? 0) > 0 ? { addTags: cmdOpts.addTag } : {}),
        ...((cmdOpts.removeTag?.length ?? 0) > 0 ? { removeTags: cmdOpts.removeTag } : {}),
        ...((cmdOpts.addAssignee?.length ?? 0) > 0 ? { addAssignees: cmdOpts.addAssignee } : {}),
        ...((cmdOpts.removeAssignee?.length ?? 0) > 0 ? { removeAssignees: cmdOpts.removeAssignee } : {}),
        ...((cmdOpts.follower?.length ?? 0) > 0 ? { followers: cmdOpts.follower } : {}),
        ...((cmdOpts.addFollower?.length ?? 0) > 0 ? { addFollowers: cmdOpts.addFollower } : {}),
        ...((cmdOpts.removeFollower?.length ?? 0) > 0 ? { removeFollowers: cmdOpts.removeFollower } : {}),
        ...((cmdOpts.addSuccessor?.length ?? 0) > 0 ? { addSuccessors: cmdOpts.addSuccessor } : {}),
        ...((cmdOpts.removeSuccessor?.length ?? 0) > 0 ? { removeSuccessors: cmdOpts.removeSuccessor } : {}),
        ...(cmdOpts.partner !== undefined ? { partner: cmdOpts.partner } : {}),
        ...(sourceRef !== undefined ? { sourceRef } : {}),
        ...(peekaboo !== undefined ? { peekaboo } : {}),
        ...((cmdOpts.customField?.length ?? 0) > 0 ? { customFields: parseCustomFields(cmdOpts.customField) } : {}),
        ...(recurrence !== undefined ? { recurrence } : {}),
      };

      const t = await client.updateTask(oid, body);
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("complete <id>")
    .description("Mark a task complete.")
    .action(async (id: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const t = await client.completeTask(oid);
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("uncomplete <id>")
    .description("Re-open a completed task (sets status to 0 / active).")
    .action(async (id: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const t = await client.updateTask(oid, { status: 0 });
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("move <id>")
    .description("Re-parent a task within the same project.")
    .option("--to <id>", "New parent task ID, or 'root' to move under the project root")
    .option("--position <pos>", "'parent', 'before', or 'after'")
    .action(async (id: string, cmdOpts: { to?: string; position?: string }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);

      let parentOid: string | undefined;
      if (cmdOpts.to !== undefined && cmdOpts.to !== "root") {
        parentOid = await resolveTaskOid(client, cmdOpts.to);
      }
      const position = parsePosition(cmdOpts.position, ["parent", "before", "after"]);
      const t = await client.moveTask(oid, parentOid, position);
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("transfer <id>")
    .description("Transfer a task to a different project (cross-project move). Rejected with 403, moving nothing, if the task or a subtask has content you can't read that moving would expose or lose.")
    .requiredOption("--to <project>", "Target project (OID, slug, or URL)")
    .option("--task <id>", "Anchor task within the target project (use with --position)")
    .option("--position <pos>", "'parent', 'before', or 'after' relative to --task")
    .option("--keep-tags", "Preserve tags during transfer")
    .option("--keep-status", "Preserve status during transfer")
    .option("--keep-custom-fields", "Preserve custom fields during transfer")
    .option("--invite", "Invite the assignees to the target project")
    .action(async (id: string, cmdOpts: {
      to: string; task?: string; position?: string;
      keepTags?: boolean; keepStatus?: boolean; keepCustomFields?: boolean; invite?: boolean;
    }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const projectOid = await client.resolveProjectOid(cmdOpts.to);
      const taskAnchor = cmdOpts.task !== undefined ? await resolveTaskOid(client, cmdOpts.task) : undefined;
      const position = parsePosition(cmdOpts.position, ["parent", "before", "after"]);

      const t = await client.transferTask(oid, {
        project: projectOid,
        ...(taskAnchor !== undefined ? { task: taskAnchor } : {}),
        ...(position !== undefined ? { position } : {}),
        ...(cmdOpts.invite === true ? { invite: true } : {}),
        ...(cmdOpts.keepTags === true ? { tag: true } : {}),
        ...(cmdOpts.keepStatus === true ? { status: true } : {}),
        ...(cmdOpts.keepCustomFields === true ? { customField: true } : {}),
      });
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("dates <id>")
    .description("Set or clear task start / due dates. Pass 'null' to clear a date.")
    .option("--start <date>", "Start date or 'null' to clear")
    .option("--due <date>", "Due date or 'null' to clear")
    .action(async (id: string, cmdOpts: { start?: string; due?: string }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);

      const body: { start?: string | null; due?: string | null } = {};
      if (cmdOpts.start !== undefined) body.start = cmdOpts.start === "null" ? null : cmdOpts.start;
      if (cmdOpts.due !== undefined) body.due = cmdOpts.due === "null" ? null : cmdOpts.due;

      if (body.start === undefined && body.due === undefined) {
        throw new ValidationError("`task dates` requires at least one of --start or --due.");
      }

      const t = await client.updateTask(oid, body);
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("peekaboo <id>")
    .description(
      "Hide (peekaboo) a task: indefinitely, for --days, or until --reshow-at; --show un-hides it. " +
        "On a hidden task, it changes when the task shows again: never, without --days or --reshow-at. A subtask can't show again before its hidden parent.",
    )
    .option("--days <n>", "Hide it for this many days (1-10000)")
    .option("--reshow-at <when>", "Hide it until then: a date (6 AM that day in your Quire time zone) or an ISO 8601 date and time")
    .option("--show", "Un-hide the task, along with its hidden ancestors and descendants")
    .action(async (id: string, cmdOpts: { days?: string; reshowAt?: string; show?: boolean }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });

      const given = [cmdOpts.days !== undefined && "--days", cmdOpts.reshowAt !== undefined && "--reshow-at", cmdOpts.show === true && "--show"]
        .filter((f): f is string => f !== false);
      if (given.length > 1) {
        throw new ValidationError(`${given.join(", ")} are mutually exclusive.`);
      }

      let peekaboo: boolean | number | string = cmdOpts.show === true ? false : true;
      if (cmdOpts.days !== undefined) peekaboo = parsePeekabooDays(cmdOpts.days, "--days");
      else if (cmdOpts.reshowAt !== undefined) peekaboo = parsePeekabooReshowAt(cmdOpts.reshowAt, "--reshow-at");

      const oid = await resolveTaskOid(client, id);
      const t = await client.updateTask(oid, { peekaboo });
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("delete <id>")
    .description("Delete a task. Prompts for confirmation unless --yes is set.")
    .action(async (id: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);

      await confirmDestructive({
        question: `Delete task ${oid}? Run \`quire task undo-remove ${oid}\` to restore.`,
        yes: root.yes,
      });

      await client.deleteTask(oid);

      if (root.json === true) {
        process.stdout.write(`${JSON.stringify({ oid, deleted: true })}\n`);
      } else if (root.quiet === true) {
        process.stdout.write(`${oid}\n`);
      } else {
        process.stderr.write(`Deleted task ${oid}.\n`);
      }
    });

  task
    .command("undo-remove <id>")
    .description("Restore a deleted task. Requires the task OID — slug/#N forms cannot address deleted tasks.")
    .action(async (id: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const t = await client.undoRemoveTask(id);
      renderObject(t, root, { fields: TASK_GET_FIELDS, toId: (t) => t.oid });
    });

  task
    .command("attach <id> <file>")
    .description(`Attach a file to a task. <file> = path on disk, or '-' to read bytes from stdin (then --filename is required). ${ATTACH_LIMIT_HELP}`)
    .option("--filename <name>", "Server-side filename (defaults to the basename of <file>; required when <file> = '-')")
    .option("--content-type <mime>", "Content-Type header (defaults to extension-based guess; falls back to application/octet-stream)")
    .option("--field <name>", "Upload into this File custom field of the task, by its name, instead of the task's attachments. The file is added to those the field holds.")
    .action(async (id: string, file: string, cmdOpts: { filename?: string; contentType?: string; field?: string }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const input = await resolveAttachInput(file, cmdOpts);
      const a = await client.attachTaskFile(oid, input.filename, input.bytes, input.contentType, {
        field: cmdOpts.field,
      }).catch(explainUploadTimeout);
      renderObject(a, root, { fields: ATTACHMENT_FIELDS, toId: (a) => a.url });
    });

  // -------- Bulk operations (Phase 5.3 slice A; Apr 27 2026 endpoints) --------

  task
    .command("bulk-create <project>")
    .description("Create many tasks atomically (max 300/call, nested subtasks included; 50 on Free, 25 in a personal project on Free). --from-file accepts a JSON array of task objects; '-' reads stdin. You follow every task created, nested ones included.")
    .requiredOption("--from-file <file>", "JSON array of task objects (or '-' for stdin)")
    .option("--dry-run", "Validate the batch server-side without persisting; response mirrors the real call.")
    .action(async (project: string, cmdOpts: { fromFile: string; dryRun?: boolean }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const projectOid = await client.resolveProjectOid(project);
      const items = await readBulkItems(cmdOpts.fromFile);
      const results = await client.bulkCreateTasks(projectOid, withCreatorInItems(items), {
        ...(cmdOpts.dryRun === true ? { dryRun: true } : {}),
      });
      renderBulkResults(results, root);
      if (cmdOpts.dryRun === true) noteDryRun();
    });

  task
    .command("bulk-subtasks <parent>")
    .description("Create many subtasks under one parent atomically (max 300/call, nested subtasks included; 50 on Free, 25 in a personal project on Free). <parent> = OID, slug/#N, or URL. You follow every task created, nested ones included.")
    .requiredOption("--from-file <file>", "JSON array of task objects (or '-' for stdin)")
    .option("--position <pos>", "Insert position: parent | before | after (default: server's submit-order)")
    .option("--dry-run", "Validate the batch server-side without persisting; response mirrors the real call.")
    .action(async (parent: string, cmdOpts: { fromFile: string; position?: string; dryRun?: boolean }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      if (cmdOpts.position !== undefined && !["parent", "before", "after"].includes(cmdOpts.position)) {
        throw new ValidationError("--position must be one of: parent, before, after");
      }
      const parentOid = await resolveTaskOid(client, parent);
      const items = await readBulkItems(cmdOpts.fromFile);
      const results = await client.bulkCreateSubtasks(parentOid, withCreatorInItems(items), {
        ...(cmdOpts.position !== undefined ? { position: cmdOpts.position as "parent" | "before" | "after" } : {}),
        ...(cmdOpts.dryRun === true ? { dryRun: true } : {}),
      });
      renderBulkResults(results, root);
      if (cmdOpts.dryRun === true) noteDryRun();
    });

  task
    .command("bulk-update <project>")
    .description("Update many tasks atomically. Each item must include `oid`.")
    .requiredOption("--from-file <file>", "JSON array of update objects (or '-' for stdin)")
    .option("--dry-run", "Validate the batch server-side without persisting; response mirrors the real call.")
    .action(async (project: string, cmdOpts: { fromFile: string; dryRun?: boolean }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const projectOid = await client.resolveProjectOid(project);
      const items = await readBulkItems(cmdOpts.fromFile);
      const results = await client.bulkUpdateTasks(projectOid, items, {
        ...(cmdOpts.dryRun === true ? { dryRun: true } : {}),
      });
      renderBulkResults(results, root);
      if (cmdOpts.dryRun === true) noteDryRun();
    });

  task
    .command("bulk-delete <project>")
    .description("Delete many tasks. Refs are OIDs or numeric IDs; one per line, blank / '#'-comment lines OK, JSON array also accepted.")
    .requiredOption("--from-file <file>", "Ref list (one per line) or JSON array (or '-' for stdin)")
    .option("--dry-run", "Validate the batch server-side without persisting; tasks survive and the confirmation prompt is skipped.")
    .action(async (project: string, cmdOpts: { fromFile: string; dryRun?: boolean }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const projectOid = await client.resolveProjectOid(project);
      const refs = await readBulkRefs(cmdOpts.fromFile);
      if (cmdOpts.dryRun !== true) {
        await confirmDestructive({
          question: `Delete ${refs.length} task(s) from project ${projectOid}? Restore individually with \`quire task undo-remove\`.`,
          yes: root.yes,
        });
      }
      const results = await client.bulkRemoveTasks(projectOid, refs, {
        ...(cmdOpts.dryRun === true ? { dryRun: true } : {}),
      });
      renderBulkResults(results, root);
      if (cmdOpts.dryRun === true) noteDryRun();
    });

  task
    .command("bulk-move <project>")
    .description("Re-parent many tasks within the same project.")
    .requiredOption("--from-file <file>", "Ref list (one per line) or JSON array (or '-' for stdin)")
    .requiredOption("--to <id>", "New parent task OID, or 'root' to move under the project root")
    .option("--position <pos>", "'parent', 'before', or 'after'")
    .option("--dry-run", "Validate the batch server-side without persisting; response mirrors the real call.")
    .action(async (project: string, cmdOpts: { fromFile: string; to: string; position?: string; dryRun?: boolean }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const projectOid = await client.resolveProjectOid(project);
      const refs = await readBulkRefs(cmdOpts.fromFile);
      const parent = cmdOpts.to === "root" ? "root" : await resolveTaskOid(client, cmdOpts.to);
      const position = parsePosition(cmdOpts.position, ["parent", "before", "after"]);
      const results = await client.bulkMoveTasks(projectOid, refs, {
        task: parent,
        ...(position !== undefined ? { position } : {}),
        ...(cmdOpts.dryRun === true ? { dryRun: true } : {}),
      });
      renderBulkResults(results, root);
      if (cmdOpts.dryRun === true) noteDryRun();
    });

  task
    .command("bulk-transfer <project>")
    .description("Transfer many tasks from <project> to another project. Rejected with 403, moving nothing, if a task or a subtask has content you can't read that moving would expose or lose.")
    .requiredOption("--from-file <file>", "Ref list (one per line) or JSON array (or '-' for stdin)")
    .requiredOption("--to <project>", "Target project (OID, slug, or URL)")
    .option("--task <id>", "Anchor task in the target project")
    .option("--position <pos>", "'parent', 'before', or 'after'")
    .option("--keep-tags", "Preserve tags during transfer")
    .option("--keep-status", "Preserve status during transfer")
    .option("--keep-custom-fields", "Preserve custom fields during transfer")
    .option("--invite", "Invite the assignees to the target project")
    .option("--dry-run", "Validate the batch server-side without persisting; response mirrors the real call.")
    .action(async (project: string, cmdOpts: {
      fromFile: string; to: string; task?: string; position?: string;
      keepTags?: boolean; keepStatus?: boolean; keepCustomFields?: boolean; invite?: boolean;
      dryRun?: boolean;
    }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const sourceOid = await client.resolveProjectOid(project);
      const targetOid = await client.resolveProjectOid(cmdOpts.to);
      const refs = await readBulkRefs(cmdOpts.fromFile);
      const taskAnchor = cmdOpts.task !== undefined ? await resolveTaskOid(client, cmdOpts.task) : undefined;
      const position = parsePosition(cmdOpts.position, ["parent", "before", "after"]);
      const results = await client.bulkTransferTasks(sourceOid, refs, {
        project: targetOid,
        ...(taskAnchor !== undefined ? { task: taskAnchor } : {}),
        ...(position !== undefined ? { position } : {}),
        ...(cmdOpts.invite === true ? { invite: true } : {}),
        ...(cmdOpts.keepTags === true ? { tag: true } : {}),
        ...(cmdOpts.keepStatus === true ? { status: true } : {}),
        ...(cmdOpts.keepCustomFields === true ? { customField: true } : {}),
        ...(cmdOpts.dryRun === true ? { dryRun: true } : {}),
      });
      renderBulkResults(results, root);
      if (cmdOpts.dryRun === true) noteDryRun();
    });

  task
    .command("bulk-approve <project>")
    .description("Apply an approval state to many tasks at once.")
    .requiredOption("--from-file <file>", "Ref list (one per line) or JSON array (or '-' for stdin)")
    .requiredOption("--state <state>", "'request' | 'approve' | 'reject' | 'change'")
    .option("--category <id>", "Approval category id, not its name (default: the project's default category)")
    .option("--dry-run", "Validate the batch server-side without persisting; response mirrors the real call.")
    .action(async (project: string, cmdOpts: { fromFile: string; state: string; category?: string; dryRun?: boolean }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const projectOid = await client.resolveProjectOid(project);
      const refs = await readBulkRefs(cmdOpts.fromFile);
      const validStates = ["request", "approve", "reject", "change"] as const;
      if (!(validStates as readonly string[]).includes(cmdOpts.state)) {
        throw new ValidationError(`--state must be one of ${validStates.join(", ")}; got "${cmdOpts.state}"`);
      }
      const results = await client.bulkApproveTasks(projectOid, refs, {
        state: cmdOpts.state as (typeof validStates)[number],
        ...(cmdOpts.category !== undefined ? { category: cmdOpts.category } : {}),
        ...(cmdOpts.dryRun === true ? { dryRun: true } : {}),
      });
      renderBulkResults(results, root);
      if (cmdOpts.dryRun === true) noteDryRun();
    });

  // -------- Approval (Phase 5.3 slice B) --------

  task
    .command("approve <id>")
    .description("Set a task's approval state. Optionally post a companion comment.")
    .requiredOption("--state <state>", "request | approve | reject | change")
    .option("--category <id>", "Approval category id, not its name (default: the project's default category)")
    .option("--comment <text>", "Post a companion comment with the approval; '-' for stdin or '@file' for a file. Server prefixes a '<category>: <status>' line (no category for the default one). approve / reject / change log a header-only comment without it.")
    .option("--comment-pinned", "Pin the companion comment (requires --comment).")
    .option("--comment-as-app", "Post the companion comment as the app instead of as you (requires --comment).")
    .action(async (id: string, cmdOpts: {
      state: string; category?: string;
      comment?: string; commentPinned?: boolean; commentAsApp?: boolean;
    }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      const validStates = ["request", "approve", "reject", "change"] as const;
      if (!(validStates as readonly string[]).includes(cmdOpts.state)) {
        throw new ValidationError(`--state must be one of ${validStates.join(", ")}; got "${cmdOpts.state}"`);
      }
      if (cmdOpts.comment === undefined && (cmdOpts.commentPinned === true || cmdOpts.commentAsApp === true)) {
        throw new ValidationError("--comment-pinned / --comment-as-app require --comment.");
      }
      const comment = cmdOpts.comment !== undefined
        ? {
            description: await resolveTextInput(cmdOpts.comment),
            ...(cmdOpts.commentPinned === true ? { pinned: true } : {}),
            ...(cmdOpts.commentAsApp === true ? { asUser: true } : {}),
          }
        : undefined;
      const a = await client.approveTask(oid, {
        state: cmdOpts.state as (typeof validStates)[number],
        ...(cmdOpts.category !== undefined ? { category: cmdOpts.category } : {}),
        ...(comment !== undefined ? { comment } : {}),
      });
      renderObject(a, root, { fields: APPROVAL_FIELDS, toId: () => oid });
    });

  task
    .command("revoke-approval <id>")
    .description("Revoke any approval state on a task.")
    .action(async (id: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, id);
      await client.revokeTaskApproval(oid);
      if (root.json === true) {
        process.stdout.write(`${JSON.stringify({ oid, revoked: true })}\n`);
      } else if (root.quiet === true) {
        process.stdout.write(`${oid}\n`);
      } else {
        process.stderr.write(`Revoked approval on task ${oid}.\n`);
      }
    });

  // -------- Timelogs (Phase 5.3 slice B; Apr 27 2026 endpoints) --------

  const timelog = task.command("timelog").description("Quire task time tracking.");

  timelog
    .command("add <task-id>")
    .description("Add a timelog entry to a task.")
    .requiredOption("--start <iso8601>", "Start timestamp (ISO 8601)")
    .requiredOption("--end <iso8601>", "End timestamp (ISO 8601)")
    .option("--user <user>", "Log against another user (OID, id, or email; default: self)")
    .option("--billable", "Mark as billable")
    .option("--note <text>", "Optional note")
    .action(async (taskId: string, cmdOpts: {
      start: string; end: string; user?: string; billable?: boolean; note?: string;
    }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, taskId);
      const logs = await client.addTaskTimelog(oid, {
        start: cmdOpts.start,
        end: cmdOpts.end,
        ...(cmdOpts.user !== undefined ? { user: cmdOpts.user } : {}),
        ...(cmdOpts.billable === true ? { billable: true } : {}),
        ...(cmdOpts.note !== undefined ? { note: cmdOpts.note } : {}),
      });
      renderList(logs, root, { columns: TIMELOG_COLUMNS, toId: (l) => `${l.start}/${l.end}` });
    });

  timelog
    .command("update <task-id>")
    .description("Update a timelog entry. Use --start / --end / --user to identify the row; --new-* and --note / --billable to change it.")
    .requiredOption("--start <iso8601>", "Existing start timestamp")
    .requiredOption("--end <iso8601>", "Existing end timestamp")
    .option("--user <user>", "User on the existing row (when not self)")
    .option("--new-start <iso8601>", "Replace the start timestamp")
    .option("--new-end <iso8601>", "Replace the end timestamp")
    .option("--new-user <user>", "Replace the user")
    .option("--billable", "Mark billable")
    .option("--no-billable", "Clear the billable flag")
    .option("--note <text>", "Replace the note (pass an empty string to clear)")
    .action(async (taskId: string, cmdOpts: {
      start: string; end: string; user?: string;
      newStart?: string; newEnd?: string; newUser?: string;
      billable?: boolean;
      note?: string;
    }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, taskId);
      const target: { start: string; end: string; user?: string } = { start: cmdOpts.start, end: cmdOpts.end };
      if (cmdOpts.user !== undefined) target.user = cmdOpts.user;
      const body: { start?: string; end?: string; user?: string; billable?: boolean | null; note?: string | null } = {};
      if (cmdOpts.newStart !== undefined) body.start = cmdOpts.newStart;
      if (cmdOpts.newEnd !== undefined) body.end = cmdOpts.newEnd;
      if (cmdOpts.newUser !== undefined) body.user = cmdOpts.newUser;
      if (cmdOpts.billable === true) body.billable = true;
      else if (cmdOpts.billable === false) body.billable = false;
      if (cmdOpts.note !== undefined) body.note = cmdOpts.note === "" ? null : cmdOpts.note;
      if (Object.keys(body).length === 0) {
        throw new ValidationError("`task timelog update` requires at least one of --new-start / --new-end / --new-user / --billable / --no-billable / --note.");
      }
      const logs = await client.updateTaskTimelog(oid, target, body);
      renderList(logs, root, { columns: TIMELOG_COLUMNS, toId: (l) => `${l.start}/${l.end}` });
    });

  timelog
    .command("remove <task-id>")
    .description("Remove a timelog entry. Identify the row via --start / --end (and --user if not self).")
    .requiredOption("--start <iso8601>", "Existing start timestamp")
    .requiredOption("--end <iso8601>", "Existing end timestamp")
    .option("--user <user>", "User on the row (when not self)")
    .action(async (taskId: string, cmdOpts: { start: string; end: string; user?: string }) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await resolveTaskOid(client, taskId);
      await confirmDestructive({
        question: `Remove timelog ${cmdOpts.start} → ${cmdOpts.end} from task ${oid}?`,
        yes: root.yes,
      });
      const logs = await client.removeTaskTimelog(oid, {
        start: cmdOpts.start,
        end: cmdOpts.end,
        ...(cmdOpts.user !== undefined ? { user: cmdOpts.user } : {}),
      });
      renderList(logs, root, { columns: TIMELOG_COLUMNS, toId: (l) => `${l.start}/${l.end}` });
    });

  // -------- Formula evaluation --------

  task
    .command("formula <project>")
    .description("Evaluate formula custom fields for every task in a project.")
    .action(async (project: string) => {
      const root = program.opts<GlobalOpts>();
      const client = createQuireClient({ profile: root.profile });
      const oid = await client.resolveProjectOid(project);

      const [proj, { tasks, via }, me] = await Promise.all([
        client.getProject(oid),
        loadProjectTasksForFormula(client, oid),
        client.getMe(),
      ]);

      if (via === "list") {
        process.stderr.write(
          "Note: project export unavailable (paid plan required); using flat task list — subtask hierarchy absent in formula context.\n",
        );
      }

      const fields = proj.fields ?? {};
      const formulaFieldNames = Object.entries(fields)
        .filter(([, def]) => def.type === "formula")
        .map(([name]) => name);

      if (formulaFieldNames.length === 0) {
        process.stderr.write("No formula fields defined on this project.\n");
        return;
      }

      const currentUser = { oid: me.oid, id: me.id, name: me.name };
      const rows = tasks.map((t) => ({
        task: t,
        values: evaluateTaskFormulaFields(t, tasks, fields, currentUser),
      }));

      if (root.json === true) {
        process.stdout.write(
          JSON.stringify(
            rows.map(({ task: t, values }) => ({
              oid: t.oid,
              id: t.id,
              name: t.nameText ?? t.name,
              formulaFields: values,
            })),
          ) + "\n",
        );
        return;
      }

      if (root.quiet === true) {
        for (const { task: t } of rows) process.stdout.write(`${t.oid}\n`);
        return;
      }

      printTable(rows, [
        { header: "ID", get: (r) => `#${r.task.id}` },
        { header: "NAME", get: (r) => (r.task.nameText ?? r.task.name ?? "").slice(0, 40) },
        ...formulaFieldNames.map((name) => ({
          header: name.toUpperCase(),
          get: (r: { task: QuireTask; values: Record<string, FormulaValue> }) =>
            fmtFormulaValue(r.values[name] ?? null),
        })),
      ]);
    });
}

function fmtFormulaValue(v: FormulaValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v instanceof QureDuration) {
    const totalSecs = Math.abs(v.seconds);
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    const s = totalSecs % 60;
    const sign = v.seconds < 0 ? "-" : "";
    return `${sign}${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  if (Array.isArray(v)) return v.map(fmtFormulaValue).join(", ");
  return String(v);
}
