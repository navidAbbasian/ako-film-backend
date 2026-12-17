#!/bin/sh
# Post-deploy safety check for the edge cache. Run on any machine:
#   ./check.sh https://akofilm.example.ir
# Every request below uses a forged token and MUST be refused (403).
set -u
BASE=${1:?usage: ./check.sh https://your-public-domain}
H=0000000000000000000000000000000000000000
fail=0
for path in \
  "/api/play/$H/0/hls/0/0.ts?t=forged" \
  "/api/play/$H/0/hls/0/0.ts" \
  "/api/play/$H/0/raw?t=forged" \
  "/api/direct/0123456789abcdef/hls/0/0.ts?t=forged"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$path")
  if [ "$code" = "403" ]; then echo "ok   $code  $path"; else echo "FAIL $code  $path  (expected 403)"; fail=1; fi
done
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/fa")
[ "$code" = "200" ] && echo "ok   $code  /fa (site reachable)" || { echo "FAIL $code  /fa"; fail=1; }
[ $fail = 0 ] && echo "Edge looks safe." || { echo "Edge is NOT safe — do not open it to users."; exit 1; }
