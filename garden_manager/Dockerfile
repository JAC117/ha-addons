FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /opt/garden_manager

COPY requirements.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements.txt

COPY run.sh ./
COPY app ./app
RUN chmod +x run.sh

EXPOSE 8099
CMD ["./run.sh"]
