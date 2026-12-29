"""
StoreGuard AI — YOLOv8 Object & Retail Activity Detection Worker

Supports two modes:
  1. Standalone camera monitor / --simulate mode:
     ai-worker/.venv/Scripts/python.exe ai-worker/yolo_worker.py --url http://127.0.0.1:3000 --key <KEY> --source rtsp://...
     ai-worker/.venv/Scripts/python.exe ai-worker/yolo_worker.py --url http://127.0.0.1:3000 --key <KEY> --simulate

  2. Warm stdin/stdout JSON-lines bridge mode (used by the Node.js backend):
     ai-worker/.venv/Scripts/python.exe ai-worker/yolo_worker.py --bridge
"""

import argparse
import base64
import json
import os
import sys
import time
from pathlib import Path

os.environ.setdefault("YOLO_VERBOSE", "False")
os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(__file__).resolve().parent / ".ultralytics"))

import cv2
import numpy as np
from ultralytics import YOLO

from worker_template import post_detection
from pose_features import default_model_paths
from pose_lstm_worker import PoseBehaviorMonitor
from train_pose_lstm import load_yolo_with_cache

BAG_CLASSES = {"backpack", "handbag", "suitcase"}
ITEM_CLASSES = {"bottle", "wine glass", "cup", "cell phone", "book", "scissors", "knife", "laptop"}
MONITORED_COCO_CLASSES = {"person"} | BAG_CLASSES | ITEM_CLASSES
COCO_DEFAULT_MODEL = str(Path(__file__).resolve().parent / "models" / "yolov8n.pt")


def maybe_load_behavior_monitor(obj_model):
    paths = default_model_paths()
    if not paths["lstm_model"].exists():
        return None
    pose_model = load_yolo_with_cache(paths["pose_model"])
    return PoseBehaviorMonitor(paths["lstm_model"], pose_model, obj_model)


def decode_base64_image(data_uri: str) -> np.ndarray | None:
    if not data_uri:
        return None
    raw = data_uri.strip()
    if "," in raw and raw.startswith("data:"):
        raw = raw.split(",", 1)[1]
    img_bytes = base64.b64decode(raw)
    arr = np.frombuffer(img_bytes, dtype=np.uint8)
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)


def encode_jpeg(frame: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if not ok:
        raise RuntimeError("Failed to encode JPEG frame")
    return buf.tobytes()


def boxes_close(b1, b2, pad_px=35) -> bool:
    x1_a, y1_a, x2_a, y2_a = b1
    x1_b, y1_b, x2_b, y2_b = b2
    return not (
        x2_a + pad_px < x1_b
        or x2_b + pad_px < x1_a
        or y2_a + pad_px < y1_b
        or y2_b + pad_px < y1_a
    )


def analyze_frame_with_model(
    model: YOLO,
    frame: np.ndarray,
    conf_min: float = 0.35,
    alert_on_person: bool = False,
    is_custom_model: bool = False,
    behavior_monitor: PoseBehaviorMonitor | None = None,
    stream_key: str = "default",
) -> dict:
    if behavior_monitor is not None:
        beh = behavior_monitor.step(stream_key, frame, min_frames=8, require_streak=2)
        jpeg_bytes = encode_jpeg(beh["annotated"])
        detections = [
            {
                "label": beh["predictedClass"],
                "confidence": beh["rawConfidence"] if "rawConfidence" in beh else beh["confidenceScore"],
                "bbox": [0, 0, frame.shape[1], frame.shape[0]],
            }
        ] if beh["predictedClass"] != "no_person" else []
        return {
            "detections": detections,
            "activityLabel": beh["activityLabel"],
            "confidenceScore": beh["confidenceScore"] if beh["shouldAlert"] else 0.0,
            "jpegBytes": jpeg_bytes,
        }

    results = model.predict(frame, conf=conf_min, verbose=False)
    annotated = frame.copy()
    detections = []

    if results and len(results) > 0:
        r = results[0]
        names = r.names or {}
        for box in r.boxes:
            cls_id = int(box.cls[0])
            label = str(names.get(cls_id, f"class_{cls_id}"))
            conf = float(box.conf[0])
            x1, y1, x2, y2 = [int(v) for v in box.xyxy[0].tolist()]

            if not is_custom_model and label not in MONITORED_COCO_CLASSES:
                continue

            detections.append({
                "label": label,
                "confidence": round(conf, 3),
                "bbox": [x1, y1, x2, y2],
            })

            color = (63, 180, 243) if (is_custom_model or label in BAG_CLASSES or label == "person") else (91, 211, 130)
            cv2.rectangle(annotated, (x1, y1), (x2, y2), color, 2)
            text = f"{label} {int(conf * 100)}%"
            cv2.putText(
                annotated,
                text,
                (x1, max(20, y1 - 8)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                color,
                2,
            )

    activity_label = ""
    confidence_score = 0.0

    if detections:
        if is_custom_model:
            flagged = [d for d in detections if d["label"].lower() not in {"normal", "background"}]
            best = max(flagged or detections, key=lambda d: d["confidence"])
            activity_label = f"AI Detection: {best['label']}"
            confidence_score = best["confidence"] if flagged else 0.0
        else:
            persons = [d for d in detections if d["label"] == "person"]
            bags = [d for d in detections if d["label"] in BAG_CLASSES]
            items = [d for d in detections if d["label"] in ITEM_CLASSES]

            person_bag = None
            person_item = None
            for p in persons:
                for b in bags:
                    if boxes_close(p["bbox"], b["bbox"]):
                        person_bag = (p, b)
                        break
                for it in items:
                    if boxes_close(p["bbox"], it["bbox"]):
                        person_item = (p, it)
                        break

            if person_bag and person_item:
                p, b = person_bag
                activity_label = f"Possible bag concealment ({b['label']} + {person_item[1]['label']})"
                confidence_score = min(0.99, round(max(p["confidence"], b["confidence"], person_item[1]["confidence"]), 3))
            elif person_bag:
                p, b = person_bag
                activity_label = f"Person interacting with {b['label']} in aisle"
                confidence_score = min(0.99, round((p["confidence"] + b["confidence"]) / 2.0, 3))
            elif persons and alert_on_person:
                best_p = max(persons, key=lambda d: d["confidence"])
                activity_label = "Person detected in monitored zone"
                confidence_score = best_p["confidence"]
            else:
                # Normal browsing or holding product without bag interaction -> do NOT alert
                best = max(detections, key=lambda d: d["confidence"])
                activity_label = f"Normal browsing ({best['label']})"
                confidence_score = 0.0

    jpeg_bytes = encode_jpeg(annotated)
    return {
        "detections": detections,
        "activityLabel": activity_label,
        "confidenceScore": round(float(confidence_score), 3),
        "jpegBytes": jpeg_bytes,
    }


def analyze_video_file(
    model: YOLO,
    video_path: str,
    behavior_monitor: PoseBehaviorMonitor | None = None,
    threshold: float = 0.70,
    frame_step: int = 4,
    is_custom_model: bool = False,
) -> dict:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise ValueError(f"Unable to open uploaded video: {video_path}")

    stream_key = f"test_{int(time.time() * 1000)}"
    best_alert = None
    best_near_alert = None
    best_non_alert = None
    fallback_frame = None
    frames_sampled = 0
    alert_streak = 0
    min_streak = 3
    frame_idx = 0

    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_idx % max(1, frame_step) != 0:
                frame_idx += 1
                continue

            frames_sampled += 1
            if behavior_monitor is not None:
                beh = behavior_monitor.step(stream_key, frame, min_frames=12)
                pred_cls = beh["predictedClass"]
                label = beh["activityLabel"]
                raw_conf = float(beh.get("rawConfidence", beh["confidenceScore"]))
                is_alert = bool(beh["shouldAlert"]) and float(beh["confidenceScore"]) >= threshold
                is_near_alert = bool(beh["shouldAlert"]) and not is_alert
                ann = beh["annotated"]
                score_val = float(beh["confidenceScore"]) if beh["shouldAlert"] else raw_conf
            else:
                out = analyze_frame_with_model(
                    model,
                    frame,
                    conf_min=0.35,
                    alert_on_person=False,
                    is_custom_model=is_custom_model,
                )
                pred_cls = "bag_concealment" if out["confidenceScore"] > 0 else "normal_browsing"
                label = out["activityLabel"] or "Normal browsing"
                score_val = float(out["confidenceScore"])
                is_alert = score_val >= threshold
                is_near_alert = score_val > 0 and not is_alert
                ann = cv2.imdecode(np.frombuffer(out["jpegBytes"], dtype=np.uint8), cv2.IMREAD_COLOR)

            if fallback_frame is None:
                fallback_frame = ann

            cand = {
                "predictedClass": pred_cls,
                "activityLabel": label,
                "confidenceScore": round(score_val, 3),
                "annotated": ann,
            }
            if is_alert:
                alert_streak += 1
                if alert_streak >= min_streak:
                    if best_alert is None or cand["confidenceScore"] > best_alert["confidenceScore"]:
                        best_alert = cand
                elif best_near_alert is None or cand["confidenceScore"] > best_near_alert["confidenceScore"]:
                    best_near_alert = cand
            else:
                alert_streak = 0
                if is_near_alert:
                    if best_near_alert is None or cand["confidenceScore"] > best_near_alert["confidenceScore"]:
                        best_near_alert = cand
                elif pred_cls != "no_person":
                    if best_non_alert is None or cand["confidenceScore"] > best_non_alert["confidenceScore"]:
                        best_non_alert = cand

            frame_idx += 1
    finally:
        cap.release()
        if behavior_monitor is not None:
            behavior_monitor.buffers.pop(stream_key, None)
            behavior_monitor.prev_wrists.pop(stream_key, None)
            behavior_monitor.ema_probs.pop(stream_key, None)
            behavior_monitor.no_person_counts.pop(stream_key, None)
            behavior_monitor.alert_streaks.pop(stream_key, None)

    if frames_sampled == 0:
        raise ValueError("Video contained no readable frames.")

    if best_alert is not None:
        chosen = best_alert
        alert_triggered = True
    elif best_non_alert is not None:
        chosen = best_non_alert
        alert_triggered = False
    elif best_near_alert is not None:
        chosen = best_near_alert
        alert_triggered = False
    else:
        chosen = {
            "predictedClass": "no_person",
            "activityLabel": "No person detected in clip",
            "confidenceScore": 0.0,
            "annotated": fallback_frame,
        }
        alert_triggered = False

    jpeg_bytes = encode_jpeg(chosen["annotated"])
    return {
        "alertTriggered": alert_triggered,
        "predictedClass": chosen["predictedClass"],
        "activityLabel": chosen["activityLabel"],
        "confidenceScore": chosen["confidenceScore"],
        "framesAnalyzed": frames_sampled,
        "behaviorModelLoaded": behavior_monitor is not None,
        "annotatedBase64": "data:image/jpeg;base64," + base64.b64encode(jpeg_bytes).decode("ascii"),
    }


def run_bridge(model: YOLO, is_custom_model: bool, behavior_monitor: PoseBehaviorMonitor | None = None):
    sys.stdout.write(json.dumps({"ready": True, "behaviorModelLoaded": behavior_monitor is not None}) + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        req_id = None
        try:
            req = json.loads(text)
            req_id = req.get("id")
            if req.get("action") == "test_video":
                v_out = analyze_video_file(
                    model,
                    req.get("videoPath", ""),
                    behavior_monitor=behavior_monitor,
                    threshold=float(req.get("threshold", 0.70)),
                    frame_step=int(req.get("frameStep", 4)),
                    is_custom_model=is_custom_model,
                )
                resp = {"id": req_id, "ok": True, **v_out}
            else:
                frame = decode_base64_image(req.get("imageBase64", ""))
                if frame is None:
                    raise ValueError("Invalid image payload")
                out = analyze_frame_with_model(
                    model,
                    frame,
                    conf_min=float(req.get("confMin", 0.35)),
                    alert_on_person=bool(req.get("alertOnPerson", False)),
                    is_custom_model=is_custom_model,
                    behavior_monitor=behavior_monitor,
                    stream_key=str(req.get("cameraId") or "bridge"),
                )
                annotated_b64 = "data:image/jpeg;base64," + base64.b64encode(out["jpegBytes"]).decode("ascii")
                resp = {
                    "id": req_id,
                    "ok": True,
                    "detections": out["detections"],
                    "activityLabel": out["activityLabel"],
                    "confidenceScore": out["confidenceScore"],
                    "annotatedBase64": annotated_b64,
                }
        except Exception as exc:
            resp = {"id": req_id, "ok": False, "error": str(exc)}

        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


def main():
    parser = argparse.ArgumentParser(description="StoreGuard AI YOLOv8 Detection Worker")
    parser.add_argument("--bridge", action="store_true", help="Run warm stdin/stdout JSON bridge")
    parser.add_argument("--model", default=COCO_DEFAULT_MODEL, help="Path to YOLO .pt model")
    parser.add_argument("--custom-model", action="store_true", help="Use custom model class labels directly")
    parser.add_argument("--url", default="http://127.0.0.1:3000", help="Backend URL")
    parser.add_argument("--key", default="", help="Store AI Pipeline Key (X-Pipeline-Key)")
    parser.add_argument("--camera", default="", help="Optional StoreGuard camera ID")
    parser.add_argument("--source", default="", help="RTSP/HTTP URL, video path, or webcam index (0)")
    parser.add_argument("--threshold", type=float, default=0.70, help="Confidence threshold (0..1)")
    parser.add_argument("--cooldown", type=float, default=15.0, help="Seconds between alerts")
    parser.add_argument("--alert-on-person", action="store_true", help="Also alert on plain person presence")
    args = parser.parse_args()

    model_path = Path(args.model)
    model_path.parent.mkdir(parents=True, exist_ok=True)
    # Ultralytics downloads standard model weights by filename (e.g. yolov8n.pt)
    load_target = str(model_path) if model_path.exists() else model_path.name
    model = YOLO(load_target)
    if not model_path.exists() and Path(load_target).exists():
        Path(load_target).replace(model_path)

    behavior_monitor = maybe_load_behavior_monitor(model) if not args.custom_model else None

    if args.bridge:
        run_bridge(model, args.custom_model, behavior_monitor)
        return

    if not args.key:
        raise SystemExit("--key <PIPELINE_KEY> is required in standalone mode.")

    if not args.source:
        raise SystemExit("Provide --source <rtsp/http/webcam-index> or --bridge")

    source = int(args.source) if args.source.isdigit() else args.source
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        raise SystemExit(f"Unable to open video source: {args.source}")

    print(f"[StoreGuard YOLO Worker] Monitoring {args.source} -> {args.url}")
    last_alert = 0.0

    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                time.sleep(1.0)
                continue

            out = analyze_frame_with_model(
                model,
                frame,
                conf_min=0.35,
                alert_on_person=args.alert_on_person,
                is_custom_model=args.custom_model,
                behavior_monitor=behavior_monitor,
                stream_key=str(args.camera or args.source),
            )
            now = time.time()
            if (
                out["activityLabel"]
                and out["confidenceScore"] >= args.threshold
                and (now - last_alert) >= args.cooldown
            ):
                last_alert = now
                res = post_detection(
                    backend_url=args.url,
                    pipeline_key=args.key,
                    camera_id=args.camera or None,
                    activity_label=out["activityLabel"],
                    confidence_score=out["confidenceScore"],
                    snapshot_bytes=out["jpegBytes"],
                )
                print(f"[YOLO Alert] {out['activityLabel']} ({out['confidenceScore']}): {res}")

            time.sleep(0.2)
    finally:
        cap.release()


if __name__ == "__main__":
    main()
