#!/bin/sh
# Deploy OpenMos — always through the guard.
# scripts/check.mjs validates stylesheet structure and script syntax
# first; a failure stops the deploy before anything ships.
#
# Release identity is YY.MM.DD.x in Asia/Singapore, separate from BUILD_ID.
# BUILD_ID stays the git short hash and remains the asset cache key.
# RELEASE_VERSION, BUILD_ID, and DEPLOYED_AT may be passed in. A tarball
# deploy has no .git and must not fail just because git is missing.
# After wrangler and sync-admin both succeed, tag v$RELEASE_VERSION and
# push it. Preview and branch builds must not run this script; they do
# not take a number. A failed deploy does not tag, so the number is not
# consumed.
#
# "$@" is appended to wrangler as the caller passed it. If "$@" already
# contains --tag, wrangler sees two --tag flags. That conflict is the
# caller's responsibility.
set -e
cd "$(dirname "$0")/.."
node scripts/check.mjs

has_git=0
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  has_git=1
fi

if [ "$has_git" = 1 ]; then
  dirty=$(git status --porcelain) || {
    echo "ERROR: git status failed; refuse to deploy" >&2
    exit 1
  }
  if [ -n "$dirty" ]; then
    if [ "${ALLOW_DIRTY_DEPLOY:-}" != "1" ]; then
      echo "ERROR: working tree is dirty; refuse to deploy. Set ALLOW_DIRTY_DEPLOY=1 to override." >&2
      exit 1
    fi
    echo "WARN: working tree is dirty; continuing because ALLOW_DIRTY_DEPLOY=1" >&2
  fi
  remote_branches=$(git branch -r --contains HEAD) || {
    echo "ERROR: could not check whether HEAD is on a remote branch; refuse to deploy" >&2
    exit 1
  }
  if ! printf '%s\n' "$remote_branches" | grep -q '[^[:space:]]'; then
    if [ "${ALLOW_DIRTY_DEPLOY:-}" != "1" ]; then
      echo "ERROR: HEAD is not contained in any remote branch; refuse to deploy. Set ALLOW_DIRTY_DEPLOY=1 to override." >&2
      exit 1
    fi
    echo "WARN: HEAD is not on any remote branch; continuing because ALLOW_DIRTY_DEPLOY=1" >&2
  fi
fi

if [ -z "${RELEASE_VERSION:-}" ]; then
  RELEASE_VERSION=$(node scripts/release-version.mjs) || {
    echo "ERROR: failed to compute RELEASE_VERSION" >&2
    exit 1
  }
fi
# Reject anything that is not YY.MM.DD.x so a bad override cannot be tagged.
if ! printf '%s\n' "$RELEASE_VERSION" | grep -E -q '^[0-9]{2}\.(0[1-9]|1[0-2])\.(0[1-9]|[12][0-9]|3[01])\.[1-9][0-9]*$'; then
  echo "ERROR: RELEASE_VERSION '${RELEASE_VERSION}' is not YY.MM.DD.x" >&2
  exit 1
fi

if [ -z "${BUILD_ID:-}" ]; then
  if [ "$has_git" = 1 ]; then
    BUILD_ID=$(git rev-parse --short HEAD) || {
      echo "ERROR: git rev-parse failed; refuse to deploy" >&2
      exit 1
    }
  else
    echo "WARN: no git metadata; BUILD_ID falls back to dev" >&2
    BUILD_ID=dev
  fi
fi

if [ -z "${DEPLOYED_AT:-}" ]; then
  DEPLOYED_AT=$(TZ=Asia/Singapore date -Iseconds) || {
    echo "ERROR: could not format Singapore time for DEPLOYED_AT" >&2
    exit 1
  }
fi

# No `exec` on the wrangler line: the shell has to survive the deploy so
# the admin alignment below can run afterwards.
# wrangler splits --var on the first colon and keeps the rest, so the
# colons and offset inside DEPLOYED_AT stay in the value.
npx wrangler deploy \
  --var "BUILD_ID:${BUILD_ID}" \
  --var "APP_VERSION:${RELEASE_VERSION}" \
  --var "DEPLOYED_AT:${DEPLOYED_AT}" \
  --tag "v${RELEASE_VERSION}" \
  "$@"

# Admin alignment (admin-init design): when both secrets are present in
# the environment, align the administrator row after deploying. Skipped
# when they are absent.
if [ -n "${ADMIN_USERNAME:-}" ] && [ -n "${ADMIN_PASSWORD:-}" ]; then
  echo "== sync-admin =="
  node scripts/sync-admin.mjs || { echo "sync-admin FAILED" >&2; exit 1; }
fi

tag="v${RELEASE_VERSION}"
if [ "$has_git" != 1 ] || [ "${SKIP_RELEASE_TAG:-}" = "1" ]; then
  if [ "${SKIP_RELEASE_TAG:-}" = "1" ]; then
    echo "SKIP_RELEASE_TAG=1: skipped git tag ${tag}"
  else
    echo "no .git: skipped git tag ${tag}. Tag v${RELEASE_VERSION} from a checkout after this production deploy succeeds."
  fi
else
  head=$(git rev-parse HEAD) || {
    echo "ERROR: deploy succeeded but git rev-parse HEAD failed. Tag ${tag} was NOT created." >&2
    exit 1
  }
  if git rev-parse -q --verify "refs/tags/${tag}" >/dev/null 2>&1; then
    existing=$(git rev-parse "refs/tags/${tag}^{commit}") || {
      echo "ERROR: deploy succeeded but tag ${tag} does not point at a commit." >&2
      exit 1
    }
    if [ "$existing" != "$head" ]; then
      echo "ERROR: tag ${tag} already exists and points at ${existing}, not HEAD ${head}. Refusing to move it." >&2
      exit 1
    fi
    echo "tag ${tag} already points at HEAD; not recreating"
  else
    git tag "${tag}" HEAD || {
      echo "ERROR: deploy succeeded but creating tag ${tag} failed. The production number was NOT reserved." >&2
      exit 1
    }
  fi
  if ! GIT_TERMINAL_PROMPT=0 git push origin "${tag}"; then
    echo "ERROR: deploy succeeded but pushing tag ${tag} failed. The production number was NOT reserved on the remote." >&2
    exit 1
  fi
fi
