// Web push: the encryption of a message for one browser (RFC 8291, aes128gcm of RFC 8188) and the signed proof of who
// sends it (RFC 8292, VAPID). Only mbedTLS, so that it can also be compiled and checked on a computer.
#pragma once
#include <stddef.h>
#include <stdint.h>

#define WEBPUSH_OVERHEAD (16 + 4 + 1 + 65 + 1 + 16)

typedef int (*webpush_rng_t)(void *, unsigned char *, size_t);

/**
 * Writes the request body for `text` into `out`, which holds length + WEBPUSH_OVERHEAD bytes. `p256dh` and `auth` are
 * the subscription's keys. Returns the body's length, or 0 when a key is not usable.
 */
size_t webpush_encrypt(const uint8_t p256dh[65], const uint8_t auth[16], const void *text, size_t length, uint8_t *out,
  webpush_rng_t rng, void *rng_state);

/** The Authorization header: "vapid t=<token>, k=<public key>". Returns 0 on success. */
int webpush_authorization(const uint8_t private_key[32], const uint8_t public_key[65], const char *audience,
  long long expires, char *out, size_t size, webpush_rng_t rng, void *rng_state);
