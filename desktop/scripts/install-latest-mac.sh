#!/usr/bin/env bash
# Update this checkout to origin/main, build MacBox.app, back up the installed
# app and replace it. macOS only.
#
#   npm --prefix desktop run install:mac
#   npm --prefix desktop run install:mac -- --dry-run       build only, leave /Applications alone
#   npm --prefix desktop run install:mac -- --allow-local   package this checkout even if it differs from origin/main
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_NAME="MacBox.app"
INSTALLED_APP="/Applications/$APP_NAME"
BUILT_APP="$REPO_ROOT/desktop/release/mac-arm64/$APP_NAME"
BACKUP_ROOT="$HOME/Library/Application Support/MacBoxBackups"
APP_PROCESS="$INSTALLED_APP/Contents/MacOS/MacBox"
DEPENDENCY_STAMP="$REPO_ROOT/desktop/release/.package-lock.sha256"

dry_run=false
allow_local=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=true ;;
    --allow-local) allow_local=true ;;
    *)
      echo "Unknown option: $arg" >&2
      sed -n '2,7p' "${BASH_SOURCE[0]}" >&2
      exit 2
      ;;
  esac
done

step() { printf '\n==> %s\n' "$1"; }

app_pids() { pgrep -f "$APP_PROCESS" || true; }

asar_sha() { shasum -a 256 "$1/Contents/Resources/app.asar" | cut -d ' ' -f1; }

# Bring the current branch up to origin/main, then confirm the checkout really
# is that code, so an unmerged branch or stray edit cannot end up installed.
update_checkout() {
  step "Updating to origin/main"
  git -C "$REPO_ROOT" fetch origin main
  if git -C "$REPO_ROOT" merge-base --is-ancestor HEAD origin/main; then
    git -C "$REPO_ROOT" merge --ff-only origin/main
  fi
  if "$allow_local"; then
    echo "Packaging the current checkout as is (--allow-local)."
    return
  fi
  if ! git -C "$REPO_ROOT" diff --quiet origin/main ||
    [ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]; then
    echo "This checkout differs from origin/main, so it was not packaged." >&2
    git -C "$REPO_ROOT" status --short >&2
    echo "Commit and merge the work first, or pass --allow-local to package it as is." >&2
    exit 1
  fi
  echo "Building $(git -C "$REPO_ROOT" rev-parse --short origin/main) on $(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)."
}

# Dependencies only change when the lockfile does, so install just for that.
install_dependencies() {
  local lock_sha
  lock_sha="$(shasum -a 256 "$REPO_ROOT/desktop/package-lock.json" | cut -d ' ' -f1)"
  if [ ! -d "$REPO_ROOT/desktop/node_modules" ] ||
    [ "$(cat "$DEPENDENCY_STAMP" 2>/dev/null)" != "$lock_sha" ]; then
    step "Installing dependencies"
    npm --prefix "$REPO_ROOT/desktop" ci
    mkdir -p "$(dirname "$DEPENDENCY_STAMP")"
    echo "$lock_sha" > "$DEPENDENCY_STAMP"
  fi
}

package_app() {
  step "Building $APP_NAME"
  npm --prefix "$REPO_ROOT/desktop" run package:mac
  if [ ! -f "$BUILT_APP/Contents/Resources/app.asar" ]; then
    echo "$BUILT_APP was not produced." >&2
    exit 1
  fi
}

# Ask the running app to quit so it saves its state. Never force it.
quit_app() {
  if [ -z "$(app_pids)" ]; then
    was_running=false
    return
  fi
  was_running=true
  step "Quitting $APP_NAME"
  osascript -e 'tell application id "com.macbox.desktop" to quit'
  local waited=0
  while [ -n "$(app_pids)" ]; do
    if [ "$waited" -ge 30 ]; then
      echo "MacBox is still running, so nothing was replaced." >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

install_app() {
  step "Installing to $INSTALLED_APP"
  local backup_dir="$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)"
  if [ -d "$INSTALLED_APP" ]; then
    mkdir -p "$backup_dir"
    mv "$INSTALLED_APP" "$backup_dir/$APP_NAME"
    # The new build may migrate this file on first launch.
    if [ -f "$HOME/.macbox/desktop-state.json" ]; then
      cp -p "$HOME/.macbox/desktop-state.json" "$backup_dir/desktop-state.json"
    fi
    echo "Previous app and state kept in $backup_dir"
  fi
  if ! ditto "$BUILT_APP" "$INSTALLED_APP"; then
    # Put the previous app back rather than leave the machine without one.
    if [ -d "$backup_dir/$APP_NAME" ]; then
      mv "$backup_dir/$APP_NAME" "$INSTALLED_APP"
    fi
    echo "Copying the new app failed; the previous app was put back." >&2
    exit 1
  fi
  local built_sha installed_sha
  built_sha="$(asar_sha "$BUILT_APP")"
  installed_sha="$(asar_sha "$INSTALLED_APP")"
  if [ "$built_sha" != "$installed_sha" ]; then
    echo "The installed app does not match the build ($installed_sha)." >&2
    exit 1
  fi
}

relaunch_app() {
  if ! "$was_running"; then
    echo "MacBox was not running, so it was not started."
    return
  fi
  step "Relaunching MacBox"
  open "$INSTALLED_APP"
  local waited=0
  while [ -z "$(app_pids)" ]; do
    if [ "$waited" -ge 15 ]; then
      echo "MacBox did not start within 15 seconds." >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  echo "Running as pid $(app_pids | head -1)"
}

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This script installs the macOS app only." >&2
  exit 1
fi

was_running=false
update_checkout
install_dependencies
package_app

if "$dry_run"; then
  echo "Dry run: built $BUILT_APP and left $INSTALLED_APP untouched."
  exit 0
fi

quit_app
install_app
relaunch_app

step "Installed"
echo "Build: $(asar_sha "$INSTALLED_APP")"
