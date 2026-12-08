FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 TRUST_PROXY=1
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js jokes.js backup.js ./
COPY public ./public
RUN mkdir data && chown node:node data
USER node
EXPOSE 3100
CMD ["node", "server.js"]

# CC Pejman GOHARI @ ORBii · https://orbii.fr
