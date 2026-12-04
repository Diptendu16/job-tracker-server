import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { env, isProduction } from "./config/env.js";
import authRoutes from "./routes/authRoutes.js";
import workspaceRoutes from "./routes/workspaceRoutes.js";
import inviteRoutes from "./routes/inviteRoutes.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { apiRateLimiter } from "./middleware/rateLimiter.js";
import { originCheck } from "./middleware/originCheck.js";

export function createApp() {
  const app = express();

  // Behind Render's proxy, trust one hop so req.ip is the real client IP. Locally there is no proxy.
  if (isProduction) app.set("trust proxy", 1);

  app.use(helmet());
  app.use(
    cors({
      origin: env.CLIENT_URL,
      credentials: true,
    }),
  );

  // Health check stays ahead of the limiters so uptime pings never get throttled
  app.get("/api/health", (_req, res) => {
    const dbStates: Record<number, string> = {
      0: "disconnected",
      1: "connected",
      2: "connecting",
      3: "disconnecting",
    };
    res.json({
      status: "ok",
      message: "Server is running",
      database: dbStates[mongoose.connection.readyState] ?? "unknown",
    });
  });

  app.use("/api", apiRateLimiter);
  app.use("/api", originCheck);

  app.use(express.json({ limit: "20kb" }));
  app.use(cookieParser());

  app.use("/api/auth", authRoutes);
  app.use("/api/workspaces", workspaceRoutes);
  app.use("/api/invites", inviteRoutes);

  app.use(errorHandler);

  return app;
}
