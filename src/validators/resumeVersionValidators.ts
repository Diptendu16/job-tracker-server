import { z } from "zod";

// z.string().url() accepts javascript: links, which would run script when another workspace
// member clicks "View file". Only plain web links are allowed.
function isHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export const createResumeVersionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(200, "Name must be at most 200 characters"),
  url: z
    .string()
    .trim()
    .max(2000, "Link must be at most 2000 characters")
    .refine(
      (value) => value === "" || isHttpUrl(value),
      "Must be a valid http or https link",
    )
    .optional(),
  notes: z
    .string()
    .trim()
    .max(2000, "Notes must be at most 2000 characters")
    .optional(),
});
