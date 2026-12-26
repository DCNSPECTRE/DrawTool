"""Autodesk Fusion add-in: Export active assembly to STEP AP242 + JSON metadata and launch DrawTool."""

from __future__ import annotations

import os
import sys
import tempfile
import traceback
from pathlib import Path
from typing import Callable, Dict, List, Optional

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


def _extract_rgb_from_appearance(app_obj: object) -> Optional[List[int]]:
    try:
        props = getattr(app_obj, "appearanceProperties", None)
        if not props:
            return None
        for prop_name in ("Color", "color", "Base Color", "surface_albedo"):
            color_prop = props.itemByName(prop_name)
            if color_prop and hasattr(color_prop, "value") and color_prop.value:
                c = color_prop.value
                if hasattr(c, "red") and hasattr(c, "green") and hasattr(c, "blue"):
                    return clamp_rgb_tuple([c.red, c.green, c.blue])
    except Exception:
        return None
    return None


def _resolve_design_units(design: object) -> str:
    try:
        um = getattr(design, "unitsManager", None)
        if um:
            default_len = getattr(um, "defaultLengthUnits", None)
            if default_len:
                return str(default_len)
    except Exception:
        pass
    return "mm"


def _collect_occurrences(root_comp: "adsk.fusion.Component") -> List[OccurrenceRecord]:
    records: List[OccurrenceRecord] = []
    for occ in root_comp.allOccurrences:
        comp = occ.component
        rgb = None
        # Fallback chain: occurrence appearance -> component material appearance -> first bRepBody appearance
        rgb = _extract_rgb_from_appearance(getattr(occ, "appearance", None))
        if rgb is None:
            mat = getattr(comp, "material", None)
            if mat is not None:
                rgb = _extract_rgb_from_appearance(getattr(mat, "appearance", None))
        if rgb is None:
            bodies = getattr(comp, "bRepBodies", None)
            if bodies is not None and len(bodies) > 0:
                rgb = _extract_rgb_from_appearance(getattr(bodies[0], "appearance", None))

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

        custom_props: Dict[str, str] = {}
        try:
            attrs = getattr(comp, "attributes", None)
            if attrs:
                for attr in attrs:
                    group = getattr(attr, "groupName", "") or ""
                    name = getattr(attr, "name", "") or ""
                    val = getattr(attr, "value", "")
                    key = f"{group}.{name}" if group else name
                    if key:
                        custom_props[key] = str(val)
        except Exception:
            pass

        records.append(
            OccurrenceRecord(
                name=occ.name,
                full_path=occ.fullPathName,
                part_number=getattr(comp, "partNumber", "") or "",
                description=getattr(comp, "description", "") or "",
                material=material_name,
                mass_kg=mass_kg,
                suppressed=bool(getattr(occ, "isSuppressed", False)),
                rgb=rgb,
                custom_properties=custom_props,
            )
        )
    return records


def _export_active_design(
    app_getter: Optional[Callable[[], object]] = None,
    export_base_dir: Optional[Path] = None,
    launch_fn: Optional[Callable[[Path, Path], str]] = None,
) -> Optional[Dict[str, object]]:
    if app_getter is not None:
        app = app_getter()
        design = getattr(app, "activeProduct", None)
    else:
        app = adsk.core.Application.get()
        design = adsk.fusion.Design.cast(app.activeProduct)

    ui = app.userInterface
    if not design:
        ui.messageBox("No active Fusion Design is open.")
        return None

    doc_name = app.activeDocument.name or "FusionAssembly"
    safe_name = "".join(
        ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in doc_name
    )
    base_dir = Path(export_base_dir) if export_base_dir is not None else Path(tempfile.gettempdir()) / "DrawToolExports"
    base_dir.mkdir(parents=True, exist_ok=True)
    export_dir = Path(tempfile.mkdtemp(prefix=f"{safe_name}_", dir=str(base_dir)))

    step_path = export_dir / f"{safe_name}.step"
    meta_path = export_dir / f"{safe_name}.meta.json"

    export_mgr = design.exportManager
    step_opts = export_mgr.createSTEPExportOptions(str(step_path), design.rootComponent)
    if not export_mgr.execute(step_opts):
        ui.messageBox(f"Failed to export STEP file to {step_path}")
        return None

    units = _resolve_design_units(design)
    records = _collect_occurrences(design.rootComponent)
    write_metadata_sidecar(meta_path, doc_name, step_path, records, units=units)

    launcher = launch_fn if launch_fn is not None else launch_drawtool
    mode = launcher(step_path, meta_path)
    app.log(f"DrawTool launched via {mode}: {step_path}")
    return {
        "step_path": step_path,
        "meta_path": meta_path,
        "launch_mode": mode,
        "units": units,
        "occurrence_count": len(records),
    }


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
