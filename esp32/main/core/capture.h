// Records what a charger answers, to add support for a model the editor does not know yet: src/core/capture.ts in C,
// with the same file as its result. Plain C with no ESP-IDF calls.
#pragma once
#include "charger.h"
#include "json.h"

// Enough for 64 memories of 192 bytes in hex and the rest. Should a charger's memories be so large that they do not all
// fit, the last ones are left out and "problems" says so.
#define IC_CAPTURE_SIZE (64 * 1024)

/**
 * Writes the capture into `j`, which was started on a buffer, IC_CAPTURE_SIZE on the board. The only write is the memory
 * selection, which is put back. What cannot be read is named in "problems". The serial number is left out.
 * Returns the device ID that was read, or 0.
 */
int chg_capture(chg_charger_t *c, const char *app_version, const char *created, json_t *j);
