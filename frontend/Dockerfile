FROM node:20-alpine as build

WORKDIR /app

# git reads the release metadata for the admin "Wersja" page; it stays in the build stage only.
RUN apk add --no-cache git

COPY package*.json ./
RUN npm ci

COPY . .
# The repository's .git comes from the planqr-git build context set in docker-compose.yml.
COPY --from=planqr-git . /tmp/planqr.git

RUN PLANQR_GIT_DIR=/tmp/planqr.git npm run build

FROM nginx:alpine

COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY docker-entrypoint.d/40-generate-runtime-config.sh /docker-entrypoint.d/40-generate-runtime-config.sh

# Create directory for certificates - they will be mounted here
RUN mkdir -p /etc/nginx/certs
RUN chmod +x /docker-entrypoint.d/40-generate-runtime-config.sh

EXPOSE 443

CMD ["nginx", "-g", "daemon off;"]
