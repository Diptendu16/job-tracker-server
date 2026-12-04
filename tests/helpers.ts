import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import { expect } from "vitest";
import { createApp } from "../src/app.js";
import { initSocket, getIO } from "../src/socket/index.js";

// ---------- server ----------

export interface TestServer {
  url: string;
  httpServer: Server;
}

// A real HTTP server with Socket.io attached, on a random free port, like production
export async function startServer(): Promise<TestServer> {
  const httpServer = createServer(createApp());
  initSocket(httpServer);
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve),
  );
  const { port } = httpServer.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, httpServer };
}

export async function stopServer(server: TestServer): Promise<void> {
  server.httpServer.closeAllConnections();
  await new Promise<void>((resolve) => {
    getIO().close(() => resolve());
  });
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------- users and requests ----------

let emailCounter = 0;
export function uniqueEmail(): string {
  emailCounter += 1;
  return `user${emailCounter}.${Math.random().toString(36).slice(2, 8)}@test.dev`;
}

export interface TestUser {
  id: string;
  name: string;
  email: string;
  password: string;
  token: string;
  workspaceId: string; // their personal workspace
}

export async function registerUser(
  server: TestServer,
  overrides: Partial<{ name: string; email: string; password: string }> = {},
): Promise<TestUser> {
  const body = {
    name: overrides.name ?? "Test User",
    email: overrides.email ?? uniqueEmail(),
    password: overrides.password ?? "password123",
  };
  const res = await request(server.url).post("/api/auth/register").send(body);
  if (res.status !== 201) {
    throw new Error(
      `Test setup: register failed with ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return {
    id: res.body.data.user.id,
    name: body.name,
    email: body.email,
    password: body.password,
    token: res.body.data.token,
    workspaceId: res.body.data.workspace.id,
  };
}

// Requests authenticated with a Bearer token (and optional extra headers)
export function as(
  server: TestServer,
  token?: string,
  headers: Record<string, string> = {},
) {
  const base = request(server.url);
  const prepare = (req: request.Test) => {
    if (token) req.set("Authorization", `Bearer ${token}`);
    Object.entries(headers).forEach(([key, value]) => req.set(key, value));
    return req;
  };
  return {
    get: (path: string) => prepare(base.get(path)),
    delete: (path: string) => prepare(base.delete(path)),
    post: (path: string, body?: object) => {
      const req = prepare(base.post(path));
      return body ? req.send(body) : req;
    },
    patch: (path: string, body?: object) => {
      const req = prepare(base.patch(path));
      return body ? req.send(body) : req;
    },
  };
}

// ---------- applications and workspaces ----------

export interface AppRecord {
  _id: string;
  company: string;
  role: string;
  status: string;
  [key: string]: unknown;
}

export function appBody(overrides: Record<string, unknown> = {}) {
  return {
    company: "Acme",
    role: "Intern",
    platform: "LINKEDIN",
    appliedDate: "2026-11-10",
    ...overrides,
  };
}

export async function addApplication(
  server: TestServer,
  user: TestUser,
  overrides: Record<string, unknown> = {},
  workspaceId: string = user.workspaceId,
): Promise<AppRecord> {
  const res = await as(server, user.token).post(
    `/api/workspaces/${workspaceId}/applications`,
    appBody(overrides),
  );
  if (res.status !== 201) {
    throw new Error(
      `Test setup: create application failed with ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return res.body.data as AppRecord;
}

// Owner creates an invite link and the member accepts it
export async function joinWorkspace(
  server: TestServer,
  owner: TestUser,
  member: TestUser,
) {
  const invite = await as(server, owner.token).post(
    `/api/workspaces/${owner.workspaceId}/invites`,
  );
  const inviteToken = String(invite.body.data.link).split("/invite/")[1];
  const res = await as(server, member.token).post(
    `/api/invites/${inviteToken}/accept`,
  );
  if (res.status !== 200) {
    throw new Error(
      `Test setup: accepting invite failed with ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return inviteToken;
}

// ---------- sockets ----------

export function connectClient(
  server: TestServer,
  token: string,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(server.url, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (err) => {
      socket.close();
      reject(err);
    });
  });
}

export function joinRoom(
  socket: Socket,
  workspaceId: unknown,
): Promise<{ success: boolean; message?: string }> {
  return new Promise((resolve) =>
    socket.emit("workspace:join", workspaceId, resolve),
  );
}

// Register this BEFORE triggering the action that should cause the event
export function waitForEvent<T = any>(
  socket: Socket,
  event: string,
  timeoutMs = 2000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for "${event}"`));
    }, timeoutMs);
    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

// Runs the action, then waits a moment and asserts the socket heard nothing
export async function expectNoEvent(
  socket: Socket,
  event: string,
  action: () => Promise<unknown>,
  waitMs = 400,
) {
  let received = false;
  const handler = () => {
    received = true;
  };
  socket.on(event, handler);
  await action();
  await sleep(waitMs);
  socket.off(event, handler);
  expect(received, `Unexpected "${event}" event received`).toBe(false);
}
