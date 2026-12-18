"""Exercise the real rule parser without opening a proxy or a capture session."""
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

source = Path(__file__).resolve().parents[1] / "session.py"
spec = importlib.util.spec_from_file_location("capture_rule_session", source)
module = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, {"mitmproxy": Mock(), "capture_modes": Mock(), "replay": Mock()}):
    spec.loader.exec_module(module)


class RuleCapacity(unittest.IsolatedAsyncioTestCase):
    async def test_large_local_response_and_breakpoint_patch(self):
        session = module.Session(None, None, None, None)
        session.configure({'rules': [dict(action='local', match='/sample', value='x' * 32769)]})
        flow = Mock(metadata={})
        flow.request.headers = {}
        event = Mock()
        session.paused['pending'] = event, flow, 'request'
        headers = {f'x-test-{n}': 'v' for n in range(33)}
        session.resume(dict(id='pending', patch=dict(headers=headers, body='x' * 524289)))
        self.assertEqual(len(flow.metadata['capture_patch_request']), 524289)
        self.assertEqual(flow.request.headers['x-test-32'], 'v')
        event.set.assert_called_once()

    async def test_many_rules_still_validate_every_entry(self):
        session = module.Session(None, None, None, None)
        rules = [dict(match=f"/{i}", action="pause_request") for i in range(100)]
        session.configure({"rules": rules})
        self.assertEqual(len(session.rules), len(rules))
        with self.assertRaises(ValueError):
            session.configure({"rules": rules + [dict(match="", action="pause_request")]})
        self.assertEqual(len(session.rules), len(rules))
