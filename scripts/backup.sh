#!/usr/bin/env bash
# Backs up the few files that can't be downloaded or built again, encrypted, to the maintainer's
# own computer, and gets them back (docs/hosting.md#backup).
#
#   scripts/backup.sh server <user@host>      the server's settings and what it has learnt
#   scripts/backup.sh key [<properties>]      the Android signing key of this computer (default:
#                                             ~/.config/openwebmap/android-signing.properties)
#   scripts/backup.sh check <backup>          open a backup, list it, and try the key in it
#   scripts/backup.sh restore <backup> <dir>  unpack it into a new folder, never over live files
#
# It only reads on the server. No secret is written unencrypted (except by restore), and no
# backup is ever deleted: one of the server is about 0.4 MB.
# It asks for the passphrase. The first backup sets it, the later ones have to use the same.
# Keep it in a password manager, not only on this computer: without it a backup is worthless.
# A backup opens without this script too: gpg -d <backup> | tar -xz
#
# Environment: OWM_BACKUP_DIR (default ~/openwebmap-backup), OWM_BACKUP_PASSPHRASE_FILE (its
# first line is the passphrase, instead of asking)
set -euo pipefail
umask 077

DEST="${OWM_BACKUP_DIR:-$HOME/openwebmap-backup}"
PASS="" saved="" part="" contents=""
GNUPG="$(mktemp -d)"
trap 'rm -rf "$GNUPG"; [[ -z $part ]] || rm -f "$part"' EXIT

die() { echo "backup: $*" >&2; exit 1; }
usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 64; }

# gpg with the passphrase over a pipe: never as an argument, which every user can see, nor in a
# file. With an empty home folder: without the user's options, and without a passphrase that
# gpg's agent still remembers.
crypt() {
  gpg --homedir "$GNUPG" --batch --quiet --no-symkey-cache --pinentry-mode loopback \
    --passphrase-fd 3 "$@" 3< <(printf '%s\n' "$PASS")
}
encrypt() {
  crypt --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 \
    --compress-algo none
}
listing() { crypt --decrypt "$1" | tar -tzv; }

ask() { # prompt, variable
  [[ -t 0 ]] || die "no terminal to ask for the passphrase (or set OWM_BACKUP_PASSPHRASE_FILE)"
  IFS= read -rsp "$1: " "$2"
  echo >&2
}
passphrase() {
  if [[ -n ${OWM_BACKUP_PASSPHRASE_FILE:-} ]]; then
    PASS="$(head -n 1 "$OWM_BACKUP_PASSPHRASE_FILE")"
  else
    ask "Passphrase of the backups" PASS
  fi
}

newest() { # server|key: the newest of these backups, nothing if there is none
  local files=("$DEST/$1"-*.tar.gz.gpg) # (sorted by name, so by date)
  [[ ! -e ${files[-1]} ]] || echo "${files[-1]}"
}

# The passphrase for a new backup: the one that opens the last ones, or a new one, typed twice.
passphrase_for_new() {
  local kind last again first=1
  passphrase
  for kind in server key; do
    last="$(newest "$kind")"
    [[ -n $last ]] || continue
    first=""
    listing "$last" >/dev/null 2>&1 || die "$last doesn't open with this passphrase.
To start with a new passphrase, move the old backups into another folder first."
  done
  [[ -n $first ]] || return 0
  ((${#PASS} >= 20)) || die "use a passphrase of at least 20 characters: whoever gets a copy of a backup can guess for years"
  [[ -z ${OWM_BACKUP_PASSPHRASE_FILE:-} ]] || return 0
  ask "The same again (it is in your password manager now?)" again
  [[ $again == "$PASS" ]] || die "the two differ"
}

# A new backup is a .part file until it has been opened again and has what it is for.
begin() { # server|key
  mkdir -p "$DEST"
  saved="$DEST/$1-$(date +%Y-%m-%d-%H%M%S).tar.gz.gpg"
  part="$saved.part"
}
look_into_part() { # a file it must have
  contents="$(listing "$part")" || die "the new backup doesn't open, nothing saved"
  grep -qF -- " $1" <<<"$contents" || die "no $1 in the backup, nothing saved"
}
finish() {
  sync "$part"
  mv "$part" "$saved"
  part=""
  echo "$contents"
  echo "==> saved $saved ($(du -h "$saved" | cut -f1))"
}

backup_server() { # user@host
  local last before="" shrunk="" new=()
  passphrase_for_new
  last="$(newest server)"
  [[ -z $last ]] || before="$(listing "$last")"

  begin server
  # (tar's exit code 1: a file grew while it was read, a complaint came in. What was read is good.
  # The histories are replaced as a whole, never written in place.)
  ssh -o ServerAliveInterval=30 "$1" bash -s <<'REMOTE' | encrypt >"$part" || die "the server's files didn't arrive, nothing saved"
files=()
for f in openwebmap/infra/.env .config/openwebmap \
  openwebmap/data/places-cache/{parking-history.json,venue-history.json,fuel-complaints.jsonl}; do
  if [ -e "$f" ]; then files+=("$f"); else echo "the server has no $f" >&2; fi
done
tar -czh "${files[@]}" || [ $? = 1 ] # (-h: the file, not a link to it)
REMOTE
  look_into_part openwebmap/infra/.env
  finish

  # The places service starts a history afresh when it can't read the file: don't let that pass
  # unnoticed. (Complaints go once they are sent.)
  [[ -z $before ]] || shrunk="$(awk 'NR == FNR { old[$6] = $3; next } { now[$6] = $3 }
    END { for (f in old) if (f !~ /complaints/ && now[f] * 2 < old[f]) print "  " f ": " old[f] " bytes before, " now[f] + 0 " now" }' \
    <(echo "$before") <(echo "$contents"))"
  [[ -z $shrunk ]] || echo "backup: saved, but the server lost something since $last:
$shrunk" >&2

  # What the feeds said (PR #791, docs/data-sources/archive.md), once the server records it. Up to
  # 20 GB, so only what is new, and not encrypted: published open data, nothing secret in it.
  # Its files only grow: one that is shorter on the server is damaged there, and the copy stays.
  [[ -d $DEST/archive ]] || new=(--ignore-missing-args)
  rsync -a --append-verify "${new[@]}" "$1:openwebmap/data/archive" "$DEST/" ||
    die "the feed archive wasn't copied (the backup above is saved)"
  [[ -z $shrunk ]] || exit 1
}

property() { # name, text of a properties file
  sed -n "s/^[[:space:]]*$1[[:space:]]*[=:][[:space:]]*//p" <<<"$2" | tr -d '\r' | sed 's/\\\(.\)/\1/g'
}

# Opens the signing key in a backup with the password in the same backup, all in memory, and
# prints its certificate's fingerprint (public: the server publishes it).
try_key() { # backup
  local props store pem
  props="$(crypt --decrypt "$1" | tar -xzO --wildcards '*.properties')"
  store="$(property storeFile "$props")"
  pem="$(crypt --decrypt "$1" | tar -xzO "${store##*/}" |
    KEY_PASS="$(property storePassword "$props")" openssl pkcs12 -passin env:KEY_PASS -passout env:KEY_PASS 2>/dev/null)" &&
    [[ $pem == *"PRIVATE KEY"* ]] ||
    die "${store##*/} doesn't open with the storePassword next to it"
  echo "==> the key opens. $(openssl x509 -noout -fingerprint -sha256 < <(echo "$pem"))"
  echo "    (the released app's: docs/android.md#release-signing)"
}

backup_key() { # properties file
  local props store
  [[ -f $1 ]] || die "no $1: the signing key isn't on this computer. Run this on the one that signs the releases"
  props="$(realpath "$1")"
  store="$(property storeFile "$(<"$props")")"
  [[ -f $store ]] || die "the key file that $props names doesn't exist: $store"
  store="$(realpath "$store")"
  passphrase_for_new
  begin key
  tar -cz -C "${props%/*}" "${props##*/}" -C "${store%/*}" "${store##*/}" | encrypt >"$part"
  look_into_part "${store##*/}"
  try_key "$part"
  finish
  echo "This copy is on the same computer as the key. Put it on a second one or a USB stick too."
}

case "${1:-} $#" in
  "server 2") backup_server "$2" ;;
  "key 1") backup_key "$HOME/.config/openwebmap/android-signing.properties" ;;
  "key 2") backup_key "$2" ;;
  "check 2")
    [[ -f $2 ]] || die "no $2"
    passphrase
    contents="$(listing "$2")" || die "$2 doesn't open: another passphrase, or it is damaged"
    echo "$contents"
    [[ $contents != *.properties* ]] || try_key "$2"
    ;;
  "restore 3")
    [[ -f $2 ]] || die "no $2"
    [[ ! -e $3 ]] || die "$3 exists already: restore into a new folder, then copy what you need"
    passphrase
    listing "$2" >/dev/null || die "$2 doesn't open: another passphrase, or it is damaged"
    mkdir -p "$3"
    crypt --decrypt "$2" | tar -xz -C "$3"
    echo "==> unpacked into $3, unencrypted: delete it when you are done (docs/hosting.md#backup)"
    ;;
  *) usage ;;
esac
