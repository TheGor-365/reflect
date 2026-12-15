# AD6.5c.3 — frontend-only UI release candidate

**Date:** 2026-12-15  
**Release PR:** https://github.com/TheGor-365/reflect/pull/143  
**Canonical development PR:** https://github.com/TheGor-365/reflect/pull/140  
**Baseline:** `b0a4b6218a5989ff50d0ea4a0b5479823f6c23bf` (published frontend release on 2026-12-14)  
**Retained Railway staging backend:** `426919d16940cdb50f88527c9357715c4af69ced`

## Scope and stage mapping

Owner clarification on 2026-12-15: the label **AD6.5c.3** refers in this handoff to these four UI-only refinements. The canonical queue remains the existing `A6/C1.4` item in `docs/release_control/CURRENT.md`; this is not a second roadmap or a new Auth/deletion task. AD6.5c.2 remains closed. No account deletion endpoint, worker, provider-identity experiment, or Auth/Rules change is authorized by this UI scope.

1. Remove the redundant successful-save sentence from the session-mode control. Keep pending and error states.
2. Add day / Monday-start week / month (default) / recorded-answer grouping to SessionLibrary. Controls remain icon-only with accessible names and titles. Preserve search, answer filter, archive, source identity, chronology and card actions; keep undated records explicit.
3. Reuse `ReflectDatePicker` for Diary from/to filters, retaining inclusive min/max bounds and existing clear/reset and other filters.
4. Remove two explanatory paragraphs from MoodInsights without changing the seven-day calculation, empty-data behavior or conditional undated-count notice.

## Release isolation

The release branch is based on the already published frontend baseline, not on `main` and not on the integrated PR #140 HEAD. It contains only frontend/UI, focused tests, CSS and the existing synthetic Chromium visual runner. The exact PR diff is limited to those files.

No server, Firestore Rules, Firebase configuration, Railway configuration, lockfile, database, migration, provider, secret, or user data is changed. Do not deploy the PR #140 integration branch as a whole. Keep Railway staging on the exact backend SHA above.

## Qualification

The integrated candidate on PR #140 has passed its affected Chromium matrix after correcting the test to use the explicit `Все сеансы` library action rather than the Sessions tab (which intentionally restores the current conversation). Its exact-head CI was 18/18 active workflows SUCCESS, AD5 25/25, Vite foundation 157 files / 1435 tests PASS; the browser markers for Diary date range, MoodInsights and SessionLibrary grouping/motion passed.

This isolated release PR must qualify independently on its own exact HEAD. Required checks:
- Vite unit suite, TypeScript and production build.
- Targeted Chromium matrix at 1440/390, dark/light, including date bounds, mood copy, all grouping lenses, keyboard/focus, ordinary/reduced motion and overflow.
- The staging candidate guard, which must report a synthetic manifest with `deployable:false`; it must not publish anything.
- No provider request is used for these checks.

CI state is authoritative from the checks attached to the current PR #143 HEAD. Do not infer success from the integrated PR #140 run.

## Known separate issue — still open

The second AI hypothesis was observed ending mid-sentence. Static inspection found a 240-character generation limit and no truncation in `parseInteraction` or `InteractionResult`; the generation/strict-schema boundary remains the leading explanation, not a proven root cause without the saved provider payload and usage metadata. This is outside AD6.5c.3. Do not resend the accepted turn or start another paid generation for diagnosis. Do not mark the issue fixed.

## Publication boundary

No merge or deployment is implied by this document or green CI. Owner visual acceptance remains separate. After exact PR #143 checks and owner review, the owner must prepare and verify a fresh artifact for the exact approved HEAD using the existing guarded Hosting-only procedure. Verify the previous live Hosting baseline before publication, publish only Firebase Hosting, then read back and hash every public file. Do not change Railway, Firestore Rules, provider flags or server runtime as part of this UI release. Keep the previous Hosting artifact and Railway backend available for rollback. The assistant has not executed a Hosting deployment.
