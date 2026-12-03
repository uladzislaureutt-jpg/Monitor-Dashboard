# Helper 1: publisher-scoped Perigon discovery

The daily default previously omitted `source` when no manual country selection
was supplied. In helper 1 run 18, 533 of 600 returned records were outside the
approved catalog, and both broad search directions hit the 300-record ceiling.

Discovery now freezes the enabled publisher domains for the selected countries
before requesting articles. The surname variants and presidential-role query
are combined with OR. Publisher filters are packed into requests below 7,800 URL
characters; the current 1,062-source catalog fits three disjoint domain lists.
Perigon publisher domains differ from article hosts, so its publisher-root
filters retain, for example, regional Yahoo editions. The separately indexed
24 Kanal subdomains keep their existing wildcard alias.

Explicit publisher filters were verified with a positive control. The account's
private-group filter returned no matches for that same window and is not used.
There are no source-group management requests in normal collection.

Every first-page group precedes continuation pages. An overfull first page can
split into two disjoint domain lists only when both child requests fit the
remaining run allocation. Otherwise bounded parent paging continues. Quota
exhaustion and provider pagination limits remain visible warnings. Monthly
entitlement, configured reserve, daily and per-run ceilings are unchanged. When
a reduced allowance cannot cover every root list, lists rotate between runs.

Usage and job diagnostics contain the partition, publisher count, match count
and `catalog_only` flag. A bounded `probe` can sample approved sources without
creating cards, translating articles or restarting collection runs.

Russian card validation compares numeric values, including inflected cardinal
words, duration compounds, scaled amounts and decimal/thousands typography.
Changed quantities and missing years still fail validation. Failed model-output
checks record specific reason codes without storing article text or credentials.

Regression tests use the actual catalog from 2 December and mocked HTTP. Deploying
these changes does not requeue previously failed articles.
