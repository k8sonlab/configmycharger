// A new program sent through the setup page. It is written to the slot that is not running and only then booted.
#pragma once
#include <stdbool.h>
#include "esp_http_server.h"

/** False on a board that still has the layout with one program slot. */
bool update_possible(void);
/**
 * Reads the program from the request and makes it the one to start. With `refused` set, or when anything is wrong with
 * the file or the upload, the running program stays. The request is read to its end either way. NULL when it worked.
 */
const char *update_receive(httpd_req_t *req, const char *refused);
/** At start: a new program that update_confirm() does not reach in three minutes is left again. */
void update_watch(void);
/** The bridge can be reached, so the running program stays. */
void update_confirm(void);
