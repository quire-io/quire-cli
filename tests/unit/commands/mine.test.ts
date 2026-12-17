import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/quire-client.js", () => ({
  createQuireClient: vi.fn(),
}));

import { registerMineCommand } from "../../../src/commands/mine.js";
import { createQuireClient } from "../../../src/quire-client.js";
import { captureStdout, makeRootProgram } from "./_helpers.js";

const mockedFactory = vi.mocked(createQuireClient);

describe("quire mine", () => {
  let getMyTasks: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getMyTasks = vi.fn().mockResolvedValue([]);
    mockedFactory.mockReturnValue({
      getMyTasks,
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
    registerMineCommand(program);
    await program.parseAsync(["node", "test", "mine", ...argv]);
  }

  it("passes --status and the date filters", async () => {
    await run(["--org", "acme", "--status", "completed", "--toggled", "thisWeek", "--due", "past"]);
    expect(getMyTasks).toHaveBeenCalledWith(
      { organization: "o1" },
      { status: "completed", toggled: "thisWeek", due: "past" },
    );
  });

  it("sends a status value as a number", async () => {
    await run(["--project", "alpha", "--status", "0"]);
    expect(getMyTasks).toHaveBeenCalledWith({ project: "p1" }, { status: 0 });
  });

  it("sends no filter on a project or an organization", async () => {
    await run(["--project", "alpha"]);
    expect(getMyTasks).toHaveBeenLastCalledWith({ project: "p1" }, {});
    await run(["--all-orgs", "--skip-inbox"]);
    expect(getMyTasks).toHaveBeenLastCalledWith({ allOrganizations: true, inbox: false }, {});
  });

  // Quire rejects an Inbox search with no query parameter, and getMyTasks
  // adds no `mine=true` there.
  it("keeps an unfiltered Inbox search from being empty", async () => {
    await run(["--inbox"]);
    expect(getMyTasks).toHaveBeenLastCalledWith({ project: "-" }, { modified: false });
    await run(["--all-orgs"]);
    expect(getMyTasks).toHaveBeenLastCalledWith({ allOrganizations: true, inbox: true }, { modified: false });
  });

  it("adds nothing to a filtered Inbox search", async () => {
    await run(["--inbox", "--status", "active"]);
    expect(getMyTasks).toHaveBeenLastCalledWith({ project: "-" }, { status: "active" });
    await run(["--inbox", "--limit", "5"]);
    expect(getMyTasks).toHaveBeenLastCalledWith({ project: "-" }, { limit: 5 });
  });

  it("rejects a bad --status before any request", async () => {
    await expect(run(["--org", "acme", "--status", "101"])).rejects.toThrowError(
      /--status must be 'active', 'completed', or an integer 0-100/,
    );
    expect(getMyTasks).not.toHaveBeenCalled();
  });
});
