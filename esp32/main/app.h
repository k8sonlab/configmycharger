// What the setup page and the button ask of the bridge's task.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "config.h"

void app_read_memories(void);
/** Records what the charger answers into `out`, IC_CAPTURE_SIZE bytes. NULL, or why there is no file. */
const char *app_capture(char *out, size_t size, int *device_id);
/** Takes new settings into use without a restart, all but the Wi-Fi and the device name, and returns when done. */
void app_apply(const config_t *next);
const char *app_charger_text(void);

/** Seconds since the time server last answered, or -1 if it never has. */
int app_time_age(void);
/** Passes a report of the website on to the charger and waits for the answer. NULL, or why there is none. */
const char *app_relay(const uint8_t *request, uint8_t *reply);
/** The website went away. */
void app_relay_end(void);
/** True while a charger is plugged into the bridge. */
bool app_charger_plugged(void);
/** Looks at the charger now, and says whether a channel is working. */
bool app_channel_running(void);
