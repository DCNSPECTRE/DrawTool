import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sys

ADDIN_ROOT = Path(__file__).resolve().parents[1]
if str(ADDIN_ROOT) not in sys.path:
    sys.path.insert(0, str(ADDIN_ROOT))

from launcher import build_cli_fallback_command, build_edraw_uri, launch_drawtool
from metadata_extractor import OccurrenceRecord, clamp_rgb_tuple, write_metadata_sidecar


class FusionAddinHelperTests(unittest.TestCase):
    def test_metadata_sidecar_serialization(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            step_path = tmp_dir / "conveyor_bay.step"
            meta_path = tmp_dir / "conveyor_bay.meta.json"
            recs = [
                OccurrenceRecord(
                    name="Motor_01:1",
                    full_path="Root/Conveyor/Motor_01:1",
                    part_number="MTR-400",
                    material="Cast Iron",
                    mass_kg=42.5,
                    suppressed=False,
                    rgb=clamp_rgb_tuple([0.2, 0.6, 0.9]),
                )
            ]
            write_metadata_sidecar(meta_path, "ConveyorBay", step_path, recs)
            loaded = json.loads(meta_path.read_text(encoding="utf-8"))
            self.assertEqual(loaded["design_name"], "ConveyorBay")
            self.assertEqual(loaded["occurrences"][0]["partNumber"], "MTR-400")
            self.assertEqual(loaded["occurrences"][0]["rgb"], [51, 153, 230])

    def test_uri_and_cli_fallback_building(self) -> None:
        step_path = Path("/tmp/My Site/bay 01.step")
        meta_path = Path("/tmp/My Site/bay 01.meta.json")
        uri = build_edraw_uri(step_path, meta_path)
        self.assertTrue(uri.startswith("edraw://open?"))
        self.assertIn("bay+01.step", uri)

        cmd = build_cli_fallback_command(Path("/Applications/DrawTool.app/Contents/MacOS/DrawTool"), step_path, meta_path)
        self.assertEqual(cmd[1], "--open")
        self.assertEqual(cmd[3], "--meta")

    def test_launch_uses_cli_fallback_when_uri_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            fake_bin = tmp_dir / "DrawTool"
            fake_bin.write_text("#!/bin/sh\n", encoding="utf-8")
            step_path = tmp_dir / "model.step"
            meta_path = tmp_dir / "model.meta.json"

            launched = []

            def fake_popen(cmd, **kwargs):
                launched.append(cmd)
                return mock.MagicMock()

            with mock.patch.dict(os.environ, {"DRAWTOOL_BIN": str(fake_bin)}):
                mode = launch_drawtool(step_path, meta_path, popen_fn=fake_popen)
                self.assertEqual(mode, "cli-env")
                self.assertEqual(launched[0][0], str(fake_bin))

            def failing_run(*args, **kwargs):
                return subprocess.CompletedProcess(args[0], 1, "", "no handler")

            with mock.patch.dict(os.environ, {}, clear=True):
                with mock.patch("launcher.candidate_executable_paths", return_value=[fake_bin]):
                    mode = launch_drawtool(
                        step_path, meta_path, popen_fn=fake_popen, run_fn=failing_run
                    )
                    self.assertEqual(mode, "cli-fallback")

    def test_top_level_addin_import(self) -> None:
        import ExportToDrawingApp

        self.assertEqual(ExportToDrawingApp.CMD_ID, "DrawToolExportAssemblyCmd")
        # Calling run/stop without Autodesk Fusion adsk module should safely no-op
        ExportToDrawingApp.run(None)
        ExportToDrawingApp.stop(None)


if __name__ == "__main__":
    unittest.main()
