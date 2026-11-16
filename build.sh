#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
src_dir="$script_dir/src"
po_dir="$script_dir/po"
domain=$(sed -n 's/.*"gettext-domain": *"\([^"]*\)".*/\1/p' "$src_dir/metadata.json")
archive="$script_dir/windowgesturesrevived@vanceral.github.io.zip"

# Validate schemas strictly without creating a generated cache. GNOME Shell
# compiles extension schemas as needed; EGO packages should include only XML.
glib-compile-schemas --strict --dry-run "$src_dir/schemas"
rm -f "$src_dir/schemas/gschemas.compiled"

# Compile translations: po/<lang>.po -> src/locale/<lang>/LC_MESSAGES/<domain>.mo
# The extension binds this directory at runtime through metadata's gettext-domain.
if [ -d "$po_dir" ]; then
    for po in "$po_dir"/*.po; do
        [ -e "$po" ] || continue
        lang=$(basename "$po" .po)
        mkdir -p "$src_dir/locale/$lang/LC_MESSAGES"
        msgfmt --check --check-format \
            -o "$src_dir/locale/$lang/LC_MESSAGES/$domain.mo" "$po"
    done
fi

rm -f "$archive"
(
    cd "$src_dir"
    set -- \
        donation-qr.svg \
        extension.js \
        manager.js \
        metadata.json \
        prefs.js \
        stylesheet.css \
        schemas/org.gnome.shell.extensions.windowgestures.gschema.xml
    if [ -d locale ]; then
        set -- "$@" locale
    fi
    zip -X -r "$archive" "$@"
)
