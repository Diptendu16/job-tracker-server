import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { User } from "../src/models/User.js";
import { Workspace } from "../src/models/Workspace.js";
import { Membership } from "../src/models/Membership.js";
import { env } from "../src/config/env.js";
import {
  startServer,
  stopServer,
  registerUser,
  uniqueEmail,
  as,
  type TestServer,
} from "./helpers.js";

let server: TestServer;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await stopServer(server);
});

const registerBody = () => ({
  name: "Test User",
  email: uniqueEmail(),
  password: "password123",
});

describe("registration", () => {
  it("creates the user, a personal workspace and an OWNER membership", async () => {
    const user = await registerUser(server);

    expect(await User.countDocuments()).toBe(1);
    const workspace = await Workspace.findById(user.workspaceId);
    expect(workspace?.isPersonal).toBe(true);
    expect(workspace?.owner.toString()).toBe(user.id);
    const membership = await Membership.findOne({
      workspace: user.workspaceId,
      user: user.id,
    });
    expect(membership?.role).toBe("OWNER");
  });

  it("rolls everything back if a later step fails (transaction)", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const createSpy = vi
      .spyOn(Membership, "create")
      .mockRejectedValueOnce(new Error("simulated failure") as never);

    const res = await request(server.url)
      .post("/api/auth/register")
      .send(registerBody());

    expect(res.status).toBe(500);
    expect(await User.countDocuments()).toBe(0);
    expect(await Workspace.countDocuments()).toBe(0);
    expect(await Membership.countDocuments()).toBe(0);

    createSpy.mockRestore();
    consoleSpy.mockRestore();
  });

  it("stores a hashed password, never the plain one", async () => {
    const user = await registerUser(server, { password: "password123" });
    const stored = await User.findById(user.id);
    expect(stored?.password).not.toBe("password123");
    expect(stored?.password).toMatch(/^\$2[aby]\$/);
  });

  it("sets an httpOnly cookie", async () => {
    const res = await request(server.url)
      .post("/api/auth/register")
      .send(registerBody());
    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(cookies.join(";")).toContain("token=");
    expect(cookies.join(";")).toContain("HttpOnly");
  });

  it("rejects a duplicate email with 409 and creates nothing extra", async () => {
    const body = registerBody();
    await request(server.url).post("/api/auth/register").send(body).expect(201);

    const second = await request(server.url)
      .post("/api/auth/register")
      .send(body);

    expect(second.status).toBe(409);
    expect(await User.countDocuments()).toBe(1);
    expect(await Workspace.countDocuments()).toBe(1);
    expect(await Membership.countDocuments()).toBe(1);
  });

  it("reports field-level validation errors", async () => {
    const res = await request(server.url)
      .post("/api/auth/register")
      .send({ name: "", email: "nope", password: "123" });

    expect(res.status).toBe(400);
    const fields = res.body.errors.map((e: { field: string }) => e.field);
    expect(fields).toEqual(
      expect.arrayContaining(["name", "email", "password"]),
    );
  });

  it("enforces the 8 to 72 character password rule", async () => {
    const tooLong = await request(server.url)
      .post("/api/auth/register")
      .send({ ...registerBody(), password: "a".repeat(73) });
    expect(tooLong.status).toBe(400);

    const justRight = await request(server.url)
      .post("/api/auth/register")
      .send({ ...registerBody(), password: "a".repeat(72) });
    expect(justRight.status).toBe(201);
  });
});

describe("login", () => {
  it("returns a token and the personal workspace", async () => {
    const user = await registerUser(server);
    const res = await request(server.url)
      .post("/api/auth/login")
      .send({ email: user.email, password: user.password });

    expect(res.status).toBe(200);
    expect(res.body.data.token).toEqual(expect.any(String));
    expect(res.body.data.workspace.id).toBe(user.workspaceId);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const user = await registerUser(server);

    const wrongPassword = await request(server.url)
      .post("/api/auth/login")
      .send({ email: user.email, password: "not-the-password" });
    const unknownEmail = await request(server.url)
      .post("/api/auth/login")
      .send({ email: uniqueEmail(), password: "whatever123" });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body.message).toBe(unknownEmail.body.message);
  });
});

describe("sessions", () => {
  it("accepts a Bearer token", async () => {
    const user = await registerUser(server);
    const res = await as(server, user.token).get("/api/auth/me");

    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(user.id);
    expect(res.body.data.user).not.toHaveProperty("password");
  });

  it("accepts the cookie alone", async () => {
    const registered = await request(server.url)
      .post("/api/auth/register")
      .send(registerBody());
    const cookies = registered.headers["set-cookie"] as unknown as string[];

    const res = await request(server.url)
      .get("/api/auth/me")
      .set(
        "Cookie",
        cookies.map((c) => c.split(";")[0]),
      );

    expect(res.status).toBe(200);
  });

  it("rejects requests with no credentials (401)", async () => {
    const res = await request(server.url).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("rejects a garbage token with 401, not 500", async () => {
    const res = await as(server, "garbage").get("/api/auth/me");
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Invalid authentication token.");
  });

  it("rejects an expired token with 401", async () => {
    const user = await registerUser(server);
    const expired = jwt.sign(
      { id: user.id, exp: Math.floor(Date.now() / 1000) - 60 },
      env.JWT_SECRET,
    );

    const res = await as(server, expired).get("/api/auth/me");

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Session expired. Please log in again.");
  });

  it("rejects a token signed with a different secret", async () => {
    const user = await registerUser(server);
    const forged = jwt.sign(
      { id: user.id },
      "a-completely-different-secret-value-1234567890",
    );

    const res = await as(server, forged).get("/api/auth/me");

    expect(res.status).toBe(401);
  });

  it("rejects a valid token whose user no longer exists", async () => {
    const user = await registerUser(server);
    await User.deleteOne({ _id: user.id });

    const res = await as(server, user.token).get("/api/auth/me");

    expect(res.status).toBe(401);
  });

  it("logout clears the cookie", async () => {
    const res = await request(server.url).post("/api/auth/logout");
    const cookies = res.headers["set-cookie"] as unknown as string[];

    expect(res.status).toBe(200);
    expect(cookies.join(" ")).toMatch(/token=;/);
  });
});

describe("request handling and security headers", () => {
  it("returns 400 for a malformed JSON body", async () => {
    const res = await request(server.url)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send("{bad");

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Request body is not valid JSON");
  });

  it("returns 413 for an oversized body", async () => {
    const res = await request(server.url)
      .post("/api/auth/register")
      .send({ ...registerBody(), name: "a".repeat(30000) });

    expect(res.status).toBe(413);
  });

  it("blocks state-changing requests from a foreign origin", async () => {
    const foreign = await request(server.url)
      .post("/api/auth/logout")
      .set("Origin", "https://evil.example");
    expect(foreign.status).toBe(403);

    const own = await request(server.url)
      .post("/api/auth/logout")
      .set("Origin", env.CLIENT_URL);
    expect(own.status).toBe(200);

    const noOrigin = await request(server.url).post("/api/auth/logout");
    expect(noOrigin.status).toBe(200);
  });

  it("does not origin-check read-only requests", async () => {
    const res = await request(server.url)
      .get("/api/health")
      .set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
  });

  it("sends security headers and hides the framework", async () => {
    const res = await request(server.url).get("/api/health");

    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("reports database connectivity on the health check", async () => {
    const res = await request(server.url).get("/api/health");
    expect(res.body.database).toBe("connected");
  });
});
