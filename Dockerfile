# Quaymark static app. Copies ONLY the public allowlist + the allowlist
# server — never the repo root, so .local-secrets.json, tests and video
# builds cannot enter the image even by accident.
FROM node:20-alpine
WORKDIR /app
COPY index.html styles.css app.js verify.mjs qr.mjs qr-vendor.mjs demo.json server.mjs ./
USER node
ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server.mjs"]
