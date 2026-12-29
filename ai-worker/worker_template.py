"""
Reference template for connecting a Python OpenCV + CNN-LSTM detection worker
to the StoreGuard AI backend (POST /api/pipeline/incidents).

Requires Python 3.10+, opencv-python, numpy, and your trained model runtime
(e.g., PyTorch or TensorFlow). This file is a documented integration template.
"""

import base64
import json
import urllib.request


def post_detection(
    backend_url: str,
    pipeline_key: str,
    camera_id: str | None,
    activity_label: str,
    confidence_score: float,
    snapshot_bytes: bytes | None = None,
) -> dict:
    payload = {
        "activityLabel": activity_label,
        "confidenceScore": confidence_score,
    }
    if camera_id:
        payload["cameraId"] = camera_id
    else:
        payload["cameraName"] = "OpenCV Worker Camera"
        payload["cameraLocation"] = "Main aisle"
    if snapshot_bytes:
        payload["snapshotBase64"] = "data:image/jpeg;base64," + base64.b64encode(
            snapshot_bytes
        ).decode("ascii")

    req = urllib.request.Request(
        f"{backend_url.rstrip('/')}/api/pipeline/incidents",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Pipeline-Key": pipeline_key,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))
