import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { rateLimitControl } from "../src/middleware/rateLimitControl.js";
import {
  startServer,
  stopServer,
  registerUser,
  uniqueEmail,
  type TestServer,
} from "./helpers.js";

let server: TestServer;
beforeAll(async () => {
  server = await startServer();
  rateLimitControl.enabled = true; // limiting is off in every other test file
});
afterAll(async () => {
  rateLimitControl.enabled = false;
  await stopServer(server);
});

// These tests share one limiter, so their ORDER matters: the login tests run first
// and the general limiter test runs last, because it blocks everything afterwards.
describe("rate limiting", () => {
  it("does not count successful logins", async () => {
    const user = await registerUser(server);

    for (let i = 0; i < 8; i++) {
      const res = await request(server.url)
        .post("/api/auth/login")
        .send({ email: user.email, password: user.password });
      expect(res.status).toBe(200);
    }
  });

  it("blocks the 6th failed login with 429", async () => {
    const user = await registerUser(server);
    const attempt = () =>
      request(server.url)
        .post("/api/auth/login")
        .send({ email: user.email, password: "wrong-password" });

    for (let i = 0; i < 5; i++) {
      expect((await attempt()).status).toBe(401);
    }

    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toContain("failed login");
  });

  it("limits account creation per network", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await request(server.url)
        .post("/api/auth/register")
        .send({ name: "Spam", email: uniqueEmail(), password: "password123" });
      statuses.push(res.status);
    }

    expect(statuses.filter((s) => s === 201).length).toBeLessThanOrEqual(10);
    expect(statuses).toContain(429);
  });

  it("throttles when the general per-minute limit is exceeded", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 320; i++) {
      statuses.push((await request(server.url).get("/api/auth/me")).status);
    }

    expect(statuses[0]).toBe(401); // normal until the limit is reached
    expect(statuses).toContain(429);
  });
});
