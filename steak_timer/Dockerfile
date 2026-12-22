# Home Assistant's Alpine base image (includes s6-overlay and bashio).
# Swap "latest" for a version tag if you want fully reproducible builds.
FROM ghcr.io/home-assistant/base:latest

RUN apk add --no-cache python3

COPY app /app
COPY run.sh /
RUN chmod a+x /run.sh

CMD [ "/run.sh" ]
