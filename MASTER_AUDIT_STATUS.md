# QTR — Master Database Persistence & Catalogue Audit Status

**Last Updated:** All Stages (1–7) Complete & Verified  
**Firebase Project:** `gen-lang-client-0974352825`  
**Firestore Database:** `ai-studio-qtrquicktechrepa-bcb626ae-4919-4ec7-815e-49e711816199`  
**Authorised Admin:** `n10a.yt@gmail.com`

---

## Stage Progress Checklist

- [x] **Baseline Verification**: 100/100 original unit tests passing.
- [x] **Stage 1**: Full database audit & root-cause diagnosis completed (`db.json` vs ephemeral Vercel `/tmp`, `localStorage`-only saved builds, missing `/customers`, swallowed Firestore errors, incomplete `firestore.rules`).
- [x] **Stage 2**: Fixed Customer Data Persistence:
  - Added deterministic `customerId` (`computeCustomerId` / `computeCustomerIdServer`) and canonical `CustomerRecord` builder (`server/customerAccountHelpers.ts`).
  - Added dual Firestore `/users/{uid}` + `/customers/{customerId}` + `/api/customer/me` hydration and bidirectional Admin Customer Directory CRUD (`/api/admin/customers/:email`) with address & record syncing (`src/pages/AccountPage.tsx`, `src/pages/AdminPage.tsx`, `server.ts`, `src/utils/firestoreSync.ts`).
- [x] **Stage 3**: Wired all client forms, builds, quotes, and business collections to persistent Firestore + backend DB:
  - Saved Builds (`/savedBuilds` + `/api/customer/saved-builds`) wired in `src/components/PcPartPickerBuilder.tsx` & `src/pages/AccountPage.tsx`.
  - Checkout Orders (`/pcOrders` + `/parts`, `/tests`, `/notifications`), Repairs (`/repairs`, `/trackingLookup`, `/publicRepairStatus`), Upgrades (`/upgradeRequests`), Custom PC Quotes (`/customPcQuotes`), Contact Messages (`/contactMessages`), Reviews (`/reviews`), Cheaper Price Requests (`/cheaperPriceRequests`), Customer Supplied Motherboards (`/customerSuppliedMotherboards`), Assembly Packages (`/assemblyPackages`), and Shipping Config (`/siteConfig/shippingConfig`) all propagate Firestore errors transparently rather than silently swallowing them.
- [x] **Stage 4**: Updated `firebase-blueprint.json` & `security_spec.md`, authored and ESLint-validated `firestore.rules` (0 errors/warnings), and deployed live via `DeployRules`.
- [x] **Stage 5**: Added `/test/persistenceAndSecurity.test.ts` verifying deterministic customer IDs, profile merge ordering, error propagation, and blueprint/rules parity; updated `midrange-am5-gamer` CPU to verified in-stock `cpu-r5-7600x`. Full suite (`npx tsx --test --test-concurrency=1 test/*.test.ts`) passing **106/106**.
- [x] **Stage 6**: Verified Centre Com Australia catalogue & strict non-placeholder image compliance:
  - 99 published products across 12 categories (`cpu`, `motherboard`, `ram`, `gpu`, `storage`, `cooler`, `case`, `psu`, `os`, `peripherals`, `monitor`, `headset`), 100% backed by verified non-box local assets in `public/images/centrecom/`, 0 broken/reused/box photos.
  - 61 items without verified photos cleanly held back (`published: false`, `imageReviewStatus: 'awaiting_verified_photo'`) and excluded across `/api/catalogue/published`, `ComponentsPage.tsx`, and `PcPartPickerBuilder.tsx`.
  - 13 Prebuilt PCs verified with manual admin approval enforcement (`isPrebuiltPubliclyVisible`).
- [x] **Stage 7**: Co-ran `compile_applet` + `lint_applet` (passed cleanly), restarted dev server on port 3000, verified all 10 live routes & images in headless Playwright Chromium (`0` page errors, `0` server 500s, `0` broken or box images), and confirmed **106/106** automated tests pass.
