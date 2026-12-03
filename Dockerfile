ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine
WORKDIR /usr/src/app
# Install production dependencies only (V17)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# TODO(V17): CI writes config.js, secrets included, into the image. To fix, pass
# the secrets in from AWS Secrets Manager (see deploy/production.config.js).
# TODO(V17): still runs as root on port 80. To fix, add `USER node`, listen on
# 8080, and change the ECS task's containerPort and the target group to 8080.
EXPOSE 80
CMD ["node", "index.js", "80"]
