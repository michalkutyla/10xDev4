import type * as React from "react";

import { cn } from "@/lib/utils";

type CardElement = "div" | "section" | "article" | "li";

type CardProps = React.HTMLAttributes<HTMLElement> & {
  as?: CardElement;
};

// Sketchbook "page" surface (S-09): hand-drawn ink outline + marker shadow on lighter paper.
// Plain React with no state, so Astro pages can render it statically (no client:* directive).
function Card({ as: Comp = "div", className, ...props }: CardProps) {
  return (
    <Comp
      data-slot="card"
      className={cn("sketch-border marker-shadow bg-card text-card-foreground p-6", className)}
      {...props}
    />
  );
}

export { Card };
