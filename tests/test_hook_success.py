import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('redline_hooks_test', ROOT / '__init__.py')
assert spec is not None and spec.loader is not None
hooks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hooks)


class HookSuccessTest(unittest.TestCase):
    def setUp(self):
        self.skip_path = patch.object(hooks, '_skip_path', return_value=False)
        self.skip_path.start()
        self.addCleanup(self.skip_path.stop)
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name).resolve() / 'report.md'
        self.path.write_text('x' * 300)
        self.policy = hooks._policy_module()
        self.policy.clear_agent_paths()
        hooks._written.clear()

    def tearDown(self):
        self.policy.clear_agent_paths()
        hooks._written.clear()
        self.temp.cleanup()

    def test_denials(self):
        results = [None, '', 'not json', '{}', '{"error":"denied"}',
                   '{"success":false}', '{"success":true,"no_change":true}',
                   '{"success":true,"error":"failed"}']
        for result in results:
            with self.subTest(result=result):
                hooks._post_tool_call('patch', {'path': str(self.path)}, result, session_id='a', status='ok')
                self.assertFalse(self.policy.is_granted(self.path))
                self.assertFalse(hooks._written)
        for status in (None, 'error', 'blocked', 'unknown'):
            hooks._post_tool_call('write_file', {'path': str(self.path)}, json.dumps({'bytes_written': 300}), session_id='a', status=status)
            self.assertFalse(self.policy.is_granted(self.path))

    def test_success_and_session_release(self):
        for tool, result in [('write_file', {'bytes_written': 300, 'resolved_path': str(self.path)}), ('patch', {'success': True, 'files_modified': [str(self.path)], 'resolved_path': str(self.path)})]:
            with self.subTest(tool=tool):
                hooks._post_tool_call(tool, {'path': str(self.path)}, json.dumps(result), session_id='a', status='ok')
                self.assertTrue(self.policy.is_granted(self.path))
                directive_path = json.dumps(str(self.path), ensure_ascii=False)
                self.assertIn(directive_path, hooks._transform_llm_output('done', session_id='a', platform='desktop'))
                hooks._on_session_end('a')
                self.assertFalse(self.policy.is_granted(self.path))

    def test_v4a_does_not_grant_unverified_headers(self):
        other = self.path.parent / 'other.md'
        other.write_text('y' * 300)
        hooks._post_tool_call('patch', {'path': str(other), 'patch': '*** Begin Patch\n*** End Patch'}, json.dumps({'success': True, 'files_modified': [str(other), str(self.path)]}), session_id='a', status='ok')
        self.assertFalse(self.policy.is_granted(other))
        self.assertFalse(self.policy.is_granted(self.path))


if __name__ == '__main__':
    unittest.main()
