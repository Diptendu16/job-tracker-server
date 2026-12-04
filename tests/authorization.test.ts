import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { Invite } from "../src/models/Invite.js";
import { Membership } from "../src/models/Membership.js";
import {
  startServer,
  stopServer,
  registerUser,
  addApplication,
  joinWorkspace,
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

const ws = (user: TestUser) => `/api/workspaces/${user.workspaceId}`;

describe("workspace isolation", () => {
  it("lists only the workspaces the user belongs to", async () => {
    const res = await as(server, alice.token).get("/api/workspaces");

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe(alice.workspaceId);
  });

  it("forbids a non-member on every workspace endpoint", async () => {
    const attempts: Array<["get" | "post", string, object?]> = [
      ["get", `${ws(alice)}/applications`],
      ["get", `${ws(alice)}/applications/board`],
      ["get", `${ws(alice)}/applications/needs-attention`],
      [
        "post",
        `${ws(alice)}/applications`,
        {
          company: "X",
          role: "Y",
          platform: "OTHER",
          appliedDate: "2026-11-10",
        },
      ],
      ["get", `${ws(alice)}/resume-versions`],
      ["post", `${ws(alice)}/resume-versions`, { name: "Sneaky" }],
      ["get", `${ws(alice)}/analytics`],
      ["get", `${ws(alice)}/activity`],
      ["post", `${ws(alice)}/activity/clear`],
      ["post", `${ws(alice)}/invites`],
    ];

    const client = as(server, bob.token);
    for (const [method, path, body] of attempts) {
      const res =
        method === "post"
          ? await client.post(path, body)
          : await client.get(path);
      expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403);
    }
  });

  it("requires login on workspace endpoints (401)", async () => {
    const res = await request(server.url).get(`${ws(alice)}/applications`);
    expect(res.status).toBe(401);
  });

  it("treats a well-formed but unknown workspace ID as forbidden", async () => {
    const res = await as(server, alice.token).get(
      "/api/workspaces/000000000000000000000000/applications",
    );
    expect(res.status).toBe(403);
  });

  it("rejects malformed IDs with 400, not 500", async () => {
    const badWorkspace = await as(server, alice.token).get(
      "/api/workspaces/not-an-id/applications",
    );
    expect(badWorkspace.status).toBe(400);

    const badApplication = await as(server, alice.token).get(
      `${ws(alice)}/applications/not-an-id`,
    );
    expect(badApplication.status).toBe(400);
  });

  it("cannot reach another workspace's application by ID through your own workspace", async () => {
    const aliceApp = await addApplication(server, alice, {
      company: "Private Co",
    });
    const client = as(server, bob.token);

    expect(
      (await client.get(`${ws(bob)}/applications/${aliceApp._id}`)).status,
    ).toBe(404);
    expect(
      (
        await client.patch(`${ws(bob)}/applications/${aliceApp._id}`, {
          company: "Hacked",
        })
      ).status,
    ).toBe(404);
    expect(
      (await client.delete(`${ws(bob)}/applications/${aliceApp._id}`)).status,
    ).toBe(404);

    const stillThere = await as(server, alice.token).get(
      `${ws(alice)}/applications/${aliceApp._id}`,
    );
    expect(stillThere.status).toBe(200);
    expect(stillThere.body.data.company).toBe("Private Co");
  });
});

describe("invites", () => {
  it("lets only the owner create invites", async () => {
    await joinWorkspace(server, alice, bob);

    const asMember = await as(server, bob.token).post(`${ws(alice)}/invites`);
    expect(asMember.status).toBe(403);

    const asOwner = await as(server, alice.token).post(`${ws(alice)}/invites`);
    expect(asOwner.status).toBe(201);
    expect(asOwner.body.data.link).toContain("/invite/");
  });

  it("adds a MEMBER who then sees the shared data", async () => {
    await addApplication(server, alice, { company: "Shared Co" });
    await joinWorkspace(server, alice, bob);

    const list = await as(server, bob.token).get(`${ws(alice)}/applications`);
    expect(list.status).toBe(200);
    expect(
      list.body.data.applications.map((a: { company: string }) => a.company),
    ).toContain("Shared Co");

    const workspaces = await as(server, bob.token).get("/api/workspaces");
    expect(workspaces.body.data).toHaveLength(2);
    const shared = workspaces.body.data.find(
      (w: { id: string }) => w.id === alice.workspaceId,
    );
    expect(shared.role).toBe("MEMBER");
  });

  it("does not create a second membership when accepted twice", async () => {
    const inviteToken = await joinWorkspace(server, alice, bob);
    const again = await as(server, bob.token).post(
      `/api/invites/${inviteToken}/accept`,
    );

    expect(again.status).toBe(200);
    expect(
      await Membership.countDocuments({
        workspace: alice.workspaceId,
        user: bob.id,
      }),
    ).toBe(1);
  });

  it("rejects an unknown invite token with 404", async () => {
    const res = await as(server, bob.token).post(
      "/api/invites/deadbeef/accept",
    );
    expect(res.status).toBe(404);
  });

  it("rejects an expired invite with 410", async () => {
    const invite = await as(server, alice.token).post(`${ws(alice)}/invites`);
    const inviteToken = String(invite.body.data.link).split("/invite/")[1];
    await Invite.updateOne(
      { token: inviteToken },
      { expiresAt: new Date(Date.now() - 1000) },
    );

    const details = await as(server, bob.token).get(
      `/api/invites/${inviteToken}`,
    );
    const accept = await as(server, bob.token).post(
      `/api/invites/${inviteToken}/accept`,
    );

    expect(details.status).toBe(410);
    expect(accept.status).toBe(410);
    expect(
      await Membership.countDocuments({
        workspace: alice.workspaceId,
        user: bob.id,
      }),
    ).toBe(0);
  });

  it("requires login to accept an invite", async () => {
    const invite = await as(server, alice.token).post(`${ws(alice)}/invites`);
    const inviteToken = String(invite.body.data.link).split("/invite/")[1];

    const res = await request(server.url).post(
      `/api/invites/${inviteToken}/accept`,
    );

    expect(res.status).toBe(401);
  });
});
