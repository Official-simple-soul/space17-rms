import { Badge } from "@/components/ui/surface";
import { PRIORITIES, type Priority } from "../schema";

/** Shown only when it says something: a normal request has no badge. */
export function PriorityBadge({ priority }: { priority: Priority }) {
  if (priority === "normal") return null;
  return (
    <Badge tone={priority === "urgent" ? "alert" : "neutral"}>{PRIORITIES[priority].label}</Badge>
  );
}
