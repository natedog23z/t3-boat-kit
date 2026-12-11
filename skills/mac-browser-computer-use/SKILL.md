---
name: mac-browser-computer-use
description: >-
  Use when setting up or using background browser automation (OpenCode browse)
  or native macOS desktop automation (cua-driver) in T3 Code and coding agents
  without stealing window focus. Covers routing rules across real web/logged-in
  sites, localhost dev servers, and native Mac apps, plus installation and
  zero-focus-steal verification.
---
# Background Browser & Native macOS Computer Use (`browse` + `cua-driver`)

Use this skill whenever you need to browse real logged-in websites, interact with native macOS apps, or set up/verify the background browser and desktop automation stack on a Mac without stealing the user's window focus.

## Routing Rules

1. **Real web, logged-in sites, 1Password, Passkeys:**
   - Use **OpenCode `browse`** (MCP server `browse` or `~/.local/bin/browse`) first.
   - Prefer `browse execute` (batched JavaScript using the `page` global) and `snapshot()` + `ref()` over repeated screenshots.
   - Always close every tab you opened (`await page.close()` inside a `finally` block).
   - Never raise Chrome windows unasked. At login, 2FA, Passkey, CAPTCHA/human-verification, or payment gates, call `handoff("...")` so the user clicks once in-page — never retry-loop or bypass gates.
   - Do **not** install raw CDP proxies (such as `cdp-share` or unauthenticated loopback relays) or spin up a second isolated Chrome profile.
2. **Localhost dev servers:**
   - Use the IDE / T3 Code built-in preview tool (`preview_*`) when available; otherwise use OpenCode `browse`.
3. **Native macOS apps (non-browser):**
   - Use **`cua-driver`** in embedded background mode (`delivery_mode: "background"` first).
   - Always reuse a short `session` label across read and act calls (for example `"session": "app-task"`).
   - Pass both `pid` and `window_id` (from `list_windows`) to `get_window_state`.
   - Only fall back to `delivery_mode: "foreground"` (which restores the previous app automatically) if a non-AX Electron app drops background clicks **and** the user explicitly asked to act in it.
   - Never call `bring_to_front` and never leave another app in the foreground.
4. **Never disrupt active apps:**
   - Never quit or restart Chrome or any app the user is actively using without asking first.

---

## First-Time Mac Setup

### 1. OpenCode `browse` (real Chrome, 1Password, Passkeys)

```bash
curl -fsSL https://opencode.ai/browse/install | bash
~/.local/bin/browse install -y
```

- **Chrome extension (one-time human step):** open the OpenCode Browse Chrome Web Store extension (`https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg`), install it, and pair once over ECDH.
- **Verify connection:**
  ```bash
  ~/.local/bin/browse status --json    # confirm "connected": true and "pairingState": "connected"
  ```
- **Register centrally in T3 Code:** in a Full-access T3 thread call `t3_mcp_server_update` for `browse` with `{ "enabled": true, "command": "<expanded $HOME>/.local/bin/browse", "args": ["mcp"] }` (or add it under **Settings → Tools**).
- **Chrome remote debugging reminder:** turn Chrome remote debugging **OFF** if it was previously enabled so Chrome 144+ stops popping *"Allow remote debugging?"* dialogs.
- **Optional infobar tip:** if the user wants to hide Chrome's temporary extension-debugging infobar too, share the one-line launch option `--silent-debugger-extension-api` (do **not** quit their running Chrome without asking).

### 2. `cua-driver` (native macOS apps in embedded background mode)

```bash
/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
```

Start `cua-driver` in embedded background mode so it inherits the terminal/IDE macOS Accessibility and Screen Recording grants with zero extra popups and zero cursor overlay (clearing any stale socket first only when no `cua-driver serve` process is running):

```bash
if ! pgrep -f "cua-driver serve" >/dev/null 2>&1; then
  rm -f "$HOME/Library/Caches/cua-driver/cua-driver.sock"
  CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT=1 nohup "$HOME/.local/bin/cua-driver" serve --embedded --no-permissions-gate --no-overlay >/tmp/cua-driver.log 2>&1 </dev/null &
fi
```

Verify open windows list cleanly in the background:

```bash
"$HOME/.local/bin/cua-driver" call list_windows '{}' | head -c 400
```

---

## Live Background Verification (Zero Focus Steal)

Record the frontmost app before and after each test via macOS System Events and confirm it never changes:

```bash
frontmost() {
  osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true'
}

# 1. OpenCode browse background tab + snapshot + close
BEFORE="$(frontmost)"
"$HOME/.local/bin/browse" execute '
  try {
    await page.goto("https://news.ycombinator.com", { waitUntil: "domcontentloaded" });
    const headline = await page.evaluate(() => document.querySelector(".titleline > a")?.textContent?.trim() || document.title);
    const snap = await snapshot({ interactive: true });
    return { headline, snapshotChars: typeof snap === "string" ? snap.length : JSON.stringify(snap).length };
  } finally {
    await page.close();
  }
'
AFTER="$(frontmost)"
echo "browse focus unchanged: $BEFORE -> $AFTER"

# 2. cua-driver read-only get_window_state (include_screenshot: false)
BEFORE="$(frontmost)"
ARGS="$("$HOME/.local/bin/cua-driver" call list_windows '{}' | /opt/homebrew/bin/node -e '
  const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const w = (d.windows || []).find(x => x.is_on_screen && x.layer === 0 && (x.bounds?.height || 0) > 100);
  if (!w) process.exit(1);
  console.log(JSON.stringify({ pid: w.pid, window_id: w.window_id, include_screenshot: false, session: "verify" }));
')"
"$HOME/.local/bin/cua-driver" call get_window_state "$ARGS" | head -c 300
AFTER="$(frontmost)"
echo "cua-driver focus unchanged: $BEFORE -> $AFTER"
```
