import { z } from "zod";

export const registerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name must be at most 100 characters"),
  email: z
    .string()
    .trim()
    .max(254, "Email is too long")
    .email("Invalid email address"),
  // bcrypt only uses the first 72 bytes, so a longer password would be silently truncated
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(72, "Password must be at most 72 characters"),
});

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .max(254, "Email is too long")
    .email("Invalid email address"),
  // No minimum here, and a looser maximum: accounts made before these rules existed must still log in
  password: z
    .string()
    .min(1, "Password is required")
    .max(256, "Password is too long"),
});
