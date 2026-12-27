import "server-only";
import { cache } from "react";
import { parseSort } from "@/lib/data-view";
import { isId, loadPage, text, type Query } from "@/lib/server-page";
import { createClient } from "@/lib/supabase/server";
import { priority, provision, requestDetail, requestOptions, requestStatus } from "./schema";

export type RequestView = "mine" | "all" | "inbox";

export async function listRequests(orgId: string, view: RequestView, query: Query) {
  const supabase = await createClient();
  const sort = parseSort(text(query.sort));
  // "to_hand_over" lists items ready to be given out.
  const wanted = text(query.status);
  const status = wanted === "to_hand_over" ? { data: wanted } : requestStatus.safeParse(wanted);
  const department = text(query.department);
  const { rows, server } = await loadPage(query, async (range) => {
    const { data, error } = await supabase.rpc("list_requests", {
      p_org: orgId,
      p_view: view,
      p_search: text(query.q),
      p_status: status.data,
      p_department: isId(department) ? department : undefined,
      p_priority: priority.safeParse(text(query.priority)).data,
      p_sort: sort?.key,
      p_desc: sort?.desc,
      ...range,
    });
    if (error) throw new Error("Could not load requests");
    return data;
  });
  return {
    server,
    rows: rows.map((r) => ({
      id: r.id,
      number: r.number ?? "",
      title: r.title || "Untitled request",
      requester: r.requester,
      department: r.department,
      status: requestStatus.parse(r.status),
      provision: provision.parse(r.provision),
      priority: priority.parse(r.priority),
      budgetMonth: r.budget_month ?? null,
      canApprove: r.can_approve ?? false,
      amount: r.approved_minor ?? r.total_minor,
      waitingSince: r.waiting_since ?? "",
      date: r.submitted_at ?? r.updated_at,
    })),
  };
}

export async function getRequest(orgId: string, id: string) {
  if (!isId(id)) return null;
  const { data, error } = await (await createClient()).rpc("get_request", { p_id: id });
  if (error?.message === "not_found") return null;
  if (error) throw new Error("Could not load request");
  const request = requestDetail.parse(data);
  return request.org_id === orgId ? request : null;
}

/** Submitted requests the caller can see that are still waiting for approval. */
export async function countWaiting(orgId: string) {
  const { data, error } = await (
    await createClient()
  ).rpc("list_requests", { p_org: orgId, p_view: "all", p_status: "pending", p_limit: 1 });
  return error ? 0 : Number(data[0]?.total ?? 0);
}

/** The caller's departments, with who approves each, and the budget months. */
export async function getRequestOptions(orgId: string) {
  const { data, error } = await (await createClient()).rpc("request_options", { p_org: orgId });
  if (error) throw new Error("Could not load request options");
  return requestOptions.parse(data);
}

export const getMyWork = cache(async (orgId: string) => {
  const { data, error } = await (await createClient()).rpc("my_work", { p_org: orgId }).single();
  if (error) throw new Error("Could not load your work");
  return data;
});
