"""Cross-platform DrawTool URI & CLI fallback launcher for Autodesk Fusion."""

from __future__ import annotations

import os
import platform
import subprocess
import urllib.parse
from pathlib import Path
from typing import Callable, List, Optional


def build_edraw_uri(step_path: Path, meta_path: Optional[Path] = None) -> str:
    params = {"file": str(step_path)}
    if meta_path is not None:
        params["meta"] = str(meta_path)
    query = urllib.parse.urlencode(params, quote_via=urllib.parse.quote)
    return f"edraw://open?{query}"


def candidate_executable_paths(system_name: Optional[str] = None) -> List[Path]:
    sys_name = system_name or platform.system()
    candidates: List[Path] = []
    env_bin = os.environ.get("DRAWTOOL_BIN")
    if env_bin:
        candidates.append(Path(env_bin))

    if sys_name == "Darwin":
        candidates.extend(
            [
                Path("/Applications/DrawTool.app/Contents/MacOS/DrawTool"),
                Path.home() / "Applications" / "DrawTool.app" / "Contents" / "MacOS" / "DrawTool",
            ]
        )
    elif sys_name == "Windows":
        local_app = Path(os.environ.get("LOCALAPPDATA", ""))
        prog_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        candidates.extend(
            [
                local_app / "DrawTool" / "DrawTool.exe",
                prog_files / "DrawTool" / "DrawTool.exe",
            ]
        )
    else:
        candidates.append(Path("/usr/local/bin/drawtool"))

    return candidates


def build_cli_fallback_command(
    executable: Path, step_path: Path, meta_path: Optional[Path] = None
) -> List[str]:
    cmd = [str(executable), "--open", str(step_path)]
    if meta_path is not None:
        cmd.extend(["--meta", str(meta_path)])
    return cmd


def launch_drawtool(
    step_path: Path,
    meta_path: Optional[Path] = None,
    popen_fn: Callable[..., object] = subprocess.Popen,
    run_fn: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> str:
    """Opens DrawTool via edraw:// URI first, falling back to CLI binary launch."""
    uri = build_edraw_uri(step_path, meta_path)
    sys_name = platform.system()

    # 1. Try explicit executable override first if DRAWTOOL_BIN is configured (dev mode)
    env_bin = os.environ.get("DRAWTOOL_BIN")
    if env_bin and Path(env_bin).exists():
        cmd = build_cli_fallback_command(Path(env_bin), step_path, meta_path)
        popen_fn(cmd)
        return "cli-env"

    # 2. Try OS custom URI scheme handler
    try:
        if sys_name == "Darwin":
            res = run_fn(["open", uri], check=False, capture_output=True, text=True)
            if res.returncode == 0:
                return "uri-macos"
        elif sys_name == "Windows":
            os.startfile(uri)  # type: ignore[attr-defined]
            return "uri-windows"
        else:
            res = run_fn(["xdg-open", uri], check=False, capture_output=True, text=True)
            if res.returncode == 0:
                return "uri-linux"
    except OSError:
        pass

    # 3. Fallback to installed binary --open CLI
    for exe in candidate_executable_paths(sys_name):
        if exe.exists():
            cmd = build_cli_fallback_command(exe, step_path, meta_path)
            popen_fn(cmd)
            return "cli-fallback"

    raise FileNotFoundError(
        f"Unable to launch DrawTool via '{uri}' or fallback executable paths."
    )
