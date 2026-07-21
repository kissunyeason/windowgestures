#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$ROOT_DIR/src"
UUID="windowgestures@extension.amarullz.com"
ZIP_FILE="$ROOT_DIR/$UUID.zip"
EXT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"

for file in extension.js prefs.js metadata.json stylesheet.css \
    schemas/org.gnome.shell.extensions.windowgestures.gschema.xml; do
    if [[ ! -f "$SRC_DIR/$file" ]]; then
        echo "缺少源码文件：$SRC_DIR/$file" >&2
        exit 1
    fi
done

command -v glib-compile-schemas >/dev/null || {
    echo "缺少 glib-compile-schemas，请先安装 glib2-devel。" >&2
    exit 1
}
command -v zip >/dev/null || {
    echo "缺少 zip。" >&2
    exit 1
}
command -v unzip >/dev/null || {
    echo "缺少 unzip。" >&2
    exit 1
}

# 可用时先做静态检查，避免把语法错误安装进正在运行的 Shell。
if command -v node >/dev/null; then
    node --check "$SRC_DIR/extension.js"
    node --check "$SRC_DIR/prefs.js"
fi
if command -v python3 >/dev/null; then
    SRC_DIR="$SRC_DIR" UUID="$UUID" python3 - <<'PY'
import json
import os
import pathlib
import xml.etree.ElementTree as ET

src = pathlib.Path(os.environ['SRC_DIR'])
metadata = json.loads((src / 'metadata.json').read_text(encoding='utf-8'))
if metadata.get('uuid') != os.environ['UUID']:
    raise SystemExit('metadata.json 的 uuid 与安装目录不一致')
ET.parse(src / 'schemas/org.gnome.shell.extensions.windowgestures.gschema.xml')
PY
fi

rm -f "$SRC_DIR/schemas/gschemas.compiled" "$ZIP_FILE"
glib-compile-schemas --strict "$SRC_DIR/schemas"
(
    cd "$SRC_DIR"
    zip -qr "$ZIP_FILE" .
)

# 先清空旧版本，避免已经删除或改名的文件残留。
rm -rf "$EXT_DIR"
mkdir -p "$EXT_DIR"
unzip -oq "$ZIP_FILE" -d "$EXT_DIR"

echo "已安装到：$EXT_DIR"
if command -v gnome-extensions >/dev/null && \
    gnome-extensions list 2>/dev/null | grep -Fxq "$UUID"; then
    gnome-extensions disable "$UUID" 2>/dev/null || true
    gnome-extensions enable "$UUID" 2>/dev/null || true
    echo "已请求重新加载扩展。Wayland 下请注销后重新登录，以确保换成新代码。"
else
    echo "GNOME Shell 尚未识别新扩展，请注销后重新登录，再启用它。"
fi
