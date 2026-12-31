// The connection to the MQTT server. Topics are given without the prefix.
#pragma once
#include <stdbool.h>

/** A command from cmd/NAME, as it came in. */
typedef struct { char name[24], payload[8]; } mqtt_command_t;

typedef struct {
  /** Called from the client's own thread, or NULL to take no commands. Retained commands are dropped. */
  void (*on_command)(const mqtt_command_t *);
  const char *url, *user, *password, *prefix, *ca;
} mqtt_config_t;

/** Starts connecting, and keeps at it. False when the settings cannot be used. */
bool mqtt_start(const mqtt_config_t *config);
void mqtt_send(void *unused, const char *topic, const char *payload, bool retain);
/** After a connection: sends what is retained and the events that waited. */
void mqtt_catch_up(void);
/** Says offline and disconnects. */
void mqtt_stop(void);
