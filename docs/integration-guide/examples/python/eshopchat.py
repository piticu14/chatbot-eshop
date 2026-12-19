"""E-shop chat: customer sign-in and the order-lookup webhook, for a Python shop server.

Standard library only. Self-test: python3 eshopchat.py --self-test
"""

import hashlib
import hmac
import json
import os
import re
import sys
import time
from pathlib import Path

# From the chat dashboard. Keep it on the server (environment variable or secret store).
SITE_SECRET = os.environ.get("ESHOPCHAT_SITE_SECRET", "")
TOLERANCE_SECONDS = 300
_HEADER = re.compile(r"^t=(\d+),v1=([0-9a-f]{64})$")


def _hmac_hex(secret: str, text: str) -> str:
    return hmac.new(secret.encode("utf-8"), text.encode("utf-8"), hashlib.sha256).hexdigest()


def sign_customer(secret: str, customer_id: str, issued_at: int | None = None) -> dict:
    """For EshopChat.init({ customer }): only for a customer who is signed in on your shop."""
    issued_at = int(time.time()) if issued_at is None else issued_at
    return {
        "id": str(customer_id),
        "issuedAt": issued_at,
        "signature": _hmac_hex(secret, f"{customer_id}.{issued_at}"),
    }


def verify_webhook(secret: str, header: str | None, raw_body: str, now: int | None = None) -> bool:
    """Checks the X-EshopChat-Signature header against the raw request body (as text)."""
    match = _HEADER.match(header or "")
    if not match:
        return False
    timestamp = int(match.group(1))
    now = int(time.time()) if now is None else now
    if abs(now - timestamp) > TOLERANCE_SECONDS:
        return False
    return hmac.compare_digest(_hmac_hex(secret, f"{timestamp}.{raw_body}"), match.group(2))


def answer_lookup(request: dict, find_order) -> dict:
    """Return the order only if it exists AND the proof matches; otherwise null, without saying
    which part was wrong. Send only these fields: no prices, addresses or names."""
    order = find_order(request.get("orderNumber"))
    if order is None:
        return {"order": None}
    if "customerId" in request:
        proven = order["customerId"] == request["customerId"]
    else:
        proven = order["email"].strip().lower() == str(request.get("email", "")).strip().lower()
    if not proven:
        return {"order": None}
    answer = {"number": order["number"], "status": order["status"]}
    for field in ("statusText", "carrier", "trackingUrl", "expectedDelivery"):
        if order.get(field):
            answer[field] = order[field]
    answer["items"] = [{"name": i["name"], "quantity": i["quantity"]} for i in order["items"]]
    return {"order": answer}


# Your order-lookup URL, for example in Flask:
#
#   @app.post("/eshopchat/order-lookup")
#   def order_lookup():
#       raw = request.get_data(as_text=True)
#       if not verify_webhook(SITE_SECRET, request.headers.get("X-EshopChat-Signature"), raw):
#           return "", 401
#       return jsonify(answer_lookup(json.loads(raw), find_order_in_your_database))


def _self_test() -> None:
    v = json.loads((Path(__file__).parent / "../../test-vectors.json").read_text("utf-8"))

    def check(name: str, ok: bool) -> None:
        if not ok:
            raise SystemExit(f"FAIL {name}")
        print(f"ok {name}")

    c = sign_customer(v["siteSecret"], v["customer"]["id"], v["customer"]["issuedAt"])
    check("customer signature", c["signature"] == v["customer"]["signature"])
    n = sign_customer(v["siteSecret"], v["nonAscii"]["id"], v["nonAscii"]["issuedAt"])
    check("non-ASCII customer ID", n["signature"] == v["nonAscii"]["signature"])
    w = v["webhook"]
    check("webhook signature", verify_webhook(v["siteSecret"], w["header"], w["body"], w["timestamp"]))
    check("changed body refused", not verify_webhook(v["siteSecret"], w["header"], w["body"] + " ", w["timestamp"]))
    check("old call refused", not verify_webhook(v["siteSecret"], w["header"], w["body"], w["timestamp"] + 301))
    check("other secret refused", not verify_webhook("ssk_other", w["header"], w["body"], w["timestamp"]))
    order = {
        "number": "2026001234",
        "email": "jana.novakova@example.com",
        "customerId": "cust-1001",
        "status": "shipped",
        "items": [{"name": "Boty", "quantity": 1, "price": 2290}],
    }
    find = lambda number: order if number == order["number"] else None  # noqa: E731
    request = json.loads(w["body"])
    check("matching e-mail answers", answer_lookup(request, find)["order"]["status"] == "shipped")
    check("no price sent", "price" not in answer_lookup(request, find)["order"]["items"][0])
    check("wrong e-mail gets null", answer_lookup({**request, "email": "x@example.com"}, find)["order"] is None)
    by_customer = {"type": "order_lookup", "requestId": "r", "orderNumber": order["number"]}
    check("other customer gets null", answer_lookup({**by_customer, "customerId": "c2"}, find)["order"] is None)


if __name__ == "__main__" and "--self-test" in sys.argv:
    _self_test()
