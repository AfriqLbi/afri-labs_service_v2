# Multi-category and gender support for MasterProduct

This change adds `categories: string[]` (Option B) and `gender: 'men'|'women'|'unisex'|null` (Option C) to `MasterProduct`. The `listProducts` query gains a gender fan-out that widens `men`/`women` searches to include unisex products. Backward compatibility is preserved at the schema level (old `category` scalar retained) and in the service layer (both `createMasterProduct` and `updateMasterProduct` auto-populate `categories` from `category` when only the legacy field is supplied). A second fix commit addressed all four issues surfaced in the first-pass review: `gender` index, `@IsEnum` on the query DTO, update-path backfill parity, and O(n²) intersection.

**Watch for:** No blocking concerns remain. The DTO mutation pattern and the unisex fan-out asymmetry are worth tracking but are not blocking issues.

**Verdict**: APPROVED

---

## High-level view

All four issues from the prior review are confirmed fixed in `3a55d8a`: `gender` now has `index: true` on the schema, `ListProductsQueryDto.gender` now carries `@IsEnum(["men", "women", "unisex"])`, `updateMasterProduct` has the same `category → categories` backfill as `createMasterProduct`, and the cross-filter intersection is now O(n) via a `Set<string>`.

The fan-out behavior for gender queries is intentionally asymmetric: querying `men` or `women` returns those products plus unisex ones, but querying `unisex` returns only unisex-tagged products. That is likely correct (a shopper browsing "men's" expects unisex items to appear; a shopper browsing "unisex" probably does not expect all gendered items), but it's worth confirming with product requirements.

The backward-compat shim mutates the DTO object in place via `(dto as unknown as Record<string, unknown>).categories = [dto.category]` rather than passing a spread to `create`/`findByIdAndUpdate`. This works, but it makes the DTO an unreliable snapshot of the caller's intent after the method returns. It's a low-priority cleanup, not a correctness problem.

---

<details>
<summary>Issues (1)</summary>

1. **DTO mutation side-effect** — Both `createMasterProduct` and `updateMasterProduct` mutate the incoming DTO via `(dto as unknown as Record<string, unknown>).categories = [dto.category]` instead of building a new object for the database call. If a caller reuses or inspects the DTO after the service call, it will see `categories` populated even though it wasn't in the original request. Consider passing `{ ...dto, categories: [dto.category] }` to `create`/`findByIdAndUpdate` instead. Not blocking, but worth fixing before this pattern spreads.

</details>

---

<details>
<summary>Details</summary>

### Unisex fan-out asymmetry (possible, worth confirming)

`query.gender === "men" || query.gender === "women"` fans the query out to `{ $in: [query.gender, "unisex"] }`. When `gender === "unisex"`, the query falls through to an exact match, so browsing unisex does not surface gendered products. This is likely intentional but should be confirmed against product requirements — the behavior is not documented in the commit message or DTO description.

### DTO mutation (confirmed, non-blocking)

```typescript
if (dto.category && !dto.categories?.length) {
  (dto as unknown as Record<string, unknown>).categories = [dto.category];
}
```

This modifies the input DTO object directly. It works for the current call because `create` and `$set` spread the DTO immediately after, but the mutation is invisible to callers. A cleaner form would pass a derived object to Mongoose instead of mutating the argument.

### Legacy `category` field has no index (possible)

The `category` scalar field on `MasterProduct` has no `index: true` declaration. The `$or` query branches on both `categories` (indexed) and `category` (not indexed). For documents that predate the migration and still carry only `category`, the second branch of the `$or` will scan. This is a pre-existing condition, not introduced by this PR, but it will persist as long as old documents exist. A one-time migration populating `categories` from `category` for existing documents would retire the unindexed branch.

### Test coverage

Both commits report `npx tsc --noEmit` as the only verification. The fan-out logic, the cross-filter intersection, the backward-compat backfill on both create and update, and the unisex asymmetry remain untested. The O(n) intersection fix and the enum validation are correct by inspection, but behavioral tests for the filter combinations would catch regressions if the query logic changes again.

</details>

---

<details>
<summary>File map</summary>

- `src/modules/catalogue/schemas/master-product.schema.ts` — added `categories: string[]` (indexed) and `gender: string|null` (indexed, enum-constrained); quote style normalized
- `src/modules/catalogue/dto/create-master-product.dto.ts` — added `categories?` and `gender?` with class-validator decorators
- `src/modules/catalogue/dto/update-master-product.dto.ts` — added `categories?` and `gender?` with class-validator decorators
- `src/modules/catalogue/dto/list-products-query.dto.ts` — added `gender?` with `@IsEnum`; formatting reformatted to multi-line `@ApiPropertyOptional`
- `src/modules/catalogue/catalogue.service.ts` — `$or` category filter; gender fan-out with unisex expansion; backward-compat backfill on create and update; O(n) Set-based cross-filter intersection

Full diff base: `bc267f6`

</details>
