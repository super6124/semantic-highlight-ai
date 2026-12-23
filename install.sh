#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_PATH="${SCRIPT_DIR}/default-config.json"

# 終端機顏色 (僅在互動式終端機啟用)
if [ -t 1 ]; then
  C_CYAN='\033[0;36m'
  C_GREEN='\033[0;32m'
  C_YELLOW='\033[0;33m'
  C_GRAY='\033[0;90m'
  C_BOLD='\033[1m'
  C_RESET='\033[0m'
else
  C_CYAN=''
  C_GREEN=''
  C_YELLOW=''
  C_GRAY=''
  C_BOLD=''
  C_RESET=''
fi

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\t'/\\t}"
  s="${s//$'\r'/}"
  s="${s//$'\n'/\\n}"
  printf '%s' "$s"
}

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

read_with_default() {
  local prompt="$1"
  local default_val="${2:-}"
  local input=""
  if [ -n "$default_val" ]; then
    printf "%s [預設: %s]: " "$prompt" "$default_val" >&2
    IFS= read -r input || true
    input="$(trim "$input")"
    if [ -z "$input" ]; then
      printf '%s' "$default_val"
    else
      printf '%s' "$input"
    fi
  else
    printf "%s: " "$prompt" >&2
    IFS= read -r input || true
    printf '%s' "$(trim "$input")"
  fi
}

read_required() {
  local prompt="$1"
  local input=""
  while true; do
    printf "%s: " "$prompt" >&2
    IFS= read -r input || true
    input="$(trim "$input")"
    if [ -n "$input" ]; then
      printf '%s' "$input"
      return 0
    fi
    printf "${C_YELLOW}此欄位不可為空，請重新輸入。${C_RESET}\n" >&2
  done
}

ask_yes_no() {
  local prompt="$1"
  local ans=""
  printf "%s (y/N): " "$prompt" >&2
  IFS= read -r ans || true
  ans="$(trim "$ans")"
  case "$ans" in
    y|Y|yes|YES|Yes) return 0 ;;
    *) return 1 ;;
  esac
}

fetch_ollama_models() {
  local tags_json=""
  if ! command -v curl >/dev/null 2>&1; then
    return 1
  fi
  tags_json="$(curl -fsS --max-time 3 "http://localhost:11434/api/tags" 2>/dev/null || true)"
  if [ -z "$tags_json" ]; then
    return 1
  fi

  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$tags_json" | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
    for m in data.get("models", []):
        name = m.get("name", "").strip()
        if name:
            print(name)
except Exception:
    pass
'
  else
    printf '%s' "$tags_json" \
      | grep -o '"name"[[:space:]]*:[[:space:]]*"[^"]*"' \
      | sed 's/.*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/'
  fi
}

select_ollama_model() {
  local prompt_label="$1"
  local fallback_default="$2"
  shift 2
  local count="$#"

  if [ "$count" -gt 0 ]; then
    local models=("$@")
    printf "\n${C_GREEN}偵測到以下本地 Ollama 模型：${C_RESET}\n" >&2
    local i=0
    while [ "$i" -lt "$count" ]; do
      printf "  [%d] %s\n" "$((i + 1))" "${models[$i]}" >&2
      i=$((i + 1))
    done
    printf "  ${C_GRAY}[0] 手動輸入模型名稱${C_RESET}\n\n" >&2

    while true; do
      local sel
      sel="$(read_with_default "${prompt_label} (請輸入編號 1-${count} 或 0)" "1")"
      if [ "$sel" = "0" ]; then
        read_with_default "請輸入 Ollama 模型名稱" "$fallback_default"
        return 0
      fi
      case "$sel" in
        ''|*[!0-9]*)
          printf "${C_YELLOW}無效的編號，請重新輸入。${C_RESET}\n" >&2
          ;;
        *)
          if [ "$sel" -ge 1 ] && [ "$sel" -le "$count" ]; then
            printf '%s' "${models[$((sel - 1))]}"
            return 0
          fi
          printf "${C_YELLOW}無效的編號，請重新輸入。${C_RESET}\n" >&2
          ;;
      esac
    done
  else
    read_with_default "請手動輸入 ${prompt_label}" "$fallback_default"
  fi
}

printf "\n${C_CYAN}==========================================================${C_RESET}\n"
printf "${C_CYAN}   Semantic Highlight AI - macOS / Linux 快速設定精靈${C_RESET}\n"
printf "${C_CYAN}==========================================================${C_RESET}\n\n"

printf "${C_BOLD}請選擇您的 AI 模型供應商：${C_RESET}\n"
printf "  [1] OpenRouter (推薦，支援多種雲端模型)\n"
printf "  [2] 本地 Ollama (離線免費，http://localhost:11434)\n"
printf "  [3] 自定義 OpenAI 相容接口 (OpenAI / DeepSeek / LM Studio 等)\n\n"

CHOICE=""
while [ "$CHOICE" != "1" ] && [ "$CHOICE" != "2" ] && [ "$CHOICE" != "3" ]; do
  CHOICE="$(read_with_default "請輸入選項編號 (1/2/3)" "1")"
  if [ "$CHOICE" != "1" ] && [ "$CHOICE" != "2" ] && [ "$CHOICE" != "3" ]; then
    printf "${C_YELLOW}請輸入 1、2 或 3。${C_RESET}\n"
  fi
done

API_BASE_URL=""
API_KEY=""
MAIN_MODEL=""
ENABLE_AI_ROUTER="false"
ROUTER_MODEL=""

case "$CHOICE" in
  1)
    printf "\n${C_CYAN}--- OpenRouter 設定 ---${C_RESET}\n"
    API_BASE_URL="https://openrouter.ai/api/v1"
    API_KEY="$(read_with_default "請輸入 OpenRouter API Key (例如 sk-or-v1-...)" "")"
    if [ -z "$API_KEY" ]; then
      printf "${C_YELLOW}提示：您未輸入 API Key，稍後可在擴充套件「設定頁」中補填。${C_RESET}\n"
    fi
    MAIN_MODEL="$(read_with_default "請輸入主力模型名稱" "deepseek/deepseek-chat")"

    if ask_yes_no "是否啟用 AI 語意路由 (動態生成專屬按鈕，會額外呼叫一次輕量模型)？"; then
      ENABLE_AI_ROUTER="true"
      ROUTER_MODEL="$(read_with_default "請輸入路由模型名稱 (建議選用快速輕量模型)" "openai/gpt-4o-mini")"
    fi
    ;;

  2)
    printf "\n${C_CYAN}--- 本地 Ollama 設定 ---${C_RESET}\n"
    API_BASE_URL="http://localhost:11434/v1"
    API_KEY="ollama"

    printf "${C_GRAY}正在查詢本地 Ollama 已安裝的模型 (http://localhost:11434/api/tags)...${C_RESET}\n"
    OLLAMA_MODELS=()
    MODEL_COUNT=0
    RAW_MODELS="$(fetch_ollama_models || true)"
    if [ -n "$RAW_MODELS" ]; then
      while IFS= read -r line; do
        if [ -n "$line" ]; then
          OLLAMA_MODELS+=("$line")
          MODEL_COUNT=$((MODEL_COUNT + 1))
        fi
      done <<EOF
$RAW_MODELS
EOF
    fi

    if [ "$MODEL_COUNT" -eq 0 ]; then
      printf "${C_YELLOW}無法取得本地 Ollama 模型清單 (Ollama 可能尚未啟動或未下載模型)，將切換為手動輸入。${C_RESET}\n"
      MAIN_MODEL="$(select_ollama_model "主力模型名稱" "qwen2.5:7b")"
      if ask_yes_no "是否啟用 AI 語意路由 (動態生成專屬按鈕)？"; then
        ENABLE_AI_ROUTER="true"
        ROUTER_MODEL="$(select_ollama_model "路由模型名稱" "$MAIN_MODEL")"
      fi
    else
      MAIN_MODEL="$(select_ollama_model "請選擇主力模型" "qwen2.5:7b" "${OLLAMA_MODELS[@]}")"
      if ask_yes_no "是否啟用 AI 語意路由 (動態生成專屬按鈕)？"; then
        ENABLE_AI_ROUTER="true"
        ROUTER_MODEL="$(select_ollama_model "請選擇路由模型" "$MAIN_MODEL" "${OLLAMA_MODELS[@]}")"
      fi
    fi

    printf "\n${C_YELLOW}[重要提醒] Ollama CORS 權限設定：${C_RESET}\n"
    printf "${C_YELLOW}若 Chrome 擴充套件呼叫 Ollama 時出現 HTTP 403 錯誤，請設定環境變數並重啟 Ollama：${C_RESET}\n"
    printf "  ${C_BOLD}OLLAMA_ORIGINS=\"*\"${C_RESET}\n"
    printf "${C_GRAY}  macOS 範例：launchctl setenv OLLAMA_ORIGINS \"*\"${C_RESET}\n"
    printf "${C_GRAY}  Linux 範例：在 systemd service 或啟動環境中加入 OLLAMA_ORIGINS=\"*\"${C_RESET}\n"
    ;;

  3)
    printf "\n${C_CYAN}--- 自定義 OpenAI 相容接口設定 ---${C_RESET}\n"
    API_BASE_URL="$(read_required "請輸入 API Base URL (例如 https://api.openai.com/v1)")"
    API_BASE_URL="${API_BASE_URL%/}"
    API_KEY="$(read_with_default "請輸入 API Key (若本地服務無需金鑰可直接按 Enter 略過)" "")"
    MAIN_MODEL="$(read_required "請輸入主力模型名稱 (例如 gpt-4o-mini)")"

    if ask_yes_no "是否啟用 AI 語意路由 (動態生成專屬按鈕)？"; then
      ENABLE_AI_ROUTER="true"
      ROUTER_MODEL="$(read_with_default "請輸入路由模型名稱" "$MAIN_MODEL")"
    fi
    ;;
esac

# 寫入 default-config.json (UTF-8 無 BOM，正確跳脫 JSON 字串)
ESC_BASE_URL="$(json_escape "$API_BASE_URL")"
ESC_API_KEY="$(json_escape "$API_KEY")"
ESC_MAIN_MODEL="$(json_escape "$MAIN_MODEL")"
ESC_ROUTER_MODEL="$(json_escape "$ROUTER_MODEL")"

cat > "$CONFIG_PATH" <<EOF
{
  "apiBaseUrl": "${ESC_BASE_URL}",
  "apiKey": "${ESC_API_KEY}",
  "mainModel": "${ESC_MAIN_MODEL}",
  "enableAiRouter": ${ENABLE_AI_ROUTER},
  "routerModel": "${ESC_ROUTER_MODEL}"
}
EOF

printf "\n${C_GREEN}[OK] 已成功寫入設定檔：%s${C_RESET}\n" "$CONFIG_PATH"

# 複製 SCRIPT_DIR 到剪貼簿
CLIPBOARD_OK=0
OS_NAME="$(uname -s)"
if [ "$OS_NAME" = "Darwin" ] && command -v pbcopy >/dev/null 2>&1; then
  printf '%s' "$SCRIPT_DIR" | pbcopy && CLIPBOARD_OK=1
elif command -v wl-copy >/dev/null 2>&1; then
  printf '%s' "$SCRIPT_DIR" | wl-copy && CLIPBOARD_OK=1
elif command -v xclip >/dev/null 2>&1; then
  printf '%s' "$SCRIPT_DIR" | xclip -selection clipboard && CLIPBOARD_OK=1
elif command -v xsel >/dev/null 2>&1; then
  printf '%s' "$SCRIPT_DIR" | xsel --clipboard --input && CLIPBOARD_OK=1
fi

if [ "$CLIPBOARD_OK" -eq 1 ]; then
  printf "${C_GREEN}[OK] 已將擴充套件路徑自動複製到剪貼簿：%s${C_RESET}\n" "$SCRIPT_DIR"
else
  printf "${C_YELLOW}[提示] 未偵測到剪貼簿工具，請手動複製以下路徑：${C_RESET}\n"
  printf "  %s\n" "$SCRIPT_DIR"
fi

# 嘗試開啟 chrome://extensions/
BROWSER_OPENED=0
if [ "$OS_NAME" = "Darwin" ]; then
  if open -a "Google Chrome" "chrome://extensions/" >/dev/null 2>&1; then
    BROWSER_OPENED=1
    printf "${C_GREEN}[OK] 已透過 Google Chrome 開啟 chrome://extensions/${C_RESET}\n"
  elif open -a "Chromium" "chrome://extensions/" >/dev/null 2>&1; then
    BROWSER_OPENED=1
    printf "${C_GREEN}[OK] 已透過 Chromium 開啟 chrome://extensions/${C_RESET}\n"
  fi
else
  for bin in google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "$bin" >/dev/null 2>&1; then
      nohup "$bin" "chrome://extensions/" >/dev/null 2>&1 &
      BROWSER_OPENED=1
      printf "${C_GREEN}[OK] 已透過 %s 開啟 chrome://extensions/${C_RESET}\n" "$bin"
      break
    fi
  done
fi

if [ "$BROWSER_OPENED" -eq 0 ]; then
  printf "${C_YELLOW}[提示] 未自動找到 Chrome 瀏覽器，請手動在網址列開啟：chrome://extensions/${C_RESET}\n"
fi

# 顯示三步驟安裝指引
PASTE_KEY="Ctrl+V"
if [ "$OS_NAME" = "Darwin" ]; then
  PASTE_KEY="Cmd+V"
fi

printf "\n${C_CYAN}==========================================================${C_RESET}\n"
printf "${C_CYAN}   接下來請在瀏覽器中完成 3 個步驟：${C_RESET}\n"
printf "${C_CYAN}==========================================================${C_RESET}\n"
printf "  1. 開啟右上角「開發人員模式」\n"
printf "  2. 點擊「載入未封裝項目」\n"
if [ "$CLIPBOARD_OK" -eq 1 ]; then
  printf "  3. 在資料夾路徑列按 %s 貼上已自動複製的路徑並確認\n" "$PASTE_KEY"
else
  printf "  3. 選擇此資料夾路徑並確認：%s\n" "$SCRIPT_DIR"
fi
printf "\n${C_YELLOW}[測試頁小提醒]${C_RESET}\n"
printf "${C_YELLOW}  若要直接雙擊開啟 test.html (file://) 測試，${C_RESET}\n"
printf "${C_YELLOW}  請在擴充套件「詳細資料」中開啟「允許存取檔案網址」。${C_RESET}\n\n"
