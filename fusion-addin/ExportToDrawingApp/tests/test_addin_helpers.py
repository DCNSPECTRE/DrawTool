import json
import os
import subprocess
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import sys

ADDIN_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ADDIN_ROOT.parents[1]
if str(ADDIN_ROOT) not in sys.path:
    sys.path.insert(0, str(ADDIN_ROOT))

from launcher import build_cli_fallback_command, build_edraw_uri, launch_drawtool
from metadata_extractor import OccurrenceRecord, clamp_rgb_tuple, write_metadata_sidecar


# Minimal valid STEP AP214 geometric set (two lines forming an L-edge) accepted by OCCT
MINIMAL_STEP_TEXT = """ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('DrawTool Fusion Add-in E2E Fixture'),'2;1');
FILE_NAME('fixture.step','2026-12-26T00:00:00',('DrawTool'),('DrawTool'),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#10=APPLICATION_CONTEXT('automotive design');
#11=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#10);
#12=PRODUCT_CONTEXT('',#10,'mechanical');
#13=PRODUCT('Bracket_01','Bracket_01','',(#12));
#14=PRODUCT_DEFINITION_FORMATION('','',#13);
#15=PRODUCT_DEFINITION_CONTEXT('part definition',#10,'design');
#16=PRODUCT_DEFINITION('design','',#14,#15);
#17=PRODUCT_DEFINITION_SHAPE('','',#16);
#18=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#19=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#20=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#21=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#22))GLOBAL_UNIT_ASSIGNED_CONTEXT((#18,#19,#20))REPRESENTATION_CONTEXT('Context #1','3D Context'));
#22=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#18,'distance_accuracy_value','confusion accuracy');
#23=CARTESIAN_POINT('',(0.,0.,0.));
#24=CARTESIAN_POINT('',(200.,0.,0.));
#25=CARTESIAN_POINT('',(200.,100.,0.));
#26=CARTESIAN_POINT('',(0.,100.,0.));
#27=VERTEX_POINT('',#23);
#28=VERTEX_POINT('',#24);
#29=VERTEX_POINT('',#25);
#30=VERTEX_POINT('',#26);
#31=DIRECTION('',(1.,0.,0.));
#32=DIRECTION('',(0.,1.,0.));
#33=DIRECTION('',(-1.,0.,0.));
#34=DIRECTION('',(0.,-1.,0.));
#35=VECTOR('',#31,1.);
#36=VECTOR('',#32,1.);
#37=VECTOR('',#33,1.);
#38=VECTOR('',#34,1.);
#39=LINE('',#23,#35);
#40=LINE('',#24,#36);
#41=LINE('',#25,#37);
#42=LINE('',#26,#38);
#43=EDGE_CURVE('',#27,#28,#39,.T.);
#44=EDGE_CURVE('',#28,#29,#40,.T.);
#45=EDGE_CURVE('',#29,#30,#41,.T.);
#46=EDGE_CURVE('',#30,#27,#42,.T.);
#47=ORIENTED_EDGE('',*,*,#43,.T.);
#48=ORIENTED_EDGE('',*,*,#44,.T.);
#49=ORIENTED_EDGE('',*,*,#45,.T.);
#50=ORIENTED_EDGE('',*,*,#46,.T.);
#51=EDGE_LOOP('',(#47,#48,#49,#50));
#52=FACE_OUTER_BOUND('',#51,.T.);
#53=DIRECTION('',(0.,0.,1.));
#54=AXIS2_PLACEMENT_3D('',#23,#53,#31);
#55=PLANE('',#54);
#56=ADVANCED_FACE('',(#52),#55,.T.);
#57=OPEN_SHELL('',(#56));
#58=SHELL_BASED_SURFACE_MODEL('Bracket_01',(#57));
#59=SHAPE_REPRESENTATION('Bracket_01',(#54,#58),#21);
#60=SHAPE_DEFINITION_REPRESENTATION(#17,#59);
ENDSEC;
END-ISO-10303-21;
"""


class _MockColor:
    def __init__(self, r: float, g: float, b: float) -> None:
        self.red = r
        self.green = g
        self.blue = b


class _MockProp:
    def __init__(self, val: object) -> None:
        self.value = val


class _MockProps:
    def __init__(self, mapping: dict) -> None:
        self._m = mapping

    def itemByName(self, name: str):
        return self._m.get(name)


class _MockAppearance:
    def __init__(self, mapping: dict) -> None:
        self.appearanceProperties = _MockProps(mapping)


class _MockAttribute:
    def __init__(self, group: str, name: str, value: str) -> None:
        self.groupName = group
        self.name = name
        self.value = value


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
            write_metadata_sidecar(meta_path, "ConveyorBay", step_path, recs, units="cm")
            loaded = json.loads(meta_path.read_text(encoding="utf-8"))
            self.assertEqual(loaded["design_name"], "ConveyorBay")
            self.assertEqual(loaded["units"], "cm")
            self.assertEqual(loaded["occurrences"][0]["partNumber"], "MTR-400")
            self.assertEqual(loaded["occurrences"][0]["rgb"], [51, 153, 230])

    def test_uri_and_cli_fallback_building(self) -> None:
        step_path = Path("/tmp/My Site/bay 01.step")
        meta_path = Path("/tmp/My Site/bay 01.meta.json")
        uri = build_edraw_uri(step_path, meta_path)
        self.assertTrue(uri.startswith("edraw://open?"))
        self.assertIn("bay%2001.step", uri)

        cmd = build_cli_fallback_command(
            Path("/Applications/DrawTool.app/Contents/MacOS/DrawTool"),
            step_path,
            meta_path,
        )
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


class FusionAddinE2ETests(unittest.TestCase):
    def _build_mock_app(self):
        occ_direct = types.SimpleNamespace(
            name="Bracket_01:1",
            fullPathName="Bracket_01:1",
            isSuppressed=False,
            appearance=_MockAppearance({"Color": _MockProp(_MockColor(255, 128, 0))}),
            component=types.SimpleNamespace(
                partNumber="BRK-100",
                description="Mounting Bracket",
                material=types.SimpleNamespace(name="Steel S355", appearance=None),
                physicalProperties=types.SimpleNamespace(mass=3.75),
                bRepBodies=[],
                attributes=[_MockAttribute("DrawTool", "Finish", "Galvanized")],
            ),
        )
        occ_mat_fallback = types.SimpleNamespace(
            name="Plate_02:1",
            fullPathName="Plate_02:1",
            isSuppressed=False,
            appearance=None,
            component=types.SimpleNamespace(
                partNumber="PLT-200",
                description="Base Plate",
                material=types.SimpleNamespace(
                    name="Aluminum 6061",
                    appearance=_MockAppearance({"Base Color": _MockProp(_MockColor(0.2, 0.5, 0.8))}),
                ),
                physicalProperties=types.SimpleNamespace(mass=1.25),
                bRepBodies=[],
                attributes=[],
            ),
        )
        occ_body_fallback = types.SimpleNamespace(
            name="Spacer_03:1",
            fullPathName="Spacer_03:1",
            isSuppressed=False,
            appearance=None,
            component=types.SimpleNamespace(
                partNumber="SPC-300",
                description="Spacer",
                material=None,
                physicalProperties=types.SimpleNamespace(mass=0.2),
                bRepBodies=[
                    types.SimpleNamespace(
                        appearance=_MockAppearance({"surface_albedo": _MockProp(_MockColor(10, 200, 30))})
                    )
                ],
                attributes=[],
            ),
        )

        class _ExportMgr:
            def createSTEPExportOptions(self, path: str, root: object):
                return types.SimpleNamespace(path=path, root=root)

            def execute(self, opts: object) -> bool:
                Path(opts.path).write_text(MINIMAL_STEP_TEXT, encoding="utf-8")
                return True

        design = types.SimpleNamespace(
            unitsManager=types.SimpleNamespace(defaultLengthUnits="mm"),
            exportManager=_ExportMgr(),
            rootComponent=types.SimpleNamespace(
                allOccurrences=[occ_direct, occ_mat_fallback, occ_body_fallback]
            ),
        )
        logs = []
        messages = []
        app = types.SimpleNamespace(
            activeProduct=design,
            activeDocument=types.SimpleNamespace(name="Facility Bay 01"),
            userInterface=types.SimpleNamespace(messageBox=lambda msg: messages.append(msg)),
            log=lambda msg: logs.append(msg),
        )
        return app, logs, messages

    def test_mock_fusion_export_produces_unique_dirs_and_metadata_fallbacks(self) -> None:
        import ExportToDrawingApp

        app, logs, messages = self._build_mock_app()
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            launched = []

            def fake_launch(step_path: Path, meta_path: Path) -> str:
                launched.append((step_path, meta_path))
                return "mock-launch"

            res1 = ExportToDrawingApp._export_active_design(
                app_getter=lambda: app,
                export_base_dir=base,
                launch_fn=fake_launch,
            )
            res2 = ExportToDrawingApp._export_active_design(
                app_getter=lambda: app,
                export_base_dir=base,
                launch_fn=fake_launch,
            )
            self.assertIsNotNone(res1)
            self.assertIsNotNone(res2)
            self.assertEqual(messages, [])
            self.assertEqual(len(logs), 2)
            self.assertNotEqual(res1["step_path"].parent, res2["step_path"].parent)

            meta = json.loads(Path(res1["meta_path"]).read_text(encoding="utf-8"))
            self.assertEqual(meta["units"], "mm")
            self.assertEqual(len(meta["occurrences"]), 3)
            self.assertEqual(meta["occurrences"][0]["rgb"], [255, 128, 0])
            self.assertEqual(
                meta["occurrences"][0]["customProperties"],
                {"DrawTool.Finish": "Galvanized"},
            )
            self.assertEqual(meta["occurrences"][1]["rgb"], [51, 128, 204])
            self.assertEqual(meta["occurrences"][2]["rgb"], [10, 200, 30])

    def test_export_pipeline_with_real_cad_engine(self) -> None:
        engine_bin = REPO_ROOT / "engine" / "build" / "linux-x64" / "cad-engine"
        if not engine_bin.exists():
            self.skipTest(f"cad-engine binary not present at {engine_bin}")

        import ExportToDrawingApp

        app, _, messages = self._build_mock_app()
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            res = ExportToDrawingApp._export_active_design(
                app_getter=lambda: app,
                export_base_dir=base,
                launch_fn=lambda s, m: "e2e-engine",
            )
            self.assertIsNotNone(res)
            self.assertEqual(messages, [])

            step_path = Path(res["step_path"])
            meta_path = Path(res["meta_path"])
            cache_path = base / "out.edrawcache"
            ed2d_path = base / "out.ed2d"
            dxf_path = base / "out.dxf"
            svg_path = base / "out.svg"
            pdf_path = base / "out.pdf"

            proc = subprocess.run(
                [
                    str(engine_bin),
                    "--import", str(step_path),
                    "--meta", str(meta_path),
                    "--out-cache", str(cache_path),
                    "--project-top", str(ed2d_path),
                    "--export-dxf", str(dxf_path),
                    "--export-svg", str(svg_path),
                    "--export-pdf", str(pdf_path),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=f"stderr={proc.stderr}\nstdout={proc.stdout}")
            self.assertTrue(cache_path.exists())
            self.assertTrue(Path(f"{cache_path}.bom.json").exists())
            self.assertTrue(ed2d_path.exists())
            self.assertTrue(dxf_path.exists())
            self.assertTrue(svg_path.exists())
            self.assertTrue(pdf_path.exists())
            self.assertIn("AC1024", dxf_path.read_text(encoding="utf-8", errors="ignore"))


if __name__ == "__main__":
    unittest.main()
