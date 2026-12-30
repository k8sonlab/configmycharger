// What the setup page and the button ask of the bridge's task.
#pragma once
#include <stdbool.h>

void app_read_memories(void);
const char *app_charger_text(void);
/** Looks at the charger now, and says whether a channel is working. */
bool app_channel_running(void);
