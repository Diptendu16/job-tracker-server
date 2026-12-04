import { beforeAll, afterAll, beforeEach, inject } from "vitest";
import mongoose from "mongoose";
import { rateLimitControl } from "../src/middleware/rateLimitControl.js";

rateLimitControl.enabled = false;

beforeAll(async () => {
  const uri = inject("mongoUri");
  // Safety net: these tests delete data, so they must never run against a real database
  if (!uri.includes("127.0.0.1")) {
    throw new Error(
      "Refusing to run tests against a database that is not local",
    );
  }

  // A separate database per test file, so files can run in parallel without wiping each other
  const dbName = `test_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
  await mongoose.connect(uri, { dbName });

  // Wait for indexes (the unique email index, the TTL index) before any test runs
  await Promise.all(
    Object.values(mongoose.models).map((model) => model.init()),
  );
});

beforeEach(async () => {
  await Promise.all(
    Object.values(mongoose.connection.collections).map((collection) =>
      collection.deleteMany({}),
    ),
  );
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
