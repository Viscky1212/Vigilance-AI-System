FROM pytorch/pytorch:2.3.0-cuda12.1-cudnn8-runtime

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY inference_worker.py .

ENV PYTHONUNBUFFERED=1
ENV KAFKA_BROKERS=kafka:9092
ENV INPUT_TOPIC=camera.frames
ENV OUTPUT_TOPIC=detection.events

CMD ["python", "inference_worker.py"]
