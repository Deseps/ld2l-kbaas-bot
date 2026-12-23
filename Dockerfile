FROM node:20-alpine

WORKDIR /app
COPY server.js ./
COPY drivers ./drivers

RUN mkdir -p /data && chown -R node:node /app /data
USER node

ENV KB_PORT=8200
ENV KB_DRIVER=mock
ENV KB_STATE_FILE=/data/state.json

EXPOSE 8200

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${KB_PORT}/health | grep -q '"ok":true' || exit 1

CMD ["node", "server.js"]
