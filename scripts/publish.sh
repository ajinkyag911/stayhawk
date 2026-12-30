#!/usr/bin/env bash
# Publish to the gh-pages branch as a single commit, so old prices don't pile up in its history.
#
# usage: scripts/publish.sh <checkout of gh-pages> <folder to publish> app|data
#   app   replaces everything except data/
#   data  replaces data/ only, with finder.json, places/ and, if there is one, details.json from the
#         folder
#
# The app and the data are published by different repos, possibly at the same time. A push only goes
# through if the branch is still as we found it; otherwise we start again from the new one.
set -euo pipefail

site=$1
from=$(cd "$2" && pwd)
part=$3

cd "$site"
git config user.name "hotelwatch[bot]"
git config user.email "hotelwatch[bot]@users.noreply.github.com"

for attempt in 1 2 3 4 5; do
  if ! git fetch --quiet --depth 1 origin gh-pages; then
    sleep $((attempt * 3))
    continue
  fi
  git reset --quiet --hard FETCH_HEAD
  was=$(git rev-parse HEAD)
  case $part in
    app)
      find . -mindepth 1 -maxdepth 1 ! -name .git ! -name data -exec rm -rf {} +
      (cd "$from" && tar cf - --exclude=./data .) | tar xf -
      touch .nojekyll
      ;;
    data)
      test -s "$from/finder.json"
      rm -rf data
      mkdir data
      cp -R "$from/finder.json" "$from/places" data/
      # Without it, finder.json is in the first format, which has everything.
      if [ -f "$from/details.json" ]; then cp "$from/details.json" data/; fi
      ;;
    *)
      echo "unknown part: $part" >&2
      exit 2
      ;;
  esac
  git add --all
  if git diff --cached --quiet; then
    echo "nothing changed"
    exit 0
  fi
  git commit --quiet --amend --reset-author --date=now -m "Site $(date -u +%Y-%m-%dT%H:%MZ)"
  if git push --quiet --force-with-lease=gh-pages:"$was" origin HEAD:gh-pages; then
    echo "published on attempt $attempt"
    exit 0
  fi
  sleep $((attempt * 3))
done
echo "::error::could not publish after 5 attempts"
exit 1
