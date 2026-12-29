#!/usr/bin/env bash
set -euo pipefail

DEFAULT_REPO="ghneumann/add-kit"
DEFAULT_KEEP="3"

TMP_DIR=""
STAGE_DEST=""
REPLACED_DEST=""

log() {
  printf '[add-kit-install] %s\n' "$*"
}

err() {
  printf '[add-kit-install] ERROR: %s\n' "$*" >&2
}

cleanup() {
  if [ -n "$STAGE_DEST" ] && [ -e "$STAGE_DEST" ]; then
    rm -rf "$STAGE_DEST"
  fi
  if [ -n "$REPLACED_DEST" ] && [ -e "$REPLACED_DEST" ]; then
    rm -rf "$REPLACED_DEST"
  fi
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}

usage() {
  cat <<'EOF'
Usage: install.sh [OPTIONS] [TAG]

Install or update add-kit from GitHub Releases into standard XDG directories
under $HOME without requiring root privileges or a git checkout.

Arguments:
  TAG                   Release tag to install, pin, or roll back to (e.g. v0.2.0).
                        Defaults to the latest GitHub Release.

Options:
  --no-timer            Skip installing/enabling the systemd --user auto-update timer.
  --keep <N>            Number of release directories to retain (default: 3).
  --repo <owner/repo>   GitHub repository to download from (default: ghneumann/add-kit).
  --force               Re-download and reinstall TAG even if already present.
  --dry-run             Print planned actions without making any changes.
  -h, --help            Show this help message and exit.
EOF
}

validate_tag() {
  local tag="$1"
  [[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]
}

validate_repo() {
  local repo="$1"
  [[ "$repo" =~ ^[^/[:space:]]+/[^/[:space:]]+$ ]]
}

validate_keep() {
  local keep="$1"
  [[ "$keep" =~ ^[1-9][0-9]*$ ]]
}

escape_ere() {
  printf '%s' "$1" | sed -e 's/[.[\*^$()+?{}|]/\\&/g'
}

single_quote() {
  printf "'%s'" "${1//\'/\'\\\'\'}"
}

normalize_path() {
  local target="$1"
  if command -v realpath >/dev/null 2>&1; then
    realpath "$target"
  elif [[ "$target" == /* ]]; then
    printf '%s\n' "$target"
  else
    local dir
    dir="$(cd "$(dirname "$target")" && pwd)"
    printf '%s/%s\n' "$dir" "$(basename "$target")"
  fi
}

get_node_major() {
  local node_bin="$1"
  local ver
  ver="$("$node_bin" --version </dev/null 2>/dev/null || true)"
  if [[ "$ver" =~ ^v([0-9]+)\. ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
    return 0
  fi
  return 1
}

resolve_node_bin() {
  local candidate=""
  local major=""

  if candidate="$(type -P node 2>/dev/null || true)" && [ -n "$candidate" ] && [ -x "$candidate" ]; then
    if major="$(get_node_major "$candidate")" && [ "$major" -ge 22 ]; then
      normalize_path "$candidate"
      return 0
    fi
  fi

  local -a nvm_v22=()
  mapfile -t nvm_v22 < <(
    shopt -s nullglob
    candidates=("$HOME/.nvm/versions/node"/v22*/bin/node)
    if [ "${#candidates[@]}" -gt 0 ]; then
      printf '%s\n' "${candidates[@]}" | sort -V -r
    fi
  )
  for candidate in "${nvm_v22[@]}"; do
    if [ -x "$candidate" ] && major="$(get_node_major "$candidate")" && [ "$major" -ge 22 ]; then
      normalize_path "$candidate"
      return 0
    fi
  done

  local -a nvm_any=()
  mapfile -t nvm_any < <(
    shopt -s nullglob
    candidates=("$HOME/.nvm/versions/node"/v*/bin/node)
    if [ "${#candidates[@]}" -gt 0 ]; then
      printf '%s\n' "${candidates[@]}" | sort -V -r
    fi
  )
  for candidate in "${nvm_any[@]}"; do
    if [ -x "$candidate" ] && major="$(get_node_major "$candidate")" && [ "$major" -ge 22 ]; then
      normalize_path "$candidate"
      return 0
    fi
  done

  return 1
}

has_systemd_user() {
  command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment </dev/null >/dev/null 2>&1
}

service_predates_current() {
  local main_pid="$1"
  local current_link="$2"
  local current_mtime=""
  local proc_start=""
  local start_ts=""

  current_mtime="$(stat -c '%Y' "$current_link" 2>/dev/null || true)"
  if ! [[ "$current_mtime" =~ ^[0-9]+$ ]]; then
    return 1
  fi

  start_ts="$(systemctl --user show -p ExecMainStartTimestamp --value add-kit.service </dev/null 2>/dev/null || true)"
  if [ -n "$start_ts" ] && [ "$start_ts" != "n/a" ]; then
    proc_start="$(date -d "$start_ts" +%s 2>/dev/null || true)"
  fi

  if ! [[ "$proc_start" =~ ^[0-9]+$ ]] && [[ "$main_pid" =~ ^[1-9][0-9]*$ ]] && command -v ps >/dev/null 2>&1; then
    local etimes
    etimes="$(ps -o etimes= -p "$main_pid" </dev/null 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "$etimes" =~ ^[0-9]+$ ]]; then
      local now_sec
      now_sec="$(date +%s)"
      proc_start=$((now_sec - etimes))
    fi
  fi

  if ! [[ "$proc_start" =~ ^[0-9]+$ ]]; then
    return 1
  fi

  [ "$proc_start" -lt "$current_mtime" ]
}

check_pid_tree_for_agy() {
  local pid="$1"
  local depth="$2"

  if [ "$depth" -gt 4 ]; then
    return 1
  fi

  if pgrep -P "$pid" -f '(^|/)agy([[:space:]]|$)' </dev/null >/dev/null 2>&1; then
    return 0
  fi

  local -a children=()
  mapfile -t children < <(pgrep -P "$pid" </dev/null 2>/dev/null || true)
  local child
  for child in "${children[@]}"; do
    if [[ "$child" =~ ^[1-9][0-9]*$ ]]; then
      if check_pid_tree_for_agy "$child" "$((depth + 1))"; then
        return 0
      fi
    fi
  done

  return 1
}

service_has_active_agy() {
  local main_pid="$1"
  if ! command -v pgrep >/dev/null 2>&1; then
    return 1
  fi
  if ! [[ "$main_pid" =~ ^[1-9][0-9]*$ ]]; then
    return 1
  fi
  check_pid_tree_for_agy "$main_pid" 0
}

prune_releases() {
  local releases_dir="$1"
  local active_tag="$2"
  local keep="$3"

  if [ ! -d "$releases_dir" ]; then
    return 0
  fi

  local -a other_releases=()
  mapfile -t other_releases < <(
    for entry in "$releases_dir"/*; do
      [ -d "$entry" ] || continue
      local name
      name="$(basename "$entry")"
      if [ "$name" = "$active_tag" ]; then
        continue
      fi
      printf '%s\n' "$name"
    done | sort -V -r
  )

  local keep_others=$((keep - 1))
  local kept=0
  local name
  for name in "${other_releases[@]}"; do
    if [ "$kept" -lt "$keep_others" ]; then
      kept=$((kept + 1))
      continue
    fi
    log "Pruning old release: $name"
    rm -rf "$releases_dir/$name"
  done
}

atomic_symlink() {
  local target="$1"
  local link_path="$2"
  local link_dir
  link_dir="$(dirname "$link_path")"
  local tmp_link="$link_dir/.$(basename "$link_path").tmp.$$"
  ln -sfn "$target" "$tmp_link"
  mv -Tf "$tmp_link" "$link_path"
}

main() {
  trap cleanup EXIT

  local repo="$DEFAULT_REPO"
  local keep="$DEFAULT_KEEP"
  local no_timer="false"
  local dry_run="false"
  local force="false"
  local requested_tag=""

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --no-timer)
        no_timer="true"
        shift
        ;;
      --keep)
        if [ "$#" -lt 2 ]; then
          err "Missing value for --keep"
          exit 1
        fi
        keep="$2"
        shift 2
        ;;
      --keep=*)
        keep="${1#--keep=}"
        shift
        ;;
      --repo)
        if [ "$#" -lt 2 ]; then
          err "Missing value for --repo"
          exit 1
        fi
        repo="$2"
        shift 2
        ;;
      --repo=*)
        repo="${1#--repo=}"
        shift
        ;;
      --dry-run)
        dry_run="true"
        shift
        ;;
      --force)
        force="true"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      --)
        shift
        if [ "$#" -gt 1 ]; then
          err "Unexpected extra argument: $2"
          exit 1
        fi
        if [ "$#" -eq 1 ]; then
          if [ -n "$requested_tag" ]; then
            err "Unexpected extra argument: $1"
            exit 1
          fi
          requested_tag="$1"
        fi
        break
        ;;
      -*)
        err "Unknown option: $1"
        exit 1
        ;;
      *)
        if [ -n "$requested_tag" ]; then
          err "Unexpected extra argument: $1"
          exit 1
        fi
        requested_tag="$1"
        shift
        ;;
    esac
  done

  if ! validate_repo "$repo"; then
    err "Invalid --repo value '$repo' (expected <owner>/<repo>)"
    exit 1
  fi

  if ! validate_keep "$keep"; then
    err "Invalid --keep value '$keep' (expected positive integer >= 1)"
    exit 1
  fi

  if [ -n "$requested_tag" ] && ! validate_tag "$requested_tag"; then
    err "Invalid release tag '$requested_tag'"
    exit 1
  fi

  local install_root="$HOME/.local/share/add-kit"
  local releases_dir="$install_root/releases"
  local current_link="$install_root/current"
  local bin_dir="$HOME/.local/bin"
  local plugins_dir="$HOME/.gemini/config/plugins"
  local systemd_user_dir="$HOME/.config/systemd/user"

  local tool
  for tool in gh tar sha256sum; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      err "Required command not found on PATH: $tool"
      exit 1
    fi
  done

  if ! gh auth status </dev/null >/dev/null 2>&1; then
    err "GitHub CLI (gh) is not authenticated. Run 'gh auth login' first."
    exit 1
  fi

  local node_bin=""
  if ! node_bin="$(resolve_node_bin)"; then
    err "Node.js >= 22 not found (checked PATH and ~/.nvm/versions/node/)."
    exit 1
  fi

  local tag="$requested_tag"
  if [ -z "$tag" ]; then
    tag="$(gh release view --repo "$repo" --json tagName --jq .tagName </dev/null | tr -d '[:space:]')"
    if ! validate_tag "$tag"; then
      err "Failed to resolve a valid latest release tag for '$repo' (got '$tag')"
      exit 1
    fi
  fi

  local prev_target=""
  if [ -L "$current_link" ]; then
    prev_target="$(readlink "$current_link" 2>/dev/null || true)"
  fi

  local need_download="false"
  if [ ! -d "$releases_dir/$tag" ] || [ "$force" = "true" ]; then
    need_download="true"
  fi

  local will_activate="false"
  if [ "$prev_target" != "releases/$tag" ] || [ "$force" = "true" ]; then
    will_activate="true"
  fi

  if [ "$dry_run" = "true" ]; then
    log "Dry run — no changes will be made."
    log "Repository: $repo"
    log "Target tag: $tag"
    log "Node binary: $node_bin"
    log "Current target: ${prev_target:-<none>}"
    if [ "$need_download" = "true" ]; then
      log "Would download and verify add-kit-${tag}.tar.gz into $releases_dir/$tag"
    else
      log "Release $tag already present at $releases_dir/$tag (would skip download)"
    fi
    if [ "$will_activate" = "true" ]; then
      log "Would flip $current_link -> releases/$tag"
    else
      log "$current_link already points to releases/$tag"
    fi
    log "Would write $bin_dir/add-kit pinning $node_bin"
    log "Would link $bin_dir/add-kit-update -> $current_link/scripts/install.sh"
    log "Would link $plugins_dir/add-kit -> $current_link/plugin"
    log "Would prune releases in $releases_dir beyond --keep $keep (preserving active release)"
    if [ "$no_timer" = "true" ]; then
      log "Would skip systemd --user auto-update timer setup (--no-timer)"
    else
      log "Would install systemd --user units into $systemd_user_dir and enable add-kit-update.timer"
    fi
    log "Would restart add-kit.service if active, idle, and outdated"
    exit 0
  fi

  if [ -e "$plugins_dir/add-kit" ] && [ ! -L "$plugins_dir/add-kit" ]; then
    err "Refusing to overwrite non-symlink path: $plugins_dir/add-kit"
    exit 1
  fi

  if [ "$need_download" = "true" ]; then
    TMP_DIR="$(mktemp -d)"
    local tarball_name="add-kit-${tag}.tar.gz"
    log "Downloading $tarball_name and SHA256SUMS from $repo ($tag)..."
    gh release download "$tag" \
      --repo "$repo" \
      --dir "$TMP_DIR" \
      --pattern "$tarball_name" \
      --pattern "SHA256SUMS" \
      </dev/null

    if [ ! -s "$TMP_DIR/$tarball_name" ]; then
      err "Downloaded tarball is missing or empty: $tarball_name"
      exit 1
    fi
    if [ ! -s "$TMP_DIR/SHA256SUMS" ]; then
      err "Downloaded SHA256SUMS is missing or empty"
      exit 1
    fi

    local escaped_tarball
    escaped_tarball="$(escape_ere "$tarball_name")"
    if ! grep -Eq "^[0-9a-fA-F]{64}[[:space:]]+\\*?${escaped_tarball}[[:space:]]*$" "$TMP_DIR/SHA256SUMS"; then
      err "SHA256SUMS does not contain a valid checksum entry for $tarball_name"
      exit 1
    fi

    log "Verifying SHA256 checksum..."
    if ! (cd "$TMP_DIR" && sha256sum -c SHA256SUMS </dev/null); then
      err "Checksum verification failed for $tarball_name; aborting without modifying current installation."
      exit 1
    fi

    mkdir -p "$TMP_DIR/staging"
    tar -xzf "$TMP_DIR/$tarball_name" -C "$TMP_DIR/staging" </dev/null

    if [ ! -f "$TMP_DIR/staging/dist/cli.js" ]; then
      err "Release archive is missing dist/cli.js"
      exit 1
    fi

    local smoke_version
    smoke_version="$("$node_bin" "$TMP_DIR/staging/dist/cli.js" --version </dev/null)"
    if [ -z "$smoke_version" ]; then
      err "Smoke test failed: dist/cli.js --version returned empty output"
      exit 1
    fi
    log "Smoke test passed (version: $smoke_version)"

    if [ -f "$TMP_DIR/staging/scripts/install.sh" ]; then
      chmod 0755 "$TMP_DIR/staging/scripts/install.sh"
    fi

    mkdir -p "$releases_dir"
    STAGE_DEST="$releases_dir/.staging-${tag}.$$"
    cp -a "$TMP_DIR/staging" "$STAGE_DEST"

    if [ -e "$releases_dir/$tag" ]; then
      REPLACED_DEST="$releases_dir/.replaced-${tag}.$$"
      mv -T "$releases_dir/$tag" "$REPLACED_DEST"
      mv -T "$STAGE_DEST" "$releases_dir/$tag"
      STAGE_DEST=""
      rm -rf "$REPLACED_DEST"
      REPLACED_DEST=""
    else
      mv -T "$STAGE_DEST" "$releases_dir/$tag"
      STAGE_DEST=""
    fi

    log "Installed release $tag to $releases_dir/$tag"
  else
    log "Release $tag is already installed at $releases_dir/$tag (skipping download)"
    if [ "$will_activate" = "true" ]; then
      if [ ! -f "$releases_dir/$tag/dist/cli.js" ]; then
        err "Existing release $tag is missing dist/cli.js"
        exit 1
      fi
      local existing_version
      existing_version="$("$node_bin" "$releases_dir/$tag/dist/cli.js" --version </dev/null)"
      if [ -z "$existing_version" ]; then
        err "Smoke test failed for existing release $tag"
        exit 1
      fi
      log "Smoke test passed for existing release $tag (version: $existing_version)"
    fi
  fi

  local activated="false"
  if [ "$will_activate" = "true" ]; then
    atomic_symlink "releases/$tag" "$current_link"
    activated="true"
    log "Activated $current_link -> releases/$tag"
  fi

  mkdir -p "$bin_dir" "$plugins_dir"

  local quoted_node
  quoted_node="$(single_quote "$node_bin")"
  local tmp_wrapper="$bin_dir/.add-kit.tmp.$$"
  cat >"$tmp_wrapper" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec $quoted_node "\$HOME/.local/share/add-kit/current/dist/cli.js" "\$@"
EOF
  chmod 0755 "$tmp_wrapper"
  mv -f "$tmp_wrapper" "$bin_dir/add-kit"

  atomic_symlink "$current_link/scripts/install.sh" "$bin_dir/add-kit-update"
  atomic_symlink "$current_link/plugin" "$plugins_dir/add-kit"

  local active_target
  active_target="$(readlink "$current_link")"
  local active_tag="${active_target#releases/}"
  prune_releases "$releases_dir" "$active_tag" "$keep"

  if [ "$no_timer" = "false" ]; then
    local service_src="$current_link/templates/systemd/add-kit-update.service"
    local timer_src="$current_link/templates/systemd/add-kit-update.timer"
    if [ -f "$service_src" ] && [ -f "$timer_src" ]; then
      mkdir -p "$systemd_user_dir"
      cp "$service_src" "$systemd_user_dir/add-kit-update.service"
      cp "$timer_src" "$systemd_user_dir/add-kit-update.timer"
      if has_systemd_user; then
        systemctl --user daemon-reload </dev/null
        systemctl --user enable --now add-kit-update.timer </dev/null
        log "Enabled systemd --user auto-update timer (add-kit-update.timer)"
      else
        log "systemd --user is unavailable; copied unit files to $systemd_user_dir and skipped enabling timer."
      fi
    fi
  fi

  if has_systemd_user && systemctl --user is-active --quiet add-kit.service </dev/null 2>/dev/null; then
    local main_pid
    main_pid="$(systemctl --user show -p MainPID --value add-kit.service </dev/null 2>/dev/null || true)"
    local needs_restart="false"
    if [ "$activated" = "true" ] || service_predates_current "$main_pid" "$current_link"; then
      needs_restart="true"
    fi

    if [ "$needs_restart" = "true" ]; then
      if service_has_active_agy "$main_pid"; then
        log "add-kit.service has an active agy job in progress; deferring restart until next idle update check."
      else
        log "Restarting add-kit.service to load active release $active_tag..."
        systemctl --user restart add-kit.service </dev/null
      fi
    fi
  fi

  log "Done. Active release: $active_tag"
}

main "$@"
