import { Badge, type BadgeTone } from "@/components/ui/surface";
import { statusLabel, type Provision, type RequestStatus } from "../schema";

/** Amber waits on someone, blue is moving, green is done, red goes back to the requester. */
const TONES: Record<RequestStatus, BadgeTone> = {
  draft: "neutral",
  pending: "warning",
  returned: "alert",
  rejected: "alert",
  approved: "info",
  needs_review: "warning",
  funds_released: "info",
  part_paid: "info",
  paid: "info",
  received: "success",
  accounted: "success",
  closed: "success",
  cancelled: "neutral",
  handed_over: "info",
  refund_requested: "warning",
  refund_approved: "warning",
  refund_made: "warning",
  refunded: "success",
};

export function StatusBadge({
  status,
  provision,
}: {
  status: RequestStatus;
  provision?: Provision;
}) {
  return <Badge tone={TONES[status]}>{statusLabel(status, provision)}</Badge>;
}
