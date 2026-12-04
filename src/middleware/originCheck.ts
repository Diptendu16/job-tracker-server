import { Request, Response, NextFunction } from "express";
import { ApiError } from "../utils/ApiError.js";
import { env } from "../config/env.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// CSRF defense. Browsers always attach an Origin header to cross-site requests. If a state-changing
// request claims to come from any site other than our frontend, reject it. Requests with no Origin
// (Postman, scripts, tests) are not browser cross-site requests, so they pass.
export function originCheck(req: Request, _res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method)) return next();

  const origin = req.headers.origin;
  if (origin && origin !== env.CLIENT_URL) {
    throw new ApiError(403, "Request origin not allowed");
  }
  next();
}
