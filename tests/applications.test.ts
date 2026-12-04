import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Application } from "../src/models/Application.js";
import {
  startServer,
  stopServer,
  registerUser,
  addApplication,
  appBody,
  sleep,
  as,
  type TestServer,
  type TestUser,
} from "./helpers.js";

let server: TestServer;
let user: TestUser;

beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await stopServer(server);
});
beforeEach(async () => {
  user = await registerUser(server, { name: "Alice" });
});

const base = () => `/api/workspaces/${user.workspaceId}/applications`;
const client = () => as(server, user.token);

describe("create", () => {
  it("defaults status to APPLIED and records who created it", async () => {
    const res = await client().post(base(), appBody());

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("APPLIED");
    expect(res.body.data.createdBy).toBe(user.id);
    expect(res.body.data.workspace).toBe(user.workspaceId);
    expect(res.body.data.lastActivityAt).toEqual(expect.any(String));
  });

  it.each([
    ["a missing company", { company: "" }, "company"],
    ["an unknown platform", { platform: "FAKEPLATFORM" }, "platform"],
    ["an unknown status", { status: "DONE" }, "status"],
    ["an invalid applied date", { appliedDate: "not-a-date" }, "appliedDate"],
    ["notes over 5000 characters", { notes: "a".repeat(5001) }, "notes"],
    [
      "a malformed resume version ID",
      { resumeVersion: "abc" },
      "resumeVersion",
    ],
  ])("rejects %s with a field-level 400", async (_label, overrides, field) => {
    const res = await client().post(base(), appBody(overrides));

    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(
      field,
    );
  });

  it("accepts blank optional fields and ignores them", async () => {
    const res = await client().post(
      base(),
      appBody({ deadline: "", followUpDate: "", notes: "" }),
    );

    expect(res.status).toBe(201);
    expect(res.body.data).not.toHaveProperty("deadline");
    expect(res.body.data).not.toHaveProperty("followUpDate");
  });
});

describe("update and delete", () => {
  it("does not reset the status when only notes are sent", async () => {
    const app = await addApplication(server, user, { status: "OA" });

    const res = await client().patch(`${base()}/${app._id}`, { notes: "test" });

    expect(res.status).toBe(200);
    expect(res.body.data.notes).toBe("test");
    expect(res.body.data.status).toBe("OA");
  });

  it("clears a date when null is sent", async () => {
    const app = await addApplication(server, user, { deadline: "2026-12-01" });
    expect(app).toHaveProperty("deadline");

    const res = await client().patch(`${base()}/${app._id}`, {
      deadline: null,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty("deadline");

    const fetched = await client().get(`${base()}/${app._id}`);
    expect(fetched.body.data).not.toHaveProperty("deadline");
  });

  it("changes the status and refreshes lastActivityAt", async () => {
    const app = await addApplication(server, user);
    await sleep(15);

    const res = await client().patch(`${base()}/${app._id}`, {
      status: "INTERVIEW",
    });

    expect(res.body.data.status).toBe("INTERVIEW");
    expect(new Date(res.body.data.lastActivityAt).getTime()).toBeGreaterThan(
      new Date(String(app.lastActivityAt)).getTime(),
    );
  });

  it("rejects an invalid status on update", async () => {
    const app = await addApplication(server, user);
    const res = await client().patch(`${base()}/${app._id}`, {
      status: "DONE",
    });
    expect(res.status).toBe(400);
  });

  it("returns 404 for an unknown application", async () => {
    const unknown = "000000000000000000000000";
    expect((await client().get(`${base()}/${unknown}`)).status).toBe(404);
    expect(
      (await client().patch(`${base()}/${unknown}`, { notes: "x" })).status,
    ).toBe(404);
    expect((await client().delete(`${base()}/${unknown}`)).status).toBe(404);
  });

  it("deletes once, then reports 404", async () => {
    const app = await addApplication(server, user);

    expect((await client().delete(`${base()}/${app._id}`)).status).toBe(200);
    expect((await client().delete(`${base()}/${app._id}`)).status).toBe(404);
  });
});

describe("listing", () => {
  it("returns an empty page for an empty workspace", async () => {
    const res = await client().get(base());

    expect(res.status).toBe(200);
    expect(res.body.data.applications).toEqual([]);
    expect(res.body.data.pagination).toMatchObject({
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
    });
  });

  it("paginates", async () => {
    for (let i = 1; i <= 12; i++) {
      await addApplication(server, user, { company: `Company ${i}` });
    }

    const first = await client().get(`${base()}?page=1&limit=5`);
    expect(first.body.data.applications).toHaveLength(5);
    expect(first.body.data.pagination).toMatchObject({
      total: 12,
      totalPages: 3,
    });

    const last = await client().get(`${base()}?page=3&limit=5`);
    expect(last.body.data.applications).toHaveLength(2);

    const beyond = await client().get(`${base()}?page=4&limit=5`);
    expect(beyond.body.data.applications).toHaveLength(0);
  });

  it("rejects invalid paging values", async () => {
    expect((await client().get(`${base()}?limit=101`)).status).toBe(400);
    expect((await client().get(`${base()}?page=0`)).status).toBe(400);
  });

  it("filters by status", async () => {
    await addApplication(server, user, { status: "APPLIED" });
    await addApplication(server, user, { status: "OA" });
    await addApplication(server, user, { status: "OA" });

    const res = await client().get(`${base()}?status=OA`);

    expect(res.body.data.applications).toHaveLength(2);
  });

  it("searches company names case-insensitively", async () => {
    await addApplication(server, user, { company: "Google LLC" });
    await addApplication(server, user, { company: "Meta" });

    const res = await client().get(`${base()}?company=goog`);

    expect(res.body.data.applications).toHaveLength(1);
    expect(res.body.data.applications[0].company).toBe("Google LLC");
  });

  it("treats regex characters in the search as plain text", async () => {
    await addApplication(server, user, { company: "C++ Corp" });
    await addApplication(server, user, { company: "Cobalt" });

    const plus = await client().get(
      `${base()}?company=${encodeURIComponent("C++")}`,
    );
    expect(plus.status).toBe(200);
    expect(plus.body.data.applications).toHaveLength(1);

    const paren = await client().get(
      `${base()}?company=${encodeURIComponent("(")}`,
    );
    expect(paren.status).toBe(200);
    expect(paren.body.data.applications).toHaveLength(0);
  });

  it("sorts newest first by default and by applied date on request", async () => {
    await addApplication(server, user, {
      company: "Older",
      appliedDate: "2026-11-01",
    });
    await sleep(5);
    await addApplication(server, user, {
      company: "Newer",
      appliedDate: "2026-11-15",
    });

    const byCreated = await client().get(base());
    expect(byCreated.body.data.applications[0].company).toBe("Newer");

    const ascending = await client().get(
      `${base()}?sortBy=appliedDate&order=asc`,
    );
    expect(
      ascending.body.data.applications.map(
        (a: { company: string }) => a.company,
      ),
    ).toEqual(["Older", "Newer"]);
  });

  it("returns every application, unpaginated, for the board", async () => {
    for (let i = 0; i < 12; i++) await addApplication(server, user);

    const res = await client().get(`${base()}/board`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(12);
  });
});

describe("needs attention", () => {
  const needs = (query: string) =>
    client().get(`${base()}/needs-attention?${query}`);

  it("flags a follow-up that is due today, using the caller's calendar date", async () => {
    await addApplication(server, user, { followUpDate: "2026-11-20" });

    const due = await needs("today=2026-11-20");
    expect(due.body.data).toHaveLength(1);
    expect(due.body.data[0].reasons).toContain("Follow-up due");

    const notYet = await needs("today=2026-11-19");
    expect(notYet.body.data).toHaveLength(0);
  });

  it("distinguishes a deadline that is soon from one that has passed", async () => {
    await addApplication(server, user, { deadline: "2026-11-20" });

    const soon = await needs("today=2026-11-19");
    expect(soon.body.data[0].reasons).toContain("Deadline soon");

    const passed = await needs("today=2026-11-25");
    expect(passed.body.data[0].reasons).toContain("Deadline passed");

    const farAway = await needs("today=2026-11-10");
    expect(farAway.body.data).toHaveLength(0);
  });

  it("ignores finished applications", async () => {
    await addApplication(server, user, {
      status: "OFFER",
      followUpDate: "2026-11-01",
    });
    await addApplication(server, user, {
      status: "REJECTED",
      followUpDate: "2026-11-01",
    });

    const res = await needs("today=2026-11-20");

    expect(res.body.data).toHaveLength(0);
  });

  it("flags applications with no activity for over 7 days", async () => {
    const app = await addApplication(server, user);
    await Application.updateOne(
      { _id: app._id },
      { lastActivityAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) },
    );

    const res = await needs("today=2026-11-20");

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].reasons).toContain("Stale (no activity)");
  });

  it("rejects a malformed date", async () => {
    const res = await needs("today=11-20-2026");
    expect(res.status).toBe(400);
  });
});

describe("analytics", () => {
  const analytics = () =>
    client().get(`/api/workspaces/${user.workspaceId}/analytics`);

  it("returns zeros and a full distribution for an empty workspace", async () => {
    const res = await analytics();

    expect(res.status).toBe(200);
    expect(res.body.data.rates).toEqual({
      total: 0,
      responseRate: 0,
      reachedInterviewRate: 0,
      rejectionRate: 0,
      offerRate: 0,
    });
    expect(res.body.data.statusDistribution).toHaveLength(5);
    expect(res.body.data.applicationsPerWeek).toEqual([]);
  });

  it("computes each rate from the current statuses", async () => {
    for (const status of ["APPLIED", "OA", "INTERVIEW", "OFFER", "REJECTED"]) {
      await addApplication(server, user, { status });
    }

    const { rates, statusDistribution } = (await analytics()).body.data;

    expect(rates.total).toBe(5);
    expect(rates.responseRate).toBe(80); // everything except the one still at APPLIED
    expect(rates.reachedInterviewRate).toBe(40); // INTERVIEW + OFFER
    expect(rates.rejectionRate).toBe(20);
    expect(rates.offerRate).toBe(20);
    expect(
      statusDistribution.every((s: { count: number }) => s.count === 1),
    ).toBe(true);
  });

  it("groups applications into ISO weeks by applied date", async () => {
    await addApplication(server, user, { appliedDate: "2026-11-16" }); // Monday
    await addApplication(server, user, { appliedDate: "2026-11-18" }); // same week
    await addApplication(server, user, { appliedDate: "2026-11-23" }); // next week

    const weeks = (await analytics()).body.data.applicationsPerWeek;

    expect(weeks).toEqual([
      { label: "2026-W47", count: 2 },
      { label: "2026-W48", count: 1 },
    ]);
  });
});

describe("resume versions", () => {
  const rvBase = () => `/api/workspaces/${user.workspaceId}/resume-versions`;

  it("validates names and links", async () => {
    expect((await client().post(rvBase(), { name: "" })).status).toBe(400);

    const script = await client().post(rvBase(), {
      name: "Bad",
      url: "javascript:alert(1)",
    });
    expect(script.status).toBe(400);

    expect(
      (
        await client().post(rvBase(), {
          name: "Good",
          url: "https://example.com/cv.pdf",
        })
      ).status,
    ).toBe(201);
    expect(
      (await client().post(rvBase(), { name: "No link", url: "" })).status,
    ).toBe(201);
  });

  it("refuses a resume version from another workspace", async () => {
    const other = await registerUser(server, { name: "Other" });
    const foreign = await as(server, other.token).post(
      `/api/workspaces/${other.workspaceId}/resume-versions`,
      { name: "Not yours" },
    );

    const res = await client().post(
      base(),
      appBody({ resumeVersion: foreign.body.data._id }),
    );

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Resume version not found in this workspace");
  });

  it("blocks deleting a version in use, until it is detached", async () => {
    const rv = (await client().post(rvBase(), { name: "Frontend v3" })).body
      .data;
    const app = await addApplication(server, user, { resumeVersion: rv._id });

    const blocked = await client().delete(`${rvBase()}/${rv._id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toContain("1 application");

    const detach = await client().patch(`${base()}/${app._id}`, {
      resumeVersion: null,
    });
    expect(detach.body.data).not.toHaveProperty("resumeVersion");

    expect((await client().delete(`${rvBase()}/${rv._id}`)).status).toBe(200);
  });
});
