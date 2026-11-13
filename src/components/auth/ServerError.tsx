import { CircleAlert } from "lucide-react";
import { Alert } from "@/components/ui/alert";

interface ServerErrorProps {
  message?: string | null;
}

export function ServerError({ message }: ServerErrorProps) {
  if (!message) return null;

  return (
    <Alert variant="error" className="flex items-center gap-2">
      <CircleAlert className="size-4 shrink-0" />
      {message}
    </Alert>
  );
}
