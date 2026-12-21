FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl libegl1 libgles2 libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN bash -c 'curl -fsSLo segmentador.tflite https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite \
  && echo "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0  segmentador.tflite" | sha256sum -c'
COPY composicao.py worker.py ./
RUN useradd -m espelho && mkdir /modelos && chown espelho /modelos
USER espelho
ENV HF_HOME=/modelos PYTHONUNBUFFERED=1
VOLUME /modelos
CMD ["python", "worker.py"]
