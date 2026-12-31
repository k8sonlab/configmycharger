// The connection to the MQTT server. Topics are given without the prefix.
#pragma once
#include <stdbool.h>

/** A command from cmd/NAME, as it came in. */
typedef struct { char name[24], payload[8]; } mqtt_command_t;

/** `on_command` is called from the client's own task, or NULL to take no commands. Retained commands are dropped. */
void mqtt_start(void (*on_command)(const mqtt_command_t *));
bool mqtt_connected(void);
/** Says "offline" and closes the connection, before the settings change. */
void mqtt_stop(void);
/** Why there is no connection, for the setup page, or NULL: connected, off, or still trying for the first time. */
const char *mqtt_problem(void);
/** Retained messages are kept and sent again after a reconnect; events that find no connection are kept for it too. */
void mqtt_send(void *unused, const char *topic, const char *payload, bool retain);
/** Sends what waited for a connection. Called from the same task as mqtt_send(). */
void mqtt_catch_up(void);
