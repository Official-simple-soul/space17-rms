"use client";

import { FileText, Inbox } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { DataView, type Column, type ServerPaging } from "@/components/ui/data-view";
import { TextArea } from "@/components/ui/field";
import { FormDialog } from "@/components/ui/form-dialog";
import type { ListView } from "@/config/constants";
import { formatDate, formatMoney, formatMonth } from "@/lib/format";
import { approveRequests } from "../actions";
import { PRIORITIES, STATUSES, type Priority, type Provision, type RequestStatus } from "../schema";
import { PriorityBadge } from "./priority-badge";
import { StatusBadge } from "./status-badge";

export type RequestRow = {
  id: string;
  number: string;
  title: string;
  requester: string;
  department: string;
  status: RequestStatus;
  provision: Provision;
  priority: Priority;
  /** The budget it was sent in; an ordinary request has none. */
  budgetMonth: string | null;
  /** Waiting on the viewer's approval now. */
  canApprove: boolean;
  amount: number;
  waitingSince: string;
  date: string;
};
type Option = { id: string; name: string };
type Props = {
  orgId: string;
  mode: "mine" | "all" | "inbox";
  rows: RequestRow[];
  server: ServerPaging;
  view: ListView;
  base: string;
  currency: string;
  now: string;
  departments: Option[];
};

function age(since: string, now: string) {
  const days = Math.floor((Date.parse(now) - Date.parse(since)) / 86_400_000);
  return days < 1 ? "Today" : days === 1 ? "1 day" : `${days} days`;
}

export function RequestsView({
  orgId,
  mode,
  rows,
  server,
  view,
  base,
  currency,
  now,
  departments,
}: Props) {
  const link = (r: RequestRow) => (
    <div>
      <Link href={`${base}/${r.id}`} className="font-medium hover:underline">
        {r.title}
      </Link>
      <div className="text-muted mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {r.number && <span className="whitespace-nowrap">{r.number}</span>}
        {mode !== "mine" && <span className="md:hidden">{r.requester}</span>}
        <PriorityBadge priority={r.priority} />
      </div>
    </div>
  );
  const amount = (r: RequestRow) => (
    <span className="whitespace-nowrap tabular-nums">
      {r.amount ? formatMoney(r.amount, currency) : "—"}
    </span>
  );
  // Requests ticked to approve together, with their amounts; kept across pages and filters.
  const [chosen, setChosen] = useState(new Map<string, number>());
  const total = [...chosen.values()].reduce((n, v) => n + v, 0);
  const canChoose = mode !== "mine";
  const options = (list: Option[]) => list.map((o) => ({ value: o.id, label: o.name }));
  const columns: Column<RequestRow>[] = [
    { key: "title", header: "Request", sort: (r) => r.title, cell: link },
    ...(mode === "mine"
      ? []
      : [
          {
            key: "requester",
            header: "From",
            hideOnMobile: true,
            sort: (r: RequestRow) => r.requester,
            cell: (r: RequestRow) => (
              <>
                <span className="whitespace-nowrap">{r.requester}</span>
                <span className="text-muted block text-xs whitespace-nowrap">{r.department}</span>
              </>
            ),
          },
        ]),
    { key: "amount", header: "Amount", align: "right", sort: (r) => r.amount, cell: amount },
    {
      key: "budget",
      header: "Budget",
      hideOnMobile: true,
      cell: (r) => (
        <span className="whitespace-nowrap">
          {r.budgetMonth ? formatMonth(r.budgetMonth) : <span className="text-muted">—</span>}
        </span>
      ),
    },
    mode === "inbox"
      ? {
          key: "waiting",
          header: "Waiting",
          hideOnMobile: true,
          cell: (r) => age(r.waitingSince, now),
        }
      : {
          key: "status",
          header: "Status",
          sort: (r) => r.status,
          cell: (r) => <StatusBadge status={r.status} provision={r.provision} />,
        },
    {
      key: "date",
      header: mode === "mine" ? "Date" : "Submitted",
      hideOnMobile: true,
      sort: (r) => r.date,
      cell: (r) => <span className="whitespace-nowrap">{formatDate(r.date)}</span>,
    },
  ];
  return (
    <div className="space-y-3">
      {chosen.size > 0 && (
        <div
          role="region"
          aria-label="Chosen requests"
          className="rounded-card glass flex flex-wrap items-center justify-between gap-3 border px-4 py-3 text-sm"
        >
          <p>
            <strong>{chosen.size}</strong> chosen ·{" "}
            <span className="tabular-nums">{formatMoney(total, currency)}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setChosen(new Map())}>
              Clear
            </Button>
            <ApproveChosen
              orgId={orgId}
              ids={[...chosen.keys()]}
              total={total}
              currency={currency}
              onDone={() => setChosen(new Map())}
            />
          </div>
        </div>
      )}
      <DataView
        label={mode === "inbox" ? "Approvals" : "Requests"}
        server={server}
        rows={rows}
        rowKey={(r) => r.id}
        initialView={view}
        selection={
          canChoose
            ? {
                selected: new Set(chosen.keys()),
                canSelect: (r) => r.canApprove,
                label: (r) => `${r.number} ${r.title}`,
                onChange: (list, on) =>
                  setChosen((current) => {
                    const next = new Map(current);
                    for (const r of list) {
                      if (on) next.set(r.id, r.amount);
                      else next.delete(r.id);
                    }
                    return next;
                  }),
              }
            : undefined
        }
        filters={[
          ...(mode === "inbox"
            ? []
            : [
                {
                  key: "status",
                  label: "Status",
                  options: [
                    ...(mode === "all"
                      ? [{ value: "to_hand_over", label: "To disburse or deliver" }]
                      : []),
                    ...Object.entries(STATUSES)
                      .filter(([value]) => mode === "mine" || value !== "draft")
                      .map(([value, label]) => ({ value, label })),
                  ],
                },
              ]),
          {
            key: "priority",
            label: "Priority",
            options: Object.entries(PRIORITIES).map(([value, p]) => ({ value, label: p.label })),
          },
          ...(mode === "mine"
            ? []
            : [{ key: "department", label: "Department", options: options(departments) }]),
        ]}
        columns={columns}
        card={(r) => (
          <>
            <div className="flex items-start justify-between gap-2">
              {link(r)}
              {mode !== "inbox" && <StatusBadge status={r.status} provision={r.provision} />}
            </div>
            <p className="mt-4 text-lg font-semibold">{amount(r)}</p>
            <p className="text-muted text-sm">
              {mode === "mine" ? r.department : `${r.requester} · ${r.department}`}
            </p>
            {r.budgetMonth && (
              <p className="text-muted text-sm">Budget: {formatMonth(r.budgetMonth)}</p>
            )}
            <p className="text-muted text-sm">
              {mode === "inbox" ? `Waiting: ${age(r.waitingSince, now)}` : formatDate(r.date)}
            </p>
          </>
        )}
        empty={
          mode === "inbox"
            ? {
                icon: Inbox,
                title: "Nothing to approve",
                description: "Requests waiting for you will appear here.",
              }
            : {
                icon: FileText,
                title: "No requests yet",
                description:
                  mode === "mine"
                    ? "Create your first request to get started."
                    : "Submitted requests will appear here.",
              }
        }
      />
    </div>
  );
}

/** Approves every chosen request in full, at the step waiting on the viewer. */
function ApproveChosen({
  orgId,
  ids,
  total,
  currency,
  onDone,
}: {
  orgId: string;
  ids: string[];
  total: number;
  currency: string;
  onDone: () => void;
}) {
  const count = ids.length === 1 ? "1 request" : `${ids.length} requests`;
  return (
    <FormDialog
      label={`Approve (${ids.length})`}
      title={`Approve ${count}`}
      description="Each is approved in full, as if you opened it and pressed Approve. To approve less, return or reject one, open it instead."
      variant="brand"
      size="sm"
    >
      <ActionForm
        action={async (state, form) => {
          const result = await approveRequests(state, form);
          if (result.ok) onDone();
          return result;
        }}
        submit={`Approve ${count}`}
        variant="brand"
        closeOnSuccess
      >
        {(state) => (
          <>
            <input type="hidden" name="orgId" value={orgId} />
            {ids.map((id) => (
              <input key={id} type="hidden" name="ids" value={id} />
            ))}
            <p className="text-sm">
              {count}, <strong className="tabular-nums">{formatMoney(total, currency)}</strong> in
              all.
            </p>
            <TextArea
              label="Comment (optional)"
              name="comment"
              hint="Added to each request's history."
              maxLength={1000}
              errors={state.fieldErrors?.comment}
            />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}
