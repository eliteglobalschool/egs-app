#!/bin/sh
# Build app.js and stamp a new version on index.html so browsers always load the newest files
NODE_PATH=/tmp/fbt/node_modules /tmp/fbt/node_modules/.bin/esbuild src/main.js --bundle --format=esm --minify --target=es2020 --outfile=app.js
V=$(date +%s)
sed -i -E "s#href=\"app.css(\?v=[0-9]+)?\"#href=\"app.css?v=$V\"#; s#src=\"app.js(\?v=[0-9]+)?\"#src=\"app.js?v=$V\"#" index.html
