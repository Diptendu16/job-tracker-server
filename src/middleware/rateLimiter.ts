import rateLimit from "express-rate-limit";
import { rateLimitControl } from "./rateLimitControl.js";

const reply = (message: string) => ({ success: false, message });
const skipWhenDisabled = () => !rateLimitControl.enabled;

// Every /api route. Generous on purpose: a few quick Kanban drags can make 50 requests in seconds.
export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipWhenDisabled,
  message: reply("Too many requests. Please slow down."),
});

// Login: only FAILED attempts count, so people sharing one network can't lock each other out.
export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipWhenDisabled,
  message: reply(
    "Too many failed login attempts. Please try again in 15 minutes.",
  ),
});

// Registration: successful sign-ups count here, to stop mass account creation
export const registerRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipWhenDisabled,
  message: reply(
    "Too many accounts created from this network. Please try again later.",
  ),
});
