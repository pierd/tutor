import type { FormHealth } from "../../convex/lib/formHealth";

// Background and text colour for a form by how well the learner knows it.
export const HEALTH_CLASSES: Record<FormHealth, string> = {
  new: "",
  weak: "bg-red-50 text-red-800",
  learning: "bg-amber-50 text-amber-800",
  known: "bg-green-50 text-green-800",
};
