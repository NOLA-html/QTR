# QTR Firestore Security Specification

## Phase 0 Security Invariants
1. **Default Deny**: Global `match /{document=**}` strictly returns `false`. Every collection must explicitly opt in.
2. **Email-Verified Admin Gate**: Admin privileges (`isVerifiedAdminToken()` / `isAdmin()`) require `request.auth != null`, `request.auth.token.email_verified == true`, and verified email `'n10a.yt@gmail.com'` (or explicit doc in `/admins/{uid}` created only by `'n10a.yt@gmail.com'`).
3. **No Blanket Public Listing of Customer PII**: `/users`, `/repairs`, `/pcOrders`, `/cheaperPriceRequests`, `/admins`, `/priceHistory` NEVER allow unauthenticated `list`.
4. **Customer Data Isolation**: Signed-in customers can `get` and `list` ONLY their own `/repairs` and `/pcOrders` where `resource.data.customerUid == request.auth.uid` OR (`request.auth.token.email_verified == true && resource.data.email == request.auth.token.email`).
5. **Privacy-Preserving Guest Tracking (`/trackingLookup/{lookupHash}`)**:
   - Document ID is `SHA-256(referenceNumber.toLowerCase() + ":" + email.toLowerCase())` (64 lowercase hex characters).
   - `allow list: if false;` prevents collection scanning or enumeration.
   - `allow get` requires knowing BOTH the exact reference number and exact customer email to derive `lookupHash`.
   - `trackingLookup` contains zero private admin notes, zero supplier costs, and no phone number / street address.
6. **Privilege Escalation Prevention**:
   - `/users/{uid}` `hasOnly` explicitly forbids `role`, `isAdmin`, `admin`, `permissions`.
   - Client `create` on `/repairs` forces `status == 'Received'`, `privateAdminNotes == ''`, `repairQuote == null`, and `customerUid == (isSignedIn() ? request.auth.uid : null)`.
   - Client `create` on `/pcOrders` forces `status == 'Order received'`, `paymentStatus == 'Pending'`, and `customerUid == (isSignedIn() ? request.auth.uid : null)`.
7. **Immutable Fields**:
   - `referenceNumber`, `createdAt`, `id`, and `uid` (on `/users`) cannot be overwritten on `update`.
   - `/priceHistory` remains strictly append-only (`allow update, delete: if false`).
8. **No Placeholder / Unverified Product Publishing**:
   - `/products/{productId}` blocks `published == true` unless `imageReviewStatus == 'verified' && isBoxPhoto == false && centreComUrlVerified == true`.

## Dirty Dozen Adversarial Audit Payloads (Tested)
1. **Privilege Escalation on `/users/{uid}`**: Attempt `{ uid, email, role: 'admin' }` -> DENIED (`hasOnly` rejects `role`).
2. **Unverified Admin Email Spoof**: Signed-in user with `email_verified: false` -> DENIED on `isVerifiedAdminToken()` and customer email fallback.
3. **Cross-Tenant Repair Read**: Signed-in Customer B reads Customer A's `/repairs/QTR-REP-1001` -> DENIED.
4. **Cross-Tenant Order Read**: Signed-in Customer B reads Customer A's `/pcOrders/ord-1001` -> DENIED.
5. **Unauthenticated Collection Scan (`list`)**: Guest queries `collection(db, 'repairs')` or `collection(db, 'pcOrders')` -> DENIED.
6. **Guest `trackingLookup` Enumeration (`list`)**: Guest or Customer queries `collection(db, 'trackingLookup')` -> DENIED (`allow list: if false`).
7. **Malicious Repair Create with Admin Status / Quote**: Guest creates `/repairs/QTR-REP-9999` with `status: 'Completed'` or `privateAdminNotes: 'hack'` -> DENIED.
8. **Client Overwriting Order Status / Payment**: Customer A updates `/pcOrders/{id}` to `paymentStatus: 'Paid'` -> DENIED (`allow update` is `isAdmin()` only).
9. **UID Forgery on Create**: Customer B creates `/repairs/{id}` with `customerUid: 'customerA_uid'` -> DENIED (`customerUid == request.auth.uid`).
10. **Immutable `createdAt` / `referenceNumber` Mutation**: Admin or user attempt to mutate `referenceNumber` on update -> DENIED.
11. **Path Traversal / Invalid Doc ID**: Attempt doc ID `../admins/evil` or longer than 128 chars -> DENIED by `isValidId()`.
12. **Publishing Box Photo / Unverified Product**: Admin write `{ published: true, isBoxPhoto: true }` to `/products/{id}` -> DENIED.
