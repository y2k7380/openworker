import json
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

import resolve_adapter


@pytest.fixture
def render(monkeypatch, tmp_path):
    project = Mock()
    project.GetName.return_value = "fixture"
    project.GetCurrentTimeline.return_value.GetName.return_value = "test"
    project.IsRenderingInProgress.return_value = False
    project.AddRenderJob.return_value = "fixture-job"
    project.GetRenderJobStatus.return_value = {"JobStatus": "Complete"}
    resolve = Mock()
    resolve.GetProjectManager.return_value.GetCurrentProject.return_value = project
    monkeypatch.setitem(sys.modules, "DaVinciResolveScript", SimpleNamespace(scriptapp=lambda name: resolve))
    action = {"kind": "resolve.render", "project": "fixture", "timeline": "test", "preset": "proof"}
    monkeypatch.setattr(sys, "argv", ["resolve_adapter.py", json.dumps(action), str(tmp_path)])
    return project


def test_success_reports_only_the_approved_render_job(render):
    result = resolve_adapter.main()
    assert result["ok"] and result["job"] == "fixture-job"
    render.LoadRenderPreset.assert_called_once_with("proof")
    render.AddRenderJob.assert_called_once_with()
    render.StartRendering.assert_called_once_with(["fixture-job"])
    render.GetRenderJobStatus.assert_called_once_with("fixture-job")


@pytest.mark.parametrize("case", ["timeline", "busy", "preset"])
def test_preflight_failures_do_not_queue_a_job(render, case):
    if case == "timeline":
        render.GetCurrentTimeline.return_value.GetName.return_value = "different"
    elif case == "busy":
        render.IsRenderingInProgress.return_value = True
    else:
        render.LoadRenderPreset.return_value = False
    with pytest.raises(RuntimeError):
        resolve_adapter.main()
    render.AddRenderJob.assert_not_called()
    render.StartRendering.assert_not_called()


def test_uncertain_start_never_enqueues_or_starts_twice(render):
    render.StartRendering.return_value = False
    with pytest.raises(RuntimeError, match="reconcile"):
        resolve_adapter.main()
    render.AddRenderJob.assert_called_once_with()
    render.StartRendering.assert_called_once_with(["fixture-job"])
