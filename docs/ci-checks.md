# CI checks and installer builds

These GitHub Actions entries validate code changes; they do not start news
collection, translation jobs or production cron schedules. Each run is named
after its check, rather than inheriting the title of a long-lived pull request.

GitHub's pull-request path filters inspect the cumulative PR diff. A PR that
contains frontend, Rust and server changes can therefore match every workflow
even when its newest commit changes only one server module.

`scripts/ci-scope.json` defines the actual inputs for each workflow. The scope
job hashes their paths, Git modes and blob IDs from the checked-out merge tree.
It records that fingerprint and the frozen PR/base identity in a small artifact.
An unchanged fingerprint can reuse a successful check of the same PR/base from
the previous 24 hours. Cancelled/failed runs are never reused. Missing history,
expired metadata, changed dependencies, policy changes or a changed base cause
the full checks to run. Manual and main-branch integration runs always run.
Skipped workflows preserve the original full verification's timestamp and run
link; they cannot renew its 24-hour lifetime. The scope summary links directly
to that full run, including its installer artifacts when applicable.

The scope artifact is uploaded before functional jobs, but only a workflow
that eventually completed successfully is eligible for reuse. GitHub's mutable
`pull_requests` response is not used as evidence of an old run's base. Artifact
redirects do not receive the repository authorization token. Metadata archives
have strict size limits and are read as JSON, never extracted or executed.

The existing functional job names and suites remain available. `Skipped` on
an unchanged functional job means its fresh successful result was verified by
the scope job. Short scope entries may still appear in Actions; these are not
additional monitoring runs. Superseded checks are cancelled only within the
same PR/workflow. Manual builds and integration runs are kept separate.

Helper 1/2 server and monitor-sync contracts run once in `l-news-pilot.yml`,
outside the frontend package tree. The duplicate assistant workflow was removed.
Rust dependency/object caching is enabled for Windows and importer builds.
Existing installer artifacts, monitoring schedules and news API limits retain
their existing policies. Only the small CI proof artifacts expire after 7 days.

## Verification

On 3 December 2026, the full six-workflow baseline passed. A subsequent change
confined to collector documentation reran the collector checks while reusing
the five unrelated suites. The Windows scope completed in 11 seconds and
skipped installer compilation; the original full Windows run took about
6.5 minutes. Routing regressions also cover failed/cancelled histories, changed
bases, renamed/deleted inputs, authorization-safe artifact redirects and
preservation of the original full verification's timestamp and artifact link.
