"use client";

import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ArrowDownUp,
  ChevronsUpDown,
  LayoutGrid,
  SlidersHorizontal,
  X,
  List,
  Search,
  type LucideIcon,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Popover } from "radix-ui";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { LIST_VIEW_COOKIE, type ListView } from "@/config/constants";
import { isDate, paginate, parseSort, selectRows, type SortValue } from "@/lib/data-view";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { EmptyState } from "./surface";

export type Column<T> = {
  key: string;
  header: string;
  cell: (row: T) => React.ReactNode;
  sort?: (row: T) => SortValue;
  hideOnMobile?: boolean;
  align?: "right";
};
export type Filter<T> = {
  key: string;
  label: string;
  /** Omit for a date filter. */
  options?: { value: string; label: string }[];
  /** Not needed when the server does the filtering. */
  match?: (row: T, value: string) => boolean;
};

/** Rows are already searched, filtered, sorted and cut to one page by the database. */
export type ServerPaging = { page: number; pageSize: number; total: number };

type Props<T> = {
  server?: ServerPaging;
  label: string;
  rows: T[];
  rowKey: (row: T) => string;
  columns: Column<T>[];
  card: (row: T) => React.ReactNode;
  searchText?: (row: T) => string;
  filters?: Filter<T>[];
  initialView: ListView;
  empty: { icon: LucideIcon; title: string; description: string };
  /** Rows can be ticked, for an action on several at once. */
  selection?: Selection<T>;
};

export type Selection<T> = {
  selected: ReadonlySet<string>;
  onChange: (rows: T[], selected: boolean) => void;
  /** Rows that can't be chosen show no box. */
  canSelect: (row: T) => boolean;
  label: (row: T) => string;
};

function rememberView(value: ListView) {
  document.cookie = `${LIST_VIEW_COOKIE}=${value}; path=/; max-age=31536000; samesite=lax`;
}

const PAGE_SIZE = 20;
const control =
  "h-9 rounded-control border border-ink/15 bg-paper px-3 text-sm shadow-xs transition-colors hover:border-ink/25 focus-within:border-brand/60";

/** Standard list: search, filters and sorting live in the URL so a view can be shared. */
export function DataView<T>({
  server,
  label,
  rows,
  rowKey,
  columns,
  card,
  searchText,
  filters = [],
  initialView,
  empty,
  selection,
}: Props<T>) {
  // Controls reflect a choice at once, while the server loads the matching page.
  const [search, setSearch] = useOptimistic(useSearchParams().toString());
  const params = new URLSearchParams(search);
  // Quick successive changes must build on each other, not on the last finished load.
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);
  const [view, setView] = useState(initialView);
  const router = useRouter();
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const query = params.get("q") ?? "";
  // What is typed can run ahead of the URL; follow the URL when something else changes it.
  const [draft, setDraft] = useState(query);
  const [synced, setSynced] = useState(query);
  if (query !== synced) {
    setSynced(query);
    if (query !== draft.trim() && !pending) setDraft(query);
  }
  const sort = parseSort(params.get("sort"));
  const sortable = columns.filter((c) => c.sort);
  const active = filters.flatMap((f) => {
    const value = params.get(f.key);
    const valid = f.options ? f.options.some((o) => o.value === value) : isDate(value);
    return value && valid ? [{ filter: f, value }] : [];
  });
  const found = server
    ? rows
    : selectRows(rows, {
        query,
        searchText: searchText ?? (() => ""),
        matches: active.map(
          ({ filter, value }) =>
            (row: T) =>
              filter.match?.(row, value) ?? true,
        ),
        sortBy: sortable.find((c) => c.key === sort?.key)?.sort,
        desc: sort?.desc,
      });
  const local = paginate(found, Number(params.get("page") ?? 1), PAGE_SIZE);
  const total = server?.total ?? found.length;
  const current = server?.page ?? local.current;
  const size = server?.pageSize ?? PAGE_SIZE;
  const pages = server ? Math.max(1, Math.ceil(total / size)) : local.pages;
  const items = server ? rows : local.items;
  const first = (current - 1) * size;
  const narrowed = Boolean(query) || active.length > 0;
  const choosable = selection ? items.filter(selection.canSelect) : [];
  const allChosen =
    choosable.length > 0 && choosable.every((r) => selection!.selected.has(rowKey(r)));
  const tick = (row: T) =>
    selection?.canSelect(row) ? (
      <input
        type="checkbox"
        className="accent-brand size-4"
        aria-label={`Choose ${selection.label(row)}`}
        checked={selection.selected.has(rowKey(row))}
        onChange={(e) => selection.onChange([row], e.target.checked)}
      />
    ) : null;

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(latest.current);
    if (!("page" in changes)) next.delete("page");
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const url = next.size ? `?${next}` : window.location.pathname;
    latest.current = next.toString();
    if (server)
      start(() => {
        setSearch(next.toString());
        router.replace(url, { scroll: false });
      });
    else window.history.replaceState(null, "", url);
  }

  function changeQuery(value: string) {
    setDraft(value);
    clearTimeout(timer.current);
    if (server) timer.current = setTimeout(() => update({ q: value.trim() }), 300);
    else update({ q: value });
  }

  function clear() {
    clearTimeout(timer.current);
    setDraft("");
    update(Object.fromEntries([["q", ""], ...filters.map((f) => [f.key, ""])]));
  }

  function changeView(value: ListView) {
    setView(value);
    rememberView(value);
  }

  const toggle = (value: ListView, Icon: LucideIcon, name: string) => (
    <button
      type="button"
      aria-label={name}
      aria-pressed={view === value}
      title={name}
      onClick={() => changeView(value)}
      className={cn(
        "grid size-7 place-items-center rounded-md transition-colors",
        view === value ? "bg-ink/[0.08] text-ink" : "text-muted hover:text-ink",
      )}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );

  return (
    <section
      aria-label={label}
      aria-busy={pending}
      className="rounded-card glass animate-rise border"
    >
      <div className="border-line border-b p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-0 flex-1 sm:max-w-xs">
            <span className="sr-only">Search {label.toLowerCase()}</span>
            <Search
              className="text-muted pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
              aria-hidden
            />
            <input
              type="search"
              value={draft}
              onChange={(e) => changeQuery(e.target.value)}
              placeholder="Search"
              className={cn(control, "w-full pl-9")}
            />
          </label>
          {filters.length > 0 && (
            <FilterPanel
              filters={filters}
              values={Object.fromEntries(active.map((a) => [a.filter.key, a.value]))}
              onChange={update}
            />
          )}
          <div className="flex w-full items-center justify-between gap-2 sm:ml-auto sm:w-auto">
            {sortable.length > 0 && (
              <label className="relative">
                <span className="sr-only">Sort</span>
                <ArrowDownUp
                  className="text-muted pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                  aria-hidden
                />
                <select
                  aria-label="Sort"
                  value={params.get("sort") ?? ""}
                  onChange={(e) => update({ sort: e.target.value })}
                  className={cn(control, "select-arrow w-auto max-w-44 truncate pr-9 pl-9")}
                >
                  <option value="">Default order</option>
                  {sortable.flatMap((c) => [
                    <option key={c.key} value={c.key}>
                      {c.header} ↑
                    </option>,
                    <option key={`-${c.key}`} value={`-${c.key}`}>
                      {c.header} ↓
                    </option>,
                  ])}
                </select>
              </label>
            )}
            <div
              role="group"
              aria-label="Layout"
              className="rounded-control border-line bg-paper hidden h-9 items-center border p-0.5 md:flex"
            >
              {toggle("list", List, "List view")}
              {toggle("grid", LayoutGrid, "Grid view")}
            </div>
          </div>
        </div>
        {active.length > 0 && (
          <ul className="mt-3 flex flex-wrap items-center gap-2" aria-label="Filters in use">
            {active.map(({ filter, value }) => (
              <li key={filter.key}>
                <button
                  type="button"
                  onClick={() => update({ [filter.key]: "" })}
                  aria-label={`Remove filter ${filter.label}`}
                  className="bg-ink/[0.06] hover:bg-ink/[0.1] inline-flex items-center gap-1.5 rounded-full py-1 pr-2 pl-3 text-xs font-medium transition-colors"
                >
                  <span className="text-muted">{filter.label}:</span>
                  {filter.options?.find((o) => o.value === value)?.label ?? formatDate(value)}
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
            {active.length > 1 && (
              <li>
                <button
                  type="button"
                  onClick={clear}
                  className="text-muted hover:text-ink px-1 text-xs font-medium underline-offset-4 hover:underline"
                >
                  Clear all
                </button>
              </li>
            )}
          </ul>
        )}
      </div>

      {rows.length === 0 && !narrowed ? (
        <EmptyState {...empty} />
      ) : found.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <p className="font-semibold">No matches</p>
          <p className="text-muted mt-1 mb-4 text-sm">Try a different search or filter.</p>
          <Button size="sm" variant="outline" onClick={clear}>
            Clear filters
          </Button>
        </div>
      ) : (
        <>
          {/* Phones always get cards: a table is too cramped there. */}
          <ul
            className={cn(
              "stagger grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-3",
              view === "list" && "md:hidden",
            )}
          >
            {items.map((row) => (
              <li
                key={rowKey(row)}
                className="rounded-card lift border-line bg-paper relative border p-5"
              >
                {selection && <div className="absolute top-4 right-4">{tick(row)}</div>}
                {card(row)}
              </li>
            ))}
          </ul>
          {view === "list" && (
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead className="border-line text-muted bg-ink/[0.02] border-b text-xs">
                  <tr>
                    {selection && (
                      <th scope="col" className="w-10 py-3 pl-3 sm:pl-5">
                        <input
                          type="checkbox"
                          className="accent-brand size-4 align-middle"
                          aria-label="Choose all on this page"
                          disabled={choosable.length === 0}
                          checked={allChosen}
                          onChange={(e) => selection.onChange(choosable, e.target.checked)}
                        />
                      </th>
                    )}
                    {columns.map((c) => {
                      const direction =
                        sort?.key === c.key ? (sort.desc ? "descending" : "ascending") : undefined;
                      const Icon =
                        direction === "ascending"
                          ? ArrowUp
                          : direction
                            ? ArrowDown
                            : ChevronsUpDown;
                      return (
                        <th
                          key={c.key}
                          scope="col"
                          aria-sort={direction}
                          className={cn(
                            "px-3 py-2.5 font-medium whitespace-nowrap sm:px-5",
                            c.hideOnMobile && "hidden md:table-cell",
                            c.align && "text-right",
                          )}
                        >
                          {c.sort ? (
                            <button
                              type="button"
                              onClick={() =>
                                update({ sort: direction === "ascending" ? `-${c.key}` : c.key })
                              }
                              className="hover:text-ink inline-flex items-center gap-1"
                            >
                              {c.header}
                              <Icon className="size-3.5" aria-hidden />
                            </button>
                          ) : c.header ? (
                            c.header
                          ) : (
                            <span className="sr-only">Actions</span>
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-line divide-y">
                  {items.map((row) => (
                    <tr key={rowKey(row)} className="hover:bg-ink/[0.02] transition-colors">
                      {selection && (
                        <td className="w-10 py-3.5 pl-3 align-top sm:pl-5">{tick(row)}</td>
                      )}
                      {columns.map((c) => (
                        <td
                          key={c.key}
                          className={cn(
                            "px-3 py-3 sm:px-5",
                            c.hideOnMobile && "hidden md:table-cell",
                            c.align && "text-right",
                          )}
                        >
                          {c.cell(row)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {found.length > 0 && (
        <footer className="border-line text-muted flex items-center justify-between gap-3 border-t px-5 py-3 text-sm">
          <p aria-live="polite">
            {first + 1}–{first + items.length} of {total}
          </p>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              <span className="mr-1">
                Page {current} of {pages}
              </span>
              <Button
                size="icon"
                variant="outline"
                aria-label="Previous page"
                disabled={pending || current === 1}
                onClick={() => update({ page: String(current - 1) })}
              >
                <ChevronLeft className="size-4" aria-hidden />
              </Button>
              <Button
                size="icon"
                variant="outline"
                aria-label="Next page"
                disabled={pending || current === pages}
                onClick={() => update({ page: String(current + 1) })}
              >
                <ChevronRight className="size-4" aria-hidden />
              </Button>
            </div>
          )}
        </footer>
      )}
    </section>
  );
}

/** Filters live behind one button, so the toolbar stays a single tidy row on any screen. */
function FilterPanel<T>({
  filters,
  values,
  onChange,
}: {
  filters: Filter<T>[];
  values: Record<string, string>;
  onChange: (changes: Record<string, string>) => void;
}) {
  const count = Object.keys(values).length;
  const choices = filters.filter((f) => f.options);
  const dates = filters.filter((f) => !f.options);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cn(
            control,
            "hover:bg-ink/[0.04] inline-flex shrink-0 items-center gap-2 font-medium transition-colors",
            count > 0 && "border-ink/30",
          )}
        >
          <SlidersHorizontal className="size-4" aria-hidden />
          <span className="sr-only sm:not-sr-only">Filters</span>
          {count > 0 && (
            <span className="bg-ink text-canvas grid size-5 place-items-center rounded-full text-[11px]">
              {count}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="rounded-card glass animate-fade z-50 w-[min(22rem,calc(100vw-1.5rem))] border p-4 shadow-lg"
        >
          <div className="space-y-3">
            {choices.map((f) => (
              <label key={f.key} className="block">
                <span className="text-muted mb-1 block text-xs font-medium">{f.label}</span>
                <select
                  aria-label={`Filter by ${f.label.toLowerCase()}`}
                  value={values[f.key] ?? ""}
                  onChange={(e) => onChange({ [f.key]: e.target.value })}
                  className={cn(control, "select-arrow h-10 w-full truncate pr-9")}
                >
                  <option value="">All</option>
                  {f.options!.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {dates.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {dates.map((f) => (
                  <label key={f.key} className="block min-w-0">
                    <span className="text-muted mb-1 block text-xs font-medium">{f.label}</span>
                    <input
                      type="date"
                      aria-label={`Filter by ${f.label.toLowerCase()} date`}
                      value={values[f.key] ?? ""}
                      onChange={(e) => onChange({ [f.key]: e.target.value })}
                      className={cn(control, "h-10 w-full min-w-0")}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="border-line mt-4 flex items-center justify-between border-t pt-3">
            <button
              type="button"
              disabled={!count}
              onClick={() => onChange(Object.fromEntries(filters.map((f) => [f.key, ""])))}
              className="text-muted hover:text-ink text-sm font-medium disabled:opacity-40"
            >
              Reset
            </button>
            <Popover.Close asChild>
              <Button size="sm">Done</Button>
            </Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
