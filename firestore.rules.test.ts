/**
 * Phase 0 Security TDD Test Specification for Market Lab Firestore Rules.
 * Verifies all "Dirty Dozen" adversarial payloads are rejected (PERMISSION_DENIED)
 * and valid authenticated owner workflows succeed.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: "get" | "list" | "create" | "update" | "delete";
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: "PERMISSION_DENIED";
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: "Unauthenticated archive read",
    operation: "get",
    path: "/users/user_a/archives/2026-12-03",
    auth: null,
    expected: "PERMISSION_DENIED",
  },
  {
    id: 2,
    name: "Unverified email profile create",
    operation: "create",
    path: "/users/user_a",
    auth: { uid: "user_a", email_verified: false },
    payload: { uid: "user_a", displayName: "Trader", role: "member" },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 3,
    name: "Identity spoofing on profile uid",
    operation: "create",
    path: "/users/user_a",
    auth: { uid: "user_a", email_verified: true },
    payload: { uid: "user_b", displayName: "Spoof", role: "member" },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 4,
    name: "Self-assigned admin role escalation",
    operation: "create",
    path: "/users/user_a",
    auth: { uid: "user_a", email_verified: true },
    payload: { uid: "user_a", displayName: "Trader", role: "admin" },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 5,
    name: "Shadow ghost field on archive create",
    operation: "create",
    path: "/users/user_a/archives/2026-12-03",
    auth: { uid: "user_a", email_verified: true },
    payload: { ownerId: "user_a", dateKey: "2026-12-03", ghostField: true },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 6,
    name: "Cross-user archive list scraping",
    operation: "list",
    path: "/users/user_a/archives",
    auth: { uid: "user_b", email_verified: true },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 7,
    name: "Orphaned archive write without parent profile",
    operation: "create",
    path: "/users/orphan_u/archives/2026-12-03",
    auth: { uid: "orphan_u", email_verified: true },
    payload: { ownerId: "orphan_u", dateKey: "2026-12-03", status: "locked" },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 8,
    name: "Mutating a terminally locked 5-day archive",
    operation: "update",
    path: "/users/user_a/archives/2026-12-03",
    auth: { uid: "user_a", email_verified: true },
    payload: { status: "live", label: "Tampered" },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 9,
    name: "Deleting an archived trading day",
    operation: "delete",
    path: "/users/user_a/archives/2026-12-03",
    auth: { uid: "user_a", email_verified: true },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 10,
    name: "Forged client createdAt timestamp",
    operation: "create",
    path: "/users/user_a/archives/2026-12-03",
    auth: { uid: "user_a", email_verified: true },
    payload: { ownerId: "user_a", dateKey: "2026-12-03", createdAt: "2020-01-01T00:00:00Z" },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 11,
    name: "Path ID poisoning with invalid date key",
    operation: "create",
    path: "/users/user_a/archives/invalid_date_key_poison",
    auth: { uid: "user_a", email_verified: true },
    payload: { ownerId: "user_a", dateKey: "invalid_date_key_poison" },
    expected: "PERMISSION_DENIED",
  },
  {
    id: 12,
    name: "Resource exhaustion exceeding bullTop20 array bound",
    operation: "create",
    path: "/users/user_a/archives/2026-12-03",
    auth: { uid: "user_a", email_verified: true },
    payload: { ownerId: "user_a", dateKey: "2026-12-03", bullTop20: Array(50).fill("RELIANCE") },
    expected: "PERMISSION_DENIED",
  },
];
