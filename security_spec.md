# PrintDrop Firestore Security Specification

## 1. Data Invariants
1. Every document inside `/users/{userId}` and its subcollections (`private`, `devices`, `pairingCodes`, `documents`, `orders`) is strictly owned by `request.auth.uid == userId` with `request.auth.token.email_verified == true`.
2. Subcollection writes require the parent `/users/{userId}` document to exist (Master Gate).
3. No secret device tokens, token hashes, Ed25519 private keys, or binary PDF/base64 blobs are stored in Firestore.
4. `ownerId`, `createdAt`, and canonical ID fields (`deviceId`, `code`, `documentId`, `orderId`) are immutable after creation.
5. All `createdAt` (on create) and `updatedAt` (on create/update) values must equal `request.time`.
6. Once an order reaches a terminal status (`completed` or `cancelled`), no further client updates are permitted.
7. All `allow list` queries verify `resource.data.ownerId == request.auth.uid` on the server side.

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated read/write**: `{}` with `auth = null` -> `PERMISSION_DENIED`.
2. **Unverified email write**: `email_verified = false` creating `/users/u1` -> `PERMISSION_DENIED`.
3. **Cross-user device read**: User `u2` reading `/users/u1/devices/SHOP001` -> `PERMISSION_DENIED`.
4. **Owner spoofing**: User `u1` creating `/users/u1/devices/SHOP001` with `{ ownerId: "u2" }` -> `PERMISSION_DENIED`.
5. **Shadow field injection**: User `u1` adding `{ isAdmin: true }` to `/users/u1` -> `PERMISSION_DENIED`.
6. **ID poisoning**: Creating `/users/u1/devices/<200-char-invalid$id>` -> `PERMISSION_DENIED`.
7. **Forged timestamp**: Creating `/users/u1/orders/PD1024` with client `createdAt` != `request.time` -> `PERMISSION_DENIED`.
8. **Terminal state overwrite**: Updating an order whose existing `status == "completed"` to `status: "authorized"` -> `PERMISSION_DENIED`.
9. **Locked settings tamper**: Modifying `copies` or `color` on an order where `existing.lockedSettings == true` -> `PERMISSION_DENIED`.
10. **PII cross-read**: User `u2` reading `/users/u1/private/info` -> `PERMISSION_DENIED`.
11. **Array overflow**: Creating a device with `printersSummary` having 20 items (`> 12`) or non-string first item -> `PERMISSION_DENIED`.
12. **Blanket list scraping**: User `u2` querying `/users/u1/orders` without ownership -> `PERMISSION_DENIED`.
