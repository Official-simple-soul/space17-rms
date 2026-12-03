/**
 * Permissions held by organisation admins and finance: they manage the organisation or move money.
 * Anyone holding one must use two-step verification; staff, heads of department, approvers and
 * auditors don't need it.
 * Keep in step with app.needs_mfa in supabase/migrations/20261203000100_admin_only_mfa.sql.
 */
export const SENSITIVE_PERMISSIONS = [
  "org.manage",
  "members.manage",
  "roles.manage",
  "config.manage",
  "payments.record",
  "payments.void",
  "reports.review",
  "receipts.issue",
  "receipts.void",
  "periods.close",
] as const;

export const needsMfa = (keys: readonly string[]) =>
  keys.some((k) => (SENSITIVE_PERMISSIONS as readonly string[]).includes(k));
