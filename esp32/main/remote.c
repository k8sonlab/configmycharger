#include "remote.h"
#include <stdio.h>
#include <string.h>
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "app.h"
#include "config.h"

#define IN_USE_US (10 * 1000000LL)
#define BUSY_US (5 * 1000000LL) // a browser that wrote this recently is not taken over

// `lock` guards who is signed in and is only held for a moment. `relaying` lets one report at a time through to the
// bridge's task, which takes as long as the charger does.
static SemaphoreHandle_t lock, relaying;
static remote_end_t session_end; // NULL: nobody is signed in
static int session_id;
static int64_t heard, wrote;

void remote_start(void) {
  lock = xSemaphoreCreateMutex();
  relaying = xSemaphoreCreateMutex();
}

static void take(void) { xSemaphoreTake(lock, portMAX_DELAY); }
static void give(void) { xSemaphoreGive(lock); }

static bool is(remote_end_t end, int id) { return session_end == end && session_id == id; }

bool remote_signed_in(remote_end_t end, int id) {
  take();
  bool yes = is(end, id);
  give();
  return yes;
}

bool remote_in_use(remote_end_t end) {
  take();
  bool yes = session_end && (!end || session_end == end) && esp_timer_get_time() - heard < IN_USE_US;
  give();
  return yes;
}

/** Takes the session away from whoever has it and tells the bridge. Returns how to close their connection. */
static remote_end_t drop(int *id) {
  remote_end_t end = session_end;
  *id = session_id;
  session_end = NULL;
  if (end) app_relay_end();
  return end;
}

const char *remote_sign_in(remote_end_t end, int id, const bool *on, const char *given, bool (*alive)(int id)) {
  if (!app_charger_plugged()) return "No charger is plugged into the bridge";
  take();
  // The password and the switch are read with the lock held: a change of either signs out after it was stored, which
  // then either finds this session or comes before the new values are compared here.
  char expected[80];
  snprintf(expected, sizeof expected, "admin:%s", config.admin_password);
  if (!*on || !config.admin_password[0]) {
    give();
    return on == &config.bluetooth ? "Bluetooth is off. Switch it on on the bridge's setup page"
      : "Website control over network is off. Switch it on on the bridge's setup page";
  }
  if (strcmp(given, expected)) {
    give();
    vTaskDelay(pdMS_TO_TICKS(1000)); // slows down guessing
    return "Wrong user or password";
  }
  // Asked with the lock held: a connection that closes now is dropped by its remote_closed() right after.
  if (alive && !alive(id)) {
    give();
    return "The connection ended";
  }
  remote_end_t other = NULL;
  int other_id = 0;
  if (session_end && !is(end, id)) {
    if (esp_timer_get_time() - wrote < BUSY_US) {
      give();
      return "Another browser is changing something on the charger. Try again in a few seconds";
    }
    other = drop(&other_id);
  }
  session_end = end;
  session_id = id;
  heard = esp_timer_get_time();
  give();
  if (other) other(other_id);
  return NULL;
}

bool remote_relay(remote_end_t end, int id, const uint8_t *request, uint8_t *reply, bool *answered, const char **why) {
  *why = NULL;
  *answered = false;
  xSemaphoreTake(relaying, portMAX_DELAY);
  // Looked at after the wait, so that a connection that was taken over meanwhile gets nothing through.
  take();
  bool mine = is(end, id);
  if (mine) {
    heard = esp_timer_get_time();
    if (request[2] == 0x10) wrote = heard; // a write
  }
  give();
  if (mine && !app_charger_plugged()) {
    *why = "The charger was unplugged from the bridge";
    mine = false;
  }
  if (mine) {
    *answered = !app_relay(request, reply);
    // The session may have ended while the report was on its way, and the bridge told of that before it had the
    // report. It is told again, so that an order lock the report opened is closed.
    if (!remote_signed_in(end, id)) app_relay_end();
  }
  xSemaphoreGive(relaying);
  return mine;
}

void remote_closed(remote_end_t end, int id) {
  take();
  int ignored;
  if (is(end, id)) drop(&ignored);
  give();
}

void remote_sign_out(remote_end_t end) {
  take();
  remote_end_t was = NULL;
  int id = 0;
  if (!end || session_end == end) was = drop(&id);
  give();
  if (was) was(id);
}
