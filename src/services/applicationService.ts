import {
  Application,
  type IApplication,
  type ApplicationStatus,
} from "../models/Application.js";
import { ApiError } from "../utils/ApiError.js";
import type { UpdateQuery } from "mongoose";
import { ResumeVersion } from "../models/ResumeVersion.js";

interface ListParams {
  workspaceId: string;
  page: number;
  limit: number;
  status?: string;
  platform?: string;
  company?: string;
  sortBy: string;
  order: "asc" | "desc";
}

const ACTIVE_STATUSES: ApplicationStatus[] = ["APPLIED", "OA", "INTERVIEW"];
const STALE_DAYS = 7;
const DEADLINE_WARNING_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

// Stored dates are midnight UTC of the calendar date the user picked. To compare like with like,
// "today" must also be midnight UTC of the user's own calendar date, not the current instant.
function resolveTodayStart(today: string | undefined, now: Date): Date {
  if (today) {
    const parsed = new Date(`${today}T00:00:00.000Z`);
    // Rejects impossible dates like 2026-02-31, which JS would silently roll over to March
    if (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().startsWith(today)
    ) {
      return parsed;
    }
  }
  // No usable date from the client: fall back to the server's current UTC date
  return new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

export async function listAllApplicationsForBoard(workspaceId: string) {
  return Application.find({ workspace: workspaceId }).sort({ createdAt: -1 });
}

// Treat the search box as plain text, not as a regular expression
function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function listApplications(params: ListParams) {
  const { workspaceId, page, limit, status, platform, company, sortBy, order } =
    params;

  const filter: Record<string, unknown> = { workspace: workspaceId };
  if (status) filter.status = status;
  if (platform) filter.platform = platform;
  if (company) filter.company = { $regex: escapeRegex(company), $options: "i" };

  const skip = (page - 1) * limit;
  const sortOrder = order === "asc" ? 1 : -1;

  const [applications, total] = await Promise.all([
    Application.find(filter)
      .sort({ [sortBy]: sortOrder })
      .skip(skip)
      .limit(limit),
    Application.countDocuments(filter),
  ]);

  return {
    applications,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

export async function getApplicationById(workspaceId: string, id: string) {
  const application = await Application.findOne({
    _id: id,
    workspace: workspaceId,
  });
  if (!application) {
    throw new ApiError(404, "Application not found");
  }
  return application;
}

// null means "clear this field", undefined means "not provided"
function splitUpdate(data: Record<string, unknown>) {
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (value === null) unset[key] = 1;
    else set[key] = value;
  }
  return { set, unset };
}

// Stops an application from pointing at a resume version that belongs to another workspace
async function assertResumeVersionInWorkspace(
  workspaceId: string,
  resumeVersionId: unknown,
) {
  if (typeof resumeVersionId !== "string") return;
  const exists = await ResumeVersion.exists({
    _id: resumeVersionId,
    workspace: workspaceId,
  });
  if (!exists) {
    throw new ApiError(400, "Resume version not found in this workspace");
  }
}

export async function createApplication(
  workspaceId: string,
  userId: string,
  data: Record<string, unknown>,
) {
  // On create there is nothing to clear, so null values are simply dropped
  const { set } = splitUpdate(data);
  await assertResumeVersionInWorkspace(workspaceId, set.resumeVersion);

  return Application.create({
    ...set,
    workspace: workspaceId,
    createdBy: userId,
  });
}

export async function updateApplication(
  workspaceId: string,
  id: string,
  data: Record<string, unknown>,
) {
  const { set, unset } = splitUpdate(data);
  await assertResumeVersionInWorkspace(workspaceId, set.resumeVersion);

  // Read the current status first, so the activity feed can say "from X to Y"
  const existing = await Application.findOne({
    _id: id,
    workspace: workspaceId,
  }).select("status");
  if (!existing) throw new ApiError(404, "Application not found");

  const update: Record<string, unknown> = {
    $set: { ...set, lastActivityAt: new Date() },
  };
  if (Object.keys(unset).length > 0) update.$unset = unset;

  const application = await Application.findOneAndUpdate(
    { _id: id, workspace: workspaceId },
    update as UpdateQuery<IApplication>,
    { returnDocument: "after", runValidators: true },
  );
  if (!application) throw new ApiError(404, "Application not found");

  return { application, previousStatus: existing.status };
}

export async function deleteApplication(workspaceId: string, id: string) {
  const application = await Application.findOneAndDelete({
    _id: id,
    workspace: workspaceId,
  });
  if (!application) {
    throw new ApiError(404, "Application not found");
  }
  return application;
}

export async function getNeedsAttention(workspaceId: string, today?: string) {
  const now = new Date();
  const todayStart = resolveTodayStart(today, now);
  const staleThreshold = new Date(now.getTime() - STALE_DAYS * DAY_MS);
  const deadlineWarningThreshold = new Date(
    todayStart.getTime() + DEADLINE_WARNING_DAYS * DAY_MS,
  );

  const applications = await Application.find({
    workspace: workspaceId,
    status: { $in: ACTIVE_STATUSES },
    $or: [
      { deadline: { $lte: deadlineWarningThreshold, $exists: true } },
      { followUpDate: { $lte: todayStart, $exists: true } },
      { lastActivityAt: { $lte: staleThreshold } },
    ],
  }).sort({ lastActivityAt: 1 });

  return applications.map((app) => {
    const reasons: string[] = [];
    if (app.deadline && app.deadline <= deadlineWarningThreshold) {
      reasons.push(
        app.deadline < todayStart ? "Deadline passed" : "Deadline soon",
      );
    }
    if (app.followUpDate && app.followUpDate <= todayStart) {
      reasons.push("Follow-up due");
    }
    if (app.lastActivityAt <= staleThreshold) {
      reasons.push("Stale (no activity)");
    }
    return { application: app, reasons };
  });
}
