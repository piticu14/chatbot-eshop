<?php
// E-shop chat: customer sign-in and the order-lookup webhook, for a PHP shop (7.4+, no libraries).
// Self-test: php eshopchat.php --self-test

declare(strict_types=1);

const ESHOPCHAT_TOLERANCE_SECONDS = 300;

/** From the chat dashboard. Keep it on the server (environment variable or config outside the web root). */
function eshopchat_site_secret(): string
{
    return (string) getenv('ESHOPCHAT_SITE_SECRET');
}

/** For EshopChat.init({ customer }): only for a customer who is signed in on your shop. */
function eshopchat_sign_customer(string $secret, string $customerId, ?int $issuedAt = null): array
{
    $issuedAt = $issuedAt ?? time();
    return [
        'id' => $customerId,
        'issuedAt' => $issuedAt,
        'signature' => hash_hmac('sha256', $customerId . '.' . $issuedAt, $secret),
    ];
}

/** Checks the X-EshopChat-Signature header against the raw request body. */
function eshopchat_verify_webhook(string $secret, ?string $header, string $rawBody, ?int $now = null): bool
{
    if (!preg_match('/^t=(\d+),v1=([0-9a-f]{64})$/', (string) $header, $m)) {
        return false;
    }
    $timestamp = (int) $m[1];
    if (abs(($now ?? time()) - $timestamp) > ESHOPCHAT_TOLERANCE_SECONDS) {
        return false;
    }
    return hash_equals(hash_hmac('sha256', $timestamp . '.' . $rawBody, $secret), $m[2]);
}

/**
 * Returns the order only if it exists AND the proof matches; otherwise null, without saying which
 * part was wrong. Send only these fields: no prices, addresses or names.
 */
function eshopchat_answer_lookup(array $request, callable $findOrder): array
{
    $order = $findOrder((string) ($request['orderNumber'] ?? ''));
    if ($order === null) {
        return ['order' => null];
    }
    $proven = isset($request['customerId'])
        ? $order['customerId'] === $request['customerId']
        : strtolower(trim($order['email'])) === strtolower(trim((string) ($request['email'] ?? '')));
    if (!$proven) {
        return ['order' => null];
    }
    $answer = ['number' => $order['number'], 'status' => $order['status']];
    foreach (['statusText', 'carrier', 'trackingUrl', 'expectedDelivery'] as $field) {
        if (!empty($order[$field])) {
            $answer[$field] = $order[$field];
        }
    }
    $answer['items'] = array_map(
        fn ($i) => ['name' => $i['name'], 'quantity' => (int) $i['quantity']],
        $order['items']
    );
    return ['order' => $answer];
}

/** Your order-lookup URL (e.g. /eshopchat/order-lookup.php): */
function eshopchat_handle_request(callable $findOrder): void
{
    $raw = (string) file_get_contents('php://input');
    if (!eshopchat_verify_webhook(eshopchat_site_secret(), $_SERVER['HTTP_X_ESHOPCHAT_SIGNATURE'] ?? null, $raw)) {
        http_response_code(401);
        return;
    }
    header('Content-Type: application/json');
    echo json_encode(eshopchat_answer_lookup(json_decode($raw, true), $findOrder), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

/**
 * In the page template, for a signed-in customer: prints the `customer` value for EshopChat.init().
 * Example: customer: <?php echo eshopchat_customer_json((string) $customer->id); (then close the tag)
 */
function eshopchat_customer_json(string $customerId): string
{
    return json_encode(
        eshopchat_sign_customer(eshopchat_site_secret(), $customerId),
        JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
    );
}

if (PHP_SAPI === 'cli' && in_array('--self-test', $argv ?? [], true)) {
    $v = json_decode((string) file_get_contents(__DIR__ . '/../../test-vectors.json'), true);
    $check = function (string $name, bool $ok): void {
        if (!$ok) {
            fwrite(STDERR, "FAIL $name\n");
            exit(1);
        }
        echo "ok $name\n";
    };
    $c = eshopchat_sign_customer($v['siteSecret'], $v['customer']['id'], $v['customer']['issuedAt']);
    $check('customer signature', $c['signature'] === $v['customer']['signature']);
    $n = eshopchat_sign_customer($v['siteSecret'], $v['nonAscii']['id'], $v['nonAscii']['issuedAt']);
    $check('non-ASCII customer ID', $n['signature'] === $v['nonAscii']['signature']);
    $w = $v['webhook'];
    $check('webhook signature', eshopchat_verify_webhook($v['siteSecret'], $w['header'], $w['body'], $w['timestamp']));
    $check('changed body refused', !eshopchat_verify_webhook($v['siteSecret'], $w['header'], $w['body'] . ' ', $w['timestamp']));
    $check('old call refused', !eshopchat_verify_webhook($v['siteSecret'], $w['header'], $w['body'], $w['timestamp'] + 301));
    $check('other secret refused', !eshopchat_verify_webhook('ssk_other', $w['header'], $w['body'], $w['timestamp']));
    $order = [
        'number' => '2026001234',
        'email' => 'jana.novakova@example.com',
        'customerId' => 'cust-1001',
        'status' => 'shipped',
        'items' => [['name' => 'Boty', 'quantity' => 1, 'price' => 2290]],
    ];
    $find = fn (string $number) => $number === $order['number'] ? $order : null;
    $request = json_decode($w['body'], true);
    $check('matching e-mail answers', eshopchat_answer_lookup($request, $find)['order']['status'] === 'shipped');
    $check('no price sent', !isset(eshopchat_answer_lookup($request, $find)['order']['items'][0]['price']));
    $check('wrong e-mail gets null', eshopchat_answer_lookup(['email' => 'x@example.com'] + $request, $find)['order'] === null);
    $byCustomer = ['type' => 'order_lookup', 'requestId' => 'r', 'orderNumber' => $order['number'], 'customerId' => 'c2'];
    $check('other customer gets null', eshopchat_answer_lookup($byCustomer, $find)['order'] === null);
}
