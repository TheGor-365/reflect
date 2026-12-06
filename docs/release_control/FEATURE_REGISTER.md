# Feature register — canonical capability map

2026-12-06. One row per capability. Evidence in RELEASE_MATRIX; work order only in CURRENT. Scoped acceptance does not imply production.

| ID | Capability | Accepted / existing | Residual gate |
|---|---|---|---|
| F01 | Auth/account/recovery | Existing Auth/profile; owner admission and native recovery scoped accepted | C1-ACCOUNT |
| F02 | Diary/moods/timeline | S1 synthetic CRUD/persistence and owner isolation; preserve search/filter/export | C1-RC runtime regression only |
| F03 | Dashboard/Mindspace | Existing links, title/zone writer admission, S5 scoped visual evidence | C1-ACCOUNT residual writer coverage; C1-RC |
| F04 | Sessions/library/composer/modes | Existing composer/library, saved session/mode and writer admission; S5 | C1-S4 actual provider outcomes; C1-ACCOUNT |
| F05 | Recommendations/goals | S2 linked goal/clarification/accept/progress/follow-up synthetic cycle; review and return admission | C1-RC deployed verification; C2 incremental intellectual outcomes only |
| F06 | SessionSchema/JourneyMap/Archive | Existing archive/restore and source links; S5 saved-session/chronology evidence | C1-RC affected regression; C2 incremental gaps only |
| F07 | Consent/context/AI budget | S3 consent and browser recovery accepted; signed/unsigned recovery fence accepted; late context reauth accepted b44d17f6; integrated listener lifecycle accepted 8e0c8a5a; in-flight context revocation accepted 2d837fb7; transactional reply-commit fence accepted 59e5ed84; post-commit delivery/memory-route known charge accepted ed215dfa; ordinary-route charge parity accepted f32c6b3e; malformed-source guard consent/Rules accepted fd3fa9b1; existing live consent API PASS 4/4 (signed list/replay/unknown-ID revoke, 2026-12-06) | C1-S3 remaining integrated boundary; C1-S4 |
| F08 | Owner export/recovery/delete | Local admission, correlated synthetic cleanup, native negative/retry, candidate offline SDK fence accepted; full JSON export derived-memory fence accepted 54e5d927; explicit primary-copy v3 service/inspection accepted e10b6429 (not UI-wired) | C1-ACCOUNT actual lifecycle and P0 |
| F09 | Railway Grok API | R1/R2 shared-ledger synthetic SDK/HTTP accepted; staging live SHA 1c4c121e verified 2026-12-06, not current source; live signed diagnostics PASS 3/3, ready (2026-12-06), no model call | C1-S4 and C1-RC |
| F10 | Durable memory | S3 bounded direct erasure, topic/source discovery, v1 cache invalidation, writer Rules, demo queue accepted; bounded descendant attention diagnostic accepted e071fad5; trusted demo retry accepted 45d28129 (18/18 active CI, AD5 24/24); HTTP/scheduler demo scope accepted 3e908742 (18/18 active CI, AD5 24/24); demo sourceCleanup Rules fence accepted d5bb9752 (18/18 active CI, AD5 24/24); demo client server-only read/write admission and offline SDK accepted a52bd548 (18/18 active CI, AD5 24/24); demo flagged queue sourceCleanup fence accepted e1c0b396 (18/18 active CI, AD5 24/24); composed AD3/R139 account/session/memory Rules accepted 4fd879fe (18/18 active CI, AD5 24/24); owner JSON export egress accepted 54e5d927 (18/18 active CI, AD5 24/24); isolated hosted derived-memory deletion transaction accepted c9120d5d (18/18 active CI, AD5 24/24); combined deletion/AD3 Rules accepted 2fb5ec62 (18/18 active CI, AD5 24/24); revoked-session descendant read fence accepted c66edd2d (18/18 active CI, AD5 24/24) | C1-S3 residual release scope; C3 persistent retrieval and new derived layers |
| F11 | L0–L4/preset engine | SC-291–310 existing specification/presets | C4 actual unified engine, no preset re-research |
| F12 | Specialist workspace | Product scope | C5 |
| F13 | Turbo Chat | Product scope | C6 |
| F14 | Entitlements/billing | Existing staging entitlement/AI budget; real lawful payment unverified | C1 payment feasibility; C7 commercial billing |
| F15 | UI design system | Midnight Aurora, S5 scoped Chromium matrices/focus/screenshots accepted | C1-RC affected regression only |
| F16 | Commercial launch/mobile | Public paid release not established | C8/C9 |

Full historical evidence and superseded plans are preserved verbatim at immutable parent 18e88d9ecf007078625e7c51348642181381e8c7: [CURRENT](https://github.com/TheGor-365/reflect/blob/18e88d9ecf007078625e7c51348642181381e8c7/docs/release_control/CURRENT.md), [FEATURE_REGISTER](https://github.com/TheGor-365/reflect/blob/18e88d9ecf007078625e7c51348642181381e8c7/docs/release_control/FEATURE_REGISTER.md), [RELEASE_MATRIX](https://github.com/TheGor-365/reflect/blob/18e88d9ecf007078625e7c51348642181381e8c7/docs/release_control/RELEASE_MATRIX.md). These snapshots are evidence only, NOT task queues. Earlier exact SHA and job references remain accessible there.
