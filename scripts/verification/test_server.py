from pathlib import Path
import socket
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from verification import server


class ManagedViteTests(unittest.TestCase):
    def test_occupied_port_is_never_borrowed(self):
        with socket.socket() as listener:
            listener.bind((server.HOST, 0))
            listener.listen()
            with self.assertRaisesRegex(RuntimeError, "Cannot bind"):
                server._available_port(listener.getsockname()[1])
            with socket.create_connection(listener.getsockname(), timeout=1) as client:
                self.assertEqual(client.getpeername(), listener.getsockname())

    def test_success_requires_our_nonce_and_feature_flags(self):
        process = Mock()
        process.poll.return_value = None
        expected = {"nonce": "ours", "workspaces": "true"}
        with patch.object(server, "HTTPConnection") as connect:
            response = connect.return_value.getresponse.return_value
            for status, body in (
                (404, b'{"nonce":"ours","workspaces":"true"}'),
                (200, b"<html>other server</html>"),
                (200, b'{"nonce":"theirs","workspaces":"true"}'),
                (200, b'{"nonce":"ours","workspaces":"false"}'),
            ):
                with self.subTest(status=status, body=body), self.assertRaises(RuntimeError):
                    response.status = status
                    response.read.return_value = body
                    server._wait_ready(process, 1234, expected)
            response.read.return_value = b'{"nonce":"ours","workspaces":"true"}'
            server._wait_ready(process, 1234, expected)

    def test_startup_stops_on_exit_or_deadline(self):
        process = Mock(returncode=1)
        process.poll.return_value = 1
        with self.assertRaisesRegex(RuntimeError, "exited during startup"):
            server._wait_ready(process, 1234, {})
        with self.assertRaisesRegex(RuntimeError, "did not become ready"):
            server._wait_ready(process, 1234, {}, timeout=0)

    def test_cancellation_and_unexpected_exit_stop_only_the_owned_process(self):
        env = {"TCG_OFFLINE": "1", "E2E_PROJECT_WORKSPACES_V2": "true", "E2E_APPROVAL_CONTINUATION_ENABLED": "false"}
        for error in (KeyboardInterrupt, RuntimeError):
            with (
                self.subTest(error=error),
                TemporaryDirectory() as directory,
                patch.object(server, "_wait_ready"),
                patch.object(server.subprocess, "Popen") as spawn,
                patch.object(server, "stop") as stop,
            ):
                spawn.return_value.poll.return_value = 1
                with self.assertRaises(error), server.vite(Path(directory), env, Path(directory) / "vite.log") as url:
                    self.assertTrue(url.startswith("http://127.0.0.1:"))
                    if error is KeyboardInterrupt:
                        raise KeyboardInterrupt
                stop.assert_called_once_with(spawn.return_value)
