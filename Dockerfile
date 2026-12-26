# The tracker app as one container, for a server (README, "On a server"). Everything it downloads on first use
# elsewhere is fetched here, so a start needs no network: ffmpeg, yt-dlp, the OCR model and the Pokémon icons.
#   docker build -t poke-cal-tracker .
#   docker run -p 8080:8080 -v tracker-data:/data -e POKECAL_HOSTS=tracker.example -e POKECAL_PASSWORD=… poke-cal-tracker
FROM node:22-bookworm-slim

# git: npm fetches PokéCal, a git dependency. yt-dlp comes from PyPI: Debian's package is too old for YouTube.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg git ca-certificates python3 pipx \
 && rm -rf /var/lib/apt/lists/* \
 && PIPX_HOME=/opt/pipx PIPX_BIN_DIR=/usr/local/bin pipx install yt-dlp

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .

# Model and icons go into the image, where the app looks for them; battles go to /data, which a volume keeps.
ENV XDG_CACHE_HOME=/opt/cache
RUN npm run models && npm run icons \
 && mkdir -p /data && chown -R node:node /opt/cache

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
EXPOSE 8080
VOLUME /data
# POKECAL_HOSTS (the name it is reached under) and POKECAL_PASSWORD come from the host; without them it does not start.
# A host mounts its volume owned by root, so /data is handed to the user the app runs as at each start.
CMD ["sh", "-c", "chown node:node /data && exec setpriv --reuid=node --regid=node --init-groups node ui/server.mjs --no-open --sessions /data/sessions --max-upload-gb 2"]
