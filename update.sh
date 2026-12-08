#!/usr/bin/env bash
# Leafio: apply the newest Leafio-v*.zip that sits in this folder, then commit and push.
# Use (Codespace terminal, repo root):   bash update.sh
set -e
zip=$(ls -t Leafio-v*.zip 2>/dev/null | head -1)
if [ -z "$zip" ]; then echo "No Leafio-v*.zip in this folder. Drag the zip into the file list on the left first."; exit 1; fi
ver=$(echo "$zip" | sed -E 's/^Leafio-(v[0-9.]+)\.zip$/\1/')
echo "Applying $zip ..."
rm -rf .upd_tmp && mkdir .upd_tmp
unzip -q "$zip" -d .upd_tmp
cp -r .upd_tmp/leafio/. .
rm -rf .upd_tmp "$zip"
git add -A
echo; echo "Changed files:"; git status --short
git commit -m "Leafio $ver" || { echo "Nothing changed."; exit 0; }
git push
echo; echo "Done: $ver pushed. Wait for the Cloudflare build, then hard-refresh (Ctrl+Shift+R)."
