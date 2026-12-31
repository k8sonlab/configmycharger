// The website's way to the charger. The page speaks to the charger as it does over USB (src/core/usb.ts), and the bridge
// only passes the reports on (chg_relay), so everything that works over USB works here.
//
// ws://BRIDGE/api/hid:
//   1. The browser sends the text "admin:PASSWORD", the user and password of the setup page. The answer is the text "ok",
//      or why not, after which the bridge closes the connection.
//   2. Then binary messages: two bytes that number the request, and the 64 bytes of a report. The answer has the same
//      number and the charger's 64 bytes, or nothing after the number when there is no answer.
// It is off until the person switches it on, on the setup page. One browser at a time: a new sign-in takes over.
#include "api.h"
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "app.h"
#include "charger.h"
#include "config.h"

#define NUMBER 2
#define MESSAGE (NUMBER + IC_REPORT_SIZE)
#define IN_USE_US (10 * 1000000LL)
#define BUSY_US (5 * 1000000LL) // a browser that wrote this recently is not taken over

static volatile int signed_in = -1; // the socket of the browser that signed in
static volatile int64_t heard, wrote;

bool api_in_use(void) { return signed_in >= 0 && esp_timer_get_time() - heard < IN_USE_US; }

void api_sign_out(httpd_handle_t server) {
  if (signed_in < 0) return;
  httpd_sess_trigger_close(server, signed_in);
  signed_in = -1;
  app_relay_end();
}

void api_closed(httpd_handle_t server, int socket) {
  if (socket == signed_in) {
    signed_in = -1;
    app_relay_end();
  }
  close(socket);
}

static esp_err_t say(httpd_req_t *req, const char *text) {
  httpd_ws_frame_t frame = { .type = HTTPD_WS_TYPE_TEXT, .payload = (uint8_t *)text, .len = strlen(text) };
  return httpd_ws_send_frame(req, &frame);
}

/** Says why, and ends the connection. */
static esp_err_t turn_away(httpd_req_t *req, const char *why) {
  say(req, why);
  return ESP_FAIL;
}

static esp_err_t sign_in(httpd_req_t *req, const char *given) {
  char expected[80];
  snprintf(expected, sizeof expected, "admin:%s", config.admin_password);
  if (!config.remote || !config.admin_password[0]) return turn_away(req, "Website control is off. Switch it on on the bridge's setup page");
  if (strcmp(given, expected)) {
    vTaskDelay(pdMS_TO_TICKS(1000)); // slows down guessing
    return turn_away(req, "Wrong user or password");
  }
  if (!app_charger_plugged()) return turn_away(req, "No charger is plugged into the bridge");
  int socket = httpd_req_to_sockfd(req);
  if (signed_in >= 0 && signed_in != socket) {
    if (esp_timer_get_time() - wrote < BUSY_US) return turn_away(req, "Another browser is changing something on the charger. Try again in a few seconds");
    httpd_sess_trigger_close(req->handle, signed_in);
    app_relay_end();
  }
  signed_in = socket;
  heard = esp_timer_get_time();
  return say(req, "ok");
}

static esp_err_t handle(httpd_req_t *req) {
  if (req->method == HTTP_GET) return ESP_OK; // the handshake is done
  uint8_t data[96] = { 0 };
  httpd_ws_frame_t frame = { 0 };
  if (httpd_ws_recv_frame(req, &frame, 0) != ESP_OK || frame.len >= sizeof data) return ESP_FAIL;
  frame.payload = data;
  if (frame.len && httpd_ws_recv_frame(req, &frame, frame.len) != ESP_OK) return ESP_FAIL;
  if (frame.type == HTTPD_WS_TYPE_TEXT) return sign_in(req, (const char *)data);
  // Only the browser that signed in last is served, and only while website control stays on.
  if (frame.type != HTTPD_WS_TYPE_BINARY || frame.len != MESSAGE || httpd_req_to_sockfd(req) != signed_in || !config.remote) return ESP_FAIL;
  if (!app_charger_plugged()) return turn_away(req, "The charger was unplugged from the bridge");
  heard = esp_timer_get_time();
  if (data[NUMBER + 2] == 0x10) wrote = heard; // a write
  uint8_t answer[MESSAGE] = { data[0], data[1] };
  bool answered = !app_relay(data + NUMBER, answer + NUMBER);
  httpd_ws_frame_t out = { .type = HTTPD_WS_TYPE_BINARY, .payload = answer, .len = answered ? MESSAGE : NUMBER };
  return httpd_ws_send_frame(req, &out);
}

void api_register(httpd_handle_t server) {
  const httpd_uri_t route = { .uri = "/api/hid", .method = HTTP_GET, .handler = handle, .is_websocket = true };
  ESP_ERROR_CHECK(httpd_register_uri_handler(server, &route));
}
