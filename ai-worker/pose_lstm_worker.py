"""
StoreGuard AI — Pose-LSTM Live Behavior Detection Worker

Runs YOLOv8-Pose + YOLOv8-Object + trained `shoplifting_pose_lstm.pt` over a
camera stream (RTSP, HTTP, webcam index, or video file).

Alert policy:
  - `bag_concealment`   -> ALERTS (when confidence >= threshold)
  - `opening_wrapper`   -> ALERTS (when confidence >= threshold)
  - `normal_browsing`   -> IGNORED (no alert)
  - `putting_in_basket` -> IGNORED (no alert)

Usage:
  ai-worker/.venv/Scripts/python.exe ai-worker/pose_lstm_worker.py --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --source 0
"""

import argparse
from collections import deque
import os
from pathlib import Path
import time

os.environ.setdefault("YOLO_VERBOSE", "False")
os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(__file__).resolve().parent / ".ultralytics"))

import cv2
import numpy as np
import torch

from pose_features import (
    ALERT_CLASSES,
    BEHAVIOR_CLASSES,
    CLASS_LABELS_HUMAN,
    SEQUENCE_LENGTH,
    default_model_paths,
    extract_frame_features,
)
from train_pose_lstm import BehaviorPoseLSTM, load_yolo_with_cache
from worker_template import post_detection


class PoseBehaviorMonitor:
    def __init__(self, lstm_path: Path, pose_model, obj_model):
        ckpt = torch.load(lstm_path, map_location="cpu", weights_only=True)
        self.classes = ckpt.get("classes", BEHAVIOR_CLASSES)
        self.seq_len = int(ckpt.get("sequence_length", SEQUENCE_LENGTH))
        self.model = BehaviorPoseLSTM(
            input_dim=int(ckpt.get("feature_dim", 38)),
            num_classes=len(self.classes),
        )
        self.model.load_state_dict(ckpt["state_dict"])
        self.model.eval()
        self.pose_model = pose_model
        self.obj_model = obj_model
        self.buffers: dict[str, deque] = {}
        self.prev_wrists: dict[str, tuple[np.ndarray, np.ndarray] | None] = {}
        self.ema_probs: dict[str, np.ndarray] = {}
        self.no_person_counts: dict[str, int] = {}
        self.alert_streaks: dict[str, int] = {}

    def step(self, stream_key: str, frame: np.ndarray, min_frames: int = 10, require_streak: int = 1) -> dict:
        prev_w = self.prev_wrists.get(stream_key)
        vec, next_w, annotated = extract_frame_features(frame, self.pose_model, self.obj_model, prev_w)
        self.prev_wrists[stream_key] = next_w

        if vec is None:
            missed = self.no_person_counts.get(stream_key, 0) + 1
            self.no_person_counts[stream_key] = missed
            if missed >= 2:
                self.buffers.pop(stream_key, None)
                self.prev_wrists.pop(stream_key, None)
                self.ema_probs.pop(stream_key, None)
                self.alert_streaks.pop(stream_key, None)
            return {
                "predictedClass": "no_person",
                "activityLabel": "",
                "confidenceScore": 0.0,
                "shouldAlert": False,
                "annotated": annotated,
            }
        self.no_person_counts[stream_key] = 0

        buf = self.buffers.setdefault(stream_key, deque(maxlen=self.seq_len))
        buf.append(vec)
        if len(buf) < min_frames:
            return {
                "predictedClass": "normal_browsing",
                "activityLabel": f"Collecting pose sequence ({len(buf)}/{min_frames})",
                "confidenceScore": 0.0,
                "rawConfidence": 0.0,
                "shouldAlert": False,
                "annotated": annotated,
            }

        seq = list(buf)
        while len(seq) < self.seq_len:
            seq.insert(0, seq[0])

        x = torch.tensor(np.stack(seq, axis=0), dtype=torch.float32).unsqueeze(0)
        with torch.no_grad():
            raw_probs = torch.softmax(self.model(x), dim=1)[0].numpy()

        prev_ema = self.ema_probs.get(stream_key)
        if prev_ema is None or len(prev_ema) != len(raw_probs):
            probs = raw_probs
        else:
            probs = 0.50 * raw_probs + 0.50 * prev_ema
        self.ema_probs[stream_key] = probs

        best_idx = int(np.argmax(probs))
        pred_cls = self.classes[best_idx]
        conf = float(probs[best_idx])
        is_alert_class = pred_cls in ALERT_CLASSES
        if is_alert_class:
            streak = self.alert_streaks.get(stream_key, 0) + 1
        else:
            streak = 0
        self.alert_streaks[stream_key] = streak

        should_alert = is_alert_class and streak >= max(1, require_streak)
        human_label = CLASS_LABELS_HUMAN.get(pred_cls, pred_cls)

        color = (63, 180, 243) if should_alert else (91, 211, 130)
        cv2.putText(
            annotated,
            f"{human_label} ({int(conf * 100)}%)",
            (16, 32),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.7,
            color,
            2,
        )

        return {
            "predictedClass": pred_cls,
            "activityLabel": human_label,
            "confidenceScore": round(conf, 3) if should_alert else 0.0,
            "rawConfidence": round(conf, 3),
            "shouldAlert": should_alert,
            "annotated": annotated,
        }


def encode_jpeg(frame: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if not ok:
        raise RuntimeError("Failed to encode JPEG")
    return buf.tobytes()


def main():
    parser = argparse.ArgumentParser(description="StoreGuard Pose-LSTM Live Behavior Worker")
    parser.add_argument("--url", default="http://127.0.0.1:3000", help="Backend URL")
    parser.add_argument("--key", required=True, help="Store AI Pipeline Key (X-Pipeline-Key)")
    parser.add_argument("--camera", default="", help="Optional StoreGuard camera ID")
    parser.add_argument("--source", required=True, help="RTSP/HTTP URL, video file, or webcam index (0)")
    parser.add_argument("--model", default="", help="Path to trained shoplifting_pose_lstm.pt")
    parser.add_argument("--threshold", type=float, default=0.70, help="Confidence threshold (0..1)")
    parser.add_argument("--cooldown", type=float, default=15.0, help="Seconds between alerts")
    args = parser.parse_args()

    paths = default_model_paths()
    lstm_path = Path(args.model) if args.model else paths["lstm_model"]
    if not lstm_path.exists():
        raise SystemExit(
            f"Trained Pose-LSTM weights not found at {lstm_path}. "
            "Record clips into ai-worker/datasets/behavior_clips/* and run train_pose_lstm.py first."
        )

    pose_model = load_yolo_with_cache(paths["pose_model"])
    obj_model = load_yolo_with_cache(paths["obj_model"])
    monitor = PoseBehaviorMonitor(lstm_path, pose_model, obj_model)

    source = int(args.source) if args.source.isdigit() else args.source
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        raise SystemExit(f"Unable to open video source: {args.source}")

    print(f"[StoreGuard Pose-LSTM] Monitoring {args.source} (alerts only for: {', '.join(sorted(ALERT_CLASSES))})")
    last_alert = 0.0

    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                time.sleep(0.5)
                continue

            res = monitor.step(str(args.camera or args.source), frame)
            now = time.time()
            if res["shouldAlert"] and res["confidenceScore"] >= args.threshold and (now - last_alert) >= args.cooldown:
                last_alert = now
                api_res = post_detection(
                    backend_url=args.url,
                    pipeline_key=args.key,
                    camera_id=args.camera or None,
                    activity_label=res["activityLabel"],
                    confidence_score=res["confidenceScore"],
                    snapshot_bytes=encode_jpeg(res["annotated"]),
                )
                print(f"[Behavior Alert] {res['activityLabel']} ({res['confidenceScore']}): {api_res}")

            time.sleep(0.08)
    finally:
        cap.release()


if __name__ == "__main__":
    main()
