import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Activity } from "../src/models/Activity.js";
import {
  startServer,
  stopServer,
  registerUser,
  addApplication,
  joinWorkspace,
  sleep,
  as,
  type TestServer,
  type TestUser,
} from "./helpers.js";

let server: TestServer;
let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await stopServer(server);
});
beforeEach(async () => {
  alice = await registerUser(server, { name: "Alice" });
  bob = await registerUser(server, { name: "Bob" });
});

interface FeedEntry {
  _id: string;
  type: string;
  actor: { userId: string; name: string };
  application?: { applicationId: string; company: string; role: string };
  fromStatus?: string;
  toStatus?: string;
}

async function feed(
  user: TestUser,
  workspaceId: string = user.workspaceId,
  query = "",
) {
  const res = await as(server, user.token).get(
    `/api/workspaces/${workspaceId}/activity${query}`,
  );
  expect(res.status).toBe(200);
  return res.body.data as FeedEntry[];
}

const appPath = (user: TestUser) =>
  `/api/workspaces/${user.workspaceId}/applications`;

describe("what gets logged", () => {
  it("logs a created application with the actor and a snapshot", async () => {
    await addApplication(server, alice, { company: "Acme", role: "Intern" });

    const entries = await feed(alice);

    expect(entries).toHaveLength(1);
    expect(entries[0].type).toBe("APPLICATION_CREATED");
    expect(entries[0].actor).toMatchObject({ userId: alice.id, name: "Alice" });
    expect(entries[0].application).toMatchObject({
      company: "Acme",
      role: "Intern",
    });
  });

  it("logs a status change with the old and new status, newest first", async () => {
    const app = await addApplication(server, alice);
    await sleep(10);
    await as(server, alice.token).patch(`${appPath(alice)}/${app._id}`, {
      status: "INTERVIEW",
    });

    const entries = await feed(alice);

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      type: "STATUS_CHANGED",
      fromStatus: "APPLIED",
      toStatus: "INTERVIEW",
    });
    expect(entries[1].type).toBe("APPLICATION_CREATED");
  });

  it("does not log edits that leave the status alone", async () => {
    const app = await addApplication(server, alice);
    const client = as(server, alice.token);

    await client.patch(`${appPath(alice)}/${app._id}`, {
      notes: "just a note",
    });
    await client.patch(`${appPath(alice)}/${app._id}`, { status: "APPLIED" }); // same status

    expect(await feed(alice)).toHaveLength(1);
  });

  it("keeps a snapshot when an application is deleted", async () => {
    const app = await addApplication(server, alice, { company: "Gone Corp" });
    await as(server, alice.token).delete(`${appPath(alice)}/${app._id}`);

    const entries = await feed(alice);

    expect(entries[0].type).toBe("APPLICATION_DELETED");
    expect(entries[0].application?.company).toBe("Gone Corp");
  });

  it("logs a member joining, once", async () => {
    const inviteToken = await joinWorkspace(server, alice, bob);
    await as(server, bob.token).post(`/api/invites/${inviteToken}/accept`); // second click

    const joined = (await feed(alice)).filter(
      (e) => e.type === "MEMBER_JOINED",
    );

    expect(joined).toHaveLength(1);
    expect(joined[0].actor.name).toBe("Bob");
  });
});

describe("reading the feed", () => {
  it("respects the limit and validates it", async () => {
    for (let i = 0; i < 3; i++) await addApplication(server, alice);

    expect(await feed(alice, alice.workspaceId, "?limit=1")).toHaveLength(1);

    const tooBig = await as(server, alice.token).get(
      `/api/workspaces/${alice.workspaceId}/activity?limit=101`,
    );
    expect(tooBig.status).toBe(400);
  });
});

describe("clearing", () => {
  it("hides entries for the person who cleared, and nobody else", async () => {
    await joinWorkspace(server, alice, bob);
    await addApplication(server, alice);
    expect(await feed(alice)).toHaveLength(2);

    const cleared = await as(server, alice.token).post(
      `/api/workspaces/${alice.workspaceId}/activity/clear`,
    );
    expect(cleared.status).toBe(200);

    expect(await feed(alice)).toHaveLength(0);
    expect(await feed(bob, alice.workspaceId)).toHaveLength(2);

    // Anything that happens afterwards shows up again
    await sleep(15);
    await addApplication(server, alice);

    expect(await feed(alice)).toHaveLength(1);
    expect(await feed(bob, alice.workspaceId)).toHaveLength(3);
  });

  it("does not delete anything from the database", async () => {
    await addApplication(server, alice);
    await as(server, alice.token).post(
      `/api/workspaces/${alice.workspaceId}/activity/clear`,
    );

    expect(await Activity.countDocuments()).toBe(1);
  });
});

describe("retention", () => {
  it("has a TTL index that expires entries after 90 days", async () => {
    const indexes = await Activity.collection.indexes();

    const ttl = indexes.find(
      (index) =>
        index.key?.createdAt === 1 && index.expireAfterSeconds !== undefined,
    );
    expect(ttl?.expireAfterSeconds).toBe(90 * 24 * 60 * 60);
  });
});
