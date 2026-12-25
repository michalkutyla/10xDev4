import type * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// Message box (S-09). Text content is passed through untouched — E2E specs match on it.
// Pass `role="alert"` from the caller where the message is announced dynamically.
const alertVariants = cva("rounded-lg border-2 border-dashed px-3 py-2 text-sm", {
  variants: {
    variant: {
      error: "border-destructive bg-destructive-soft text-destructive",
      info: "border-border bg-accent text-accent-foreground",
    },
  },
  defaultVariants: {
    variant: "error",
  },
});

function Alert({
  className,
  variant,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & VariantProps<typeof alertVariants>) {
  return <div data-slot="alert" className={cn(alertVariants({ variant }), className)} {...props} />;
}

export { Alert, alertVariants };
