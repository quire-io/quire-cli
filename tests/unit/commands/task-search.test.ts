import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/quire-client.js", () => ({
  createQuireClient: vi.fn(),
}));

import { registerTaskCommand } from "../../../src/commands/task.js";
import { createQuireClient } from "../../../src/quire-client.js";
import { captureStdout, makeRootProgram } from "./_helpers.js";

const mockedFactory = vi.mocked(createQuireClient);

describe("quire task search", () => {
  let searchTasks: ReturnType<typeof vi.fn>;
  let searchTasksInOrganization: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    searchTasks = vi.fn().mockResolvedValue([]);
    searchTasksInOrganization = vi.fn().mockResolvedValue([]);
    mockedFactory.mockReturnValue({
      searchTasks,
      searchTasksInOrganization,
      resolveProjectOid: vi.fn().mockResolvedValue("p1"),
      resolveOrgOid: vi.fn().mockResolvedValue("o1"),
    } as never);
    captureStdout();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function run(argv: string[]): Promise<void> {
    const program = makeRootProgram();
    registerTaskCommand(program);
    await program.parseAsync(["node", "test", ...argv]);
  }

  it("sends the query as text", async () => {
    await run(["task", "search", "release notes", "--project", "alpha"]);
    expect(searchTasks).toHaveBeenCalledWith("p1", { text: "release notes" });
  });

  it("searches completed tasks without a query", async () => {
    await run(["task", "search", "--project", "alpha", "--status", "completed"]);
    expect(searchTasks).toHaveBeenCalledWith("p1", { status: "completed" });
  });

  it("leaves out an empty or blank query", async () => {
    await run(["task", "search", "  ", "--org", "acme", "--status", "completed"]);
    expect(searchTasksInOrganization).toHaveBeenCalledWith("o1", { status: "completed" });
  });

  it("forwards the date filters", async () => {
    await run([
      "task", "search", "--project", "alpha", "--status", "completed", "--toggled", "thisWeek",
      "--created", "ge:2026-12-01T00:00:00Z", "--edited", "last7d", "--start", "isNotNull",
      "--due", "between:2026-12-01,2026-12-07", "--archived", "isNull", "--unarchived", "upcoming",
    ]);
    expect(searchTasks).toHaveBeenCalledWith("p1", {
      status: "completed",
      toggled: "thisWeek",
      created: "ge:2026-12-01T00:00:00Z",
      edited: "last7d",
      start: "isNotNull",
      due: "between:2026-12-01,2026-12-07",
      archived: "isNull",
      unarchived: "upcoming",
    });
  });

  it("sends a status value as a number", async () => {
    await run(["task", "search", "--project", "alpha", "--status", "100"]);
    expect(searchTasks).toHaveBeenCalledWith("p1", { status: 100 });
  });

  it.each([
    [["--project", "alpha"]],
    [["--project", "alpha", "--limit", "10"]],
    [["", "--project", "alpha"]],
  ])("rejects a search with neither a query nor a filter: %j", async (args) => {
    await expect(run(["task", "search", ...args])).rejects.toThrowError(
      /needs a query or at least one filter/,
    );
    expect(searchTasks).not.toHaveBeenCalled();
  });

  it("rejects a bad --status before any request", async () => {
    await expect(run(["task", "search", "q", "--project", "alpha", "--status", "done"])).rejects.toThrowError(
      /--status must be 'active', 'completed', or an integer 0-100/,
    );
    expect(searchTasks).not.toHaveBeenCalled();
  });
});
