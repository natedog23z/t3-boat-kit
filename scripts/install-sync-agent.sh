#!/usr/bin/env bash
# Installs an optional macOS LaunchAgent that runs the kit sync once a day while the Mac is idle:
#
#   /opt/homebrew/bin/node <kit>/scripts/sync.mjs --channel <channel> --all --if-idle
#
# --if-idle makes the run exit 0 and do nothing when a T3 workflow run or a Boat sandbox is active, so an
# overnight epic is never disturbed; the agent tries again the next day. Output goes to
# ~/Library/Logs/t3-kit-sync.log.
#
#   scripts/install-sync-agent.sh [--channel stable|main] [--hour 0-23] [--minute 0-59] [--label <label>]
#                                 [--prune] [--dry-run] [--uninstall] [--help]
set -euo pipefail

LABEL="com.t3workflow.t3-kit-sync"
CHANNEL="stable"
HOUR=5
MINUTE=0
DRY_RUN=0
PRUNE_ARG=""
UNINSTALL=0
NODE_BIN="/opt/homebrew/bin/node"
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  cat <<'EOF'
Usage: scripts/install-sync-agent.sh [options]

  --channel <stable|main>  kit channel to follow (default: stable, the newest v* release tag)
  --hour <0-23>            local hour of the daily run (default: 5)
  --minute <0-59>          minute of the daily run (default: 0)
  --label <label>          LaunchAgent label (default: com.t3workflow.t3-kit-sync)
  --prune                  also prune finished worktrees, Refinery runs and ended Mission scratch when idle
  --dry-run                print the plist; write and load nothing
  --uninstall              unload and remove the LaunchAgent
  --help                   show this help
EOF
}

die() {
  echo "error: $*" >&2
  echo >&2
  usage >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --channel) [ $# -ge 2 ] || die "--channel needs a value"; CHANNEL="$2"; shift 2 ;;
    --hour) [ $# -ge 2 ] || die "--hour needs a value"; HOUR="$2"; shift 2 ;;
    --minute) [ $# -ge 2 ] || die "--minute needs a value"; MINUTE="$2"; shift 2 ;;
    --label) [ $# -ge 2 ] || die "--label needs a value"; LABEL="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --prune) PRUNE_ARG="<string>--prune</string>"; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

case "$CHANNEL" in stable|main) ;; *) die "--channel must be stable or main" ;; esac
[[ "$HOUR" =~ ^[0-9]{1,2}$ ]] && [ "$((10#$HOUR))" -le 23 ] || die "--hour must be 0-23"
[[ "$MINUTE" =~ ^[0-9]{1,2}$ ]] && [ "$((10#$MINUTE))" -le 59 ] || die "--minute must be 0-59"
[[ "$LABEL" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "--label may only contain letters, digits, '.', '_' and '-'"
HOUR=$((10#$HOUR))
MINUTE=$((10#$MINUTE))

PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/t3-kit-sync.log"
DOMAIN="gui/$(id -u)"

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  printf '%s' "$s"
}

render_plist() {
  local kit log path
  kit="$(xml_escape "$KIT_DIR")"
  log="$(xml_escape "$LOG")"
  path="$(xml_escape "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.bun/bin:$HOME/.t3/bin:$HOME/.local/bin")"
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$kit/scripts/sync.mjs</string>
    <string>--channel</string>
    <string>$CHANNEL</string>
    <string>--all</string>
    <string>--if-idle</string>$PRUNE_ARG
  </array>
  <key>WorkingDirectory</key>
  <string>$kit</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$path</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>$HOUR</integer>
    <key>Minute</key>
    <integer>$MINUTE</integer>
  </dict>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>$log</string>
  <key>StandardErrorPath</key>
  <string>$log</string>
</dict>
</plist>
EOF
}

if [ "$UNINSTALL" -eq 1 ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "would run: launchctl bootout $DOMAIN/$LABEL; rm -f $PLIST"
    exit 0
  fi
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "removed $LABEL ($PLIST); the log at $LOG is kept"
  exit 0
fi

if [ "$DRY_RUN" -eq 1 ]; then
  render_plist
  exit 0
fi

[ "$(uname -s)" = "Darwin" ] || { echo "error: LaunchAgents need macOS" >&2; exit 1; }
[ -x "$NODE_BIN" ] || { echo "error: $NODE_BIN not found (brew install node)" >&2; exit 1; }
[ -f "$KIT_DIR/scripts/sync.mjs" ] || { echo "error: $KIT_DIR/scripts/sync.mjs not found" >&2; exit 1; }

mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
tmp="$(mktemp "$PLIST.XXXXXX")"
render_plist > "$tmp"
plutil -lint "$tmp" >/dev/null
chmod 644 "$tmp"
mv "$tmp" "$PLIST"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
printf 'installed %s: daily at %02d:%02d, channel %s, log %s\n' "$LABEL" "$HOUR" "$MINUTE" "$CHANNEL" "$LOG"
echo "run it now: launchctl kickstart $DOMAIN/$LABEL   remove: $0 --uninstall"
