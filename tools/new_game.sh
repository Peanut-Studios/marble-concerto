#!/usr/bin/env bash
# Create a new game repo from the web template and wire it to itch.io.
# Usage: tools/new_game.sh <repo-name> [itch-game-slug] ["Title: tagline"]   (slug defaults to the repo name)
# The repo description "Title: tagline" becomes the itch.io page title and tagline.
# Needs: gh (logged in), BUTLER_API_KEY in the environment. ITCH_USER defaults to mibingy in CI.
set -euo pipefail
name="${1:?repo name}"; slug="${2:-$1}"; desc="${3:-}"
owner="${OWNER:-Peanut-Studios}"
: "${BUTLER_API_KEY:?set BUTLER_API_KEY}"
gh repo create "$owner/$name" --private --template "Peanut-Studios/web-game-template" --clone ${desc:+--description "$desc"}
[ "$slug" = "$name" ] || gh variable set ITCH_GAME -R "$owner/$name" --body "$slug"
gh secret set BUTLER_API_KEY -R "$owner/$name" --body "$BUTLER_API_KEY"
echo "Created $owner/$name. The studio PC creates the Draft itch.io page '$slug' within 15 minutes and re-runs the build to ship to it."
