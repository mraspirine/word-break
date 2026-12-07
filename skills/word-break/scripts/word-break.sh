# Word break ตัดคำ: Node when this Mac has it. Without Node, MCP mode in macOS's own JavaScriptCore.
#   sh word-break.sh <what> (as word-break.mjs)   or   sh word-break.sh seg <id> (as mcp.mjs seg)
d=$(dirname "$0")
if command -v node >/dev/null 2>&1; then
  [ "$1" = seg ] && exec node "$d/mcp.mjs" "$@"
  exec node "$d/word-break.mjs" "$@"
fi
exec /usr/bin/osascript -l JavaScript "$d/no-node.js" "$@"
