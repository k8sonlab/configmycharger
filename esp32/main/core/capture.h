// Records what a charger answers, to add support for a model the editor does not know yet: src/core/capture.ts in C,
// with the same file as its result. Plain C with no ESP-IDF calls.
#pragma once
#include "charger.h"
#include "json.h"

#define IC_CAPTURE_SIZE (48 * 1024) // 64 memories of 192 bytes in hex, and the rest

/**
 * Writes the capture into `j`, which was started on a buffer of IC_CAPTURE_SIZE. The only write is the memory
 * selection, which is put back. What cannot be read is named in "problems". The serial number is left out.
 */
void chg_capture(chg_charger_t *c, const char *app_version, const char *created, json_t *j);
