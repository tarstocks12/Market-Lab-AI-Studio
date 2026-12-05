# Security Specification — Market Lab Firestore Rules

## 1. Data Invariants
1. **Default Deny**: All unmatched paths (`/test/connection` or unknown collections) deny read and write by default.
2. **Owner Isolation**: A user can only read or create their own `/users/{userId}` profile and their own `/users/{userId}/archives/{dateId}` documents (`request.auth.uid == userId`).
3. **Master Gate Relational Sync**: Every archive write under `/users/{userId}/archives/{dateId}` requires the parent `/users/{userId}` document to exist.
4. **Terminal State Locking (Immutability)**: Once a trading day archive has `status == 'locked'`, NO updates or deletes are permitted — guaranteeing historical 5-day Smart Money and Laya Intel snapshots stay accurate across all future application updates.
5. **Verified Identity**: All writes require `request.auth.token.email_verified == true`.
6. **Temporal Integrity**: `createdAt` and `updatedAt` must strictly equal `request.time`.
7. **Strict Schema & Bounds**: Every string has `.size()` bounds, every ID matches `^[a-zA-Z0-9_\-]+$` (or `^[0-9]{4}-[0-9]{2}-[0-9]{2}$` for `dateId`), and every array has strict size + first-element type guards (`mins <= 80`, `stocks <= 160`, Top 20 arrays `<= 20`).

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Reading `/users/u1/archives/2026-12-03` with `auth == null`.
2. **Unverified Email Write**: Creating `/users/u1` with `email_verified == false`.
3. **Identity Spoofing (Profile)**: Creating `/users/u1` as `u2` or setting `uid: "u2"` inside `/users/u1`.
4. **Privilege Escalation**: Creating `/users/u1` with `role: "admin"`.
5. **Shadow Ghost Field**: Creating `/users/u1/archives/2026-12-03` with an extra key `isAdmin: true`.
6. **Cross-User Archive Read**: User `u2` calling `get` or `list` on `/users/u1/archives`.
7. **Orphaned Archive Write**: Creating `/users/u1/archives/2026-12-03` when parent `/users/u1` does not exist.
8. **Mutating a Locked Historical Day**: Updating `/users/u1/archives/2026-12-03` after `status == 'locked'`.
9. **Deleting Historical Archive**: Calling `delete` on `/users/u1/archives/2026-12-03`.
10. **Forged Client Timestamp**: Creating an archive with client timestamp `createdAt != request.time`.
11. **ID Poisoning**: Creating `/users/u1/archives/../../etc/passwd` or invalid date key `2026-99-99-extra`.
12. **Array/String Resource Exhaustion**: Writing `stocks` with `> 160` items, `bullTop20` with `> 20` items, or `label` with `> 40` chars.
