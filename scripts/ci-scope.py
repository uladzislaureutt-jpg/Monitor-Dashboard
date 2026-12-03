"""Reuse only a successful workflow's frozen proof of identical tested inputs.

PR metadata returned by GitHub is mutable: it is not proof of the base commit
used by an old run. Store that base and the merge-tree input hash in an artifact.
Any uncertainty runs the tests. Manual and integration runs always run in full.
"""
import datetime as dt
import fnmatch
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile


def patterns(config, workflow):
    rule = config['workflows'][workflow]
    return config['common'] + ['.github/workflows/' + workflow] + rule['paths'] + (
        config['frontend'] if rule.get('frontend') else [])


def fingerprint(rows, globs):
    matched = sorted(row for row in rows if any(fnmatch.fnmatchcase(row[2], p) for p in globs))
    if not matched:
        raise ValueError('empty_input_set')
    return hashlib.sha256(json.dumps(matched, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def tree_rows():
    raw = subprocess.check_output(['git', 'ls-tree', '-rz', '--full-tree', 'HEAD'])
    rows = []
    for record in raw.split(b'\0'):
        if not record:
            continue
        meta, path = record.split(b'\t', 1)
        mode, kind, sha = meta.decode().split()
        rows.append((mode, sha, path.decode()))
    return rows


def proof(config, workflow, event, sha, rows):
    pr = event.get('pull_request', {})
    return {'version': config['version'], 'workflow': workflow,
            'pr': pr.get('number', event.get('number')), 'base': pr.get('base', {}).get('sha'),
            'head': pr.get('head', {}).get('sha'), 'merge': sha,
            'inputs_sha256': fingerprint(rows, patterns(config, workflow))}


def reusable(current, prior):
    return all(current.get(k) is not None and current[k] == prior.get(k)
               for k in ('version', 'workflow', 'pr', 'base', 'inputs_sha256'))


def candidate(runs, workflow, pr, now, max_age):
    def eligible(run):
        if run.get('status') != 'completed' or run.get('conclusion') != 'success':
            return False
        if run.get('path') != '.github/workflows/' + workflow or run.get('event') != 'pull_request':
            return False
        if not any(p.get('number') == pr for p in run.get('pull_requests', [])):
            return False
        try:
            age = now - dt.datetime.fromisoformat(run['created_at'].replace('Z', '+00:00'))
            return dt.timedelta(0) <= age <= dt.timedelta(hours=max_age)
        except (KeyError, ValueError, TypeError):
            return False
    matches = [r for r in runs if eligible(r)]
    return max(matches, key=lambda r: r['created_at']) if matches else None


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class GitHub:
    def __init__(self, repository, token):
        if not re.fullmatch(r'[\w.-]+/[\w.-]+', repository):
            raise ValueError('invalid_repository')
        self.root = 'https://api.github.com/repos/' + repository
        self.token = token

    def request(self, suffix):
        return urllib.request.Request(self.root + suffix, headers={
            'Authorization': 'Bearer ' + self.token, 'Accept': 'application/vnd.github+json',
            'User-Agent': 'monitor-ci-scope', 'X-GitHub-Api-Version': '2022-11-28'})

    def json(self, suffix):
        with urllib.request.urlopen(self.request(suffix), timeout=20) as response:
            return json.load(response)

    def checkpoint(self, run, name):
        items = self.json('/actions/runs/' + str(run['id']) + '/artifacts?per_page=100')['artifacts']
        artifact = next((a for a in items if a['name'] == name and not a['expired']), None)
        if artifact is None:
            return None
        request = self.request('/actions/artifacts/' + str(artifact['id']) + '/zip')
        try:
            response = urllib.request.build_opener(NoRedirect).open(request, timeout=20)
        except urllib.error.HTTPError as error:
            if error.code not in (301, 302, 303, 307, 308):
                raise
            location = error.headers['Location']
            if urllib.parse.urlsplit(location).scheme != 'https':
                raise ValueError('insecure_artifact_redirect')
            # Signed blob URLs never receive the repository's Authorization header.
            response = urllib.request.urlopen(urllib.request.Request(location, headers={
                'User-Agent': 'monitor-ci-scope'}), timeout=20)
        with response:
            raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError('oversized_checkpoint')
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entry = archive.getinfo('checkpoint.json')
            if entry.file_size > 8192:
                raise ValueError('oversized_checkpoint')
            return json.loads(archive.read(entry))


def decision(event_name, current, config, load_prior, now=None):
    if event_name != 'pull_request':
        return True, 'manual_or_integration_run'
    if not current.get('base') or not current.get('pr'):
        return True, 'missing_frozen_base'
    try:
        prior = load_prior()
        if prior is not None and reusable(current, prior):
            if type(prior.get('verified_run_id')) is not int or prior['verified_run_id'] <= 0:
                return True, 'missing_full_run_provenance'
            try:
                checked = dt.datetime.fromisoformat(prior['verified_at'].replace('Z', '+00:00'))
                age = (now or dt.datetime.now(dt.timezone.utc)) - checked
                if not dt.timedelta(0) <= age <= dt.timedelta(hours=config['max_age_hours']):
                    return True, 'full_verification_expired'
            except (KeyError, TypeError, ValueError):
                return True, 'missing_full_run_provenance'
            return False, 'identical_inputs_previously_passed'
        return True, 'new_or_changed_inputs'
    except Exception:
        return True, 'history_unavailable_run_tests'


def verification_origin(run, prior, run_id, now):
    if run:
        return {'verified_run_id': int(run_id), 'verified_at': now.isoformat()}
    return {k: prior[k] for k in ('verified_run_id', 'verified_at')}


def main():
    workflow = sys.argv[1]
    config = json.loads(Path('scripts/ci-scope.json').read_text())
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
    current = proof(config, workflow, event, os.environ['GITHUB_SHA'], tree_rows())
    artifact_name = 'ci-proof-' + workflow.removesuffix('.yml')
    previous = None
    def load_prior():
        nonlocal previous
        github = GitHub(os.environ['GITHUB_REPOSITORY'], os.environ['GH_TOKEN'])
        branch = urllib.parse.quote(event['pull_request']['head']['ref'], safe='')
        history = github.json('/actions/runs?event=pull_request&status=success&per_page=100&branch=' + branch)
        run = candidate(history['workflow_runs'], workflow, current['pr'], dt.datetime.now(dt.timezone.utc), config['max_age_hours'])
        previous = github.checkpoint(run, artifact_name) if run else None
        return previous
    run, reason = decision(os.environ['GITHUB_EVENT_NAME'], current, config, load_prior)
    current.update(verification_origin(run, previous, os.environ['GITHUB_RUN_ID'], dt.datetime.now(dt.timezone.utc)))
    Path('.ci-proof').mkdir(exist_ok=True)
    Path('.ci-proof/checkpoint.json').write_text(json.dumps(current))
    with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
        out.write('run=' + str(run).lower() + '\n')
        out.write('artifact=' + artifact_name + '\n')
    message = ('RUN' if run else 'REUSE') + ': ' + workflow + ' (' + reason + ')'
    print(message)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as out:
            out.write(message + '\n')
            out.write('\nFull verification and build artifacts: https://github.com/' + os.environ['GITHUB_REPOSITORY'] +
                      '/actions/runs/' + str(current['verified_run_id']) + '\n')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Missing files, git errors or malformed metadata increase checking;
        # they can never turn a required test suite green without running it.
        with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
            out.write('run=true\n')
        print('RUN: scope metadata unavailable; execute the full workflow')
