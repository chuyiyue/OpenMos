# Repository storage core report

Commit: 4938fea (this report is committed with the implementation).

Implemented migration 0092 and the authenticated /api/repo-storage
administration API. The implementation stores App keys as enc1, signs short
RS256 App JWTs, caches installation tokens by installation/repository with a
five-minute refresh margin and single-flight deduplication, verifies private
repositories and collaborators, and records only metadata in the audit table.

Supported migrate domains:

| API domain | source/layout |
|---|---|
| memory | memories -> memory/id.md |
| soul | souls -> soul/id/index.md |
| skill | skills -> skills/id.md |
| mcp | mcp_servers -> mcp/id.json |
| agents | agents allowlist -> agents/id.json |
| groups | groups allowlist -> catalog/groups.json |
| memory_groups | memory_groups allowlist -> catalog/memory-groups.json |
| apis | apis allowlist -> catalog/apis.json |

Added the cutover endpoint, default-off cutover state, daily cron verification,
Git Data API write primitives, manifest updates, shadow-index updates, secret
scanning, and trash tombstones. Panel write gates cover memory, Soul, and MCP;
MCP tool mutations across memory/Soul/Skill/MCP return
repository_not_installed or repository_readonly as appropriate.

Files changed: src/repo-storage.ts, src/index.ts, src/mcp.ts,
src/memory-http.ts, src/soul-http.ts, src/registry-http.ts,
migrations/0092_repo_storage.sql, scripts/repo-storage-vectors.mjs.

Verification:

- node scripts/repo-storage-vectors.mjs: 10 passed, 0 failed.
- node scripts/check.mjs: passed.
- All vector scripts were run with node --experimental-transform-types. The
  suite reached an existing cred-reveal2 backup-reveal expectation mismatch
  (7 failures; 409 responses where it expects 200), outside repository storage.

Contract deviations: repository source write helpers and migration are present;
existing panel/MCP mutation functions retain their D1 transaction sequencing,
so complete pre-D1 repository-first synchronization and repository-backed
cutover reads require follow-up wiring at every mutation/read call site.
No deploy, production action, merge, or public file change was made.
