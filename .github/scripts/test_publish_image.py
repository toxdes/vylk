import subprocess
import unittest
from unittest.mock import patch

import publish_image


class ImageTests(unittest.TestCase):
    def setUp(self):
        self.config = {"docker": {"image": "docker.io/toxdes/vylk", "publish_latest": True}}
        self.digest = "sha256:" + "a" * 64
        self.run = self.enterContext(patch.object(subprocess, "run"))
        self.build = self.enterContext(patch.object(publish_image, "build", return_value=self.digest))

    def publish(self, *digests):
        with patch.object(publish_image, "inspect_digest", side_effect=digests):
            publish_image.publish(self.config, "3.1.6", "commit")
        return [call.args[0] for call in self.run.call_args_list]

    def test_new_image_signs_before_promoting(self):
        commands = self.publish(None, None, self.digest, self.digest)
        sign, verify, version, latest = commands
        self.assertEqual(sign[:2], ["cosign", "sign"])
        self.assertEqual(verify[:2], ["cosign", "verify"])
        self.assertIn("commit", verify)
        self.assertTrue(version[-2].endswith(":3.1.6"))
        self.assertTrue(latest[-2].endswith(":latest"))
        for command in commands:
            self.assertEqual(command[-1], "docker.io/toxdes/vylk@" + self.digest)

    def test_retry_only_verifies_and_promotes_latest(self):
        verify, latest = self.publish(self.digest, self.digest, self.digest)
        self.build.assert_not_called()
        self.assertEqual(verify[:2], ["cosign", "verify"])
        self.assertTrue(latest[-2].endswith(":latest"))

    @patch("time.sleep")
    def test_waits_for_new_signature_before_promoting(self, sleep):
        self.run.side_effect = [None, subprocess.CalledProcessError(10, "cosign"), None, None, None]
        sign, first, retry, version, latest = self.publish(None, None, self.digest, self.digest)
        self.assertEqual(sign[1], "sign")
        self.assertEqual(first[1], "verify")
        self.assertEqual(first, retry)
        sleep.assert_called_once()
        self.assertEqual([version[-2], latest[-2]], ["docker.io/toxdes/vylk:3.1.6", "docker.io/toxdes/vylk:latest"])

    @patch("time.sleep")
    def test_missing_signature_stops_promotion_after_retries(self, sleep):
        self.run.side_effect = [None] + [subprocess.CalledProcessError(10, "cosign")] * 6
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish(None)
        self.assertEqual(sleep.call_count, 5)
        self.assertTrue(all(call.args[0][1] == "verify" for call in self.run.call_args_list[1:]))

    def test_mismatched_signature_fails_immediately(self):
        self.run.side_effect = [None, subprocess.CalledProcessError(12, "cosign")]
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish(None)
        self.assertEqual(self.run.call_count, 2)

    def test_unsigned_existing_image_is_never_signed(self):
        self.run.side_effect = subprocess.CalledProcessError(10, "cosign")
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish(self.digest)
        self.assertEqual(self.run.call_count, 1)
        self.assertEqual(self.run.call_args.args[0][:2], ["cosign", "verify"])

    def test_concurrent_tag_change_stops_promotion(self):
        with self.assertRaisesRegex(RuntimeError, "changed"):
            self.publish(None, self.digest)
        self.assertEqual(self.run.call_count, 2)

    def test_registry_error_is_not_a_missing_tag(self):
        self.run.return_value = subprocess.CompletedProcess([], 1, "", "unauthorized")
        with self.assertRaisesRegex(RuntimeError, "unauthorized"):
            publish_image.inspect_digest("image:tag")

    def test_missing_tag(self):
        self.run.return_value = subprocess.CompletedProcess([], 1, "", "ERROR: image:tag: not found")
        self.assertIsNone(publish_image.inspect_digest("image:tag"))
