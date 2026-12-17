/**
 * Filters shared by the task listing and search commands: `--status` on
 * `task list` / `task subtasks` / `task search` / `quire mine`, and the date
 * filters of the two that go through Quire's `/task/search*` endpoints,
 * `task search` and `quire mine`.
 */
import { Command } from "commander";
import type { QuireTaskSearchParams } from "@quire-io/api-client";

import { ValidationError } from "../errors.js";

export const STATUS_HELP = "Filter: 'active', 'completed', or one status value 0-100.";

/**
 * Parse `--status`. 'active' and 'completed' go out as given, a status value
 * as a number. 'completed' and 100 both match every completed status,
 * custom ones (101, 102, …) included.
 */
export function parseStatus(input: string | undefined): "active" | "completed" | number | undefined {
  if (input === undefined) return undefined;
  if (input === "active" || input === "completed") return input;
  const n = Number(input);
  if (!/^\d+$/.test(input) || n > 100) {
    throw new ValidationError(`--status must be 'active', 'completed', or an integer 0-100; got "${input}"`);
  }
  return n;
}

export type DateFilterKey = "created" | "edited" | "toggled" | "start" | "due" | "archived" | "unarchived";
export type DateFilterFlags = Partial<Record<DateFilterKey, string>>;

const DATE_FILTERS: ReadonlyArray<readonly [DateFilterKey, string]> = [
  ["created", "when the task was created"],
  ["edited", "when the task was last edited"],
  ["toggled", "when the task's status last changed, such as when it was completed"],
  ["start", "the task's start date"],
  ["due", "the task's due date"],
  ["archived", "when the task was archived"],
  ["unarchived", "when the task is scheduled to show again"],
];

// Quire parses the value, one operator per flag. A date alone (2026-12-01)
// works only on start / due, so the help's operator example is a timestamp.
const DATE_FILTER_HELP = `
Date filters (--created, --edited, --toggled, --start, --due, --archived, --unarchived) take one of:
  today, yesterday, tomorrow, past, upcoming, last7d, next7d, lastWeek, thisWeek, nextWeek
                         days in your timezone
  ge:<time>, gt:, le:, lt:, eq:, ne:
                         such as ge:2026-12-01T00:00:00Z; --start and --due also take a date (ge:2026-12-01)
  between:<from>,<to>    inclusive; notBetween:<from>,<to> for the rest
  isNull, isNotNull      such as --due isNull for the tasks without a due date
To find what was completed, pair --status completed with --toggled, such as --toggled thisWeek.`;

/**
 * Adds `--created`, `--edited`, `--toggled`, `--start`, `--due`, `--archived`
 * and `--unarchived`, and the grammar they share after the help.
 */
export function addDateFilterOptions(cmd: Command): Command {
  for (const [key, what] of DATE_FILTERS) {
    cmd.option(`--${key} <when>`, `Filter by ${what}: a date filter such as thisWeek or last7d.`);
  }
  return cmd.addHelpText("after", DATE_FILTER_HELP);
}

/** The date filters given, as search params; an empty value is left out. */
export function dateFilterParams(flags: DateFilterFlags): Pick<QuireTaskSearchParams, DateFilterKey> {
  const params: Pick<QuireTaskSearchParams, DateFilterKey> = {};
  for (const [key] of DATE_FILTERS) {
    const value = flags[key];
    if (value) params[key] = value;
  }
  return params;
}
