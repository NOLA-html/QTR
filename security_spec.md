# Firestore Security Specification

## 1. Data Invariants
1. Products can only have prices, locks, overrides, or underside photos updated by authenticated administrators or the secure backend service. Public users cannot alter prices or moderation status.
2. Product URLs must strictly point to `https://www.centrecom.com.au/` when set.
3. PriceHistory records are strictly immutable audit logs (`update` and `delete` denied even for admins) linked to an existing product.
4. CheaperPriceRequest submissions from public users must start with `status == 'pending'`, valid non-negative AUD prices, bounded text lengths, and valid Australian competitor URLs. Amazon listings are rejected by business logic.
5. Admin roles and permissions cannot be self-assigned; `/admins/{uid}` is writable only by the verified owner admin token (`n10a.yt@gmail.com`).

## 2. The Dirty Dozen Threat Payloads
1. **Unauthenticated Product Price Override**: Modifying `priceAUD` or `sellingPriceAUD` on a GPU to $0.01 without admin auth. -> `PERMISSION_DENIED`
2. **Ghost Field Injection in Product**: Appending unallowed keys (`isFreePromotion: true`) to a product. -> `PERMISSION_DENIED`
3. **Malicious Competitor URL in Product**: Changing `productUrl` to an untrusted domain. -> `PERMISSION_DENIED`
4. **Forged Admin Claim**: Attempting to set `role: "admin"` in `/admins/{uid}` without verified owner token. -> `PERMISSION_DENIED`
5. **Junk ID Poisoning**: Using a 10KB string for `productId`. -> `PERMISSION_DENIED`
6. **Price History Deletion / Tampering**: Updating or deleting audit trail entries. -> `PERMISSION_DENIED`
7. **Negative Price Injection**: Submitting a negative competitor price. -> `PERMISSION_DENIED`
8. **Email Spoofing**: Attempting admin writes with unverified email token. -> `PERMISSION_DENIED`
9. **Price Match Status Escalation**: Submitting a public request directly with `status: "approved"`. -> `PERMISSION_DENIED`
10. **Overlength Notes**: Submitting a 500KB payload in `notes`. -> `PERMISSION_DENIED`
11. **Orphaned Price History**: Writing history for a non-existent product ID. -> `PERMISSION_DENIED`
12. **Blanket Collection Scraping**: Reading/listing PII collections (`pcOrders`, `cheaperPriceRequests`, `admins`) or modifying admin documents without permissions. -> `PERMISSION_DENIED`

