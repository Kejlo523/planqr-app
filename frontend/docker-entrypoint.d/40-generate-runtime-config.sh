#!/bin/sh
set -eu

envsubst '${ZUT_PLAN_BASE_URL}' \
  < /usr/share/nginx/html/config.template.js \
  > /usr/share/nginx/html/config.js

# The Nginx worker must be able to serve this public file under a restrictive umask.
chmod 0644 /usr/share/nginx/html/config.js
