import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["./tests/globalSetup.ts"],
    setupFiles: ["./tests/setup.ts"],
    env: {
      NODE_ENV: "test",
      JWT_SECRET: "test-secret-test-secret-test-secret-123456",
      CLIENT_URL: "http://localhost:5173",
      // Only here so config/env.ts passes validation. Tests connect to the in-memory database instead.
      MONGO_URI: "mongodb://127.0.0.1:27017/placeholder-never-used",
    },
    // Hooks run in the order they are defined, so "clear the database" always runs before a file's own setup
    sequence: { hooks: "stack" },
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
