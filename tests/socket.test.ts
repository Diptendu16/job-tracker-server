import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import jwt from "jsonwebtoken";
import type { Socket } from "socket.io-client";
import { env } from "../src/config/env.js";
import {
  startServer,
  stopServer,
  registerUser,
  addApplication,
  joinWorkspace,
  connectClient,
  joinRoom,
  waitForEvent,
  expectNoEvent,
  as,
  type TestServer,
  type TestUser,
} from "./helpers.js";

let server: TestServer;
let alice: TestUser;
let bob: TestUser;
let carol: TestUser; // never invited to Alice's workspace
let sockets: Socket[] = [];

beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await stopServer(server);
});
beforeEach(async () => {
  alice = await registerUser(server, { name: "Alice" });
  bob = await registerUser(server, { name: "Bob" });
  carol = await registerUser(server, { name: "Carol" });
  await joinWorkspace(server, alice, bob);
});
afterEach(() => {
  sockets.forEach((socket) => socket.disconnect());
  sockets = [];
});

// Connects a client and remembers it so it is closed after the test
async function connect(user: TestUser) {
  const socket = await connectClient(server, user.token);
  sockets.push(socket);
  return socket;
}

describe("connecting", () => {
  it("rejects a connection with no token", async () => {
    await expect(connectClient(server, "")).rejects.toThrow(
      "Authentication required",
    );
  });

  it("rejects a garbage token", async () => {
    await expect(connectClient(server, "garbage")).rejects.toThrow(
      "Invalid or expired token",
    );
  });

  it("rejects an expired token", async () => {
    const expired = jwt.sign(
      { id: alice.id, exp: Math.floor(Date.now() / 1000) - 60 },
      env.JWT_SECRET,
    );
    await expect(connectClient(server, expired)).rejects.toThrow(
      "Invalid or expired token",
    );
  });

  it("accepts a valid token", async () => {
    const socket = await connect(alice);
    expect(socket.connected).toBe(true);
  });
});

describe("joining rooms", () => {
  it("lets a member join their workspace", async () => {
    const socket = await connect(bob);
    expect((await joinRoom(socket, alice.workspaceId)).success).toBe(true);
  });

  it("refuses a non-member", async () => {
    const socket = await connect(carol);
    const ack = await joinRoom(socket, alice.workspaceId);

    expect(ack.success).toBe(false);
    expect(ack.message).toBe("Not a member of this workspace");
  });

  it("refuses malformed workspace IDs and keeps working afterwards", async () => {
    const socket = await connect(bob);

    for (const bad of ["not-an-id", 123, { $ne: null }, null]) {
      const ack = await joinRoom(socket, bad);
      expect(ack.success).toBe(false);
      expect(ack.message).toBe("Invalid workspace ID");
    }

    // A join with no acknowledgment callback must not crash the server either
    socket.emit("workspace:join", "not-an-id");
    expect((await joinRoom(socket, alice.workspaceId)).success).toBe(true);
  });
});

describe("live events", () => {
  it("delivers application.created with the application and the actor", async () => {
    const bobSocket = await connect(bob);
    await joinRoom(bobSocket, alice.workspaceId);

    const received = waitForEvent(bobSocket, "application.created");
    const created = await addApplication(server, alice, {
      company: "LiveCorp",
    });
    const payload = await received;

    expect(payload.workspaceId).toBe(alice.workspaceId);
    expect(payload.application._id).toBe(created._id);
    expect(payload.application.company).toBe("LiveCorp");
    expect(payload.actor).toEqual({ id: alice.id, name: "Alice" });
  });

  it("delivers updates and deletes", async () => {
    const app = await addApplication(server, alice);
    const bobSocket = await connect(bob);
    await joinRoom(bobSocket, alice.workspaceId);
    const path = `/api/workspaces/${alice.workspaceId}/applications/${app._id}`;

    const updated = waitForEvent(bobSocket, "application.updated");
    await as(server, alice.token).patch(path, { status: "OA" });
    expect((await updated).application.status).toBe("OA");

    const deleted = waitForEvent(bobSocket, "application.deleted");
    await as(server, alice.token).delete(path);
    const payload = await deleted;
    expect(payload.applicationId).toBe(app._id);
    expect(payload.deletedAt).toEqual(expect.any(String));
  });

  it("never reaches someone who is not in the workspace", async () => {
    const carolSocket = await connect(carol);
    const ack = await joinRoom(carolSocket, alice.workspaceId);
    expect(ack.success).toBe(false);

    await expectNoEvent(carolSocket, "application.created", () =>
      addApplication(server, alice),
    );
    await expectNoEvent(carolSocket, "activity.created", () =>
      addApplication(server, alice),
    );
  });

  it("skips the tab that made the change, but still reaches everyone else", async () => {
    const aliceSocket = await connect(alice);
    const bobSocket = await connect(bob);
    await joinRoom(aliceSocket, alice.workspaceId);
    await joinRoom(bobSocket, alice.workspaceId);

    const bobGets = waitForEvent(bobSocket, "application.created");
    await expectNoEvent(aliceSocket, "application.created", async () => {
      // The frontend sends its socket ID in this header on every request
      await as(server, alice.token, { "X-Socket-Id": aliceSocket.id! }).post(
        `/api/workspaces/${alice.workspaceId}/applications`,
        {
          company: "Mine",
          role: "Intern",
          platform: "OTHER",
          appliedDate: "2026-11-10",
        },
      );
    });

    expect((await bobGets).application.company).toBe("Mine");
  });

  it("sends activity.created to everyone, including the person who acted", async () => {
    const aliceSocket = await connect(alice);
    const bobSocket = await connect(bob);
    await joinRoom(aliceSocket, alice.workspaceId);
    await joinRoom(bobSocket, alice.workspaceId);

    const aliceGets = waitForEvent(aliceSocket, "activity.created");
    const bobGets = waitForEvent(bobSocket, "activity.created");
    await as(server, alice.token, { "X-Socket-Id": aliceSocket.id! }).post(
      `/api/workspaces/${alice.workspaceId}/applications`,
      {
        company: "Everyone",
        role: "Intern",
        platform: "OTHER",
        appliedDate: "2026-11-10",
      },
    );

    expect((await aliceGets).activity.type).toBe("APPLICATION_CREATED");
    expect((await bobGets).activity.type).toBe("APPLICATION_CREATED");
  });
});

describe("reconnecting", () => {
  it("forgets rooms after a reconnect until the client joins again", async () => {
    const bobSocket = await connect(bob);
    await joinRoom(bobSocket, alice.workspaceId);

    // Drop and re-establish the connection, as happens after a network blip or server restart
    bobSocket.disconnect();
    await new Promise<void>((resolve) => {
      bobSocket.once("connect", () => resolve());
      bobSocket.connect();
    });

    // New connection, no rooms: this is why the frontend must re-join on every "connect"
    await expectNoEvent(bobSocket, "application.created", () =>
      addApplication(server, alice),
    );

    await joinRoom(bobSocket, alice.workspaceId);
    const received = waitForEvent(bobSocket, "application.created");
    await addApplication(server, alice, { company: "AfterRejoin" });
    expect((await received).application.company).toBe("AfterRejoin");
  });
});
