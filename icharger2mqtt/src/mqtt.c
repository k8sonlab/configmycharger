// MQTT with libmosquitto. What is sent, kept and repeated is the same as in esp32/main/mqtt_link.c.
#include <errno.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>
#include <mosquitto.h>
#include "mqtt.h"

// All but the three callbacks runs in the main thread, so the lists below need no lock.
#define RETAINED 96 // the memories of a full charger and the rest
#define EVENTS 32   // kept while there is no connection

static struct mosquitto *client;
static const char *prefix;
static atomic_bool connected, stale;
static atomic_int published; // the number of the last message the server has taken
static char address[256];
static int port;
static bool looping; // libmosquitto's thread runs, and connects again by itself from then on
static struct { char topic[24]; char *payload; } retained[RETAINED];
static char *waiting[EVENTS];
static int waiting_count;
static void (*command)(const mqtt_command_t *);

static void full_topic(char *out, size_t size, const char *topic) { snprintf(out, size, "%s/%s", prefix, topic); }

/** False when the library did not take the message. */
static bool send_now(const char *topic, const char *payload, int qos, bool retain) {
  char full[256];
  full_topic(full, sizeof full, topic);
  int err = mosquitto_publish(client, NULL, full, (int)strlen(payload), payload, qos, retain);
  // Above QoS 0, libmosquitto 2.0 keeps the message and sends it later even when it reports a lost connection, so
  // sending it again would double it.
  if (err == MOSQ_ERR_SUCCESS || (qos > 0 && (err == MOSQ_ERR_NO_CONN || err == MOSQ_ERR_CONN_LOST))) return true;
  fprintf(stderr, "Could not send %s: %s\n", full, mosquitto_strerror(err));
  return false;
}

/** Sends the events in their order. What cannot be sent stays for later. */
static void send_events(void) {
  int sent = 0;
  while (sent < waiting_count && send_now("events", waiting[sent], 1, false)) free(waiting[sent++]);
  waiting_count -= sent;
  memmove(waiting, waiting + sent, waiting_count * sizeof *waiting);
}

static void on_connect(struct mosquitto *m, void *unused, int result) {
  (void)unused;
  if (result) {
    fprintf(stderr, "The MQTT server refused: %s\n", mosquitto_connack_string(result));
    return;
  }
  fprintf(stderr, "Connected to the MQTT server\n");
  if (command) {
    char topic[256];
    full_topic(topic, sizeof topic, "cmd/+");
    mosquitto_subscribe(m, NULL, topic, 1);
  }
  stale = true;
  connected = true;
}

/** A message on cmd/NAME. A retained one is old news and must not run again. */
static void on_message(struct mosquitto *m, void *unused, const struct mosquitto_message *message) {
  (void)m; (void)unused;
  char start[256];
  full_topic(start, sizeof start, "cmd/");
  size_t n = strlen(start);
  if (message->retain || strncmp(message->topic, start, n)) return;
  mqtt_command_t c = { 0 };
  const char *name = message->topic + n;
  if (!*name || strlen(name) >= sizeof c.name || (size_t)message->payloadlen >= sizeof c.payload) return;
  strcpy(c.name, name);
  if (message->payloadlen) memcpy(c.payload, message->payload, (size_t)message->payloadlen);
  command(&c);
}

static void on_disconnect(struct mosquitto *m, void *unused, int result) {
  (void)m; (void)unused;
  if (connected && result) fprintf(stderr, "The MQTT connection was lost\n");
  connected = false;
}

static void on_publish(struct mosquitto *m, void *unused, int number) {
  (void)m; (void)unused;
  published = number;
}

/**
 * The first connection. When it fails at once (server not up, name not known yet), libmosquitto 2.0 does not try
 * again by itself, so this is repeated until its thread can take over.
 */
static void first_connect(void) {
  static int told;
  int err = mosquitto_connect_async(client, address, port, 30);
  if (!err) looping = mosquitto_loop_start(client) == MOSQ_ERR_SUCCESS;
  else if (err != told) fprintf(stderr, "Cannot reach %s yet: %s\n", address, err == MOSQ_ERR_ERRNO ? strerror(errno) : mosquitto_strerror(err));
  told = err;
}

bool mqtt_start(const mqtt_config_t *config) {
  const char *host = config->url;
  bool tls = !strncmp(host, "mqtts://", 8);
  if (tls) host += 8;
  else if (!strncmp(host, "mqtt://", 7)) host += 7;
  else if (strstr(host, "://")) {
    fprintf(stderr, "MQTT_URL must start with mqtt:// or mqtts://\n");
    return false;
  }
  // host, host:port or [IPv6]:port
  char name[256];
  port = tls ? 8883 : 1883;
  snprintf(name, sizeof name, "%s", host);
  char *end = strrchr(name, '/');
  if (end && !end[1]) *end = 0;
  char *colon = strrchr(name, ':');
  if (colon && (name[0] == '[' ? colon[-1] == ']' : colon == strchr(name, ':'))) {
    *colon = 0;
    port = atoi(colon + 1);
  }
  const char *bare = name;
  if (name[0] == '[' && name[strlen(name) - 1] == ']') {
    name[strlen(name) - 1] = 0;
    bare = name + 1;
  }
  snprintf(address, sizeof address, "%s", bare);
  if (!*address || strchr(address, '@') || strchr(address, '/') || port < 1 || port > 65535) {
    fprintf(stderr, "MQTT_URL must be like mqtt://host:1883; the user and password have their own settings\n");
    return false;
  }

  prefix = config->prefix;
  command = config->on_command;
  mosquitto_lib_init();
  client = mosquitto_new(NULL, true, NULL);
  if (!client) return false;
  int err = MOSQ_ERR_SUCCESS;
  if (config->user) err = mosquitto_username_pw_set(client, config->user, config->password);
  if (!err && tls) {
    if (config->ca) err = mosquitto_tls_set(client, config->ca, NULL, NULL, NULL, NULL);
    else err = mosquitto_int_option(client, MOSQ_OPT_TLS_USE_OS_CERTS, 1);
  }
  char will[256];
  full_topic(will, sizeof will, "status");
  if (!err) err = mosquitto_will_set(client, will, 7, "offline", 1, true);
  if (err) {
    fprintf(stderr, "The MQTT settings are not usable: %s\n", mosquitto_strerror(err));
    return false;
  }
  mosquitto_connect_callback_set(client, on_connect);
  mosquitto_disconnect_callback_set(client, on_disconnect);
  mosquitto_message_callback_set(client, on_message);
  mosquitto_publish_callback_set(client, on_publish);
  mosquitto_reconnect_delay_set(client, 1, 30, true);
  first_connect();
  return true;
}

/** Events and live values carry the time in milliseconds since 1970. */
static char *stamped(const char *payload) {
  size_t n = strlen(payload), size = n + 32;
  char *out = malloc(size);
  if (!out) return NULL;
  struct timeval now;
  gettimeofday(&now, NULL);
  if (n > 1) snprintf(out, size, "%.*s,\"time\":%lld}", (int)(n - 1), payload, (long long)now.tv_sec * 1000 + now.tv_usec / 1000);
  else snprintf(out, size, "%s", payload);
  return out;
}

void mqtt_send(void *unused, const char *topic, const char *payload, bool retain) {
  (void)unused;
  if (retain) {
    int i = 0;
    while (i < RETAINED && retained[i].topic[0] && strcmp(retained[i].topic, topic)) i++;
    if (i < RETAINED) {
      snprintf(retained[i].topic, sizeof retained[i].topic, "%s", topic);
      free(retained[i].payload);
      retained[i].payload = strdup(payload);
    }
    if (connected && !send_now(topic, payload, 1, true)) stale = true;
  } else if (!strcmp(topic, "events")) {
    char *event = stamped(payload);
    if (!event) return;
    if (waiting_count == EVENTS) { // the oldest one goes
      free(waiting[0]);
      memmove(waiting, waiting + 1, (EVENTS - 1) * sizeof *waiting);
      waiting_count--;
    }
    waiting[waiting_count++] = event;
    if (connected) send_events();
  } else if (connected) { // live values
    char *live = stamped(payload);
    if (live) send_now(topic, live, 0, false);
    free(live);
  }
}

void mqtt_catch_up(void) {
  if (!looping) first_connect();
  if (!connected) return;
  if (atomic_exchange(&stale, false)) {
    bool all = send_now("status", "online", 1, true);
    for (int i = 0; i < RETAINED && retained[i].topic[0]; i++) {
      if (retained[i].payload && !send_now(retained[i].topic, retained[i].payload, 1, true)) all = false;
    }
    if (!all) stale = true; // again at the next call
  }
  send_events();
}

void mqtt_stop(void) {
  // The server only sends the will for a connection that breaks, so a clean stop says it itself.
  char status[256];
  full_topic(status, sizeof status, "status");
  int last = 0;
  if (connected && !mosquitto_publish(client, &last, status, 7, "offline", 1, true)) {
    // mosquitto_disconnect can close the connection with messages still unsent, so wait up to 2 s until the server
    // has taken this one. It takes them in order, so the ones before it have arrived then too.
    const struct timespec tick = { 0, 10 * 1000 * 1000 };
    for (int i = 0; i < 200 && connected && published != last; i++) nanosleep(&tick, NULL);
  }
  mosquitto_disconnect(client);
  if (looping) mosquitto_loop_stop(client, !connected); // without a server there is nothing to wait for
  mosquitto_destroy(client);
  mosquitto_lib_cleanup();
}
