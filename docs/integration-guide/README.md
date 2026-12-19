# Integration guide for shops

How a shop connects to the chat assistant: the widget, the catalogue, and order status for signed-in
customers. Everything here is a public contract. The machine-readable files are generated from the
code (`pnpm --filter api integration-guide`); a test fails if they differ.

| File | What it is |
| --- | --- |
| [`openapi.json`](openapi.json) | OpenAPI 3.1: chat API (widget), push API (shop server), order-lookup webhook |
| [`schemas/`](schemas/) | JSON Schemas: products for the JSON feed and the push API, pages, the signed customer, the order-lookup request and answer |
| [`test-vectors.json`](test-vectors.json) | Fixed inputs and the signatures they must give; test your code against them |
| [`examples/`](examples/) | Customer signing and the order-lookup webhook in [PHP](examples/php/eshopchat.php), [JavaScript](examples/javascript/eshopchat.mjs) and [Python](examples/python/eshopchat.py), no libraries |

You get from the chat dashboard (until it exists, from us):

- the **site key** `pk_live_…`: public, goes into the page;
- the **secret key** `sk_live_…`: for the push API, on your server only;
- the **site secret** `ssk_…`: for customer sign-in and order lookups, on your server only.

## 1. The widget

```html
<script src="https://…/widget.js" data-site-key="pk_live_…" async></script>
```

or `EshopChat.init({ siteKey, apiUrl, locale?, accent?, customer? })`. The chat works only on the
addresses (origins) you registered. `EshopChat.on('add_to_cart', ({ externalId, quantity }) => …)` tells
your page that the shopper clicked "add to cart" in the chat; your own cart code adds it.

## 2. The catalogue

Pick one or combine them:

- **Feed:** Heureka/Zboží XML, Google Merchant, CSV or JSON ([schema](schemas/json-feed-product.schema.json)) at a URL we fetch on a schedule.
- **Push API:** your server sends changes as they happen. `Authorization: Bearer sk_live_…`.
  `POST /v1/catalog/products:batch` (up to 500), `PUT`/`DELETE /v1/catalog/products/{externalId}`,
  `PUT`/`DELETE /v1/content/{externalId}` for pages. See `openapi.json`.
- **Pages:** we read your public pages (sitemap, robots.txt respected) for shipping, returns and other rules.

## 3. Order status for your customers

The assistant shows an order only to the customer it belongs to. Two ways to prove it:

- the shopper writes the order number **and the e-mail** used for the order; or
- the shopper is **signed in on your shop**, and your page tells the widget who they are, signed.

An order number alone is never enough.

### 3.1 Sign the signed-in customer

On your server, for a signed-in customer only:

```
issuedAt  = current Unix time in seconds
signature = hex( HMAC-SHA256( key = site secret as UTF-8 bytes, message = id + "." + issuedAt ) )
```

and pass it to the widget:

```html
<script src="https://…/widget.js" data-site-key="pk_live_…"
        data-customer-id="cust-1001" data-customer-issued-at="1766000000"
        data-customer-signature="cda2da19…" async></script>
```

or `EshopChat.init({ …, customer: { id, issuedAt, signature } })`. A signature is valid for 24 hours.
Sign again on every page load; never put the site secret in the page. If the signature is wrong,
the chat still works, without the sign-in, and the browser console says so.

### 3.2 Answer order lookups

Give us an HTTPS URL, e.g. `https://your-shop.example/eshopchat/order-lookup`. We call it with:

```http
POST /eshopchat/order-lookup
Content-Type: application/json
X-EshopChat-Signature: t=1766000100,v1=c2d34dfe…

{"type":"order_lookup","requestId":"…","orderNumber":"2026001234","email":"jana.novakova@example.com"}
```

The body has either `email` (what the shopper wrote) or `customerId` (your ID of the signed-in
customer), never both. Your endpoint must:

1. **Check our signature** on the raw body: `v1` must equal
   `hex(HMAC-SHA256(site secret, t + "." + raw body))`, compared in constant time, and `t` must be within
   300 seconds of now. Otherwise answer 401.
2. **Find the order and check the proof:** the e-mail matches the order's (ignore case), or the
   customer ID is the order's customer.
3. **Answer HTTP 200** with `{"order": {...}}` if both hold, else `{"order": null}`. Do not say which
   part was wrong.

The order may have only these fields ([schema](schemas/order-lookup-response.schema.json)):
`number`, `status` (`received`, `processing`, `shipped`, `delivered`, `cancelled`, `returned`,
`unknown`), `statusText`, `carrier`, `trackingUrl`, `expectedDelivery` (`YYYY-MM-DD`) and `items`
(`name`, `quantity`). **No prices, addresses, names or e-mails**: an answer with any other field is
rejected and the shopper is told to contact you. We wait 5 seconds, accept at most 64 KB and do not
follow redirects.

We send at most 5 lookups per chat visitor and 50 per shop per hour. The lookup result is not stored;
the answer is part of the conversation (data processing agreement).

### 3.3 Test it

Every example has a self-test against [`test-vectors.json`](test-vectors.json):

```sh
php examples/php/eshopchat.php --self-test
node examples/javascript/eshopchat.mjs --self-test
python3 examples/python/eshopchat.py --self-test
```

Run the same checks against your own code: the customer in `test-vectors.json` must give its
`signature`, and the webhook `header` must verify for its `body` at its `timestamp`.
