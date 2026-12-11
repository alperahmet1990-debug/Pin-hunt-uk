# Scan benchmark helpers

The failure classifier used by the scan benchmark (#1109). Photo intake (#1111) is in its own PR.

## Failure classes (for the bench runner)

`lib/failure-taxonomy.mjs` `classifyCase()` takes one case's truth, its
catalogue facts and the scan's diagnostics. It returns `correctTop1`,
`correctTop3` and, on a top-1 miss, one of five failure classes. If more
than one applies, the first in this list wins:

1. `missing_catalogue_record`
2. `incorrect_catalogue_metadata`
3. `candidate_retrieval`
4. `missing_catalogue_image`
5. `ai_ranking_or_verification`, with a detail: `verify_demoted`,
   `verify_missed`, `rank_missed` or `rank_only`

The source file's header has the exact rules.
