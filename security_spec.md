# LUMINA PLAY — Firestore Security Specification (Phase 0)

## Data Invariants
1. **Strict Account Isolation**: `/users/{userId}` and all subcollections (`profiles`, `media_entries`, `personal_libraries`, `saved_filters`, `notifications`) are strictly accessible only to `request.auth.uid == userId` with verified email (`request.auth.token.email_verified == true`), or to a verified administrator for `/users/{userId}` account oversight.
2. **No Self-Assigned Privileges**: A user creating `/users/{userId}` MUST have `role == 'user'` and cannot mutate `role` or `ownerId` after creation.
3. **Personal Library Isolation**: `/users/{userId}/personal_libraries/{libraryId}` is NEVER readable by any other user (not even admins unless explicitly owned) so private Jellyfin/WebDAV/NAS endpoints remain isolated.
4. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` are strictly immutable on update. `createdAt == request.time` on create; `updatedAt == request.time` on update.
5. **Admin Governance**: `/provider_configs/{providerId}` and `/audit_logs/{logId}` are exclusively writable/readable by verified admins (`lauansilva020@gmail.com` with `email_verified == true` or registered in `/admins/{uid}`). Audit logs are append-only (no update or delete).
6. **Path ID & Payload Size Hardening**: Every document ID path variable on single-doc operations matches `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), and every string field enforces explicit `.size()` bounds.

## Dirty Dozen Adversarial Payloads (All Must Return PERMISSION_DENIED)
1. **Privilege Escalation on Create**: `{ "ownerId": "uid1", "email": "a@b.com", "displayName": "A", "role": "admin", "ecoMode": false, "adFreeOnly": true, "preferredLanguage": "pt-BR" }`
2. **Shadow Field Injection on User**: `{ "ownerId": "uid1", "email": "a@b.com", "displayName": "A", "role": "user", "isSuperAdmin": true, "ecoMode": false, "adFreeOnly": true, "preferredLanguage": "pt-BR" }`
3. **Cross-User Read (PII Leak)**: User `uid2` attempts `get(/users/uid1)`.
4. **Cross-User Personal Library Read**: User `uid2` attempts `list(/users/uid1/personal_libraries)`.
5. **Identity Spoofing on Media Entry**: User `uid1` creates `/users/uid1/media_entries/m1` with `ownerId: "uid2"`.
6. **Immutable `createdAt` Tampering**: User `uid1` updates `/users/uid1/profiles/p1` changing `createdAt`.
7. **Forged Client Timestamp**: User `uid1` creates `/users/uid1/saved_filters/f1` with `createdAt` set to a past timestamp instead of `request.time`.
8. **ID Poisoning**: Creating `/users/uid1/profiles/<200-char-invalid-id!@#>` fails `isValidId()`.
9. **Denial-of-Wallet String Overflow**: Creating `/users/uid1/notifications/n1` with `body` > 300 chars.
10. **Unverified Admin Email Spoof**: Request with `token.email == "lauansilva020@gmail.com"` and `email_verified == false` attempts write to `/provider_configs/tmdb`.
11. **Non-Admin Provider Override**: Regular user attempts write to `/provider_configs/internet_archive`.
12. **Audit Log Tampering**: Admin attempts `update` or `delete` on `/audit_logs/log1` (append-only invariant).
