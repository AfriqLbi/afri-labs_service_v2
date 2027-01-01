# Master product listing endpoint with store usage counts

This change adds `GET /api/v1/master-products`, a paginated, admin-facing listing of master product templates that backs the master-product picker requested in the original conversation ("select from the list of master products and attach to a store product listing"). Each returned item is the master document plus `storeProductCount` and `storeIds` derived from one grouped aggregation over the storeproducts collection, so the picker can show where a master is already in use without N+1 reads. The store-products listing endpoint also gained an optional `masterProductId` filter, guarded by an ObjectId validity check that returns 400 instead of a cast-driven 500. Scope resolution follows the suppliers policy: super_admin and the `"global"` companyId sentinel list unscoped, every other caller is filtered to a valid companyId ObjectId, and an unresolvable scope matches no rows rather than being cast.

**Watch for:** the DTO's `Min(1)/Max(100)` decorators reject out-of-range `limit` values with a 400 before the service-level clamp can run, so the clamping behavior the spec asks for (and the new test asserts) is only reachable via direct service calls. The `q` search runs an unanchored case-insensitive regex over name/description, which is a collection scan once masterproducts grows. Both are minor; nothing blocking.

**Verdict**: APPROVED

## High-level view

Company scoping is implemented exactly as the suppliers module does it: the `"global"` sentinel is compared as a string and never cast, a valid companyId is cast once behind `Types.ObjectId.isValid`, and an invalid scope becomes `{ companyId: { $in: [] } }` so the query fails closed with zero rows instead of throwing a 500 mid-cast. All new `Types.ObjectId` constructions introduced by this diff are guarded, and the pre-existing unguarded casts elsewhere in the service are untouched, so the suppliers guard policy is neither regressed nor extended.

Filter semantics mirror the store-products listing where the spec asked for parity: category matches through the `categories` array OR the legacy `category` string, gender `men`/`women` fan out to `unisex`, and `q` is escaped before being used as a case-insensitive regex so client input cannot inject regex syntax. Text search, category, and gender are combined with `$and` so they intersect rather than collapse into a single `$or`.

Store usage enrichment is a single aggregation grouped by `masterProductId` over the ids on the current page, producing `storeProductCount` (`$sum: 1`) and distinct `storeIds` (`$addToSet: "$storeId"`). Masters are returned newest-first via `createdAt: -1`, and `total` comes from a `countDocuments` with the same filter, so pagination metadata stays consistent with the page contents.

The new `masterProductId` filter lands on the public storefront listing (`GET /stores/:storeId/products`). It is intersected with the store-scoped filter and the existing category/gender master-id filters through a shared helper, and an empty master-id intersection keeps the query fail-closed rather than dropping the filter.

<details>
<summary>Issues (5)</summary>

1. **Limit clamp unreachable over HTTP** — the DTO's `Min(1)/Max(100)` decorators return a validation 400 for out-of-range limits before the service clamp runs, so the clamp the spec and tests assert only exists for direct service calls. Drop the bounds or remove the dead clamp.
2. **Unindexed regex search path** — `q` runs an unanchored case-insensitive regex over name/description with no backing text index on masterproducts, a collection scan as the catalogue grows. Add an anchored/collation index or a `$text` index when volumes justify it.
3. **Usage counts include inactive listings** — `storeProductCount` and `storeIds` aggregate all storeproducts regardless of `isActive`, so deactivated listings still inflate picker counts. Decide whether the picker should count only live listings and add `$match: { isActive: true }` if so.
4. **Service signature parameter order** — the task specified `listMasterProducts(ctx, query)`; the implementation is `(query, ctx)`. Behaviorally equivalent, but align the order if the contract matters to later callers.
5. **Missing intersection and wiring tests** — combined category+gender+masterProductId filtering on the store listing is covered only by the shared helper's unit behavior, and the controller wiring (roles, route ordering) is untested. Add at least one combined-filter assertion.

</details>

<details>
<summary>Details</summary>

### Company scoping and the global sentinel

The scope branch is `!isSuperAdmin && ctx.companyId !== "global"`, and inside it a valid companyId is cast to an ObjectId while an unresolvable one becomes `{ $in: [] }`, so a non-hex companyId never reaches `new Types.ObjectId(...)`; the spec asserts that guard directly. A consequence worth stating plainly: a non-super_admin context that legitimately carries `companyId: "global"` sees every company's masters. That is the inherited suppliers policy the task told the implementation to mirror, not a new hole, but it is a cross-tenant read surface if such contexts ever exist in practice (likely).

### Filter semantics: q, category, gender

The `q` handler trims and escapes the full regex metacharacter set before applying a case-insensitive matcher to name and description, so client input cannot inject regex syntax. The category clause is structurally identical to the `$or` listProducts uses against MasterProduct, and gender maps `men`/`women` to `{ $in: [gender, "unisex"] }` while `unisex` stays exact, so filter parity with the storefront listing holds. The open gap is performance: unlike the storefront listing, which leans on the StoreProduct text index and relevance sort, this endpoint has no index behind the search — an unanchored regex over name and description is a collection scan (likely). At current master-template volumes that is fine; if the catalogue grows into the tens of thousands of masters, an anchored or collation-backed index (or a `$text` index on masterproducts) would be the fix.

### Single-aggregation store usage enrichment

The usage figures come from one aggregation over the current page's master ids, grouped by `$masterProductId`, which keeps the endpoint free of per-master reads; masters with no store products present count 0. The pipeline counts every storeproducts document regardless of `isActive` (confirmed): a master whose only listings are deactivated still presents a non-zero `storeProductCount`. Whether the picker should count only live listings is a product decision, but it should be a deliberate one rather than an accident of the pipeline.

### masterProductId filter on the public store listing

An invalid `masterProductId` throws `BadRequestException` before any query runs, and a valid one seeds `filter.masterProductId` as a `$in` clause. The category and gender branches, which previously each rebuilt that filter by hand, now share `intersectMasterIdFilter`, so the combined paths (masterProductId with category, with gender, or category with gender) intersect instead of overwriting each other, and a branch that matches no masters yields `$in: []` — combined filters fail closed to zero rows rather than silently dropping a constraint. Because the parameter lives on the public storefront listing, it is an unauthenticated input surface; the guard keeps it a 400 rather than a 500, and the store-scoped filter still bounds what can be returned, so no cross-store read is possible (confirmed). The pre-existing unguarded `new Types.ObjectId(storeId)` cast on the same public route is unchanged by this diff and remains a 500-on-bad-id path; it is out of scope here but is the same class of bug the suppliers fix addressed.

### Paging and signature conformance

The service computes `limit = min(max(1, query.limit ?? 20), 100)` and `skip = max(0, query.skip ?? 0)`, and the spec asserts exactly that clamp. The DTO, however, decorates `limit` with `@Min(1) @Max(100)`, so over HTTP a `limit=500` request is rejected with a validation 400 before the clamp ever executes; the clamp is therefore only observable through direct service calls, which is how the new test exercises it. Either drop the bound decorators and let the service clamp, or keep the 400 and delete the now-dead clamp branch — carrying both makes the tested behavior and the HTTP behavior disagree (confirmed). Separately, the task text specified the service signature as `listMasterProducts(ctx, query)` while the implementation is `(query, ctx)` (confirmed); behaviorally equivalent since the controller matches it, but align the order if that contract matters to later callers or tests.

### Test coverage

The new `catalogue.service.spec.ts` follows the organisation spec's shape (mock models, filter-shape assertions) and covers every behavior the task enumerated: company scoping by valid ObjectId, unscoped super_admin/global listing, the unresolvable-scope `$in: []` guard, category `$or` shape, gender unisex fan-out and exact unisex, `q` escaping, limit clamping and skip flooring, the single grouped aggregation pipeline, and both the valid and invalid `masterProductId` paths on the store listing. Not tested: the controller-level wiring (roles decorator, route ordering relative to `master-products/:id`), and the combined multi-filter intersections on the store listing — category plus gender plus masterProductId together — which are only guaranteed by the shared helper's unit behavior, not by an end-to-end assertion (likely). The commit message records `tsc --noEmit` clean and the catalogue suites passing, which I did not re-run per instructions.

</details>

<details>
<summary>Files changed</summary>

- `src/modules/catalogue/catalogue.controller.ts` — new `GET master-products` route with super_admin/country_manager/store_manager roles and Swagger query docs; `masterProductId`/`gender` query docs added to the store listing route.
- `src/modules/catalogue/catalogue.service.ts` — `listMasterProducts` with company scoping, escaped `q`, category `$or`, gender fan-out, paging, and single-aggregation usage enrichment; `intersectMasterIdFilter` helper; guarded `masterProductId` filter in `listProducts`.
- `src/modules/catalogue/dto/list-master-products-query.dto.ts` — new query DTO (q, category, gender enum, limit, skip).
- `src/modules/catalogue/dto/list-products-query.dto.ts` — optional `masterProductId` string param added.
- `src/modules/catalogue/catalogue.service.spec.ts` — new spec covering scoping, filters, clamping, aggregation, and the masterProductId guard.

Full diff: `git -C c:/Users/Ayo/Downloads/Labi_Web_V2/backend-v2 diff b11980d...HEAD` (working tree clean; no uncommitted changes).

</details>
