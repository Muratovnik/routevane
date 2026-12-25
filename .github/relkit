#!/bin/sh
# relkit wrapper: runs the relkit release that the pin beside this file names.
# Written by `relkit update`; review a change like code.
#
# The pin is this file's name with `.pin` added: .github/relkit reads
# .github/relkit.pin, and the guard's copy in hooks/relkit-guard/ reads the copy of
# the pin beside it. A build already in the cache runs after `uname` alone. Otherwise
# the pinned archive for this system is downloaded with curl, or wget, into the
# cache's .partial/<unique>/, its size and then its SHA-256 digest are checked against
# the pin, relkit is unpacked from where the release puts it and published under the
# archive's digest without writing over an existing entry, the archive beside it. A
# failed attempt is tried again after 1 s and then 2 s. RELKIT_DOWNLOAD_URL replaces the
# pinned url; the size and digest are checked all the same.
#
# RELKIT_PINNED_CACHE names another relkit cache, such as the one of the profile an
# isolated run was started from. An archive it keeps is taken instead of a download and
# checked like one, and that cache is never written. With --no-download among the
# arguments nothing is downloaded: a build in neither cache is refused.
#
# Any failure of the wrapper exits 3 with a message starting `relkit wrapper:` and
# nothing on standard output: relkit itself has not run.
#
# POSIX sh: dash, bash, busybox ash and Git Bash run it.

part=

fail() {
  echo "relkit wrapper: $*" >&2
  if [ -n "$part" ]; then
    rm -rf "$part"
  fi
  exit 3
}

pin=$0.pin
[ -f "$pin" ] || fail "no pin beside the wrapper: $pin"

# The build for this system, and on Windows on ARM the x64 build it falls back to
# when the pin names no ARM build: Windows runs it under emulation.
fallback=
system=$(uname -sm) || fail "uname could not tell this system"
case $system in
  "Linux x86_64" | "Linux amd64" | "Linux aarch64" | "Linux arm64")
    case ${system#* } in
      x86_64 | amd64) target=x86_64 ;;
      *) target=aarch64 ;;
    esac
    libc=gnu
    for loader in /lib/ld-musl-*; do
      [ -e "$loader" ] && libc=musl
      break
    done
    target=$target-unknown-linux-$libc
    ;;
  "Darwin x86_64") target=x86_64-apple-darwin ;;
  "Darwin arm64") target=aarch64-apple-darwin ;;
  *_NT-*" "*)
    target=x86_64-pc-windows-msvc
    case ${system##* }:${PROCESSOR_ARCHITECTURE:-}:${PROCESSOR_ARCHITEW6432:-} in
      aarch64:* | arm64:* | *:ARM64:* | *:ARM64)
        target=aarch64-pc-windows-msvc
        fallback=x86_64-pc-windows-msvc
        ;;
    esac
    ;;
  *) fail "relkit has no build for $system" ;;
esac

# Format 1, read as relkit reads it: ASCII with LF line ends, `format 1` first, then
# one `version`, one `url` and an `asset` line per target. A field function splits a
# line, so the wrapper's own arguments stay as they were given.
format=
version=
url=
targets=" "
file=
fallback_file=
number=0

field() {
  case ${1-} in
    "" | "#"*) return ;;
  esac
  if [ -z "$format" ]; then
    if [ "$1" != format ] || [ "${2-}" != 1 ] || [ $# -ne 2 ]; then
      fail "$pin is not a pin of format 1"
    fi
    format=1
    return
  fi
  case $1 in
    version)
      [ $# -eq 2 ] || fail "$pin line $number: version takes one value"
      [ -z "$version" ] || fail "$pin line $number repeats version"
      version=$2
      ;;
    url)
      [ $# -eq 2 ] || fail "$pin line $number: url takes one value"
      [ -z "$url" ] || fail "$pin line $number repeats url"
      url=$2
      ;;
    asset)
      [ $# -eq 5 ] ||
        fail "$pin line $number: asset takes a target, an archive, its size and its SHA-256 digest"
      case $targets in
        *" $2 "*) fail "$pin pins $2 twice" ;;
      esac
      targets="$targets$2 "
      if [ "$2" = "$target" ]; then
        file=$3 size=$4 sha256=$5
      elif [ "$2" = "$fallback" ]; then
        fallback_file=$3 fallback_size=$4 fallback_sha256=$5
      fi
      ;;
    format) fail "$pin line $number repeats format" ;;
    *) fail "$pin has an unknown key: $1" ;;
  esac
}

# The pin is read whole, then split at LF. bash reads a regular file in blocks, while a
# command substitution forks, which in Git Bash costs more than the whole wrapper.
# dash reads a redirected file one byte per read(2), and on a /mnt/c checkout under
# WSL each of those is a round trip, so any other shell reads it with one cat; the `.`
# keeps the line ends the substitution would cut. Both give the same text, so a shell
# that takes the other way is only slower.
newline='
'
if [ -n "${BASH_VERSION:-}" ]; then
  text=
  while IFS= read -r line; do
    text=$text$line$newline
  done <"$pin"
  text=$text$line
else
  text=$(cat -- "$pin" && echo .) || fail "cannot read $pin"
  text=${text%.}
fi
while :; do
  case $text in
    *"$newline"*) ;;
    *) break ;;
  esac
  line=${text%%"$newline"*}
  text=${text#*"$newline"}
  number=$((number + 1))
  case $line in
    *[![:blank:]\ -~]*)
      fail "$pin line $number has a carriage return, another control character or a byte that is not ASCII; a pin is ASCII with LF line ends"
      ;;
  esac
  set -f
  # shellcheck disable=SC2086 # split into fields on purpose
  field $line
  set +f
done
[ -z "$text" ] || fail "$pin: the last line does not end with LF"

[ -n "$format" ] || fail "$pin is not a pin of format 1"
[ -n "$version" ] || fail "$pin names no version"
[ -n "$url" ] || fail "$pin names no url"
if [ -z "$file" ] && [ -n "$fallback_file" ]; then
  target=$fallback file=$fallback_file size=$fallback_size sha256=$fallback_sha256
fi
[ -n "$file" ] || fail "no build for $target is pinned in $pin"
case $file in
  .* | */* | *\\*) fail "$pin names an archive that is not a plain file name: $file" ;;
esac
case $size in
  "" | *[!0-9]*) fail "$pin gives no size in bytes for $file" ;;
esac
case $sha256 in
  *[!0-9a-f]*) fail "$pin gives no SHA-256 digest for $file" ;;
esac
[ ${#sha256} -eq 64 ] || fail "$pin gives no SHA-256 digest for $file"

case $target in
  *-windows-*)
    [ -n "${LOCALAPPDATA:-}" ] || fail "LOCALAPPDATA is not set, so there is no cache for relkit"
    cache=$LOCALAPPDATA/relkit/bin
    executable=relkit.exe
    ;;
  *-apple-darwin)
    [ -n "${HOME:-}" ] || fail "HOME is not set, so there is no cache for relkit"
    cache=$HOME/Library/Caches/relkit/bin
    executable=relkit
    ;;
  *)
    case ${XDG_CACHE_HOME:-} in
      /*) cache=$XDG_CACHE_HOME/relkit/bin ;;
      *)
        [ -n "${HOME:-}" ] || fail "HOME is not set, so there is no cache for relkit"
        cache=$HOME/.cache/relkit/bin
        ;;
    esac
    executable=relkit
    ;;
esac

entry=$cache/$sha256/$executable
if [ -f "$entry" ]; then
  exec "$entry" "$@"
fi

shared=
if [ -n "${RELKIT_PINNED_CACHE:-}" ]; then
  shared=$RELKIT_PINNED_CACHE/$sha256/$file
  [ -f "$shared" ] || shared=
fi
if [ -z "$shared" ]; then
  for argument in "$@"; do
    case $argument in
      --) break ;;
      --no-download)
        fail "relkit $version is not in the cache $cache${RELKIT_PINNED_CACHE:+, nor its $file in RELKIT_PINNED_CACHE}, and --no-download forbids downloading it; run it once without --no-download, or name a cache that keeps $file in RELKIT_PINNED_CACHE"
        ;;
    esac
  done
fi

if [ -n "${RELKIT_DOWNLOAD_URL:-}" ]; then
  base=$RELKIT_DOWNLOAD_URL
  source=RELKIT_DOWNLOAD_URL
else
  base=$url
  source="the url of $pin"
fi
if [ -n "$shared" ]; then
  fetch=
elif command -v curl >/dev/null 2>&1; then
  fetch=curl
elif command -v wget >/dev/null 2>&1; then
  fetch=wget
  # GNU wget retries on its own, up to 20 times; busybox wget does not and knows no
  # --tries.
  tries=
  if wget --help 2>&1 | grep -q -e --tries; then
    tries=--tries=1
  fi
else
  fail "curl or wget is needed to download relkit $version, and neither is on PATH"
fi

# What runs killed more than a day ago left behind; a live run's directory is younger,
# and one Windows still holds is skipped. The start is named `.partial/.` and left out
# by its name, not by `-path`, which would read the backslashes of a Windows cache path
# as escapes.
if [ -d "$cache/.partial" ]; then
  find "$cache/.partial/." ! -name . -prune -mtime +0 -exec rm -rf {} + 2>/dev/null
fi
mkdir -p "$cache/.partial" || fail "cannot create $cache/.partial"
part=$(mktemp -d "$cache/.partial/run.XXXXXXXX") || fail "cannot create a staging directory in $cache/.partial"
archive=$part/$file
address=${base%/}/$file

# The size of the archive, then its digest. The first argument says where it is from.
check() {
  actual=$(wc -c <"$archive") || {
    problem="cannot measure the $1 $file"
    return 1
  }
  actual=${actual##* }
  [ "$actual" = "$size" ] || {
    problem="the $1 $file is $actual bytes, and $pin names $size"
    return 1
  }
  if command -v sha256sum >/dev/null 2>&1; then
    digest=$(sha256sum <"$archive")
  elif command -v shasum >/dev/null 2>&1; then
    digest=$(shasum -a 256 <"$archive")
  else
    fail "neither sha256sum nor shasum is on PATH to check the $1 $file"
  fi
  digest=${digest%% *}
  [ "$digest" = "$sha256" ] || {
    problem="the $1 $file has SHA-256 $digest, and $pin names $sha256"
    return 1
  }
}

# One attempt: download, then the check. Neither the address nor the downloader's own
# message is shown: either may carry credentials.
attempt() {
  rm -f "$archive"
  case $fetch in
    curl) curl -fsL -o "$archive" "$address" || {
      problem="curl exit $?"
      return 1
    } ;;
    *) wget -q $tries -O "$archive" "$address" || {
      problem="wget exit $?"
      return 1
    } ;;
  esac
  check downloaded
}

if [ -n "$shared" ]; then
  # A file there that is not the pinned one is a reason to stop, not to download.
  cp "$shared" "$archive" 2>/dev/null || fail "cannot read $shared of RELKIT_PINNED_CACHE"
  check shared || fail "RELKIT_PINNED_CACHE does not hold the pinned relkit $version: $problem"
else
  attempts=1
  until attempt; do
    [ $attempts -lt 3 ] ||
      fail "could not download $file of relkit $version from $source after 3 attempts: $problem"
    sleep $attempts
    attempts=$((attempts + 1))
  done
fi

case $file in
  *.tar.gz)
    member=${file%.tar.gz}/$executable
    tar -xzf "$archive" -C "$part" "$member" 2>/dev/null
    ;;
  *.zip)
    member=$executable
    if [ -n "${SYSTEMROOT:-}" ] && [ -f "$SYSTEMROOT/System32/tar.exe" ]; then
      "$SYSTEMROOT/System32/tar.exe" -xf "$archive" -C "$part" "$member" 2>/dev/null
    elif command -v unzip >/dev/null 2>&1; then
      unzip -q "$archive" "$member" -d "$part" 2>/dev/null
    else
      fail "neither tar.exe nor unzip is there to unpack $file"
    fi
    ;;
  *) fail "$pin names $file, which is neither a .tar.gz nor a .zip archive" ;;
esac
staged=$part/$member
[ -f "$staged" ] || fail "$file holds no $member where the release puts it"
case $executable in
  relkit) chmod 755 "$staged" || fail "cannot make $staged executable" ;;
esac

# The entry's directory appears only now, and the entry only by a new hard link: an
# existing entry is never written over, and a run that loses the race runs the
# winner's file.
mkdir -p "$cache/$sha256" || fail "cannot create $cache/$sha256"
# Kept for a run that names this cache in RELKIT_PINNED_CACHE; this one does without.
ln "$archive" "$cache/$sha256/$file" 2>/dev/null
if ! ln "$staged" "$entry" 2>/dev/null && [ ! -f "$entry" ]; then
  fail "cannot publish relkit $version as $entry"
fi
rm -rf "$part"
exec "$entry" "$@"
