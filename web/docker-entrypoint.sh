#!/bin/sh
set -e

# Called by the server image startup script before nginx starts.
# Generate runtime config.js from environment variables. Each analytics provider has an independent variable;
# unset providers remain disabled, load no scripts, and send no external requests. Multiple providers may be enabled together.

# GA4 and Baidu IDs contain only letters, numbers, and hyphens. Remove other characters
# so quotes and similar values cannot break the JavaScript strings in config.js as a defense-in-depth measure.
sanitize_id() {
    printf '%s' "$1" | tr -cd 'A-Za-z0-9-'
}

GA4_ID=$(sanitize_id "${ANALYTICS_GA4_ID:-}")
BAIDU_ID=$(sanitize_id "${ANALYTICS_BAIDU_ID:-}")

cat > /usr/share/nginx/html/config.js <<EOF
window.__RUNTIME_CONFIG__ = {
  ANALYTICS_GA4_ID: "${GA4_ID}",
  ANALYTICS_BAIDU_ID: "${BAIDU_ID}"
};
EOF

# The c011402 homepage loaded config.js before its module redirected / to /canvas.
cat >> /usr/share/nginx/html/config.js <<'EOF'
(() => {
  if (location.pathname !== "/" || !document.querySelector('script[type="module"][src="/assets/index-CSFwmrx7.js"]')) return;
  const key = "creativeone:refresh-home-c011402";
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
    location.reload();
  } catch {
    // Reloading requires a session marker to avoid a loop.
  }
})();
EOF
