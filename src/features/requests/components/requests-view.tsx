"use client";

import { FileText, Inbox } from "lucide-react";
import Link from "next/link";
import { DataView, type Column, type ServerPaging } from "@/components/ui/data-view";
import type { ListView } from "@/config/constants";
import { formatDate, formatMoney } from "@/lib/format";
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
  amount: number;
  waitingSince: string;
  date: string;
};
type Option = { id: string; name: string };
type Props = {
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
    <DataView
      label={mode === "inbox" ? "Approvals" : "Requests"}
      server={server}
      rows={rows}
      rowKey={(r) => r.id}
      initialView={view}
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
  );
}
