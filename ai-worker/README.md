# StoreGuard AI — Video Processing & Detection Workers

This folder contains:
1. **`train_pose_lstm.py` + `pose_features.py` + `pose_lstm_worker.py`** — Multi-class **YOLOv8-Pose + PyTorch LSTM** behavior classifier trained for 4 exact store classes:
   - `normal_browsing` *(NO alert — looking at products)*
   - `putting_in_basket` *(NO alert — placing items into a basket/cart)*
   - `bag_concealment` *(ALERT — picking a good and putting/trying to put it in a personal bag)*
   - `opening_wrapper` *(ALERT — kids/shoppers opening chips/chocolate wrappers)*
2. **`yolo_worker.py`** — YOLOv8 (`ultralytics` + OpenCV) detector & `--bridge` engine. Automatically uses `models/shoplifting_pose_lstm.pt` once trained (and in heuristic fallback mode, only flags bag interactions — never plain browsing).
3. **`opencv_worker.py`** — Python 3.12 + OpenCV (`cv2`) motion/contour detection worker supporting RTSP, HTTP, webcam index (`0`), video files, and `--simulate` mode.
4. **`worker.js`** — Zero-dependency Node.js CLI worker (`npm run worker`) that polls an HTTP/MJPEG camera feed or runs in `--simulate` mode.
5. **`worker_template.py`** — Reference helper used by the Python workers to post detections to `POST /api/pipeline/incidents`.

## Training Your Custom Pose-LSTM Behavior Model
1. Add short `.mp4` video clips (3–15s each, ideally 20–50 clips per class) into:
   - `ai-worker/datasets/behavior_clips/normal_browsing/`
   - `ai-worker/datasets/behavior_clips/putting_in_basket/`
   - `ai-worker/datasets/behavior_clips/bag_concealment/`
   - `ai-worker/datasets/behavior_clips/opening_wrapper/`
2. Train the weights:
   ```powershell
   .\ai-worker\.venv\Scripts\python.exe .\ai-worker\train_pose_lstm.py --epochs 30
   ```
   This saves `ai-worker/models/shoplifting_pose_lstm.pt`, which both `pose_lstm_worker.py` and the backend's **Use YOLOv8 AI** mode automatically load.

## Python YOLOv8 Worker (with `ai-worker/.venv`)
```powershell
# Simulated YOLOv8 inference test
.\ai-worker\.venv\Scripts\python.exe .\ai-worker\yolo_worker.py --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --simulate

# Live RTSP camera or device webcam (index 0)
.\ai-worker\.venv\Scripts\python.exe .\ai-worker\yolo_worker.py --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --camera <CAMERA_ID> --source rtsp://user:pass@192.168.1.105:554/stream1

# With your own custom-trained shoplifting .pt weights:
.\ai-worker\.venv\Scripts\python.exe .\ai-worker\yolo_worker.py --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --model .\ai-worker\models\best.pt --custom-model --source rtsp://...
```

## Python OpenCV Worker (with `ai-worker/.venv`)
```powershell
# Simulated OpenCV frame + bounding box detection test
.\ai-worker\.venv\Scripts\python.exe .\ai-worker\opencv_worker.py --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --simulate

# Live RTSP camera or device webcam (index 0)
.\ai-worker\.venv\Scripts\python.exe .\ai-worker\opencv_worker.py --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --camera <CAMERA_ID> --source rtsp://user:pass@192.168.1.105:554/stream1
```

## Node.js CLI Worker
```bash
node ai-worker/worker.js --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --simulate
node ai-worker/worker.js --url http://127.0.0.1:3000 --key <PIPELINE_KEY> --camera <CAMERA_ID> --source http://192.168.1.105:8080/shot.jpg
```
