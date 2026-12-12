#!/usr/bin/env bash
# Build drag-and-drop UF2 images for the KneeSense pod firmware.
#
# Compiles kneesense_pod for each role and converts the .hex to a .uf2 for the
# XIAO nRF52840 Sense (nRF52840 UF2 family 0xADA52840). Flash by double-tapping
# RESET on the board and copying the .uf2 onto the XIAO-SENSE drive.
#
#   firmware/tools/build_uf2.sh            # both roles -> firmware/uf2/
#   firmware/tools/build_uf2.sh SHANK      # one role
#
# Requires: arduino-cli with the Seeeduino:nrf52 core + "Seeed Arduino LSM6DS3"
# library installed (see README section 5), and python3.
set -euo pipefail

FQBN="Seeeduino:nrf52:xiaonRF52840Sense"
FAMILY="0xADA52840"
SKETCH="kneesense_pod"

# firmware/ dir (this script lives in firmware/tools/)
FW_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$FW_DIR/uf2"
BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$BUILD_DIR"' EXIT

# Locate uf2conv.py inside the installed Seeed core.
DATA_DIR="$(arduino-cli config get directories.data)"
UF2CONV="$(ls -d "$DATA_DIR"/packages/Seeeduino/hardware/nrf52/*/tools/uf2conv/uf2conv.py 2>/dev/null | sort | tail -1 || true)"
if [ -z "$UF2CONV" ]; then
  echo "error: uf2conv.py not found -- install the Seeeduino:nrf52 core (README section 5)" >&2
  exit 1
fi

ROLES=("$@"); [ ${#ROLES[@]} -eq 0 ] && ROLES=(SHANK THIGH)
mkdir -p "$OUT_DIR"

for role in "${ROLES[@]}"; do
  role="${role^^}"
  case "$role" in SHANK|THIGH) ;; *) echo "skip unknown role '$role'" >&2; continue ;; esac
  bp="$BUILD_DIR/$role"
  echo ">> compiling $SKETCH (ROLE_$role) ..."
  arduino-cli compile -b "$FQBN" \
    --build-property "recipe.objcopy.zip.pattern=true" \
    --build-property "recipe.objcopy.uf2.pattern=true" \
    --build-property "compiler.cpp.extra_flags=-DPOD_ROLE=ROLE_$role" \
    --build-path "$bp" "$FW_DIR/$SKETCH"
  out="$OUT_DIR/${SKETCH}_${role}.uf2"
  python3 "$UF2CONV" -f "$FAMILY" -c -o "$out" "$bp/$SKETCH.ino.hex"
  echo ">> wrote $out"
done

echo
echo "UF2 images in $OUT_DIR:"
ls -1 "$OUT_DIR"/*.uf2
echo "Flash: double-tap RESET on the XIAO, then copy the matching .uf2 onto the XIAO-SENSE drive."
