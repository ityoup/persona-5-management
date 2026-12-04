FROM node:20-alpine
WORKDIR /app
COPY server/package.json ./server/
RUN cd server && npm install --omit=dev && npm cache clean --force
COPY server/server.js ./server/
COPY www ./www
ENV NODE_ENV=production PORT=8080 WWW_DIR=/app/www
EXPOSE 8080
USER node
CMD ["node", "server/server.js"]
