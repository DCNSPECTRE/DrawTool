"""Pure-Python occurrence metadata serializer for Autodesk Fusion assemblies."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional


@dataclass
class OccurrenceRecord:
    name: str
    full_path: str
    part_number: str = ""
    description: str = ""
    material: str = ""
    mass_kg: float = 0.0
    suppressed: bool = False
    rgb: Optional[List[int]] = None
    custom_properties: Dict[str, str] = field(default_factory=dict)


@dataclass
class AssemblyMetadata:
    schema_version: int
    design_name: str
    units: str
    step_file: str
    occurrences: List[OccurrenceRecord]


def clamp_rgb_tuple(rgb: Iterable[float | int]) -> List[int]:
    vals = list(rgb)
    if len(vals) < 3:
        return [208, 213, 221]
    out: List[int] = []
    for v in vals[:4]:
        # Accept either 0..255 ints or 0.0..1.0 floats
        if isinstance(v, float) and 0.0 <= v <= 1.0:
            iv = round(v * 255.0)
        else:
            iv = int(round(float(v)))
        out.append(max(0, min(255, iv)))
    return out


def build_metadata_payload(
    design_name: str,
    step_path: Path,
    occurrences: List[OccurrenceRecord],
    units: str = "mm",
) -> Dict[str, Any]:
    meta = AssemblyMetadata(
        schema_version=1,
        design_name=design_name,
        units=units,
        step_file=str(step_path),
        occurrences=occurrences,
    )
    payload = asdict(meta)
    # Match camelCase keys expected by cad-engine's FusionMetaOverride reader
    payload["occurrences"] = [
        {
            "name": rec.name,
            "fullPath": rec.full_path,
            "partNumber": rec.part_number,
            "description": rec.description,
            "material": rec.material,
            "massKg": rec.mass_kg,
            "suppressed": rec.suppressed,
            "rgb": rec.rgb,
            "customProperties": rec.custom_properties,
        }
        for rec in occurrences
    ]
    return payload


def write_metadata_sidecar(
    output_path: Path,
    design_name: str,
    step_path: Path,
    occurrences: List[OccurrenceRecord],
    units: str = "mm",
) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    payload = build_metadata_payload(design_name, step_path, occurrences, units=units)
    output_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return output_path
