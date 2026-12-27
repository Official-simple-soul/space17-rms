"use client";

import { Banknote, Package } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { DataView, type ServerPaging } from "@/components/ui/data-view";
import { FormDialog } from "@/components/ui/form-dialog";
import { Badge, Card, EmptyState } from "@/components/ui/surface";
import type { ListView } from "@/config/constants";
import { PriorityBadge } from "@/features/requests/components/priority-badge";
import type { Priority, Provision, RequestStatus } from "@/features/requests/schema";
import { formatDate, formatMoney, formatMonth } from "@/lib/format";
import { releaseBudget, releaseFunds } from "../actions";
import type { ReleaseBudget } from "../repository";
import { ReleaseFields } from "./payments-card";

const money = (minor: number, currency: string) => (
  <span className="whitespace-nowrap tabular-nums">{formatMoney(minor, currency)}</span>
);

export type PayableRow = {
  id: string;
  number: string;
  title: string;
  requester: string;
  department: string;
  approved: number;
  balance: number;
  neededBy: string;
  priority: Priority;
  approvedAt: string;
  isOwn: boolean;
  status: RequestStatus;
  provision: Provision;
  budgetMonth: string | null;
};

type Shared = {
  server: ServerPaging;
  view: ListView;
  base: string;
  currency: string;
  orgId: string;
  today: string;
};

/** The confirmation and details for releasing the chosen requests. */
function ReleaseChosen({
  ids,
  total,
  currency,
  orgId,
  today,
  onDone,
}: {
  ids: string[];
  total: number;
  currency: string;
  orgId: string;
  today: string;
  onDone: () => void;
}) {
  const count = ids.length === 1 ? "1 request" : `${ids.length} requests`;
  return (
    <FormDialog
      label={`Release funds (${ids.length})`}
      title={`Release funds for ${count}`}
      description="The full approved amount of each is released to its approvers, who send the money on or buy the item."
      variant="brand"
      size="sm"
    >
      <ActionForm
        action={async (state, form) => {
          const result = await releaseFunds(state, form);
          if (result.ok) onDone();
          return result;
        }}
        submit={`Release ${formatMoney(total, currency)}`}
        variant="brand"
        closeOnSuccess
        confirm={{
          title: `Release ${formatMoney(total, currency)} for ${count}?`,
          description: "This records that the funds were released. It doesn't move money.",
        }}
      >
        {(state) => (
          <>
            <input type="hidden" name="orgId" value={orgId} />
            {ids.map((id) => (
              <input key={id} type="hidden" name="ids" value={id} />
            ))}
            <p className="text-sm">
              Total: <strong>{formatMoney(total, currency)}</strong>
            </p>
            <ReleaseFields today={today} errors={state.fieldErrors} />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

/** Approved requests waiting for funds. Tick several and release them at once. */
export function PayableView({
  rows,
  departments,
  months,
  server,
  view,
  base,
  currency,
  orgId,
  today,
}: Shared & {
  rows: PayableRow[];
  departments: { id: string; name: string }[];
  months: string[];
}) {
  // Kept across pages and filters, with the amount of each choice.
  const [chosen, setChosen] = useState(new Map<string, number>());
  const total = [...chosen.values()].reduce((n, v) => n + v, 0);
  const link = (r: PayableRow) => (
    <div className="space-y-1">
      <Link href={`${base}/requests/${r.id}`} className="block font-medium hover:underline">
        {r.title}
        <span className="text-muted block text-xs font-normal">
          {r.number}
          {r.isOwn && " · Your own, someone else must release it"}
        </span>
        <span className="text-muted block text-xs font-normal md:hidden">{r.requester}</span>
      </Link>
      <div className="flex flex-wrap gap-1.5">
        <PriorityBadge priority={r.priority} />
        {r.status === "needs_review" && <Badge tone="alert">Needs review</Badge>}
        {r.provision === "provide" && (
          <Badge>
            <Package className="size-3" aria-hidden />
            Item
          </Badge>
        )}
      </div>
    </div>
  );
  return (
    <div className="space-y-3">
      {chosen.size > 0 && (
        <div
          role="region"
          aria-label="Chosen requests"
          className="rounded-card glass flex flex-wrap items-center justify-between gap-3 border px-4 py-3 text-sm"
        >
          <p>
            <strong>{chosen.size}</strong> chosen · {money(total, currency)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setChosen(new Map())}>
              Clear
            </Button>
            <ReleaseChosen
              ids={[...chosen.keys()]}
              total={total}
              currency={currency}
              orgId={orgId}
              today={today}
              onDone={() => setChosen(new Map())}
            />
          </div>
        </div>
      )}
      <DataView
        label="Approved requests"
        server={server}
        rows={rows}
        rowKey={(r) => r.id}
        initialView={view}
        selection={{
          selected: new Set(chosen.keys()),
          canSelect: (r) => !r.isOwn,
          label: (r) => `${r.number} ${r.title}`,
          onChange: (list, on) =>
            setChosen((current) => {
              const next = new Map(current);
              for (const r of list) {
                if (on) next.set(r.id, r.balance);
                else next.delete(r.id);
              }
              return next;
            }),
        }}
        filters={[
          {
            key: "status",
            label: "Status",
            options: [
              { value: "approved", label: "Waiting for funds" },
              { value: "needs_review", label: "Needs review" },
            ],
          },
          {
            key: "month",
            label: "Budget",
            options: months.map((m) => ({ value: m, label: formatMonth(m) })),
          },
          {
            key: "department",
            label: "Unit",
            options: departments.map((d) => ({ value: d.id, label: d.name })),
          },
        ]}
        columns={[
          { key: "title", header: "Request", sort: (r) => r.title, cell: link },
          {
            key: "requester",
            header: "For",
            hideOnMobile: true,
            sort: (r) => r.requester,
            cell: (r) => (
              <>
                <span className="whitespace-nowrap">{r.requester}</span>
                <span className="text-muted block text-xs whitespace-nowrap">
                  {r.department}
                  {r.budgetMonth && ` · ${formatMonth(r.budgetMonth)} budget`}
                </span>
              </>
            ),
          },
          {
            key: "balance",
            header: "To release",
            align: "right",
            sort: (r) => r.balance,
            cell: (r) => <strong>{money(r.balance, currency)}</strong>,
          },
          {
            key: "needed",
            header: "Needed by",
            hideOnMobile: true,
            sort: (r) => r.neededBy,
            cell: (r) => (r.neededBy ? formatDate(r.neededBy) : "—"),
          },
          {
            key: "approved",
            header: "Approved on",
            hideOnMobile: true,
            sort: (r) => r.approvedAt,
            cell: (r) => formatDate(r.approvedAt),
          },
        ]}
        card={(r) => (
          <>
            {link(r)}
            <p className="mt-4 text-lg font-semibold">{money(r.balance, currency)}</p>
            <p className="text-muted text-sm">
              {r.requester} · {r.department}
            </p>
          </>
        )}
        empty={{
          icon: Banknote,
          title: "Nothing waiting for funds",
          description: "Approved requests will appear here.",
        }}
      />
    </div>
  );
}

/** Releases everything ready in one budget, for one unit or all of them. */
function ReleaseBudgetButton({
  label,
  title,
  month,
  departmentId,
  amount,
  count,
  currency,
  orgId,
  today,
  variant,
}: {
  label: string;
  title: string;
  month: string;
  departmentId: string;
  amount: number;
  count: number;
  currency: string;
  orgId: string;
  today: string;
  variant: "brand" | "outline";
}) {
  const requests = count === 1 ? "1 request" : `${count} requests`;
  return (
    <FormDialog
      label={label}
      title={title}
      description="Everything ready is released to its approvers. Requests that need review, and your own, are left out."
      variant={variant}
      size="sm"
    >
      <ActionForm
        action={releaseBudget}
        submit={`Release ${formatMoney(amount, currency)}`}
        variant="brand"
        closeOnSuccess
        confirm={{
          title: `Release ${formatMoney(amount, currency)} for ${requests}?`,
          description: "This records that the funds were released. It doesn't move money.",
        }}
      >
        {(state) => (
          <>
            <input type="hidden" name="orgId" value={orgId} />
            <input type="hidden" name="month" value={month} />
            <input type="hidden" name="departmentId" value={departmentId} />
            <p className="text-sm">
              {requests}, <strong>{formatMoney(amount, currency)}</strong> in all.
            </p>
            <ReleaseFields today={today} errors={state.fieldErrors} />
          </>
        )}
      </ActionForm>
    </FormDialog>
  );
}

/** Approved requests by budget: each month, unit by unit, with a button to release them all. */
export function BudgetReleaseView({
  budgets,
  base,
  currency,
  orgId,
  today,
}: {
  budgets: ReleaseBudget[];
  base: string;
  currency: string;
  orgId: string;
  today: string;
}) {
  if (!budgets.length)
    return (
      <Card>
        <EmptyState
          icon={Banknote}
          title="Nothing waiting for funds"
          description="Approved requests will appear here, by budget."
        />
      </Card>
    );
  const months = [...new Set(budgets.map((b) => b.month))];
  return (
    <div className="space-y-6">
      {months.map((month) => {
        const units = budgets.filter((b) => b.month === month);
        const ready = units.reduce((n, u) => n + u.ready, 0);
        const amount = units.reduce((n, u) => n + u.amount, 0);
        return (
          <Card key={month} className="overflow-hidden">
            <section aria-label={`${formatMonth(month)} budget`}>
              <header className="border-line flex flex-wrap items-center justify-between gap-3 border-b p-4 sm:px-5">
                <div>
                  <h2 className="font-semibold">{formatMonth(month)} budget</h2>
                  <p className="text-muted text-sm">
                    {ready} ready · {money(amount, currency)}
                  </p>
                </div>
                {ready > 0 && (
                  <ReleaseBudgetButton
                    label="Release all"
                    title={`Release the ${formatMonth(month)} budget`}
                    month={month}
                    departmentId=""
                    amount={amount}
                    count={ready}
                    currency={currency}
                    orgId={orgId}
                    today={today}
                    variant="brand"
                  />
                )}
              </header>
              <ul className="divide-line divide-y">
                {units.map((u) => (
                  <li
                    key={u.departmentId ?? "none"}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm sm:px-5"
                  >
                    <div>
                      <Link
                        href={`${base}/payments?month=${month}${u.departmentId ? `&department=${u.departmentId}` : ""}`}
                        className="font-medium hover:underline"
                      >
                        {u.department || "No unit"}
                      </Link>
                      <p className="text-muted text-xs">
                        {u.requests === 1 ? "1 request" : `${u.requests} requests`}
                        {u.needsReview > 0 && ` · ${u.needsReview} need review`}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <strong>{money(u.amount, currency)}</strong>
                      {u.ready > 0 && u.departmentId && (
                        <ReleaseBudgetButton
                          label="Release"
                          title={`Release ${u.department}, ${formatMonth(month)}`}
                          month={month}
                          departmentId={u.departmentId}
                          amount={u.amount}
                          count={u.ready}
                          currency={currency}
                          orgId={orgId}
                          today={today}
                          variant="outline"
                        />
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </Card>
        );
      })}
    </div>
  );
}
