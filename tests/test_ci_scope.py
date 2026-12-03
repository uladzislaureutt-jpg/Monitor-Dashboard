import copy
import datetime as dt
import importlib.util
import json
from pathlib import Path
import sys
import unittest
from unittest import mock
import io
import os
import subprocess
import tempfile
import urllib.error
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('ci_scope', ROOT / 'scripts/ci-scope.py')
scope = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scope)
CONFIG = json.loads((ROOT / 'scripts/ci-scope.json').read_text())
EVENT = {'number': 128, 'pull_request': {'number': 128, 'base': {'sha': 'base'}, 'head': {'sha': 'head'}}}


class Scope(unittest.TestCase):
    def current(self, workflow='world-trends-checks.yml'):
        return scope.proof(CONFIG, workflow, EVENT, 'merge', [('100644','a','src/App.tsx'),('100644','b','backend/supabase/functions/l-news-collector/worker.ts')])

    def test_backend_change_does_not_repeat_desktop_tests(self):
        before = self.current()
        after = scope.proof(CONFIG,'world-trends-checks.yml',EVENT,'new-merge',[
            ('100644','a','src/App.tsx'),('100644','new','backend/supabase/functions/l-news-collector/worker.ts')])
        self.assertTrue(scope.reusable(after,before))
        before = self.current('l-news-pilot.yml')
        after = scope.proof(CONFIG,'l-news-pilot.yml',EVENT,'new-merge',[
            ('100644','a','src/App.tsx'),('100644','new','backend/supabase/functions/l-news-collector/worker.ts')])
        self.assertFalse(scope.reusable(after,before))

    def test_input_order_is_stable_and_docs_do_not_invalidate_code(self):
        globs = ['src/**']
        rows = [('100644','a','src/App.tsx'),('100644','b','src/views/EventTraceView.tsx')]
        self.assertEqual(scope.fingerprint(rows,globs),scope.fingerprint(list(reversed(rows))+[('100644','c','docs/ci.md')],globs))

    def test_deletion_rename_mode_and_content_changes_invalidate(self):
        before = [('100644','a','src/App.tsx'),('100644','b','src/api.ts')]
        old = scope.fingerprint(before,['src/**'])
        for rows in [before[:1],[before[0],('100644','b','src/api-new.ts')],
                     [before[0],('100755','b','src/api.ts')],[before[0],('100644','new','src/api.ts')]]:
            self.assertNotEqual(old,scope.fingerprint(rows,['src/**']))

    def test_frozen_base_and_policy_version_are_required(self):
        current = self.current()
        for key in ('base','version','pr','workflow','inputs_sha256'):
            prior = dict(current);prior[key] = 'different'
            self.assertFalse(scope.reusable(current,prior))

    def test_a_live_pr_head_in_the_api_cannot_supply_a_frozen_proof(self):
        current=self.current()
        self.assertFalse(scope.reusable(current,{'pull_requests':[EVENT['pull_request']]}))

    def test_manual_and_integration_runs_always_execute(self):
        for event in ('workflow_dispatch','push'):
            self.assertTrue(scope.decision(event,self.current(),CONFIG,lambda:self.fail('No history needed'))[0])

    def test_successful_unchanged_inputs_may_reuse(self):
        current=self.current()
        prior={**current,'verified_run_id':17,'verified_at':dt.datetime.now(dt.timezone.utc).isoformat()}
        self.assertEqual(scope.decision('pull_request',current,CONFIG,lambda:prior),(False,'identical_inputs_previously_passed'))

    def test_skipped_workflows_do_not_refresh_the_full_test_timestamp_or_build_link(self):
        now=dt.datetime(2026,12,3,8,tzinfo=dt.timezone.utc)
        original={**self.current(),'verified_run_id':17,'verified_at':'2026-12-02T07:59:00Z'}
        copied=scope.verification_origin(False,original,99,now)
        self.assertEqual(copied['verified_run_id'],17)
        self.assertEqual(copied['verified_at'],original['verified_at'])
        self.assertEqual(scope.decision('pull_request',self.current(),CONFIG,lambda:original,now),(True,'full_verification_expired'))

    def test_old_proofs_without_actual_full_run_provenance_force_new_checks(self):
        self.assertTrue(scope.decision('pull_request',self.current(),CONFIG,lambda:self.current())[0])
        stamp=scope.verification_origin(True,None,101,dt.datetime(2026,12,3,8,tzinfo=dt.timezone.utc))
        self.assertEqual(stamp,{'verified_run_id':101,'verified_at':'2026-12-03T08:00:00+00:00'})

    def test_unavailable_or_missing_history_executes_checks(self):
        def broken():raise RuntimeError('network')
        self.assertTrue(scope.decision('pull_request',self.current(),CONFIG,broken)[0])
        self.assertTrue(scope.decision('pull_request',self.current(),CONFIG,lambda:None)[0])

    def test_only_recent_success_for_the_same_workflow_and_pr_is_eligible(self):
        now=dt.datetime(2026,12,3,8,tzinfo=dt.timezone.utc)
        valid={'id':1,'path':'.github/workflows/world-trends-checks.yml','status':'completed','conclusion':'success',
               'event':'pull_request','pull_requests':[{'number':128}],'created_at':'2026-12-03T07:00:00Z'}
        self.assertEqual(scope.candidate([valid],'world-trends-checks.yml',128,now,24),valid)
        for patch in [{'conclusion':'failure'},{'conclusion':'cancelled'},{'status':'in_progress'},
                      {'pull_requests':[{'number':127}]},{'path':'.github/workflows/other.yml'},
                      {'event':'push'},{'created_at':'2026-12-01T07:00:00Z'}]:
            self.assertIsNone(scope.candidate([{**valid,**patch}],'world-trends-checks.yml',128,now,24))

    def test_workflow_and_dependency_changes_are_inputs(self):
        for workflow in CONFIG['workflows']:
            globs=scope.patterns(CONFIG,workflow)
            for path in ['scripts/ci-scope.py','scripts/ci-scope.json','.github/workflows/'+workflow]:
                self.assertTrue(any(__import__('fnmatch').fnmatchcase(path,p) for p in globs))
            if CONFIG['workflows'][workflow].get('frontend'):
                for path in ['package.json','package-lock.json','tsconfig.json']:
                    self.assertTrue(any(__import__('fnmatch').fnmatchcase(path,p) for p in globs))

    def test_repository_and_authorization_are_not_interpolated_into_redirect_urls(self):
        github=scope.GitHub('owner/repo','secret-token')
        req=github.request('/actions/runs')
        self.assertEqual(req.get_header('Authorization'),'Bearer secret-token')
        self.assertNotIn('secret-token',req.full_url)
        with self.assertRaises(ValueError):scope.GitHub('owner/repo?escape','secret')

    def test_signed_artifact_redirect_does_not_receive_repository_credentials(self):
        github=scope.GitHub('owner/repo','secret-token')
        github.json=lambda _: {'artifacts':[{'id':17,'name':'proof','expired':False}]}
        raw=io.BytesIO()
        with zipfile.ZipFile(raw,'w') as z:z.writestr('checkpoint.json',json.dumps(self.current()))
        redirect=urllib.error.HTTPError('https://api.github.com/x',302,'redirect',{'Location':'https://blob.example/checkpoint'},None)
        opener=mock.Mock();opener.open.side_effect=redirect
        def unsigned(req,**kwargs):
            self.assertIsNone(req.get_header('Authorization'))
            return io.BytesIO(raw.getvalue())
        with mock.patch.object(scope.urllib.request,'build_opener',return_value=opener),mock.patch.object(scope.urllib.request,'urlopen',side_effect=unsigned):
            self.assertEqual(github.checkpoint({'id':1},'proof'),self.current())

    def test_real_git_tree_hashes_tracked_files_including_spaces(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(['git','init','-q',tmp],check=True)
            p=Path(tmp)/'src/My View.tsx';p.parent.mkdir();p.write_text('first')
            subprocess.run(['git','-C',tmp,'add','.'],check=True)
            subprocess.run(['git','-C',tmp,'-c','user.name=CI','-c','user.email=ci@example.invalid','commit','-qm','fixture'],check=True)
            original=os.getcwd()
            try:
                os.chdir(tmp)
                rows=scope.tree_rows()
                self.assertEqual(rows[0][2],'src/My View.tsx')
                self.assertEqual(len(rows[0][1]),40)
                self.assertTrue(scope.fingerprint(rows,['src/**']))
            finally:os.chdir(original)


if __name__=='__main__':unittest.main()
