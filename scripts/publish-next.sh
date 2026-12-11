#!/bin/bash
set -e

# Publish a next release with version format: {STABLE}-next.{BUILD_NUM}
# This script is intended to run on every merge to main

PACKAGE_NAME="joist-orm"
REPO_URL="https://github.com/${GITHUB_REPOSITORY}.git"

# If main has moved past this commit, skip publishing, b/c the newer commit's run will publish instead. This
# also keeps our tag on main's head: GitHub won't let GITHUB_TOKEN create a tag on an older commit whose
# .github/workflows files differ from main's. (If the newer commit fails its tests, neither one publishes.)
MAIN_SHA=$(git ls-remote "$REPO_URL" refs/heads/main | cut -f1)
if [ "$MAIN_SHA" != "$GITHUB_SHA" ]; then
  echo "Skipping, b/c main has moved from ${GITHUB_SHA} to ${MAIN_SHA}, and that run will publish"
  exit 0
fi

# Get the current stable version from npm
STABLE=$(npm view "$PACKAGE_NAME" version 2>/dev/null || echo "0.0.0")
echo "Current stable version: $STABLE"

# Get the current next version from npm (if any)
CURRENT_NEXT=$(npm view "$PACKAGE_NAME" dist-tags.next 2>/dev/null || echo "")
echo "Current next version: $CURRENT_NEXT"

# The build number of npm's current next, or 0 if it's for an older stable version (or there isn't one)
NPM_NUM=0
if [ "${CURRENT_NEXT%-next.*}" = "$STABLE" ]; then
  NPM_NUM=$(echo "$CURRENT_NEXT" | grep -oP 'next\.\K\d+' || echo 0)
fi

# The highest build number in our v{STABLE}-next.N git tags. npm takes a minute or two to show a new publish,
# so a publish right after another one would reuse its version if we only asked npm, but our tags update
# immediately. I.e. npm still says next.68, but we've already tagged v{STABLE}-next.69, so we publish next.70.
TAG_NUM=$(git ls-remote --tags "$REPO_URL" "refs/tags/v${STABLE}-next.*" | grep -oP 'next\.\K\d+$' | sort -n | tail -1)
TAG_NUM=${TAG_NUM:-0}

# Publish one past the highest build number that either one knows about
NEXT_NUM=$(( (NPM_NUM > TAG_NUM ? NPM_NUM : TAG_NUM) + 1 ))

VERSION="${STABLE}-next.${NEXT_NUM}"
echo "Publishing version: $VERSION"

# Update all package versions
yarn workspaces foreach -v --all exec npm pkg set version="$VERSION"

# Publish all packages with the 'next' tag
yarn workspaces foreach -v --all --no-private npm publish --tag next --tolerate-republish

# Push a git tag using the GitHub Actions GITHUB_TOKEN over HTTPS. The packages are already published by now,
# so a failed tag push is only a warning, b/c failing the job wouldn't undo the publish.
TAG="v${VERSION}"
git tag "$TAG"
if ! git push "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" "$TAG"; then
  echo "::warning::Published ${VERSION}, but couldn't push its ${TAG} git tag"
fi

echo "Successfully published $VERSION to the 'next' channel (tagged as $TAG)"
