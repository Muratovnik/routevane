---
status: adopted
---

# ADR 0063: use a Keenetic-issued token for device access

KeeneticOS 5.2 lets an operator generate, expire and revoke API access tokens
in the router interface. The device accepts a token in the `X-NDMA-TKN`
request header. The vendor describes manual issuance in its
[Access Tokens guide](https://support.keenetic.com/explorer/kn-1621/en/145107-access-tokens.html).

A Keenetic connection accepts a password or one explicitly supplied token.
The token accompanies requests to the configured endpoint, including backup
and read-back. Token mode skips password authentication. A rejected token ends
the operation. The local device destination policy and redirect refusal apply
to the whole session. HTTP sends this bearer credential in cleartext on the
local network. Use an HTTPS router address to encrypt it in transit.

The operator may supply the token for a single send. Saving a token follows
the same read-only verification and separate automatic-delivery consent as
[password storage](0059-saving-a-password-checks-it-first.md). SQLite stores
only its kind. The two secret types use distinct operating-system vault keys:
an interrupted switch cannot cause a password to be transmitted as a token.
Existing saved passwords retain their keys. Configuration transfer carries
neither credential. Removing the saved token clears local access and automatic
consent. Revocation on the router invalidates other copies.
