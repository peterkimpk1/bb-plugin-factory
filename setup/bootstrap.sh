#!/bin/sh
# The one setup command for the Factory in your own BB. Paste this line into
# Terminal (docs/collaborator-setup.md explains each step):
#
#   gh api -H "Accept: application/vnd.github.raw" repos/peterkimpk1/bb-plugin-factory/contents/setup/bootstrap.sh | sh
#
# It downloads setup/bootstrap.mjs, setup/defaults.json and the routing file
# setup/registry.json from GitHub with your GitHub sign-in, runs them with
# Node, and deletes them again. To try a branch, put FACTORY_SETUP_REF=<branch>
# before sh and add ?ref=<branch> to the path after gh api.
set -eu

repo=peterkimpk1/bb-plugin-factory
ref=${FACTORY_SETUP_REF:-main}
stack="Follow “What you need before you start” in the Factory setup guide, then run this again."

# The Factory is set up on one stack: a Mac with Apple silicon, like Peter's.
# hw.optional.arm64 is 1 on Apple silicon, also under Rosetta.
if [ "$(uname -s)" != Darwin ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ]; then
  echo "This computer is outside the Factory's stack: the setup runs only on a Mac with Apple silicon (M1 or newer), set up like Peter's. It stops here; ask Peter before you go further." >&2
  exit 1
fi
if ! command -v gh >/dev/null 2>&1; then
  echo "This Mac is outside the Factory's stack: the GitHub CLI (gh) is not installed. $stack" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "This Mac is outside the Factory's stack: Node.js is not installed. $stack" >&2
  exit 1
fi
major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 22 ]; then
  echo "This Mac is outside the Factory's stack: it has Node.js $(node --version), and the stack needs 22 or newer. $stack" >&2
  exit 1
fi

dir=$(mktemp -d "${TMPDIR:-/tmp}/factory-setup.XXXXXX")
trap 'rm -rf "$dir"' EXIT
for file in bootstrap.mjs defaults.json registry.json; do
  if ! gh api -H "Accept: application/vnd.github.raw" "repos/$repo/contents/setup/$file?ref=$ref" >"$dir/$file" 2>"$dir/error"; then
    echo "Could not download setup/$file from $repo ($ref): $(head -n 1 "$dir/error")" >&2
    echo "If you are not signed in to GitHub, run: gh auth login. If GitHub says Not Found, ask Peter for access to $repo." >&2
    exit 1
  fi
done
node "$dir/bootstrap.mjs" --ref "$ref" </dev/null
