"""Trusted local Resolve bridge. Requires Resolve Studio scripting configuration.
Never accept executable code from the model. Render settings/queue may change.
"""
import json
import os
import sys
import time

def main():
    action = json.loads(sys.argv[1])
    output = os.path.abspath(sys.argv[2])
    import DaVinciResolveScript as dvr
    resolve = dvr.scriptapp("Resolve")
    if not resolve:
        raise RuntimeError("Resolve unavailable; check local scripting settings")
    manager = resolve.GetProjectManager()
    project = manager.GetCurrentProject() if manager else None
    if not project:
        raise RuntimeError("No open project")
    timeline = project.GetCurrentTimeline()
    if action["kind"] == "resolve.inspect":
        return {"ok": True, "project": project.GetName(),
                "timeline": timeline.GetName() if timeline else None,
                "rendering": bool(project.IsRenderingInProgress())}
    if action["kind"] != "resolve.render":
        raise RuntimeError("Unsupported action")
    if project.GetName() != action["project"] or not timeline or timeline.GetName() != action["timeline"]:
        raise RuntimeError("Open project/timeline differs from approved request")
    if project.IsRenderingInProgress():
        raise RuntimeError("Render already in progress")
    if not project.LoadRenderPreset(action["preset"]):
        raise RuntimeError("Approved render preset unavailable")
    if not project.SetRenderSettings({"SelectAllFrames": True, "TargetDir": output, "CustomName": "render"}):
        raise RuntimeError("Could not apply render settings")
    job = project.AddRenderJob()
    if not job:
        raise RuntimeError("Could not add render job")
    print(json.dumps({"job": job, "state": "queued"}), flush=True)
    if not project.StartRendering([job]):
        raise RuntimeError("Could not start job; reconcile queue manually")
    deadline = time.monotonic() + 3500
    while time.monotonic() < deadline:
        status = project.GetRenderJobStatus(job) or {}
        state = str(status.get("JobStatus", "")).lower()
        if state in ("complete", "completed"):
            return {"ok": True, "job": job, "status": status}
        if state in ("failed", "cancelled", "canceled"):
            raise RuntimeError("Render job " + str(job) + ": " + state)
        time.sleep(2)
    raise RuntimeError("Render status uncertain; inspect Resolve queue; never auto-retry")

if __name__ == "__main__":
    try:
        print(json.dumps(main(), default=str), flush=True)
    except Exception as e:
        print(str(e), file=sys.stderr, flush=True)
        sys.exit(1)
