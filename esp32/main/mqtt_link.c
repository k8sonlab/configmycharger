#include "mqtt_link.h"
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include "esp_crt_bundle.h"
#include "esp_log.h"
#include "esp_tls.h"
#include "mqtt_client.h"
#include "config.h"

// All but the event handler runs in the bridge's task, so the lists below need no lock.
#define RETAINED 96 // the memories of a full charger and the rest
#define EVENTS 32   // kept while there is no connection

static const char *TAG = "mqtt";
static esp_mqtt_client_handle_t client;
static volatile bool connected, stale;
static const char *volatile problem;
static struct { char topic[24]; char *payload; } retained[RETAINED];
static char *waiting[EVENTS];
static int waiting_count;
static void (*command)(const mqtt_command_t *);

static void full_topic(char *out, size_t size, const char *topic) { snprintf(out, size, "%s/%s", config.mqtt_prefix, topic); }

/** False when the client did not take the message. */
static bool send_now(const char *topic, const char *payload, int qos, bool retain) {
  char full[96];
  full_topic(full, sizeof full, topic);
  if (esp_mqtt_client_publish(client, full, payload, 0, qos, retain) >= 0) return true;
  ESP_LOGW(TAG, "Could not send %s", full);
  return false;
}

/** Sends the events in their order. What cannot be sent stays for later. */
static void send_events(void) {
  int sent = 0;
  while (sent < waiting_count && send_now("events", waiting[sent], 1, false)) free(waiting[sent++]);
  waiting_count -= sent;
  memmove(waiting, waiting + sent, waiting_count * sizeof *waiting);
}

/** A message on cmd/NAME. A retained one is old news and must not run again. */
static void take_command(const esp_mqtt_event_t *e) {
  char start[96];
  full_topic(start, sizeof start, "cmd/");
  size_t n = strlen(start);
  if (!command || e->retain || e->data_len != e->total_data_len || (size_t)e->topic_len <= n || strncmp(e->topic, start, n)) return;
  mqtt_command_t c = { 0 };
  if (e->topic_len - n >= sizeof c.name || (size_t)e->data_len >= sizeof c.payload) return;
  memcpy(c.name, e->topic + n, e->topic_len - n);
  memcpy(c.payload, e->data, (size_t)e->data_len);
  command(&c);
}

/** What the client says of a failed connection, in the words of the setup page. */
static const char *explain(const esp_mqtt_error_codes_t *e) {
  if (e->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED) {
    if (e->connect_return_code == MQTT_CONNECTION_REFUSE_BAD_USERNAME || e->connect_return_code == MQTT_CONNECTION_REFUSE_NOT_AUTHORIZED)
      return "The server refused the user or password";
    return "The server refused the connection";
  }
  if (e->esp_tls_last_esp_err == ESP_ERR_ESP_TLS_CANNOT_RESOLVE_HOSTNAME) return "The server's name was not found";
  if (e->esp_tls_stack_err || e->esp_tls_cert_verify_flags) return "The secure connection failed: check the CA certificate and the time server";
  if (e->esp_transport_sock_errno == ECONNREFUSED) return "Nothing answers on that port: check the server's address and port";
  return "The server cannot be reached: check its address and port";
}

static void on_event(void *unused, esp_event_base_t base, int32_t id, void *data) {
  if (id == MQTT_EVENT_CONNECTED) {
    problem = NULL;
    connected = true;
    stale = true;
    ESP_LOGI(TAG, "Connected");
    if (command) {
      char topic[96];
      full_topic(topic, sizeof topic, "cmd/+");
      esp_mqtt_client_subscribe(client, topic, 1);
    }
  } else if (id == MQTT_EVENT_DATA) {
    take_command(data);
  } else if (id == MQTT_EVENT_ERROR) {
    esp_mqtt_event_handle_t e = data;
    if (e->error_handle->error_type != MQTT_ERROR_TYPE_SUBSCRIBE_FAILED) problem = explain(e->error_handle);
  } else if (id == MQTT_EVENT_DISCONNECTED) {
    if (connected && !problem) problem = "The connection to the server was lost";
    else if (!problem) problem = "The server closed the connection";
    connected = false;
  }
}

void mqtt_start(void (*on_command)(const mqtt_command_t *)) {
  command = on_command;
  if (!config.mqtt) { // what waited for a connection would be old news when it is switched on again
    while (waiting_count) free(waiting[--waiting_count]);
    return;
  }
  if (!config.mqtt_uri[0]) return;
  static char will[96];
  full_topic(will, sizeof will, "status");
  esp_mqtt_client_config_t c = {
    .broker.address.uri = config.mqtt_uri,
    .credentials.username = config.mqtt_user[0] ? config.mqtt_user : NULL,
    .credentials.authentication.password = config.mqtt_password[0] ? config.mqtt_password : NULL,
    .session.last_will = { .topic = will, .msg = "offline", .qos = 1, .retain = true },
    .session.keepalive = 30,
  };
  if (config.mqtt_ca[0]) c.broker.verification.certificate = config.mqtt_ca;
  else c.broker.verification.crt_bundle_attach = esp_crt_bundle_attach;
  client = esp_mqtt_client_init(&c);
  if (!client) {
    ESP_LOGE(TAG, "The server address is not usable");
    return;
  }
  esp_mqtt_client_register_event(client, ESP_EVENT_ANY_ID, on_event, NULL);
  esp_mqtt_client_start(client);
}

bool mqtt_connected(void) { return connected; }

void mqtt_stop(void) {
  if (!client) return;
  // A connection closed on purpose does not send the last will, so it is said here.
  if (connected) send_now("status", "offline", 1, true);
  esp_mqtt_client_stop(client);
  esp_mqtt_client_destroy(client);
  client = NULL;
  connected = false;
  stale = false;
  problem = NULL;
}

const char *mqtt_problem(void) {
  if (!config.mqtt || connected) return NULL;
  if (!client) return config.mqtt_uri[0] ? "The server address is not usable" : "No server is set";
  return problem;
}

/** Events and live values carry the time in milliseconds since 1970, once the clock is set. */
static char *stamped(const char *payload) {
  size_t n = strlen(payload), size = n + 32;
  char *out = malloc(size);
  if (!out) return NULL;
  struct timeval now;
  gettimeofday(&now, NULL);
  if (n > 1 && now.tv_sec > 1700000000) {
    snprintf(out, size, "%.*s,\"time\":%lld}", (int)(n - 1), payload, (long long)now.tv_sec * 1000 + now.tv_usec / 1000);
  }
  else snprintf(out, size, "%s", payload);
  return out;
}

void mqtt_send(void *unused, const char *topic, const char *payload, bool retain) {
  if (retain) {
    int i = 0;
    while (i < RETAINED && retained[i].topic[0] && strcmp(retained[i].topic, topic)) i++;
    if (i < RETAINED) {
      snprintf(retained[i].topic, sizeof retained[i].topic, "%s", topic);
      free(retained[i].payload);
      retained[i].payload = strdup(payload);
    }
    if (connected && !send_now(topic, payload, 1, true)) stale = true;
  } else if (!config.mqtt) {
    return;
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
  if (!connected) return;
  if (stale) {
    stale = false;
    bool all = send_now("status", "online", 1, true);
    for (int i = 0; i < RETAINED && retained[i].topic[0]; i++) {
      if (retained[i].payload && !send_now(retained[i].topic, retained[i].payload, 1, true)) all = false;
    }
    if (!all) stale = true; // again at the next call
  }
  send_events();
}
