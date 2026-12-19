#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) the main flow: create a survey, ask a customer
# once, take their rating and comment over signed WhatsApp webhooks (one redelivered), label it, report it, honour STOP.
# Without the webhook secret, only the parts before the customer answers are checked.
# Usage: scripts/smoke.sh <base-url> [api-key] [whatsapp-app-secret]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key] [whatsapp-app-secret]}"
KEY="${2:-}"
SECRET="${3:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
id_of() { grep -o '"id":[0-9]*' | head -1 | cut -d: -f2; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  post() { curl -sf -X POST "$BASE$1" "${AUTH[@]}" "${@:3}" -d "$2"; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  TAG="$RANDOM$RANDOM"
  NUMBER="770000$TAG" # the WhatsApp number id must be at least 5 digits; $RANDOM can be short
  CUSTOMER="9198$(printf '%08d' "$((TAG % 100000000))")"
  curl -sf -X PUT "$BASE/v1/brand" "${AUTH[@]}" -d "{\"name\":\"Smoke $TAG\",\"waPhoneNumberId\":\"$NUMBER\"}" >/dev/null || fail "set up brand"
  SBODY="{\"name\":\"Smoke $TAG\",\"templateName\":\"order_feedback\"}"
  SID=$(post /v1/surveys "$SBODY" -H "idempotency-key: smoke-survey-$TAG" | id_of)
  [ -n "$SID" ] || fail "create survey"
  [ "$(post /v1/surveys "$SBODY" -H "idempotency-key: smoke-survey-$TAG" | id_of)" = "$SID" ] || fail "idempotent retry created a second survey"
  IBODY="{\"customers\":[{\"phone\":\"$CUSTOMER\",\"name\":\"Smoke\",\"ref\":\"#$TAG\"}]}"
  post "/v1/surveys/$SID/invites" "$IBODY" | grep -q '"invited":1' || fail "invite"
  post "/v1/surveys/$SID/invites" "$IBODY" | grep -q '"alreadyAsked":1' || fail "the customer was asked twice"
  RID=$(get "/v1/responses?survey=$SID" | sed 's/.*"responses":\[//' | id_of)
  [ -n "$RID" ] || fail "response list"

  # The worker has picked the invitation up: sent with a token, recorded as skipped without one.
  wait_for() { for _ in $(seq 1 60); do get "$1" | grep -Eq "$2" && return 0; sleep 1; done; fail "$3: $(get "$1")"; }
  wait_for "/v1/responses/$RID" '"delivery":"(sent|delivered|read|skipped)"' "invitation not sent"

  if [ -n "$SECRET" ]; then
    # Each message needs its own id; pass one to resend a message (a redelivery).
    hook() {
      local body="{\"object\":\"whatsapp_business_account\",\"entry\":[{\"changes\":[{\"value\":{\"metadata\":{\"phone_number_id\":\"$NUMBER\"},\"messages\":[{\"id\":\"wamid.smoke.$TAG.${2:-$RANDOM$RANDOM}\",\"from\":\"$CUSTOMER\",$1}]}}]}]}"
      local sig
      sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')
      curl -sf -X POST "$BASE/webhooks/whatsapp" -H "content-type: application/json" -H "x-hub-signature-256: sha256=$sig" -d "$body"
    }
    TAP="\"type\":\"button\",\"button\":{\"payload\":\"cp:$RID:bad\",\"text\":\"Bad\"}"
    hook "$TAP" tap | grep -q '"handled":1' || fail "signed webhook"
    hook "$TAP" tap | grep -q '"handled":0' || fail "a redelivery was handled twice"
    [ "$(status -X POST "$BASE/webhooks/whatsapp" -H 'content-type: application/json' -H 'x-hub-signature-256: sha256=00' -d '{}')" = 401 ] ||
      fail "an unsigned webhook was accepted"
    hook '"type":"text","text":{"body":"Box was torn aur 3 din late aaya"}' >/dev/null || fail "comment"
    wait_for "/v1/responses/$RID" '"sentiment":"negative"' "comment not labelled"
    get "/v1/responses/$RID" | grep -q "$CUSTOMER" && fail "the full phone number was returned"
    get "/v1/surveys/$SID/report" | grep -q '"commented":1' || fail "report"
    hook '"type":"text","text":{"body":"STOP"}' >/dev/null || fail "stop"
    post "/v1/surveys/$SID/invites" "${IBODY/\"#/\"#again-}" | grep -q '"optedOut":1' || fail "a customer who said STOP was asked again"
  else
    get "/v1/surveys/$SID/report" | grep -q '"invited":1' || fail "report"
  fi
fi
echo "smoke ok: $BASE"
