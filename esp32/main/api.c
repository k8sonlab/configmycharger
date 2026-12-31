// The website's way to the charger. The page speaks to the charger as it does over USB (src/core/usb.ts), and the bridge
// only passes the reports on (remote.c), so everything that works over USB works here.
//
// ws://BRIDGE/api/hid:
//   1. The browser sends the text "admin:PASSWORD", the user and password of the setup page. The answer is the text "ok",
//      or why not, after which the bridge closes the connection.
//   2. Then binary messages: two bytes that number the request, and the 64 bytes of a report. The answer has the same
//      number and the charger's 64 bytes, or nothing after the number when there is no answer.
// It is off until the person switches it on, on the setup page. One browser at a time: a new sign-in takes over.
#include "api.h"
#include <string.h>
#include <unistd.h>
#include "charger.h"
#include "config.h"
#include "remote.h"

#define NUMBER 2
#define MESSAGE (NUMBER + IC_REPORT_SIZE)

static httpd_handle_t web;

static void end(int socket) { httpd_sess_trigger_close(web, socket); }

bool api_in_use(void) { return remote_in_use(end); }

void api_sign_out(void) { remote_sign_out(end); }

void api_closed(httpd_handle_t server, int socket) {
  remote_closed(end, socket);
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

static esp_err_t handle(httpd_req_t *req) {
  if (req->method == HTTP_GET) return ESP_OK; // the handshake is done
  uint8_t data[96] = { 0 };
  httpd_ws_frame_t frame = { 0 };
  if (httpd_ws_recv_frame(req, &frame, 0) != ESP_OK || frame.len >= sizeof data) return ESP_FAIL;
  frame.payload = data;
  if (frame.len && httpd_ws_recv_frame(req, &frame, frame.len) != ESP_OK) return ESP_FAIL;
  int socket = httpd_req_to_sockfd(req);
  if (frame.type == HTTPD_WS_TYPE_TEXT) {
    const char *why = remote_sign_in(end, socket, &config.remote, (const char *)data, NULL);
    return why ? turn_away(req, why) : say(req, "ok");
  }
  // Only the browser that signed in last is served, and only while website control stays on.
  if (frame.type != HTTPD_WS_TYPE_BINARY || frame.len != MESSAGE || !config.remote) return ESP_FAIL;
  uint8_t answer[MESSAGE] = { data[0], data[1] };
  bool answered;
  const char *why;
  if (!remote_relay(end, socket, data + NUMBER, answer + NUMBER, &answered, &why)) return why ? turn_away(req, why) : ESP_FAIL;
  httpd_ws_frame_t out = { .type = HTTPD_WS_TYPE_BINARY, .payload = answer, .len = answered ? MESSAGE : NUMBER };
  return httpd_ws_send_frame(req, &out);
}

void api_register(httpd_handle_t server) {
  web = server;
  const httpd_uri_t route = { .uri = "/api/hid", .method = HTTP_GET, .handler = handle, .is_websocket = true };
  ESP_ERROR_CHECK(httpd_register_uri_handler(server, &route));
}
