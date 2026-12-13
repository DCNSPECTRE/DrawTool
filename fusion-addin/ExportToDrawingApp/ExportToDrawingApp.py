"""Autodesk Fusion add-in: Export active assembly to STEP AP242 + JSON metadata and launch DrawTool."""

from __future__ import annotations

import os
import sys
import tempfile
import traceback
from pathlib import Path
from typing import List

_ADDIN_DIR = str(Path(__file__).resolve().parent)
if _ADDIN_DIR not in sys.path:
    sys.path.insert(0, _ADDIN_DIR)

try:
    from .launcher import launch_drawtool
    from .metadata_extractor import (
        OccurrenceRecord,
        clamp_rgb_tuple,
        write_metadata_sidecar,
    )
except ImportError:
    from launcher import launch_drawtool
    from metadata_extractor import (
        OccurrenceRecord,
        clamp_rgb_tuple,
        write_metadata_sidecar,
    )

# Guard Fusion API imports so pure-Python helpers can still be tested outside Fusion
try:
    import adsk.core  # type: ignore
    import adsk.fusion  # type: ignore
except ImportError:
    adsk = None  # type: ignore

CMD_ID = "DrawToolExportAssemblyCmd"
CMD_NAME = "Export to DrawTool"
CMD_DESC = "Export active assembly to STEP AP242 + metadata and open in DrawTool."
PANEL_ID = "SolidMakePanel"

_handlers: List[object] = []


def _collect_occurrences(root_comp: "adsk.fusion.Component") -> List[OccurrenceRecord]:
    records: List[OccurrenceRecord] = []
    for occ in root_comp.allOccurrences:
        comp = occ.component
        rgb = None
        try:
            app = occ.appearance
            if app and app.appearanceProperties:
                color_prop = app.appearanceProperties.itemByName("Color")
                if color_prop and hasattr(color_prop, "value") and color_prop.value:
                    c = color_prop.value
                    rgb = clamp_rgb_tuple([c.red, c.green, c.blue])
        except Exception:
            rgb = None

        mass_kg = 0.0
        try:
            phys = comp.physicalProperties
            if phys:
                mass_kg = float(phys.mass)
        except Exception:
            pass

        material_name = ""
        try:
            if comp.material:
                material_name = comp.material.name
        except Exception:
            pass

        records.append(
            OccurrenceRecord(
                name=occ.name,
                full_path=occ.fullPathName,
                part_number=comp.partNumber or "",
                description=comp.description or "",
                material=material_name,
                mass_kg=mass_kg,
                suppressed=bool(occ.isSuppressed),
                rgb=rgb,
            )
        )
    return records


def _export_active_design() -> None:
    app = adsk.core.Application.get()
    ui = app.userInterface
    design = adsk.fusion.Design.cast(app.activeProduct)
    if not design:
        ui.messageBox("No active Fusion Design is open.")
        return

    safe_name = "".join(
        ch if ch.isalnum() or ch in ("-", "_") else "_"
        for ch in (app.activeDocument.name or "FusionAssembly")
    )
    export_dir = Path(tempfile.gettempdir()) / "DrawToolExports"
    export_dir.mkdir(parents=True, exist_ok=True)

    step_path = export_dir / f"{safe_name}.step"
    meta_path = export_dir / f"{safe_name}.meta.json"

    export_mgr = design.exportManager
    step_opts = export_mgr.createSTEPExportOptions(str(step_path), design.rootComponent)
    if not export_mgr.execute(step_opts):
        ui.messageBox(f"Failed to export STEP file to {step_path}")
        return

    records = _collect_occurrences(design.rootComponent)
    write_metadata_sidecar(meta_path, app.activeDocument.name, step_path, records)

    mode = launch_drawtool(step_path, meta_path)
    app.log(f"DrawTool launched via {mode}: {step_path}")


if adsk is not None:

    class _ExportExecuteHandler(adsk.core.CommandEventHandler):
        def notify(self, args: "adsk.core.CommandEventArgs") -> None:
            try:
                _export_active_design()
            except Exception:
                app = adsk.core.Application.get()
                if app and app.userInterface:
                    app.userInterface.messageBox(
                        f"DrawTool export failed:\n{traceback.format_exc()}"
                    )

    class _ExportCreatedHandler(adsk.core.CommandCreatedEventHandler):
        def notify(self, args: "adsk.core.CommandCreatedEventArgs") -> None:
            cmd = args.command
            on_exec = _ExportExecuteHandler()
            cmd.execute.add(on_exec)
            _handlers.append(on_exec)


def run(context: object) -> None:
    if adsk is None:
        return
    app = adsk.core.Application.get()
    ui = app.userInterface
    cmd_defs = ui.commandDefinitions
    existing = cmd_defs.itemById(CMD_ID)
    if existing:
        existing.deleteMe()

    cmd_def = cmd_defs.addButtonDefinition(CMD_ID, CMD_NAME, CMD_DESC)
    on_created = _ExportCreatedHandler()
    cmd_def.commandCreated.add(on_created)
    _handlers.append(on_created)

    panel = ui.allToolbarPanels.itemById(PANEL_ID)
    if panel and not panel.controls.itemById(CMD_ID):
        panel.controls.addCommand(cmd_def)


def stop(context: object) -> None:
    if adsk is None:
        return
    app = adsk.core.Application.get()
    ui = app.userInterface
    panel = ui.allToolbarPanels.itemById(PANEL_ID)
    if panel:
        ctrl = panel.controls.itemById(CMD_ID)
        if ctrl:
            ctrl.deleteMe()
    cmd_def = ui.commandDefinitions.itemById(CMD_ID)
    if cmd_def:
        cmd_def.deleteMe()
    _handlers.clear()
