#!/bin/sh
# Installs the Warden desktop app on macOS or Linux, from the latest GitHub release:
#
#   curl -fsSL https://raw.githubusercontent.com/Krishna901-srp/stellar-orbit/main/install.sh | sh
#
# macOS: Warden.app goes in ~/Applications.  Linux: Warden.AppImage goes in
# ~/.local/bin, with an entry in the applications menu. Nothing needs sudo.
# Every download is checked against the release's SHA-256 checksum.
#
# Settings (all optional): WARDEN_REPO (owner/name), WARDEN_INSTALL_DIR,
# WARDEN_SHARE_DIR (Linux menu entry and icon), WARDEN_NO_OPEN=1 (don't start it).
# WARDEN_API and WARDEN_RAW point at another server, for testing.

set -eu

main() {
  REPO="${WARDEN_REPO:-Krishna901-srp/stellar-orbit}"
  API="${WARDEN_API:-https://api.github.com}"
  RAW="${WARDEN_RAW:-https://raw.githubusercontent.com}"

  command -v curl >/dev/null 2>&1 || fail "curl is missing."

  os=$(uname -s)
  machine=$(uname -m)
  case "$machine" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "this computer's processor ($machine) isn't supported." ;;
  esac
  case "$os" in
    Linux)
      [ "$arch" = x64 ] && arch=x86_64
      suffix="-linux-$arch.AppImage"
      ;;
    Darwin) suffix="-mac-$arch.zip" ;;
    *) fail "this script is for macOS and Linux. On Windows, see the README for the PowerShell command." ;;
  esac

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM

  say "Finding the latest Warden release..."
  curl -fsSL -H "Accept: application/vnd.github+json" "$API/repos/$REPO/releases/latest" -o "$tmp/release.json" ||
    fail "couldn't reach GitHub, or no Warden release has been published yet."

  # The first download whose name ends with this computer's suffix.
  url=$(grep -o '"browser_download_url": *"[^"]*"' "$tmp/release.json" | sed 's/^.*"\(http[^"]*\)"$/\1/' |
    awk -v s="$suffix" 'length($0) >= length(s) && substr($0, length($0) - length(s) + 1) == s { print; exit }')
  [ -n "$url" ] || fail "the latest release has no download for this computer ($os, $machine)."
  tag=$(grep -o '"tag_name": *"[^"]*"' "$tmp/release.json" | head -n 1 | sed 's/^.*"\([^"]*\)"$/\1/')

  name=$(basename "$url")
  file="$tmp/$name"
  say "Downloading Warden $tag ($name, about 110 MB)..."
  curl -fL --progress-bar "$url" -o "$file" || fail "the download failed. Check your internet connection and run the command again."
  curl -fsSL "$url.sha256" -o "$file.sha256" || fail "the release has no checksum for $name, so the download can't be checked."
  want=$(cut -d ' ' -f 1 <"$file.sha256")
  if command -v sha256sum >/dev/null 2>&1; then
    got=$(sha256sum "$file" | cut -d ' ' -f 1)
  else
    got=$(shasum -a 256 "$file" | cut -d ' ' -f 1)
  fi
  [ "$want" = "$got" ] || fail "the download is damaged (its checksum doesn't match). Run the command again."
  say "Checksum OK."

  if [ "$os" = Darwin ]; then
    dest="${WARDEN_INSTALL_DIR:-$HOME/Applications}"
    mkdir -p "$dest"
    rm -rf "$dest/Warden.app"
    ditto -x -k "$file" "$dest"
    say "Installed $dest/Warden.app"
    [ "${WARDEN_NO_OPEN:-}" = 1 ] || open "$dest/Warden.app"
  else
    dest="${WARDEN_INSTALL_DIR:-$HOME/.local/bin}"
    share="${WARDEN_SHARE_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}}"
    mkdir -p "$dest" "$share/applications" "$share/icons"
    cp "$file" "$dest/Warden.AppImage"
    chmod 755 "$dest/Warden.AppImage"
    icon="$share/icons/warden.png"
    curl -fsSL "$RAW/$REPO/$tag/desktop/build/icon.png" -o "$icon" 2>/dev/null || icon=""
    cat >"$share/applications/warden.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Warden
Comment=Pays supplier invoices from a vault whose rules the AI cannot break (Stellar testnet)
Exec="$dest/Warden.AppImage" %U
Icon=$icon
Categories=Office;
Terminal=false
EOF
    say "Installed $dest/Warden.AppImage (Warden is in your applications menu too)."
    if [ "${WARDEN_NO_OPEN:-}" != 1 ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
      nohup "$dest/Warden.AppImage" >/dev/null 2>&1 &
    fi
  fi

  say ""
  say "Warden opens with a setup screen that gets everything ready in about 2 minutes."
  say "Stellar testnet only: test money only."
}

say() { printf '%s\n' "$*"; }
fail() {
  printf 'Warden install stopped: %s\n' "$*" >&2
  exit 1
}

# Everything runs from main, so a download cut short can't run half a script.
main "$@"
