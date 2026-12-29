FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    HOST=0.0.0.0 \
    PORT=7860 \
    TRUST_PROXY=true \
    COOKIE_SECURE=true \
    YOLO_VERBOSE=False

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    python3-pip \
    ffmpeg \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Node.js dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Set up Python 3 AI worker virtual environment matching src/services/yoloBridge.js
COPY ai-worker/requirements.txt ./ai-worker/requirements.txt
RUN python3 -m venv /app/ai-worker/.venv \
    && /app/ai-worker/.venv/bin/pip install --no-cache-dir --upgrade pip \
    && /app/ai-worker/.venv/bin/pip install --no-cache-dir \
       --index-url https://download.pytorch.org/whl/cpu \
       torch==2.5.1 torchvision==0.20.1 \
    && /app/ai-worker/.venv/bin/pip install --no-cache-dir -r /app/ai-worker/requirements.txt

# Copy application source (includes trained ai-worker/models/shoplifting_pose_lstm.pt)
COPY server.js ./
COPY src ./src
COPY public ./public
COPY ai-worker ./ai-worker

# Pre-create data/ and writable Ultralytics cache directory
RUN mkdir -p /app/data/evidence /app/ai-worker/.ultralytics \
    && chmod -R 777 /app/data /app/ai-worker/.ultralytics /app/ai-worker/models

EXPOSE 7860

CMD ["node", "server.js"]
