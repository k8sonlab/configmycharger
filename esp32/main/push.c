#include "push.h"
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "cJSON.h"
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_random.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "mbedtls/base64.h"
#include "webpush.h"

typedef struct {
  char endpoint[512];
  uint8_t p256dh[65], auth[16], private_key[32], public_key[65];
  int seconds;
} alert_t;

static atomic_bool busy;
static char result[96];
static _Atomic(const char *) state; // points to text that stays while it is shown

static int rng(void *unused, unsigned char *out, size_t length) {
  esp_fill_random(out, length); // true random numbers while the radio is on
  return 0;
}

/** Exactly `size` bytes from a value in base64url. */
static bool bytes(const cJSON *code, const char *name, uint8_t *out, size_t size) {
  const cJSON *item = cJSON_GetObjectItemCaseSensitive(code, name);
  if (!cJSON_IsString(item)) return false;
  char text[100];
  size_t n = strlen(item->valuestring), length = 0;
  if (n > sizeof text - 4) return false;
  for (size_t i = 0; i < n; i++) {
    char c = item->valuestring[i];
    text[i] = c == '-' ? '+' : c == '_' ? '/' : c;
  }
  while (n % 4) text[n++] = '=';
  return !mbedtls_base64_decode(out, size, &length, (const unsigned char *)text, n) && length == size;
}

static bool parse(const char *text, alert_t *alert) {
  cJSON *code = cJSON_Parse(text);
  const cJSON *endpoint = cJSON_GetObjectItemCaseSensitive(code, "e");
  bool ok = cJSON_IsString(endpoint) && !strncmp(endpoint->valuestring, "https://", 8)
    && strlen(endpoint->valuestring) < sizeof alert->endpoint && !strpbrk(endpoint->valuestring, "\"\\ \r\n")
    && bytes(code, "p", alert->p256dh, 65) && bytes(code, "a", alert->auth, 16)
    && bytes(code, "k", alert->private_key, 32) && bytes(code, "x", alert->public_key, 65);
  if (ok) strcpy(alert->endpoint, endpoint->valuestring);
  cJSON_Delete(code);
  return ok;
}

static void send_alert(const alert_t *alert) {
  static const char message[] = "{\"title\":\"Charger alert test\",\"body\":\"Sent by your bridge.\"}";
  uint8_t body[sizeof message + WEBPUSH_OVERHEAD];
  size_t length = webpush_encrypt(alert->p256dh, alert->auth, message, sizeof message - 1, body, rng, NULL);
  // The token is for the service's own address: the endpoint up to its path.
  char audience[160], authorization[700];
  snprintf(audience, sizeof audience, "%.*s", (int)(8 + strcspn(alert->endpoint + 8, "/")), alert->endpoint);
  time_t now = time(NULL);
  if (!length || webpush_authorization(alert->private_key, alert->public_key, audience, (long long)now + 12 * 3600,
      authorization, sizeof authorization, rng, NULL)) {
    state = "Not sent: the code's keys are not usable";
    return;
  }
  esp_http_client_config_t config = {
    .url = alert->endpoint, .method = HTTP_METHOD_POST, .timeout_ms = 15000,
    .crt_bundle_attach = esp_crt_bundle_attach, .buffer_size_tx = 2048,
  };
  esp_http_client_handle_t client = esp_http_client_init(&config);
  if (!client) {
    state = "Not sent: no memory";
    return;
  }
  esp_http_client_set_header(client, "TTL", "600");
  esp_http_client_set_header(client, "Urgency", "high");
  esp_http_client_set_header(client, "Content-Encoding", "aes128gcm");
  esp_http_client_set_header(client, "Content-Type", "application/octet-stream");
  esp_http_client_set_header(client, "Authorization", authorization);
  esp_http_client_set_post_field(client, (const char *)body, (int)length);
  esp_err_t err = esp_http_client_perform(client);
  int status = esp_http_client_get_status_code(client);
  if (err != ESP_OK) snprintf(result, sizeof result, "Not sent: %s", esp_err_to_name(err));
  else if (status >= 200 && status < 300) snprintf(result, sizeof result, "Accepted by the push service (%d)", status);
  else snprintf(result, sizeof result, "Refused by the push service (%d)", status);
  esp_http_client_cleanup(client);
  ESP_LOGI("push", "%s, %u bytes of stack left", result, (unsigned)uxTaskGetStackHighWaterMark(NULL));
  state = result;
}

static void task(void *given) {
  alert_t *alert = given;
  vTaskDelay(pdMS_TO_TICKS(alert->seconds * 1000));
  if (time(NULL) <= 1700000000) state = "Not sent: the time server has not answered";
  else send_alert(alert);
  free(alert);
  busy = false;
  vTaskDelete(NULL);
}

const char *push_test(const char *code, int seconds) {
  if (atomic_exchange(&busy, true)) return "A test is waiting to be sent";
  alert_t *alert = malloc(sizeof *alert);
  const char *problem = !alert ? "No memory" : !parse(code, alert) ? "That is not a whole alert code" : NULL;
  if (!problem) {
    alert->seconds = seconds;
    state = "Waiting to be sent";
    if (xTaskCreate(task, "push", 12288, alert, 4, NULL) != pdPASS) problem = "No memory";
  }
  if (problem) {
    free(alert);
    busy = false;
  }
  return problem;
}

const char *push_state(void) { return state; }
