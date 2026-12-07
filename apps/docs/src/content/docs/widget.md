---
title: Widget
description: Embed the chat widget and control it from the host page
---

The bot's **Install** tab generates the snippet:

```html
<script src="https://support.example.com/widget.js" data-key="pk_live_..." async></script>
```

`data-key` is the bot's public key. The loader is small; the chat bundle is fetched only when
the visitor first opens it.

## Attributes

| Attribute       | Values                             | Meaning                                                                                                            |
| --------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `data-key`      | public key                         | Required; identifies the bot                                                                                       |
| `data-position` | `right` (default), `left`          | Launcher and panel side                                                                                            |
| `data-open`     | `true`                             | Open as soon as the page loads                                                                                     |
| `data-locale`   | `en`, `es`, `fr`, `de`, `pt`, `hi` | Force UI language; regional tags such as `pt-BR` match the base language. Otherwise uses the browser, then English |
| `async`         | —                                  | Recommended so the host page is not blocked                                                                        |

## JavaScript API

`window.AiloomChat` is available immediately after the loader runs, even before the chat
bundle has loaded. Calls are queued:

```js
AiloomChat.open();
AiloomChat.close();
const off = AiloomChat.on('message', () => console.log('new message'));
// later
off();
```

Events: `open`, `close`, `message`. `on()` returns an unsubscribe function.

The widget ships English, Spanish, French, German, Portuguese, and Hindi UI text. If no supported
language is set with `data-locale`, it uses the visitor's browser language when available and falls
back to English otherwise.

```js
document.querySelector('#help')?.addEventListener('click', () => AiloomChat.open());
```

## Identifying visitors

For a non-sensitive contact label, a host page can attach identity fields to the current visitor:

```js
await AiloomChat.identify({
  externalId: currentUser.id,
  email: currentUser.email,
  name: currentUser.name,
  attributes: { plan: currentUser.plan },
});
```

`identify()` is queued if the main bundle has not loaded yet. It updates only the current visitor's
contact. An `externalId` already belonging to another contact is rejected rather than merged. A
browser call is unverified and must never authorize account-specific reads or changes. Never place a
workspace API key or provider credential in browser code.

### Verified identity assertions

To authorize customer-specific lookups, configure the bot's **Verified visitor identity** settings
with your issuer and an Ed25519 public JWK. Keep the matching private key on your application
server. Your server signs a short-lived JWT with `iss` set to the configured issuer, `aud` containing
both the bot's public widget key and workspace ID, `sub` set to the immutable customer ID, `iat`,
`exp` no more than two minutes later, and a unique UUID `jti`. Optional `email` and `name` claims are
copied to the contact. The host page passes the signed token to the widget:

```js
await AiloomChat.identify({ assertion: signedAssertion });
```

AiLoom verifies the signature and claims, binds the subject to the current visitor contact, and
rejects a reused `jti`. The JWT and its claims are not stored. A successfully verified identity can
replace an earlier browser-claimed ID; an already verified contact cannot change customer ID.
Assertions establish identity only. A connector still must constrain every customer-specific
lookup to the verified subject, and a user-entered record ID is never proof of ownership.

Visitors without a signed-in host account can prove email ownership with a one-time code:

```js
await AiloomChat.requestIdentityCode('buyer@example.com');
// Ask the visitor for the code delivered to their inbox.
await AiloomChat.identify({ email: 'buyer@example.com', code: '123456' });
```

Codes expire after ten minutes, can be used once, and allow five verification attempts. A new
code invalidates the previous code for that visitor session. The API limits requests per session
and IP; it stores keyed hashes rather than the email address or code in the challenge row. Email
verification permits lookups explicitly bound to that verified address. It does not establish a
host application's customer ID.

## Allowed origins

Add every host page origin to the bot's allowed origins, including scheme and port, for
example `https://shop.example.com` or `http://localhost:8090`. Origins are checked exactly;
wildcards are supported only for subdomains where the admin exposes them. A page on an
unlisted origin cannot create a session.

## Welcome interactions

Admins can configure welcome cards, a horizontally scrollable card carousel, quick replies, and
one structured support form in the bot's **Interactions** tab. These appear before the visitor
sends their first message. Card destinations and images require HTTPS; optional image descriptions
let admins mark images as decorative or provide useful alternative text. Card, reply, field,
option, and text lengths are bounded by the API schema.

Quick replies send their admin-written prompt as a normal visitor message. Form submissions are
validated by the browser and sent as a plain-text visitor message through the existing conversation
endpoint. They become part of the conversation and are processed by the bot's configured AI and
support team. Do not ask for passwords, payment details, or other sensitive information. Select
fields accept only the options configured by an admin. Widget interactions do not run model-defined
actions or arbitrary URLs.

The widget uses native links, buttons, labels, and form controls with visible keyboard focus. The
cards carousel can be scrolled horizontally on touch screens or with its previous/next controls.

## Customer attachments

Visitors can attach a supported document or image to a conversation when the instance has a
reachable ClamAV scanner. Files are checked by signature and size, and remain scoped to the
visitor, bot, workspace, and conversation. Image OCR runs locally; extracted text is shown to the
visitor to review before it can be sent as a message. See [Customer uploads](/customer-uploads/)
for supported formats, storage backends, scanner configuration, and retention behavior.

## Content Security Policy

If the host page sends a CSP, allow the platform origin for scripts and connections:

```text
script-src  'self' https://support.example.com;
connect-src 'self' https://support.example.com;
style-src   'self' 'unsafe-inline';
```

The widget renders inside a shadow root, so host page CSS does not leak in and widget CSS
does not leak out. The launcher is a custom element appended to `document.body`.

## Proof of work

Bots can require a proof-of-work challenge before a session is created. The widget solves it
automatically. If the bot uses challenges, set `CHALLENGE_SECRET` on the server; without it
challenge-enabled bots fail closed.
