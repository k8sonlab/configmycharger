// Bridge My Charger for Linux: the ESP32 bridge as a program. It reads a charger over USB and publishes what it reads to MQTT,
// with the same code, topics and messages as esp32/. See bridge-linux/README.md.
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "bridge.h"
#include "mqtt.h"
#include "usb.h"

#ifndef VERSION
#define VERSION "dev"
#endif
#define CHARGER_TIMEOUT_MS 3000
#define ABOUT_EVERY_S 30

/** An environment variable, or `otherwise` when it is not set or empty. */
static const char *setting(const char *name, const char *otherwise) {
  const char *value = getenv(name);
  return value && *value ? value : otherwise;
}

static time_t uptime(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec;
}

// Commands arrive on the MQTT client's thread and wait here for the main thread, which SIGUSR2 wakes.
#define COMMANDS 8
static mqtt_command_t queued[COMMANDS];
static int queued_count;
static pthread_mutex_t queue_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_t main_thread;

static void queue_command(const mqtt_command_t *command) {
  pthread_mutex_lock(&queue_lock);
  if (queued_count < COMMANDS) queued[queued_count++] = *command;
  pthread_mutex_unlock(&queue_lock);
  pthread_kill(main_thread, SIGUSR2);
}

static bool next_command(mqtt_command_t *out) {
  pthread_mutex_lock(&queue_lock);
  bool any = queued_count > 0;
  if (any) {
    *out = queued[0];
    memmove(queued, queued + 1, (size_t)--queued_count * sizeof *queued);
  }
  pthread_mutex_unlock(&queue_lock);
  return any;
}

/** SIGTERM and SIGINT are blocked, so one that arrived during a long read is waiting. */
static bool stopping(void) {
  sigset_t pending;
  sigpending(&pending);
  return sigismember(&pending, SIGTERM) || sigismember(&pending, SIGINT);
}

int main(void) {
  setvbuf(stderr, NULL, _IOLBF, 0);
  bool take_commands = !strcmp(setting("COMMANDS", "0"), "1") || !strcmp(setting("COMMANDS", "0"), "true");
  main_thread = pthread_self();
  const mqtt_config_t mqtt = {
    .on_command = take_commands ? queue_command : NULL,
    .url = setting("MQTT_URL", NULL),
    .user = setting("MQTT_USER", NULL),
    .password = setting("MQTT_PASSWORD", NULL),
    .prefix = setting("MQTT_PREFIX", "icharger"),
    .ca = setting("MQTT_CA", NULL),
  };
  int poll_seconds = atoi(setting("POLL_SECONDS", "2"));
  bool auto_read = !strcmp(setting("AUTO_READ", "0"), "1") || !strcmp(setting("AUTO_READ", "0"), "true");
  if (!mqtt.url) {
    fprintf(stderr, "Set MQTT_URL, for example mqtt://192.168.1.10\n");
    return 2;
  }
  if (strlen(mqtt.prefix) > 64 || strpbrk(mqtt.prefix, "+#")) {
    fprintf(stderr, "MQTT_PREFIX must be at most 64 characters, without + and #\n");
    return 2;
  }
  if (poll_seconds < 1 || poll_seconds > 255) poll_seconds = 2;

  // The signals are waited for between two looks. Blocked before MQTT starts its thread, which inherits this.
  sigset_t signals;
  sigemptyset(&signals);
  sigaddset(&signals, SIGINT);
  sigaddset(&signals, SIGTERM);
  sigaddset(&signals, SIGUSR1); // read the memories
  sigaddset(&signals, SIGUSR2); // a command waits
  sigprocmask(SIG_BLOCK, &signals, NULL);
  if (!mqtt_start(&mqtt)) return 2;

  static chg_bridge_t bridge;
  chg_bridge_init(&bridge, mqtt_send, NULL);
  bridge.live_ms = (uint32_t)poll_seconds * 1000;
  bridge.stopping = stopping;
  chg_bridge_announce(&bridge);
  bool open = false, auto_pending = false, read_wanted = false;
  time_t started = uptime(), told = 0;
  for (;;) {
    chg_link_t link;
    if (open && usb_link_gone()) {
      usb_link_close();
      chg_bridge_detach(&bridge);
      open = false;
    }
    if (!open && usb_link_open(&link)) {
      open = true;
      auto_pending = auto_read;
      chg_bridge_attach(&bridge, link, CHARGER_TIMEOUT_MS);
    }
    mqtt_command_t command;
    while (!bridge.restart && next_command(&command)) chg_bridge_command(&bridge, command.name, command.payload);
    if (bridge.restart) break; // Docker starts the program again
    int pause = (int)(bridge.live_ms / 1000);
    if (read_wanted) {
      read_wanted = false;
      auto_pending = false;
      chg_bridge_read_memories(&bridge);
    } else if (open && !chg_bridge_poll(&bridge)) {
      // Silent for too long: open the connection again.
      usb_link_close();
      chg_bridge_detach(&bridge);
      open = false;
      pause += 3;
    }
    if (open && auto_pending && chg_bridge_idle(&bridge)) {
      auto_pending = false;
      chg_bridge_read_memories(&bridge);
    }
    if (!told || uptime() - told >= ABOUT_EVERY_S) {
      told = uptime();
      char json[128];
      snprintf(json, sizeof json, "{\"version\":\"%s\",\"uptime_s\":%lld}", VERSION, (long long)(told - started));
      mqtt_send(NULL, "bridge", json, true);
    }
    mqtt_catch_up();
    const struct timespec wait = { pause, 0 };
    int got = sigtimedwait(&signals, NULL, &wait);
    if (got == SIGUSR1) read_wanted = true;
    else if (got == SIGINT || got == SIGTERM) break;
  }
  // Nothing is watched from here on, so the channels are told as offline.
  if (open) {
    usb_link_close();
    chg_bridge_detach(&bridge);
  }
  mqtt_catch_up();
  mqtt_stop();
  return 0;
}
