import { cn } from "@/lib/utils";

// Shared text-input/textarea look (S-09): light paper field, ink outline, sky focus ring.
// Callers add layout extras (e.g. `pl-10` for a leading icon) via their own cn() call.
export function inputClass(error = false): string {
  return cn(
    "w-full rounded-lg border-2 bg-card px-3 py-2 text-foreground placeholder:text-muted-foreground transition-colors focus:ring-[3px] focus:outline-none disabled:opacity-60",
    error ? "border-destructive focus:ring-destructive/30" : "border-input focus:ring-ring/60",
  );
}
