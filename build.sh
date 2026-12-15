#!/bin/sh
# Bundles src/ into app.js (needs: npm i firebase esbuild)
npx esbuild src/main.js --bundle --format=esm --minify --target=es2020 --outfile=app.js
