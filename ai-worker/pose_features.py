"""
Shared YOLOv8-Pose + YOLOv8-Object multi-modal feature extractor for StoreGuard AI
behavior classification.

Classes:
  0: normal_browsing    (NO alert - looking at shelf / holding product)
  1: putting_in_basket  (NO alert - placing item into store basket/cart)
  2: bag_concealment    (ALERT    - putting or trying to put item into personal bag)
  3: opening_wrapper    (ALERT    - opening chips/chocolate wrapper in aisle)
  4: pocket_theft       (ALERT    - putting or concealing item into pocket/clothing)
"""

from pathlib import Path
import cv2
import numpy as np

BEHAVIOR_CLASSES = [
    "normal_browsing",
    "putting_in_basket",
    "bag_concealment",
    "opening_wrapper",
    "pocket_theft",
]
ALERT_CLASSES = {"bag_concealment", "opening_wrapper", "pocket_theft"}
CLASS_LABELS_HUMAN = {
    "normal_browsing": "Normal browsing",
    "putting_in_basket": "Placing item in basket",
    "bag_concealment": "Possible bag concealment",
    "opening_wrapper": "Possible wrapper opening (snacks/chocolates)",
    "pocket_theft": "Possible pocket concealment",
}

BAG_CLASS_NAMES = {"backpack", "handbag", "suitcase"}
ITEM_CLASS_NAMES = {"bottle", "wine glass", "cup", "cell phone", "book", "scissors", "knife", "apple", "orange", "banana", "sandwich", "cake", "donut"}

# 12 upper/mid keypoints: nose(0), l_shoulder(5), r_shoulder(6), l_elbow(7), r_elbow(8),
# l_wrist(9), r_wrist(10), l_hip(11), r_hip(12), l_eye(1), r_eye(2), l_knee(13) -> 12*2=24
# + 14 engineered motion/proximity/object-context features = 38 features per frame
KEYPOINT_INDICES = [0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13]
FEATURE_DIM = 38
SEQUENCE_LENGTH = 24


def _dist(p1, p2) -> float:
    return float(np.hypot(p1[0] - p2[0], p1[1] - p2[1]))


def _point_near_box(pt, box, pad=0.12) -> float:
    """Return 1.0 if normalized pt is inside/near normalized box, else 0.0."""
    x, y = pt
    x1, y1, x2, y2 = box
    if (x1 - pad) <= x <= (x2 + pad) and (y1 - pad) <= y <= (y2 + pad):
        return 1.0
    return 0.0


def extract_frame_features(
    frame: np.ndarray,
    pose_model,
    obj_model=None,
    prev_wrists: tuple[np.ndarray, np.ndarray] | None = None,
) -> tuple[np.ndarray | None, tuple[np.ndarray, np.ndarray] | None, np.ndarray]:
    """
    Extract a 38-dim normalized pose + object-context vector for the primary person
    in `frame`, plus annotated preview frame.
    """
    h, w = frame.shape[:2]
    annotated = frame.copy()

    pose_res = pose_model.predict(frame, conf=0.40, verbose=False)
    if not pose_res or len(pose_res[0].boxes) == 0 or pose_res[0].keypoints is None:
        return None, prev_wrists, annotated

    boxes_xyxy = pose_res[0].boxes.xyxy.cpu().numpy()
    boxes_conf = pose_res[0].boxes.conf.cpu().numpy()
    kpts_xy = pose_res[0].keypoints.xy.cpu().numpy()
    kpts_conf = pose_res[0].keypoints.conf.cpu().numpy() if pose_res[0].keypoints.conf is not None else np.ones(kpts_xy.shape[:2])

    # Pick largest/most prominent person box
    areas = (boxes_xyxy[:, 2] - boxes_xyxy[:, 0]) * (boxes_xyxy[:, 3] - boxes_xyxy[:, 1])
    best_idx = int(np.argmax(areas * np.clip(boxes_conf, 0.1, 1.0)))
    px1, py1, px2, py2 = boxes_xyxy[best_idx]
    pw = max(1.0, float(px2 - px1))
    ph = max(1.0, float(py2 - py1))

    person_kpts = kpts_xy[best_idx]
    person_kconf = kpts_conf[best_idx]

    valid_kpts = sum(1 for idx in KEYPOINT_INDICES if idx < len(person_kpts) and person_kconf[idx] > 0.20)
    if valid_kpts < 5 or pw < 35 or ph < 60:
        return None, prev_wrists, annotated

    cv2.rectangle(annotated, (int(px1), int(py1)), (int(px2), int(py2)), (91, 211, 130), 2)

    # Normalize keypoints relative to person bounding box (0..1)
    norm_kpts = {}
    flat_coords = []
    for idx in KEYPOINT_INDICES:
        if idx < len(person_kpts) and person_kconf[idx] > 0.15:
            nx = float((person_kpts[idx][0] - px1) / pw)
            ny = float((person_kpts[idx][1] - py1) / ph)
            cx, cy = int(person_kpts[idx][0]), int(person_kpts[idx][1])
            cv2.circle(annotated, (cx, cy), 3, (63, 180, 243), -1)
        else:
            # Place out-of-frame lower-body keypoints at hip/knee baseline instead of chest center
            nx = 0.5
            ny = 0.90 if idx in (11, 12, 13) else 0.5
        norm_kpts[idx] = np.array([nx, ny], dtype=np.float32)
        flat_coords.extend([nx, ny])

    nose = norm_kpts[0]
    l_wrist = norm_kpts[9]
    r_wrist = norm_kpts[10]
    l_hip = norm_kpts[11]
    r_hip = norm_kpts[12]
    hip_center = (l_hip + r_hip) / 2.0

    # Wrist velocities across consecutive frames
    if prev_wrists is not None:
        lw_vel = l_wrist - prev_wrists[0]
        rw_vel = r_wrist - prev_wrists[1]
    else:
        lw_vel = np.zeros(2, dtype=np.float32)
        rw_vel = np.zeros(2, dtype=np.float32)

    # Spatial posture cues:
    # - wrists close together near chest/mouth -> wrapper opening
    # - wrist near hip/side -> bag or pocket reach
    wrist_to_wrist = _dist(l_wrist, r_wrist)
    lw_to_hip = _dist(l_wrist, hip_center)
    rw_to_hip = _dist(r_wrist, hip_center)
    lw_to_nose = _dist(l_wrist, nose)
    rw_to_nose = _dist(r_wrist, nose)
    person_height_ratio = float(ph / max(1.0, float(h)))
    person_aspect = float(pw / ph)

    # Object context (bags & small retail items) normalized to person box
    bag_near_wrist = 0.0
    item_near_wrist = 0.0
    item_between_hands = 0.0
    if obj_model is not None:
        obj_res = obj_model.predict(frame, conf=0.25, verbose=False)
        if obj_res and len(obj_res[0].boxes) > 0:
            names = obj_res[0].names or {}
            for ob in obj_res[0].boxes:
                cls_name = str(names.get(int(ob.cls[0]), ""))
                ox1, oy1, ox2, oy2 = ob.xyxy[0].cpu().numpy()
                nb = [
                    float((ox1 - px1) / pw),
                    float((oy1 - py1) / ph),
                    float((ox2 - px1) / pw),
                    float((oy2 - py1) / ph),
                ]
                if cls_name in BAG_CLASS_NAMES:
                    cv2.rectangle(annotated, (int(ox1), int(oy1)), (int(ox2), int(oy2)), (63, 180, 243), 2)
                    if _point_near_box(l_wrist, nb) or _point_near_box(r_wrist, nb):
                        bag_near_wrist = 1.0
                elif cls_name in ITEM_CLASS_NAMES:
                    if _point_near_box(l_wrist, nb) or _point_near_box(r_wrist, nb):
                        item_near_wrist = 1.0
                    if _point_near_box((l_wrist + r_wrist) / 2.0, nb, pad=0.18):
                        item_between_hands = 1.0

    extra = [
        float(lw_vel[0]),
        float(lw_vel[1]),
        float(rw_vel[0]),
        float(rw_vel[1]),
        wrist_to_wrist,
        lw_to_hip,
        rw_to_hip,
        lw_to_nose,
        rw_to_nose,
        person_height_ratio,
        person_aspect,
        bag_near_wrist,
        item_near_wrist,
        item_between_hands,
    ]
    vec = np.array(flat_coords + extra, dtype=np.float32)
    return vec, (l_wrist, r_wrist), annotated


def default_model_paths(base_dir: Path | None = None):
    root = base_dir or Path(__file__).resolve().parent
    models_dir = root / "models"
    return {
        "models_dir": models_dir,
        "pose_model": models_dir / "yolov8n-pose.pt",
        "obj_model": models_dir / "yolov8n.pt",
        "lstm_model": models_dir / "shoplifting_pose_lstm.pt",
    }
