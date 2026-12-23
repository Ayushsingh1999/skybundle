FROM node:22-alpine
WORKDIR /app
COPY dist ./dist
COPY package.json ./
ENV PORT=8787
ENV DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "dist/index.js"]
