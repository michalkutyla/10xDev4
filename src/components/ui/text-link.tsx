import * as React from "react";

import { cn } from "@/lib/utils";

// Inline text link (S-09): ink text with a blue crayon underline that turns wavy on hover.
function TextLink({ className, ...props }: React.ComponentProps<"a">) {
  return (
    <a
      data-slot="text-link"
      className={cn(
        "text-foreground decoration-primary focus-visible:ring-ring/60 font-medium underline decoration-2 underline-offset-4 transition-colors hover:decoration-wavy focus-visible:rounded-sm focus-visible:ring-[3px] focus-visible:outline-none",
        className,
      )}
      {...props}
    />
  );
}

export { TextLink };
