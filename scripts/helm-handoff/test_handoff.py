"""Exercise the CLI against real Helm archives and Helm's in-memory storage driver."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import yaml

HERE = Path(__file__).resolve().parent
CHART = HERE.parents[1] / 'packaging/helm/openwork-ee'


class Handoff(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = dict(os.environ, HELM_DRIVER='memory', KUBECONFIG=os.devnull,
                        HELM_MEMORY_DRIVER_DATA=str(self.root / 'release.json'))
        self.save('release.json', [])
        subprocess.run(['helm', 'package', CHART, '-d', self.root], check=True, capture_output=True)
        self.chart = next(self.root.glob('*.tgz'))

    def save(self, name, data):
        (self.root / name).write_text(json.dumps(data))

    def cli(self, status, *args):
        result = subprocess.run([sys.executable, '-B', HERE / 'handoff.py', *args],
                                cwd=self.root, env=self.env, capture_output=True, text=True, timeout=30)
        self.assertNotIn('private-sentinel', result.stdout + result.stderr)
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        return json.loads(result.stdout) if status != 2 else None

    def render(self, profile, *args):
        return subprocess.check_output(['helm', 'template', 'handoff', self.chart, '-n', 'demo',
                                        '-f', profile, *args], cwd=self.root, env=self.env, text=True)

    def test_adopt_includes_stored_hooks(self):
        profile = HERE / 'profiles/gitops.yaml'
        candidate = self.render(profile)
        self.assertEqual(candidate, self.render(profile, '--is-upgrade'))
        (self.root / 'candidate.yaml').write_text(candidate)
        hooks, resources = [], []
        for obj in yaml.safe_load_all(candidate):
            if 'helm.sh/hook' in obj['metadata'].get('annotations', {}):
                hooks.append({'manifest': yaml.safe_dump(obj)})
            else:
                resources.append(obj)
        self.assertGreaterEqual(len(hooks), 2)
        release = dict(name='handoff', namespace='demo', version=3, info={'status': 'deployed'},
                       manifest=yaml.safe_dump_all(resources), hooks=hooks)
        self.save('release.json', [release])
        args = ['adopt', '--context', 'memory', '--namespace', 'demo', '--release', 'handoff', 'candidate.yaml']
        self.assertTrue(self.cli(0, *args)['ok'])
        hooks.pop()
        self.save('release.json', [release])
        self.assertEqual(self.cli(1, *args)['changes'], [{'change': 'resource_added'}])

    def test_profiles_and_negative_controls(self):
        for name in ('on-prem', 'gitops'):
            with self.subTest(name=name):
                profile = HERE / 'profiles' / (name + '.yaml')
                baseline = self.render(profile)
                images = sorted({line.split('image: ')[1].strip('"') for line in baseline.splitlines()
                                 if line.strip().startswith('image: ')})
                rows = [{'image': image, 'digest': 'sha256:' + hashlib.sha256(image.encode()).hexdigest()}
                        for image in images]
                self.save('diff.json', {'changes': [{'kind': 'stack', 'name': 'demo', 'images': rows}]})
                self.save('lock.json', self.cli(0, 'lock', 'diff.json', '--stack', 'demo'))
                candidate = self.render(profile, '-f', 'lock.json', '--is-upgrade')
                (self.root / 'actual.yaml').write_text(candidate)
                (self.root / 'old.yaml').write_text(baseline)
                self.cli(1, 'compare', 'old.yaml', 'actual.yaml')
                member = {'role': 'member', 'permissions': []}
                personas = {key: {'currentMember': member, 'features': {'preview': key == 'pilot'}}
                            for key in ['pilot', 'ordinary']}
                self.save('expected.json', personas)
                self.save('actual.json', personas)
                item = dict(kind='automation', key='private-sentinel', owner='pilot', visibility='private')
                inventory = dict(source=[dict(item, paused=False)], target=[dict(item, paused=True)], exclusions=[])
                self.save('items.json', inventory)
                args = ['verify', '--chart', self.chart, '--release', 'handoff', '--namespace', 'demo',
                        '--upgrade', '--values', profile, '--locks', 'lock.json', '--observed', 'actual.yaml',
                        '--personas', 'expected.json', 'actual.json', '--inventory', 'items.json', '--sha256',
                        hashlib.sha256(self.chart.read_bytes()).hexdigest()]
                self.assertTrue(self.cli(0, *args)['ok'])
                self.assertEqual(self.cli(1, *args[:-1], '0' * 64)['changes'], ['chart-digest-mismatch'])
                personas['ordinary']['features']['preview'] = True
                inventory['target'] = []
                self.save('actual.json', personas)
                self.save('items.json', inventory)
                changes = self.cli(1, *args)['changes']
                self.assertIn({'change': 'features'}, changes)
                self.assertIn('missing-target-item', changes)
                (self.root / 'actual.yaml').write_text('bad: [private-sentinel')
                self.cli(2, *args)
