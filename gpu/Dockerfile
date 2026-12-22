FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl git libegl1 libgles2 libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN git init -q /comfyui && cd /comfyui && git fetch -q --depth 1 https://github.com/Comfy-Org/ComfyUI a75193d3fb7218b5bc53d8be6f2542a6cbcc5def && git checkout -q FETCH_HEAD \
  && grep -v '^comfyui-' requirements.txt > /tmp/comfy.txt && pip install --no-cache-dir -r /tmp/comfy.txt
RUN bash -c 'curl -fsSLo segmentador.tflite https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite \
  && echo "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0  segmentador.tflite" | sha256sum -c'
RUN bash -c 'curl -fsSLo rosto.task https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task \
  && echo "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff  rosto.task" | sha256sum -c'
COPY composicao.py fill.py worker.py ./
RUN useradd -m espelho && mkdir /modelos && chown espelho /modelos
USER espelho
ENV HF_HOME=/modelos COMFYUI=/comfyui PYTHONUNBUFFERED=1
VOLUME /modelos
CMD ["python", "worker.py"]
