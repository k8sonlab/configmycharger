#include "webpush.h"
#include <stdio.h>
#include <string.h>
#include "mbedtls/base64.h"
#include "mbedtls/ecdh.h"
#include "mbedtls/ecdsa.h"
#include "mbedtls/gcm.h"
#include "mbedtls/md.h"
#include "mbedtls/sha256.h"

static int hmac(const uint8_t *key, size_t key_length, const uint8_t *data, size_t length, uint8_t out[32]) {
  return mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), key, key_length, data, length, out);
}

/** A key pair of our own for this one message, and the secret it shares with the browser's key. */
static int agree(const uint8_t theirs[65], uint8_t ours[65], uint8_t secret[32], webpush_rng_t rng, void *state) {
  mbedtls_ecp_group group;
  mbedtls_ecp_point their_point, our_point;
  mbedtls_mpi d, z;
  mbedtls_ecp_group_init(&group);
  mbedtls_ecp_point_init(&their_point);
  mbedtls_ecp_point_init(&our_point);
  mbedtls_mpi_init(&d);
  mbedtls_mpi_init(&z);
  size_t length = 0;
  int bad = mbedtls_ecp_group_load(&group, MBEDTLS_ECP_DP_SECP256R1);
  if (!bad) bad = mbedtls_ecp_point_read_binary(&group, &their_point, theirs, 65);
  if (!bad) bad = mbedtls_ecp_check_pubkey(&group, &their_point);
  if (!bad) bad = mbedtls_ecp_gen_keypair(&group, &d, &our_point, rng, state);
  if (!bad) bad = mbedtls_ecp_point_write_binary(&group, &our_point, MBEDTLS_ECP_PF_UNCOMPRESSED, &length, ours, 65);
  if (!bad) bad = mbedtls_ecdh_compute_shared(&group, &z, &their_point, &d, rng, state);
  if (!bad) bad = mbedtls_mpi_write_binary(&z, secret, 32);
  mbedtls_mpi_free(&z);
  mbedtls_mpi_free(&d);
  mbedtls_ecp_point_free(&our_point);
  mbedtls_ecp_point_free(&their_point);
  mbedtls_ecp_group_free(&group);
  return bad;
}

size_t webpush_encrypt(const uint8_t p256dh[65], const uint8_t auth[16], const void *text, size_t length, uint8_t *out,
  webpush_rng_t rng, void *rng_state) {
  uint8_t *salt = out, *sender = out + 21, *body = out + 86, secret[32], prk[32], ikm[32], cek[32], nonce[32];
  uint8_t info[14 + 65 + 65 + 1] = "WebPush: info"; // then a zero, both public keys and the counter
  if (rng(rng_state, salt, 16) || agree(p256dh, sender, secret, rng, rng_state)) return 0;
  memcpy(info + 14, p256dh, 65);
  memcpy(info + 79, sender, 65);
  info[144] = 1;
  static const char cek_info[] = "Content-Encoding: aes128gcm\0\1", nonce_info[] = "Content-Encoding: nonce\0\1";
  if (hmac(auth, 16, secret, 32, prk) || hmac(prk, 32, info, sizeof info, ikm) || hmac(salt, 16, ikm, 32, prk)
    || hmac(prk, 32, (const uint8_t *)cek_info, sizeof cek_info - 1, cek)
    || hmac(prk, 32, (const uint8_t *)nonce_info, sizeof nonce_info - 1, nonce)) return 0;
  // The header: salt, record size 4096, and our public key as the key id.
  memcpy(out + 16, (const uint8_t[]){ 0, 0, 16, 0, 65 }, 5);
  memcpy(body, text, length);
  body[length] = 2; // marks the last record
  mbedtls_gcm_context gcm;
  mbedtls_gcm_init(&gcm);
  int bad = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, cek, 128);
  if (!bad) bad = mbedtls_gcm_crypt_and_tag(&gcm, MBEDTLS_GCM_ENCRYPT, length + 1, nonce, 12, NULL, 0, body, body,
    16, body + length + 1);
  mbedtls_gcm_free(&gcm);
  return bad ? 0 : length + WEBPUSH_OVERHEAD;
}

/** Base64 of the URL kind, without padding. Returns the length, or 0 when it does not fit. */
static size_t base64url(char *out, size_t size, const void *data, size_t length) {
  size_t n = 0;
  if (mbedtls_base64_encode((unsigned char *)out, size, &n, data, length)) return 0;
  while (n && out[n - 1] == '=') n--;
  out[n] = 0;
  for (size_t i = 0; i < n; i++) {
    if (out[i] == '+') out[i] = '-';
    else if (out[i] == '/') out[i] = '_';
  }
  return n;
}

static int sign(const uint8_t private_key[32], const uint8_t hash[32], uint8_t signature[64], webpush_rng_t rng, void *state) {
  mbedtls_ecp_group group;
  mbedtls_mpi d, r, s;
  mbedtls_ecp_group_init(&group);
  mbedtls_mpi_init(&d);
  mbedtls_mpi_init(&r);
  mbedtls_mpi_init(&s);
  int bad = mbedtls_ecp_group_load(&group, MBEDTLS_ECP_DP_SECP256R1);
  if (!bad) bad = mbedtls_mpi_read_binary(&d, private_key, 32);
  if (!bad) bad = mbedtls_ecp_check_privkey(&group, &d);
  if (!bad) bad = mbedtls_ecdsa_sign(&group, &r, &s, &d, hash, 32, rng, state);
  if (!bad) bad = mbedtls_mpi_write_binary(&r, signature, 32);
  if (!bad) bad = mbedtls_mpi_write_binary(&s, signature + 32, 32);
  mbedtls_mpi_free(&s);
  mbedtls_mpi_free(&r);
  mbedtls_mpi_free(&d);
  mbedtls_ecp_group_free(&group);
  return bad;
}

int webpush_authorization(const uint8_t private_key[32], const uint8_t public_key[65], const char *audience,
  long long expires, char *out, size_t size, webpush_rng_t rng, void *rng_state) {
  static const char header[] = "{\"typ\":\"JWT\",\"alg\":\"ES256\"}";
  char claims[256], token[600];
  uint8_t hash[32], signature[64];
  int length = snprintf(claims, sizeof claims, "{\"aud\":\"%s\",\"exp\":%lld,\"sub\":\"https://configmycharger.app\"}", audience, expires);
  if (length < 0 || length >= (int)sizeof claims) return -1;
  size_t at = base64url(token, sizeof token, header, sizeof header - 1);
  token[at++] = '.';
  size_t n = base64url(token + at, sizeof token - at, claims, (size_t)length);
  if (!n) return -1;
  at += n;
  if (mbedtls_sha256((const unsigned char *)token, at, hash, 0) || sign(private_key, hash, signature, rng, rng_state)) return -1;
  token[at++] = '.';
  char key[90];
  if (!base64url(token + at, sizeof token - at, signature, 64) || !base64url(key, sizeof key, public_key, 65)) return -1;
  length = snprintf(out, size, "vapid t=%s, k=%s", token, key);
  return length < 0 || length >= (int)size ? -1 : 0;
}
