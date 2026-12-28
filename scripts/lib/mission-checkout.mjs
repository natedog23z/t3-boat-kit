import { check, repoOK, sha } from "./thread-mission.mjs";

// Boat's pre-clone. The repo is checked against a strict pattern before it reaches a shell.
export function workspace(card) {
  check(repoOK(card.repo), "invalid repo");
  return "/home/user/" + card.repo.split("/")[1];
}

// Boat pre-populates the trunk branch, sometimes with a blobless clone. The provider's normal
// Git context can materialize missing blobs. The credential-free launcher cannot.
export function checkoutCommand(s, a) {
  check(sha(a.base) && sha(s.card.start) && /^t3-thread\/[a-z][a-z0-9-]{0,39}\/candidate$/.test(s.ref));
  const dir = workspace(s.card);
  const url = "https://github.com/" + s.card.repo;
  return `set -eu
cd ${dir}
export GIT_TERMINAL_PROMPT=0
test "$(git remote get-url --all origin)" = ${url}.git ||
  test "$(git remote get-url --all origin)" = ${url}
test "$(git remote get-url --push --all origin)" = "$(git remote get-url --all origin)"
test -z "$(git status --porcelain)"
case "$(git rev-parse HEAD)" in
  ${s.card.start}|${a.base}) ;;
  *) exit 10 ;;
esac
test "$(git rev-parse --verify refs/remotes/origin/${s.ref})" = ${a.base} || exit 11
git merge-base --is-ancestor ${s.card.start} ${a.base}
git -c http.followRedirects=false diff --binary --no-ext-diff --no-textconv ${s.card.start} ${a.base} -- >/dev/null || exit 12
git checkout --quiet --detach ${a.base} || exit 13
test -z "$(git status --porcelain)"
if [ -x /usr/bin/google-chrome ]; then
  # Put EGL last to override capture scripts that request SwiftShader.
  mkdir -p /tmp/egl && test ! -L /tmp/egl && test ! -L /tmp/egl/chrome &&
    printf '%s\\n' '#!/bin/sh' 'exec /usr/bin/google-chrome "$@" --no-sandbox --disable-dev-shm-usage --ignore-gpu-blocklist --use-gl=angle --use-angle=gl-egl --disable-gpu-compositing' >/tmp/egl/chrome &&
    chmod +x /tmp/egl/chrome || exit 14
fi
git rev-parse HEAD`;
}

export function prepareCheckout(s, a, boat) {
  const r = boat("exec", a.vm.sandbox, checkoutCommand(s, a));
  const problem = {
    10: "unexpected HEAD",
    11: "candidate ref missing or moved",
    12: "partial clone object read failed",
    13: "checkout failed",
    14: "Chrome EGL wrapper setup failed",
  };
  check(
    !r.exitCodeInvalid && r.exitCode === 0 && r.stdout.trim() === a.base,
    "Worker setup: " +
      (problem[r.exitCode] ?? "cannot verify clean candidate") +
      "; reconcile or destroy this VM",
  );
}
