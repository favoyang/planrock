import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import packageJson from "../../package.json";
import { App, copyText, filterPlans, formatRelativeDate, initialSelection, resolvePlanPath, selectionHash, stripPlanFrontmatter, workflowState } from "./main";
import { fetchAllPages } from "./pagination";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); window.history.replaceState(null, "", "/"); });

describe("dashboard workflow", () => {
  it("resolves relative Markdown plan links across native path formats", () => {
    expect(resolvePlanPath("pending.md", "/tmp/plans/active.md")).toBe("/tmp/plans/pending.md");
    expect(resolvePlanPath("pending.md", "C:\\repo\\plans\\active.md")).toBe("C:/repo/plans/pending.md");
    expect(resolvePlanPath("../docs/My%20Guide.md", "/tmp/plans/active.md")).toBe("/tmp/docs/My Guide.md");
    expect(resolvePlanPath("<../docs/My Guide.md>", "/tmp/plans/active.md")).toBe("/tmp/docs/My Guide.md");
  });

  it("removes frontmatter before rendering a full plan", () => {
    expect(stripPlanFrontmatter("---\ntitle: Test\n---\n\n## Goal\n\nBody")).toBe("## Goal\n\nBody");
    expect(stripPlanFrontmatter("## Goal\n\nBody")).toBe("## Goal\n\nBody");
  });

  it("derives pending, active, and closed from authored state and progress signals", () => {
    expect(workflowState({ state: "open", checklistDone: 0, agentSessions: [] })).toBe("pending");
    expect(workflowState({ state: "open", checklistDone: 1, agentSessions: [] })).toBe("active");
    expect(workflowState({ state: "open", checklistDone: 0, agentSessions: ["codex:session"] })).toBe("active");
    expect(workflowState({ state: "closed", checklistDone: 0, agentSessions: [] })).toBe("closed");
  });

  it("filters all, pending, active, open, and closed views by shared workflow semantics", () => {
    const plans = [
      { state: "open", checklistDone: 0, agentSessions: [], title: "Pending", projectName: "Repo", relativeFile: "pending.md" },
      { state: "open", checklistDone: 1, agentSessions: [], title: "Active", projectName: "Repo", relativeFile: "active.md" },
      { state: "closed", checklistDone: 0, agentSessions: [], title: "Closed", projectName: "Repo", relativeFile: "closed.md" },
    ];
    expect(filterPlans(plans, { view: "all", project: null, query: "" }).map((plan) => plan.title)).toEqual(["Pending", "Active", "Closed"]);
    expect(filterPlans(plans, { view: "pending", project: null, query: "" }).map((plan) => plan.title)).toEqual(["Pending"]);
    expect(filterPlans(plans, { view: "active", project: null, query: "" }).map((plan) => plan.title)).toEqual(["Active"]);
    expect(filterPlans(plans, { view: "open", project: null, query: "" }).map((plan) => plan.title)).toEqual(["Pending", "Active"]);
    expect(filterPlans(plans, { view: "closed", project: null, query: "" }).map((plan) => plan.title)).toEqual(["Closed"]);
  });

  it("formats plan activity as relative time", () => {
    expect(formatRelativeDate("2026-09-01T10:00:00.000Z", new Date("2026-09-01T12:00:00.000Z"))).toBe("2 hours ago");
    expect(formatRelativeDate("2026-08-30", new Date("2026-09-01T00:00:00"))).toBe("2 days ago");
  });
});

describe("dashboard copy fallback", () => {
  it("copies through the document fallback when the Clipboard API is unavailable", async () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    try {
      await copyText("plan path");
      expect(execCommand).toHaveBeenCalledWith("copy");
      expect(document.querySelector("textarea")).toBeNull();
    } finally {
      if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor); else delete navigator.clipboard;
      if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor); else delete document.execCommand;
    }
  });
});

describe("dashboard pagination", () => {
  it("loads every bounded page instead of silently stopping at 200 items", async () => {
    const calls = [];
    const fetchPage = vi.fn(async (collection, cursor, limit) => {
      calls.push({ collection, cursor, limit });
      const offset = cursor ? Number(cursor) : 0;
      const items = Array.from({ length: Math.min(limit, 450 - offset) }, (_, index) => offset + index);
      return { items, nextCursor: offset + items.length < 450 ? String(offset + items.length) : null };
    });
    expect(await fetchAllPages(fetchPage, "openPlans", 1000)).toEqual(Array.from({ length: 450 }, (_, index) => index));
    expect(calls.map((call) => call.limit)).toEqual([200, 200, 200]);
  });
});

describe("dashboard navigation", () => {
  it("does not report healthy before overview data is available", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(<App />);

    expect(screen.getByRole("button", { name: "loading" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "healthy" })).toBeNull();
  });

  it("retries and commits only a snapshot-consistent dashboard load", async () => {
    let overviewCalls = 0;
    const plan = { id: "consistent", projectId: "repo", projectName: "Repo", title: "Consistent plan", state: "open", priority: "P2", checklistDone: 0, checklistTotal: 1, agentSessions: [], relativeFile: "plans/consistent.md", absolutePath: "/tmp/plans/consistent.md", fingerprint: "one", createdAt: "2026-09-01", updatedAt: "2026-09-01T06:00:00.000Z" };
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (url === "/api/overview") { overviewCalls += 1; const snapshotId = overviewCalls === 1 ? "stale-snapshot" : "current-snapshot"; return { ok: true, json: async () => ({ snapshotId, refreshedAt: "2026-09-01T00:00:00.000Z", incomplete: false, nativeActions: true, health: { state: "healthy" }, summary: { projects: 1, open: 1, closed: 0, invalid: 0 }, diagnostics: [] }) }; }
      const collection = new URL(url, "http://localhost").searchParams.get("name");
      return { ok: true, json: async () => ({ snapshotId: "current-snapshot", items: collection === "repositories" ? [{ id: "repo", displayName: "Repo", available: true, counts: { open: 1, closed: 0 } }] : collection === "openPlans" ? [plan] : [], nextCursor: null }) };
    }));
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Consistent plan" })).toBeInTheDocument();
    expect(overviewCalls).toBe(2);
    expect(screen.getByRole("heading", { name: "Plans - 1 matching" })).toBeInTheDocument();
  }, 90_000);

  it("loads refreshed plan details after refreshing from scan history", async () => {
    let currentPlan = { id: "refresh-plan", projectId: "repo", projectName: "Repo", title: "Original title", state: "open", priority: "P2", checklistDone: 0, checklistTotal: 1, agentSessions: [], relativeFile: "plans/refresh.md", absolutePath: "/tmp/plans/refresh.md", fingerprint: "first", createdAt: "2026-08-30", updatedAt: "2026-08-30T06:00:00.000Z" };
    let linkedPlan = { ...currentPlan, id: "linked-plan", title: "Linked original", relativeFile: "plans/linked.md", absolutePath: "/tmp/plans/linked.md", fingerprint: "linked-first" };
    let currentSource = "## Goal\n\nOriginal body. Open the [linked plan](linked.md).";
    let linkedSource = "## Goal\n\nLinked original body.";
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/refresh") return { ok: true, json: async () => ({}) };
      if (String(url).startsWith("/api/plan?")) return { ok: true, text: async () => new URL(url, "http://localhost").searchParams.get("id") === "linked-plan" ? linkedSource : currentSource };
      if (url === "/api/overview") return { ok: true, json: async () => ({ snapshotId: "refresh-snapshot", refreshedAt: "2026-09-01T00:00:00.000Z", incomplete: false, nativeActions: true, health: { state: "healthy" }, summary: { projects: 1, open: 2, closed: 0, invalid: 0 }, diagnostics: [] }) };
      const collection = new URL(url, "http://localhost").searchParams.get("name");
      return { ok: true, json: async () => ({ snapshotId: "refresh-snapshot", items: collection === "repositories" ? [{ id: "repo", displayName: "Repo", available: true, counts: { open: 2, closed: 0 } }] : collection === "openPlans" ? [currentPlan, linkedPlan] : [], nextCursor: null }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Open Original title" }));
    expect(await screen.findByRole("heading", { name: "Original title", level: 2 })).toBeInTheDocument();
    expect(await screen.findByText(/Original body/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "linked plan" }));
    expect(await screen.findByRole("heading", { name: "Linked original", level: 2 })).toBeInTheDocument();
    expect(await screen.findByText("Linked original body.")).toBeInTheDocument();

    currentPlan = { ...currentPlan, title: "Updated title", fingerprint: "second", updatedAt: "2026-09-01T06:00:00.000Z" };
    linkedPlan = { ...linkedPlan, title: "Linked updated", fingerprint: "linked-second", updatedAt: "2026-09-01T07:00:00.000Z" };
    currentSource = "## Goal\n\nFresh parent body. Open the [linked plan](linked.md).";
    linkedSource = "## Goal\n\nFresh linked body.";
    const detailCloseButtons = document.querySelectorAll(".mantine-Drawer-close"); fireEvent.click(detailCloseButtons[1]); await waitFor(() => expect(screen.getAllByRole("dialog", { name: "Plan details" })).toHaveLength(1)); fireEvent.click(document.querySelector(".mantine-Drawer-close")); await waitFor(() => expect(screen.queryByRole("dialog", { name: "Plan details" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "healthy" }));
    fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));
    fireEvent.click(document.querySelector(".mantine-Drawer-close"));
    fireEvent.click(await screen.findByRole("button", { name: "Open Updated title" }));
    fireEvent.click(await screen.findByRole("button", { name: "linked plan" }));

    expect(await screen.findByRole("heading", { name: "Updated title", level: 2 })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Linked updated", level: 2 })).toBeInTheDocument();
    expect(await screen.findByText("Fresh linked body.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Original title", level: 2 })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Linked original", level: 2 })).toBeNull();
  }, 90_000);

  it("shows the compact state selector and the Scan history drawer", async () => {
    let resolveRefresh;
    let rejectRefresh;
    const repositories = [
      { id: "active-repo", displayName: "Active repo", available: true, counts: { open: 2, closed: 1 } },
      { id: "long-repo", displayName: "This project name is deliberately extremely long for dropdown alignment", available: true, counts: { open: 12, closed: 0 } },
      { id: "empty-repo", displayName: "Empty repo", available: true, counts: { open: 0, closed: 0 } },
    ];
    const plans = [
      { id: "pending", projectId: "active-repo", projectName: "Active repo", title: "Pending plan", state: "open", priority: "P2", checklistDone: 0, checklistTotal: 2, agentSessions: [], relativeFile: "plans/pending.md", absolutePath: "/tmp/plans/pending.md", createdAt: "2026-08-30", updatedAt: "2026-08-30T06:00:00.000Z" },
      { id: "active", projectId: "active-repo", projectName: "Active repo", title: "Active plan", state: "open", priority: "P1", checklistDone: 1, checklistTotal: 2, agentSessions: ["codex:019e2f18-930f-7052-999f-e3b083d9373e", "codex:019e2f18-930f-7052-999f-e3b083d9373f", "codex:broken"], relativeFile: "plans/active.md", absolutePath: "/tmp/plans/active.md", createdAt: "2026-08-30", updatedAt: "2026-08-31T06:00:00.000Z", goalExcerpt: "Read **the [collector docs](https://example.com/docs)** and [`pending.md`](pending.md).\n\n- Keep \\*literal\\*\n- Reject [bad](javascript:bad)" },
      { id: "closed", projectId: "active-repo", projectName: "Active repo", title: "Closed early", state: "closed", priority: "P3", checklistDone: 1, checklistTotal: 4, agentSessions: [], relativeFile: "plans/closed.md", absolutePath: "/tmp/plans/closed.md", createdAt: "2026-08-20", updatedAt: "2026-08-28T06:00:00.000Z", closedAt: "2026-08-29" },
    ];
    const fetchMock = vi.fn(async (url) => {
      if (url === "/api/refresh") return new Promise((resolve, reject) => { resolveRefresh = () => resolve({ ok: true, json: async () => ({}) }); rejectRefresh = reject; });
      if (String(url).startsWith("/api/plan?")) return { ok: true, text: async () => "---\ntitle: Active plan\n---\n\n## Goal\n\nRead **the [collector docs](https://example.com/docs)**, [`pending.md`](pending.md), and the [guide](../docs/guide.md).\n\n- Keep \\*literal\\*\n- Parent line\n  continues here\n  - Nested item\n  continuation after child\n- Reject [bad](javascript:bad)\n\n| Name | Count |\n| :--- | ---: |\n| Primary | 42 |\n\n## Steps\n\n- [x] Source body\n- [ ] Review result\n- [ ] Parent task\n  - [ ] Child task\n" };
      if (String(url).startsWith("/api/markdown?")) { const requested = new URL(url, "http://localhost").searchParams.get("path"); return { ok: true, json: async () => requested.endsWith("details.md") ? { content: "# Details\n\nNested preview body.", absolutePath: "/tmp/docs/details.md", relativeFile: "docs/details.md" } : { content: "# Guide\n\nPreview body. Open [Details](details.md).", absolutePath: "/tmp/docs/guide.md", relativeFile: "docs/guide.md" } }; }
      if (String(url).startsWith("/api/open-plan?")) return { ok: true, json: async () => ({ opened: true }) };
      if (String(url).startsWith("/api/open-chat?")) return { ok: true, json: async () => ({ opened: true }) };
      if (url === "/api/overview") return { ok: true, json: async () => ({ schemaVersion: 2, snapshotId: "main-snapshot", refreshedAt: "2026-08-30T00:00:00.000Z", incomplete: false, nativeActions: true, health: { state: "healthy" }, summary: { projects: 3, open: 2, closed: 1, invalid: 1 }, diagnostics: [], latestScan: { schemaVersion: 1, startedAt: "2026-08-30T00:00:00.000Z", finishedAt: "2026-08-30T00:00:01.000Z", durationMs: 1000, trigger: "startup", outcome: "success", snapshotId: "main-snapshot", diagnostics: [{ severity: "error", code: "PLAN_STATE_INVALID", message: "Unsupported plan state", project: "Active repo", relativeFile: "plans/broken.md" }, { severity: "warning", code: "PROJECT_ROOT_UNAVAILABLE", message: "Project root unavailable", project: "Missing repo" }], invalidPlans: [{ project: "Active repo", relativeFile: "plans/broken.md", diagnostics: [{ severity: "error", code: "PLAN_STATE_INVALID", message: "Unsupported plan state" }] }] } }) };
      const collection = new URL(url, "http://localhost").searchParams.get("name");
      return { ok: true, json: async () => ({ snapshotId: "main-snapshot", items: collection === "repositories" ? repositories : collection === "openPlans" ? plans.filter((plan) => plan.state === "open") : plans.filter((plan) => plan.state === "closed"), nextCursor: null }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<App />);

    await screen.findByRole("combobox", { name: "Project" });
    expect(container).toHaveTextContent(`v${packageJson.version}`);
    const refreshedTime = screen.getByRole("button", { name: /^Refreshed .*; show full timestamp$/ });
    expect(refreshedTime).toHaveTextContent(/^Refreshed .* ago$/); fireEvent.click(refreshedTime); expect(refreshedTime).toHaveAccessibleName(/^Aug 30, 2026.*; show relative time$/);
    const viewControl = screen.getByRole("radiogroup", { name: "Plan state" });
    expect(viewControl).toHaveTextContent("All 3Pending 1Active 1Open 2Closed 1");
    expect(container.textContent).toContain("Pending plan");
    expect(container.textContent).toContain("Active plan");
    expect(container.textContent).not.toContain("Closed early");
    fireEvent.click(screen.getByRole("radio", { name: "All 3" }));
    expect(await screen.findByRole("heading", { name: "Plans - 3 matching" })).toBeInTheDocument();
    expect(container.textContent).toContain("Closed early");
    fireEvent.click(screen.getByRole("radio", { name: "Open 2" }));
    expect(screen.getByRole("heading", { name: "Plans - 2 matching" })).toHaveClass("section-kicker");
    const pendingTitleLine = screen.getByRole("heading", { name: "Pending plan" }).closest(".plan-title-line");
    expect(pendingTitleLine.querySelector(".priority")).toHaveTextContent("P2");
    expect(pendingTitleLine.querySelector(".workflow")).toBeNull();

    const activeTimestamp = screen.getByRole("button", { name: /^Active: .*; show full timestamp$/ });
    expect(activeTimestamp).toHaveTextContent("Active");
    fireEvent.click(activeTimestamp);
    expect(activeTimestamp).toHaveAccessibleName(/^Active: Aug 31, 2026.*; show relative time$/);
    expect(activeTimestamp).toHaveTextContent("Aug 31, 2026");

    fireEvent.click(screen.getByRole("button", { name: "Open Active plan" }));
    const docsLink = await screen.findByRole("link", { name: "collector docs" });
    expect(docsLink).toHaveAttribute("href", "https://example.com/docs");
    expect(docsLink.closest("strong")).toHaveTextContent("the collector docs");
    const linkedPlanButton = screen.getByRole("button", { name: "pending.md" });
    expect(linkedPlanButton.querySelector("code")).toBeInTheDocument();
    fireEvent.click(linkedPlanButton);
    expect(screen.getAllByRole("dialog", { name: "Plan details" })).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Pending plan", level: 2 })).toBeInTheDocument();
    fireEvent.click(document.querySelectorAll(".mantine-Drawer-close")[1]);
    fireEvent.click(screen.getByRole("button", { name: "guide" }));
    expect(await screen.findByRole("dialog", { name: "Markdown preview" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Guide" })).toBeInTheDocument();
    expect(screen.getByText(/Preview body/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(await screen.findByRole("heading", { name: "Details" })).toBeInTheDocument();
    expect(screen.getByText("Nested preview body.")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`source=${encodeURIComponent("/tmp/docs/guide.md")}`) && String(url).includes(encodeURIComponent("/tmp/docs/details.md")))).toBe(true);
    fireEvent.click(document.querySelectorAll(".mantine-Drawer-close")[1]);
    expect(screen.getByText("Keep *literal*")).toBeInTheDocument();
    expect(screen.getByText("Reject bad")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    const parentItem = [...document.querySelectorAll(".plan-content > ul > li")].find((item) => item.textContent.includes("Parent line"));
    expect(parentItem).toHaveTextContent("Parent line continues here");
    expect(parentItem.querySelector("ul > li")).toHaveTextContent("Nested item");
    expect(parentItem.textContent.indexOf("Nested item")).toBeLessThan(parentItem.textContent.indexOf("continuation after child"));
    const markdownTable = screen.getByRole("table"); expect(markdownTable).toHaveTextContent("NameCountPrimary42"); expect(markdownTable.closest("[role=region]")).toHaveAccessibleName("Scrollable Markdown table");
    const pathButton = screen.getByRole("button", { name: "/tmp/plans/active.md" });
    expect(document.querySelector(".plan-content").compareDocumentPosition(pathButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const planTasks = document.querySelectorAll(".plan-content .task-list-item input");
    expect(planTasks).toHaveLength(4); expect(planTasks[0]).toBeChecked(); expect(planTasks[1]).not.toBeChecked();
    expect(planTasks[0]).toHaveAccessibleName("Source body"); expect(planTasks[1]).toHaveAccessibleName("Review result");
    const parentTask = screen.getByRole("checkbox", { name: "Parent task" }).closest(".task-list-item");
    expect(parentTask.querySelector(":scope > .task-text")).toHaveTextContent("Parent task");
    expect(parentTask.querySelector(":scope > ul .task-text")).toHaveTextContent("Child task");
    expect(pathButton).toHaveClass("detail-meta-value"); fireEvent.click(pathButton); expect(await screen.findByText("Opened in system")).toBeInTheDocument();
    const detailStats = document.querySelector(".detail-stats");
    expect([...detailStats.querySelectorAll(".detail-stat")].find((item) => item.textContent.includes("Priority"))).toHaveTextContent("PriorityP1");
    expect([...detailStats.querySelectorAll(".detail-stat")].find((item) => item.textContent.includes("State"))).toHaveTextContent("StateActive");
    expect(screen.queryByText("Plan", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy path" })).toBeNull();
    const goChat = screen.getByRole("button", { name: "Go chat" }); fireEvent.click(goChat); expect(await screen.findByText("Opened in Codex")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/open-chat?id=active") && String(url).includes(encodeURIComponent("codex:019e2f18-930f-7052-999f-e3b083d9373f")))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Choose agent session" }));
    const sessionItems = await screen.findAllByRole("menuitem");
    expect(sessionItems).toHaveLength(2);
    expect(sessionItems[0]).toHaveTextContent("Latest · codex:019e2f18-930f-7052-999f-e3b083d9373f");
    expect(sessionItems[1]).toHaveTextContent("codex:019e2f18-930f-7052-999f-e3b083d9373e");
    fireEvent.click(screen.getByRole("button", { name: "Choose agent session" }));
    const copyGoal = screen.getByRole("button", { name: "Copy goal command" });
    expect(copyGoal.compareDocumentPosition(document.querySelector(".plan-content")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const sessionLink = screen.getByRole("button", { name: "codex:019e2f18-930f-7052-999f-e3b083d9373f" }); expect(sessionLink).toHaveClass("detail-meta-value");
    const detailUpdated = screen.getByRole("button", { name: /^Updated: .*; show full timestamp$/ });
    fireEvent.click(detailUpdated);
    expect(detailUpdated).toHaveAccessibleName(/^Updated: Aug 31, 2026.*; show relative time$/);
    fireEvent.click(document.querySelector(".mantine-Drawer-close"));

    const projectInput = container.querySelector('input[aria-label="Project"]');
    fireEvent.click(projectInput);
    await waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(3));
    const longOption = [...document.querySelectorAll('[role="option"]')].find((option) => option.textContent.includes("deliberately extremely long"));
    expect(longOption).toHaveTextContent("This project name is deliberately extremely long for dropdown alignment12 open");
    expect(longOption.querySelector(".project-option-name")).toHaveTextContent("This project name is deliberately extremely long for dropdown alignment");
    expect(longOption.querySelector(".project-option-count")).toHaveTextContent("12 open");

    fireEvent.keyDown(projectInput, { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.keyDown(projectInput, { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.keyDown(projectInput, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(projectInput).toHaveValue("This project name is deliberately extremely long for dropdown alignment"));
    expect(projectInput.value).not.toContain("12 open");

    const healthButton = container.querySelector(".health-button");
    expect(healthButton).toHaveTextContent("healthy");
    expect(healthButton.parentElement).toContainElement(refreshedTime);
    expect(healthButton.compareDocumentPosition(refreshedTime) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    fireEvent.click(healthButton);
    expect(await screen.findByRole("dialog", { name: "Scan history" })).toBeInTheDocument();
    const healthStatus = screen.getByRole("status", { name: "Scan history: healthy" }); expect(healthStatus).toHaveTextContent("healthy");
    expect(screen.queryByText(/invalid$/)).toBeNull(); expect(screen.queryByText(/diagnostics shown/)).toBeNull();
    expect(screen.getByText("Invalid plans")).toBeInTheDocument(); expect(screen.getAllByText("PLAN_STATE_INVALID")).toHaveLength(1); expect(screen.getAllByText("Active repo · plans/broken.md")).toHaveLength(1);
    expect(screen.getByText("Scan diagnostics")).toBeInTheDocument(); expect(screen.getByText("PROJECT_ROOT_UNAVAILABLE")).toBeInTheDocument(); expect(screen.getByText("Missing repo")).toBeInTheDocument();
    const refreshButton = screen.getByRole("button", { name: "Refresh" });
    fireEvent.click(refreshButton);
    await waitFor(() => { expect(healthStatus).toHaveTextContent("loading"); expect(refreshButton).toHaveTextContent("Refresh"); expect(refreshButton).toHaveClass("refreshing"); expect(refreshButton).toBeDisabled(); expect(refreshButton.querySelector(".refresh-indicator")).toBeNull(); expect(refreshButton.querySelector(".mantine-Loader-root")).toBeNull(); });
    resolveRefresh();
    await waitFor(() => expect(healthStatus).toHaveTextContent("healthy"));

    fireEvent.click(refreshButton);
    await waitFor(() => expect(healthStatus).toHaveTextContent("loading"));
    rejectRefresh(new Error("Refresh unavailable"));
    await waitFor(() => expect(healthStatus).toHaveTextContent("stale"));
    const refreshAlert = screen.getByRole("alert");
    expect(refreshAlert).toHaveTextContent("Refresh unavailable");
    expect(refreshAlert.closest('[role="dialog"]')).toHaveAccessibleName("Scan history");
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    fireEvent.click(document.querySelector(".mantine-Drawer-close")); await waitFor(() => expect(container.querySelector(".health-button")).toHaveFocus());

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("bootstrap"))).toBe(false);
  }, 300_000);
});

describe("dashboard selection persistence and live refresh", () => {
  function makePlan(overrides = {}) {
    return { id: "active-plan", projectId: "repo", projectName: "Repo", title: "Active plan", state: "open", priority: "P2", checklistDone: 1, checklistTotal: 2, agentSessions: [], relativeFile: "plans/active.md", absolutePath: "/tmp/plans/active.md", fingerprint: "fp", createdAt: "2026-09-01", updatedAt: "2026-09-01T06:00:00.000Z", ...overrides };
  }
  function dashboardFetch(getState) {
    const calls = [];
    const fetchMock = vi.fn(async (url, options = {}) => {
      const target = String(url);
      const method = options.method || "GET";
      calls.push({ url: target, method });
      if (target.startsWith("/api/plan?")) return { ok: true, text: async () => "## Goal\n\nBody." };
      if (target === "/api/refresh") {
        const state = getState();
        return state.failRefresh ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, json: async () => ({}) };
      }
      if (target === "/api/overview") {
        const state = getState();
        if (state.failOverview) return { ok: false, status: 503, json: async () => ({}) };
        return { ok: true, json: async () => state.overview };
      }
      const collection = new URL(target, "http://localhost").searchParams.get("name");
      const state = getState();
      const items = collection === "repositories"
        ? [{ id: "repo", displayName: "Repo", available: true, counts: { open: state.plans.filter((item) => item.state === "open").length, closed: state.plans.filter((item) => item.state === "closed").length } }]
        : collection === "openPlans" ? state.plans.filter((item) => item.state === "open") : state.plans.filter((item) => item.state === "closed");
      return { ok: true, json: async () => ({ snapshotId: state.snapshotId, items, nextCursor: null }) };
    });
    return { fetchMock, calls };
  }
  function overviewFor(state) {
    return { schemaVersion: 2, snapshotId: state.snapshotId, refreshedAt: state.refreshedAt, incomplete: false, nativeActions: state.nativeActions ?? true, health: { state: "healthy" }, summary: { projects: 1, open: state.plans.filter((item) => item.state === "open").length, closed: state.plans.filter((item) => item.state === "closed").length, invalid: 0 }, diagnostics: [] };
  }
  function stateWith({ plans = [makePlan()], snapshotId = "selection-snapshot", refreshedAt = new Date().toISOString(), nativeActions = true } = {}) {
    const state = { plans, snapshotId, refreshedAt, nativeActions };
    state.overview = overviewFor(state);
    return state;
  }

  it("restores the saved view, project, search, and open plan from the URL and persists changes", async () => {
    const state = stateWith();
    const { fetchMock } = dashboardFetch(() => state);
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState(null, "", "/#view=active&project=repo&q=plan&plan=active-plan");
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Active plan", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Active 1" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Project" })).toHaveValue("Repo");
    expect(screen.getByRole("textbox", { name: "Search plans" })).toHaveValue("plan");
    expect(JSON.parse(window.localStorage.getItem("planrock.dashboard.selection"))).toMatchObject({ view: "active", project: "repo", query: "plan", selectedId: "active-plan" });

    fireEvent.click(screen.getByRole("radio", { name: "Closed 0" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search plans" }), { target: { value: "updated" } });
    fireEvent.click(document.querySelector(".mantine-Drawer-close"));
    await waitFor(() => {
      const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      expect(params.get("view")).toBe("closed");
      expect(params.get("q")).toBe("updated");
      expect(params.get("plan")).toBeNull();
    });

    cleanup();
    render(<App />);
    expect(await screen.findByRole("radio", { name: "Closed 0" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Search plans" })).toHaveValue("updated");
    expect(screen.queryByRole("dialog", { name: "Plan details" })).toBeNull();
  }, 120_000);

  it("falls back to the locally saved selection when the URL has no selection state", async () => {
    const state = stateWith();
    const { fetchMock } = dashboardFetch(() => state);
    vi.stubGlobal("fetch", fetchMock);
    window.localStorage.setItem("planrock.dashboard.selection", JSON.stringify({ view: "closed", project: null, query: "saved query", selectedId: null }));
    render(<App />);

    expect(await screen.findByRole("radio", { name: "Closed 0" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Search plans" })).toHaveValue("saved query");
    expect(selectionHash({ view: "closed", project: null, query: "saved query", selectedId: null })).toBe("#view=closed&q=saved+query");
    expect(initialSelection()).toMatchObject({ view: "closed", query: "saved query" });
  }, 120_000);

  it("reloads stale data and refreshes local data when the tab becomes visible again", async () => {
    const oldRefreshedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const freshRefreshedAt = new Date().toISOString();
    let state = stateWith({ plans: [makePlan({ id: "live-plan", title: "Old title", relativeFile: "plans/live.md", absolutePath: "/tmp/plans/live.md" })], snapshotId: "live-1", refreshedAt: oldRefreshedAt });
    const { fetchMock, calls } = dashboardFetch(() => state);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Old title" })).toBeInTheDocument();

    state = stateWith({ plans: [makePlan({ id: "live-plan", title: "Fresh title", relativeFile: "plans/live.md", absolutePath: "/tmp/plans/live.md" })], snapshotId: "live-2", refreshedAt: freshRefreshedAt });
    fireEvent(document, new Event("visibilitychange"));

    await waitFor(() => expect(calls.some((call) => call.url === "/api/refresh" && call.method === "POST")).toBe(true));
    expect(await screen.findByRole("heading", { name: "Fresh title" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Old title" })).toBeNull();
    const overviewCalls = calls.map((call, index) => ({ ...call, index })).filter((call) => call.url === "/api/overview");
    const refreshCall = calls.findIndex((call) => call.url === "/api/refresh");
    expect(overviewCalls).toHaveLength(2);
    expect(overviewCalls[0].index).toBeLessThan(refreshCall);
    expect(refreshCall).toBeLessThan(overviewCalls[1].index);
    expect(document.querySelector(".refresh-time time")).toHaveAttribute("dateTime", freshRefreshedAt);
  }, 120_000);

  it("reloads read-only remote viewers on return without requesting a server refresh", async () => {
    const oldRefreshedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    let state = stateWith({ plans: [makePlan({ id: "remote-plan", title: "Remote old", relativeFile: "plans/remote.md", absolutePath: "/tmp/plans/remote.md" })], snapshotId: "remote-1", refreshedAt: oldRefreshedAt, nativeActions: false });
    const { fetchMock, calls } = dashboardFetch(() => state);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Remote old" })).toBeInTheDocument();

    state = stateWith({ plans: [makePlan({ id: "remote-plan", title: "Remote fresh", relativeFile: "plans/remote.md", absolutePath: "/tmp/plans/remote.md" })], snapshotId: "remote-2", refreshedAt: new Date().toISOString(), nativeActions: false });
    fireEvent(document, new Event("visibilitychange"));

    expect(await screen.findByRole("heading", { name: "Remote fresh" })).toBeInTheDocument();
    expect(calls.some((call) => call.url === "/api/refresh")).toBe(false);
    expect(calls.filter((call) => call.url === "/api/overview")).toHaveLength(2);
  }, 120_000);

  it("keeps the last successful refresh timestamp and plan data when a background reload fails", async () => {
    const refreshedAt = new Date(Date.now() - 60 * 1000).toISOString();
    let state = stateWith({ plans: [makePlan({ id: "stable-plan", title: "Stable title", relativeFile: "plans/stable.md", absolutePath: "/tmp/plans/stable.md" })], snapshotId: "stable-1", refreshedAt });
    const { fetchMock } = dashboardFetch(() => state);
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Stable title" })).toBeInTheDocument();

    state = { ...state, failOverview: true };
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Planrock API returned 503");
    expect(screen.getByRole("heading", { name: "Stable title" })).toBeInTheDocument();
    expect(document.querySelector(".refresh-time time")).toHaveAttribute("dateTime", refreshedAt);
  }, 120_000);
});
