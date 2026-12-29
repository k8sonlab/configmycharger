// The connection to the MQTT server. Topics are given without the prefix.
#pragma once
#include <stdbool.h>

typedef struct {
  const char *url, *user, *password, *prefix, *ca;
} mqtt_config_t;

/** Starts connecting, and keeps at it. False when the settings cannot be used. */
bool mqtt_start(const mqtt_config_t *config);
void mqtt_send(void *unused, const char *topic, const char *payload, bool retain);
/** After a connection: sends what is retained and the events that waited. */
void mqtt_catch_up(void);
/** Says offline and disconnects. */
void mqtt_stop(void);
