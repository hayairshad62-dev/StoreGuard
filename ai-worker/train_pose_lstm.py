"""
StoreGuard AI — Pose-LSTM Behavior Classifier Training Script

Trains a 5-class PyTorch LSTM on sequences of YOLOv8-Pose + YOLO object-context
features extracted from labeled video clips in:
  ai-worker/datasets/behavior_clips/normal_browsing/
  ai-worker/datasets/behavior_clips/putting_in_basket/
  ai-worker/datasets/behavior_clips/bag_concealment/
  ai-worker/datasets/behavior_clips/opening_wrapper/
  ai-worker/datasets/behavior_clips/pocket_theft/

Alerts are ONLY raised by the worker for `bag_concealment`, `opening_wrapper`, and `pocket_theft`.
`normal_browsing` and `putting_in_basket` are trained as explicit non-alert classes.

Usage:
  ai-worker/.venv/Scripts/python.exe ai-worker/train_pose_lstm.py
  ai-worker/.venv/Scripts/python.exe ai-worker/train_pose_lstm.py --smoke-test
"""

import argparse
import os
from pathlib import Path
import time

os.environ.setdefault("YOLO_VERBOSE", "False")
os.environ.setdefault("YOLO_CONFIG_DIR", str(Path(__file__).resolve().parent / ".ultralytics"))

import cv2
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset
from ultralytics import YOLO

from pose_features import (
    BEHAVIOR_CLASSES,
    FEATURE_DIM,
    SEQUENCE_LENGTH,
    default_model_paths,
    extract_frame_features,
)

VIDEO_EXTS = {".mp4", ".avi", ".mov", ".mkv", ".webm"}


class BehaviorPoseLSTM(nn.Module):
    def __init__(self, input_dim=FEATURE_DIM, hidden_dim=64, num_layers=2, num_classes=len(BEHAVIOR_CLASSES)):
        super().__init__()
        self.lstm = nn.LSTM(
            input_size=input_dim,
            hidden_size=hidden_dim,
            num_layers=num_layers,
            batch_first=True,
            dropout=0.2 if num_layers > 1 else 0.0,
        )
        self.classifier = nn.Sequential(
            nn.Linear(hidden_dim, 32),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(32, num_classes),
        )

    def forward(self, x):
        out, _ = self.lstm(x)
        last_hidden = out[:, -1, :]
        return self.classifier(last_hidden)


def load_yolo_with_cache(target_path: Path) -> YOLO:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    load_ref = str(target_path) if target_path.exists() else target_path.name
    model = YOLO(load_ref)
    if not target_path.exists() and Path(load_ref).exists():
        Path(load_ref).replace(target_path)
    return model


def extract_sequences_from_video(
    video_path: Path,
    pose_model,
    obj_model,
    seq_len=SEQUENCE_LENGTH,
    stride=6,
    frame_step=4,
):
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []

    feats = []
    prev_wrists = None
    frame_idx = 0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_idx % frame_step == 0:
                vec, prev_wrists, _ = extract_frame_features(frame, pose_model, obj_model, prev_wrists)
                if vec is not None:
                    feats.append(vec)
            frame_idx += 1
    finally:
        cap.release()

    if len(feats) < 4:
        return []

    while len(feats) < seq_len:
        feats.append(feats[-1].copy())

    sequences = []
    for start in range(0, len(feats) - seq_len + 1, stride):
        sequences.append(np.stack(feats[start : start + seq_len], axis=0))
    return sequences


def load_feature_cache(cache_path: Path) -> dict[str, np.ndarray]:
    if not cache_path.exists():
        return {}
    try:
        data = np.load(cache_path, allow_pickle=False)
        return {k: data[k] for k in data.files}
    except Exception:
        return {}


def save_feature_cache(cache_path: Path, cache: dict[str, np.ndarray]):
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(cache_path, **cache)


def build_video_dataset(dataset_dir: Path, pose_model, obj_model, cache_path: Path, frame_step=4):
    """
    Returns per-video sequence arrays grouped by class index so train/val split
    can happen strictly at the video level (preventing sequence leakage).
    """
    cache = load_feature_cache(cache_path)
    cache_dirty = False
    videos_by_class: dict[int, list[np.ndarray]] = {i: [] for i in range(len(BEHAVIOR_CLASSES))}
    counts = {}
    t0 = time.time()

    for cls_idx, cls_name in enumerate(BEHAVIOR_CLASSES):
        cls_dir = dataset_dir / cls_name
        cls_dir.mkdir(parents=True, exist_ok=True)
        videos = sorted([p for p in cls_dir.iterdir() if p.is_file() and p.suffix.lower() in VIDEO_EXTS])
        seq_count = 0
        print(f"[Dataset] Processing '{cls_name}': {len(videos)} videos...", flush=True)

        stride = 3 if cls_name in {"opening_wrapper", "pocket_theft"} else 6
        for idx, vid in enumerate(videos, start=1):
            cache_key = f"{cls_name}__{vid.name}__{vid.stat().st_size}__s{frame_step}" + (f"_st{stride}" if stride != 6 else "")
            if cache_key in cache:
                arr = cache[cache_key]
            else:
                seqs = extract_sequences_from_video(vid, pose_model, obj_model, stride=stride, frame_step=frame_step)
                arr = np.stack(seqs, axis=0).astype(np.float32) if seqs else np.zeros((0, SEQUENCE_LENGTH, FEATURE_DIM), dtype=np.float32)
                cache[cache_key] = arr
                cache_dirty = True

            if len(arr) > 0:
                videos_by_class[cls_idx].append(arr)
                seq_count += len(arr)

            if idx % 10 == 0 or idx == len(videos):
                elapsed = time.time() - t0
                print(f"  [{cls_name}] {idx}/{len(videos)} videos ({seq_count} sequences, {elapsed:.1f}s)", flush=True)
                if cache_dirty:
                    save_feature_cache(cache_path, cache)
                    cache_dirty = False

        counts[cls_name] = {"videos": len(videos), "usableVideos": len(videos_by_class[cls_idx]), "sequences": seq_count}

    if cache_dirty:
        save_feature_cache(cache_path, cache)

    return videos_by_class, counts


def split_by_video(videos_by_class: dict[int, list[np.ndarray]], val_ratio=0.2, seed=42):
    rng = np.random.default_rng(seed)
    X_train_list, y_train_list = [], []
    X_val_list, y_val_list = [], []

    for cls_idx, video_seqs in videos_by_class.items():
        if not video_seqs:
            continue
        order = rng.permutation(len(video_seqs))
        n_val = max(1, int(round(len(video_seqs) * val_ratio))) if len(video_seqs) >= 2 else 0
        val_indices = set(order[:n_val].tolist())
        for i, arr in enumerate(video_seqs):
            if i in val_indices:
                X_val_list.append(arr)
                y_val_list.extend([cls_idx] * len(arr))
            else:
                X_train_list.append(arr)
                y_train_list.extend([cls_idx] * len(arr))

    X_train = np.concatenate(X_train_list, axis=0)
    y_train = np.array(y_train_list, dtype=np.int64)
    if X_val_list:
        X_val = np.concatenate(X_val_list, axis=0)
        y_val = np.array(y_val_list, dtype=np.int64)
    else:
        X_val, y_val = X_train, y_train
    return X_train, y_train, X_val, y_val


def make_synthetic_training_data(samples_per_class=20):
    """Synthetic data ONLY for verifying training & checkpoint code in --smoke-test."""
    rng = np.random.default_rng(42)
    videos_by_class = {i: [] for i in range(len(BEHAVIOR_CLASSES))}
    for cls_idx in range(len(BEHAVIOR_CLASSES)):
        for _ in range(samples_per_class):
            seq = rng.normal(0.5, 0.05, size=(SEQUENCE_LENGTH, FEATURE_DIM)).astype(np.float32)
            if cls_idx == 1:
                seq[:, 28:32] = 0.02
                seq[:, 35] = 0.0
            elif cls_idx == 2:
                seq[:, 29] = 0.1
                seq[:, 30] = 0.1
                seq[:, 35] = 1.0
                seq[:, 36] = 1.0
            elif cls_idx == 3:
                seq[:, 28] = 0.06
                seq[:, 31] = 0.15
                seq[:, 32] = 0.15
                seq[:, 37] = 1.0
            elif cls_idx == 4:
                seq[:, 29] = 0.08
                seq[:, 30] = 0.08
                seq[:, 35] = 0.0
                seq[:, 36] = 1.0
            videos_by_class[cls_idx].append(seq[np.newaxis, ...])
    return videos_by_class


def train_model(videos_by_class, out_path: Path, epochs=35, lr=1e-3):
    torch.manual_seed(42)
    X_train_np, y_train_np, X_val_np, y_val_np = split_by_video(videos_by_class)

    # Balanced oversampling for rare classes + capped sqrt weights with label smoothing
    # so minority clips learn cleanly without creating false-positive hair-triggers.
    counts_arr = np.bincount(y_train_np, minlength=len(BEHAVIOR_CLASSES))
    target_n = int(np.median(counts_arr[counts_arr > 0])) if (counts_arr > 0).any() else 0
    if target_n > 0:
        rng_aug = np.random.default_rng(42)
        extra_x, extra_y = [X_train_np], [y_train_np]
        for cls_idx, c_val in enumerate(counts_arr):
            if 0 < c_val < target_n:
                cls_mask = y_train_np == cls_idx
                cls_x = X_train_np[cls_mask]
                need = min(int(target_n * 0.45) - int(c_val), int(c_val) * 3)
                if need > 0:
                    picks = rng_aug.integers(0, len(cls_x), size=need)
                    aug = cls_x[picks].copy()
                    aug[:, :, :24] = np.clip(
                        aug[:, :, :24] + rng_aug.normal(0.0, 0.012, size=aug[:, :, :24].shape).astype(np.float32),
                        0.0,
                        1.0,
                    )
                    extra_x.append(aug)
                    extra_y.append(np.full(need, cls_idx, dtype=np.int64))
        X_train_np = np.concatenate(extra_x, axis=0)
        y_train_np = np.concatenate(extra_y, axis=0)

    X_train = torch.tensor(X_train_np, dtype=torch.float32)
    y_train = torch.tensor(y_train_np, dtype=torch.long)
    X_val = torch.tensor(X_val_np, dtype=torch.float32)
    y_val = torch.tensor(y_val_np, dtype=torch.long)

    # Capped sqrt inverse-frequency weights with label smoothing
    class_counts = np.bincount(y_train_np, minlength=len(BEHAVIOR_CLASSES)).astype(np.float32)
    weights = np.ones(len(BEHAVIOR_CLASSES), dtype=np.float32)
    nonzero = class_counts > 0
    if nonzero.any():
        max_c = float(class_counts[nonzero].max())
        weights[nonzero] = np.clip(np.sqrt(max_c / class_counts[nonzero]), 1.0, 2.5)
    criterion = nn.CrossEntropyLoss(weight=torch.tensor(weights, dtype=torch.float32), label_smoothing=0.05)

    loader = DataLoader(TensorDataset(X_train, y_train), batch_size=min(32, len(X_train)), shuffle=True)
    model = BehaviorPoseLSTM(input_dim=FEATURE_DIM, num_classes=len(BEHAVIOR_CLASSES))
    optimizer = torch.optim.Adam(model.parameters(), lr=lr, weight_decay=2e-4)

    best_acc = -1.0
    best_state = None
    best_preds = None

    for epoch in range(1, epochs + 1):
        model.train()
        total_loss = 0.0
        for bx, by in loader:
            optimizer.zero_grad()
            logits = model(bx)
            loss = criterion(logits, by)
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item()) * len(bx)

        model.eval()
        with torch.no_grad():
            val_preds = model(X_val).argmax(dim=1)
            val_acc = float((val_preds == y_val).float().mean().item())
            val_preds_np = val_preds.numpy()
            cls_recalls = []
            for ci in range(len(BEHAVIOR_CLASSES)):
                cmask = y_val_np == ci
                if cmask.any():
                    cls_recalls.append(float((val_preds_np[cmask] == ci).mean()))
            macro_acc = float(np.mean(cls_recalls)) if cls_recalls else val_acc

        if macro_acc >= best_acc:
            best_acc = macro_acc
            best_state = {k: v.clone() for k, v in model.state_dict().items()}
            best_preds = val_preds_np

        if epoch == 1 or epoch % 5 == 0 or epoch == epochs:
            print(
                f"Epoch {epoch:02d}/{epochs} | loss={total_loss / len(X_train):.4f} | "
                f"val_acc={val_acc * 100:.1f}% | macro={macro_acc * 100:.1f}% (best={best_acc * 100:.1f}%)",
                flush=True,
            )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(
        {
            "state_dict": best_state or model.state_dict(),
            "classes": BEHAVIOR_CLASSES,
            "feature_dim": FEATURE_DIM,
            "sequence_length": SEQUENCE_LENGTH,
            "best_val_acc": round(best_acc, 4),
            "trained_classes": [BEHAVIOR_CLASSES[i] for i in range(len(BEHAVIOR_CLASSES)) if class_counts[i] > 0],
        },
        out_path,
    )
    print(f"Saved trained Pose-LSTM weights to {out_path} (best val_acc={best_acc * 100:.1f}%)", flush=True)

    if best_preds is not None:
        print("Per-class validation accuracy:", flush=True)
        for cls_idx, cls_name in enumerate(BEHAVIOR_CLASSES):
            mask = y_val_np == cls_idx
            if mask.any():
                acc = float((best_preds[mask] == cls_idx).mean()) * 100.0
                print(f"  - {cls_name}: {acc:.1f}% ({int(mask.sum())} val sequences)", flush=True)
            else:
                print(f"  - {cls_name}: skipped (0 clips)", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Train StoreGuard Pose-LSTM Behavior Model")
    parser.add_argument(
        "--dataset",
        default=str(Path(__file__).resolve().parent / "datasets" / "behavior_clips"),
        help="Root folder containing the 4 behavior class subdirectories",
    )
    parser.add_argument("--epochs", type=int, default=35)
    parser.add_argument("--frame-step", type=int, default=4, help="Extract every Nth video frame (default 4)")
    parser.add_argument("--out", default="", help="Output .pt checkpoint path")
    parser.add_argument("--smoke-test", action="store_true", help="Verify training pipeline on synthetic data into a temp path")
    args = parser.parse_args()

    paths = default_model_paths()
    out_path = Path(args.out) if args.out else paths["lstm_model"]

    if args.smoke_test:
        tmp_out = paths["models_dir"] / "_smoke_test_pose_lstm.pt"
        videos_by_class = make_synthetic_training_data()
        train_model(videos_by_class, tmp_out, epochs=10)
        ckpt = torch.load(tmp_out, map_location="cpu", weights_only=True)
        assert ckpt["classes"] == BEHAVIOR_CLASSES
        tmp_out.unlink(missing_ok=True)
        print("[Smoke Test] Pose-LSTM training and checkpoint load verified.")
        return

    pose_model = load_yolo_with_cache(paths["pose_model"])
    obj_model = load_yolo_with_cache(paths["obj_model"])
    dataset_dir = Path(args.dataset)
    cache_path = dataset_dir.parent / "feature_cache.npz"

    videos_by_class, counts = build_video_dataset(
        dataset_dir, pose_model, obj_model, cache_path, frame_step=max(1, args.frame_step)
    )

    print("Dataset summary:", counts, flush=True)
    present_classes = [i for i, seqs in videos_by_class.items() if len(seqs) > 0]
    total_seqs = sum(c["sequences"] for c in counts.values())
    if len(present_classes) < 2 or total_seqs < 8:
        raise SystemExit(
            "Not enough labeled video clips yet. Add .mp4 clips into at least two folders under "
            f"{dataset_dir} ({', '.join(BEHAVIOR_CLASSES)})."
        )

    train_model(videos_by_class, out_path, epochs=args.epochs)


if __name__ == "__main__":
    main()
